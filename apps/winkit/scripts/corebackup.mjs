#!/usr/bin/env node
// BUILDER-46 — incremental CORE backup for ~/.winkit.
//
// Everything state-critical EXCEPT workspace content (Builder-42's domain):
// top-level state JSONs, sessions/auth, runs/ journals, checkpoints/
// payloads, .claude/projects transcripts, the VM Chromium profile dir
// (Default/ only), small image/ files, run/ daemon metadata, workspace
// .winkit metadata. Exclusions are never silent: every excluded path is
// listed in the manifest under excludedByRule with its rule and bytes.
//
// Content-addressed incremental store:
//   <dest>/_blobs/<sha256>                 (immutable blobs, shared across backups)
//   <dest>/<timestamp>/manifest.json       {takenAt, files[], excludedByRule,
//                                           credentialBearing, totals, …}
//
// Commands: backup (default) | restore --to <dir> | verify | gc [--apply] | proof
// `proof` is the composition drill: 16-update snapshot+restore (metadata)
// overlaid with a corebackup restore, then boot the real daemon on the
// composed home and verify /ping + /runs + sampled hashes. State (16) +
// core (46) + workspace content (42) = bootable home; see 46-corebackup.md.
//
//   node scripts/corebackup.mjs                       # backup ~/.winkit -> ~/.winkit/corebackups
//   node scripts/corebackup.mjs backup --dest /backups/winkit-core
//   node scripts/corebackup.mjs verify --dest /backups/winkit-core
//   node scripts/corebackup.mjs restore --dest /backups/winkit-core --to ~/.winkit.restored
//   node scripts/corebackup.mjs gc --dest /backups/winkit-core [--apply]
//   node scripts/corebackup.mjs proof [--port 17891]

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createSnapshot, verifyManifest, restoreSnapshot, hashFile, pollHealth } from "./update.mjs";

export { hashFile };

export const IMAGE_MAX_BYTES = 1024 * 1024;
export const CREDENTIAL_RE = /(^|\/)(token|proxy-token|local-pair|auth\.[^/]*|vault\.[^/]*|[^/]*\.secret|[^/]*\.key)$/;
const SECRET_FILE_RE = /(secret|credential|\.pass$|\.sock$|\.pid$)/i;
const BLOB_RE = /^[0-9a-f]{64}$/;
const CRITICAL_JSON = ["sessions.json", "autonomous.json", "scheduler.json"];

/* ---------------- policy walk ---------------- */

function sumTreeBytes(absDir) {
  let total = 0;
  const stack = [absDir];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) { try { total += fs.statSync(p).size; } catch {} }
    }
  }
  return total;
}

function newCtx() {
  return {
    files: [],
    excludedByRule: {}, // rule -> Set(rel)
    excludedBytesByRule: {}, // rule -> bytes
    credentialBearing: [],
  };
}

function exclude(ctx, rule, rel, bytes) {
  (ctx.excludedByRule[rule] ||= []).push(rel);
  ctx.excludedBytesByRule[rule] = (ctx.excludedBytesByRule[rule] || 0) + (bytes || 0);
}

function excludeTree(ctx, home, rule, rel) {
  const abs = path.join(home, ...rel.split("/"));
  exclude(ctx, rule, rel, sumTreeBytes(abs));
}

function includeFile(ctx, home, rel, abs) {
  const st = fs.statSync(abs);
  const entry = { rel, size: st.size, sha256: hashFile(abs), mode: st.mode & 0o777, credential: CREDENTIAL_RE.test(rel) };
  ctx.files.push(entry);
  if (entry.credential) ctx.credentialBearing.push(rel);
  return entry;
}

/** Returns true if a global file-level exclusion claimed this file. */
function globalFileExclusion(ctx, rel, name, abs) {
  if (name.startsWith(".env")) { exclude(ctx, "secret-excluded", rel, fs.statSync(abs).size); return true; }
  if (name.endsWith(".sock") || name.endsWith(".pid")) { exclude(ctx, "secret-excluded", rel, fs.statSync(abs).size); return true; }
  if (name.endsWith(".log")) { exclude(ctx, "logs", rel, fs.statSync(abs).size); return true; }
  return false;
}

function walk(home, relDir, mode, ctx) {
  const absDir = relDir ? path.join(home, ...relDir.split("/")) : home;
  let entries;
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return;
  }
  for (const e of entries) {
    const rel = relDir ? `${relDir}/${e.name}` : e.name;
    const abs = path.join(home, ...rel.split("/"));
    if (e.isSymbolicLink()) {
      exclude(ctx, "symlink", rel, 0);
      continue;
    }
    if (e.isDirectory()) {
      let next = null;
      let xRule = null;
      if (mode === "top") {
        if (e.name === "runs" || e.name === "checkpoints" || e.name === "contexts") next = "all";
        else if (e.name === "image") next = "image";
        else if (e.name === "run") next = "runDir";
        else if (e.name === "workspaces") next = "workspaces";
        else if (e.name === "workspace") next = "workspace";
        else if (e.name === "logs") xRule = "logs";
        else if (e.name === "agent-env") xRule = "secret-excluded";
        else if (e.name === "snapshots" || e.name === "corebackups" || e.name === "archive") xRule = "self-reference";
        else if (e.name === "pool") xRule = "pool";
        else xRule = "unknown-top-dir";
      } else if (mode === "all" || mode === "runDir" || mode === "image") {
        next = mode;
      } else if (mode === "workspaces") {
        next = e.name.endsWith(".home") ? "vmHome" : "workspace";
      } else if (mode === "workspace") {
        if (e.name === ".winkit") next = "all";
        else xRule = "workspace-content";
      } else if (mode === "vmHome") {
        if (e.name === ".claude") next = "claudeHome";
        else if (e.name === ".config") next = "configRoot";
        else xRule = "vm-home-other";
      } else if (mode === "claudeHome") {
        if (e.name === "projects") next = "all";
        else xRule = "vm-home-other";
      } else if (mode === "configRoot") {
        if (e.name === "chromium") next = "chromiumRoot";
        else xRule = "regenerable-cache";
      } else if (mode === "chromiumRoot") {
        if (e.name === "Default") next = "all";
        else xRule = "regenerable-cache";
      }
      if (next) walk(home, rel, next, ctx);
      else excludeTree(ctx, home, xRule || "unknown-top-dir", rel);
      continue;
    }
    if (!e.isFile()) {
      exclude(ctx, "non-regular", rel, 0);
      continue;
    }
    if (globalFileExclusion(ctx, rel, e.name, abs)) continue;
    let include = false;
    let rule = "unknown-top-dir";
    if (mode === "top" || mode === "all") {
      include = true;
    } else if (mode === "image") {
      if (fs.statSync(abs).size > IMAGE_MAX_BYTES) rule = "image-oversize";
      else include = true;
    } else if (mode === "runDir") {
      if (SECRET_FILE_RE.test(e.name)) rule = "secret-excluded";
      else include = true;
    } else if (mode === "workspace") {
      if (e.name.endsWith(".json")) include = true;
      else rule = "workspace-content";
    } else if (mode === "vmHome") {
      if (e.name === ".claude.json") include = true;
      else rule = "vm-home-other";
    } else if (mode === "claudeHome") {
      if (e.name.endsWith(".json")) include = true;
      else rule = "vm-home-other";
    } else if (mode === "chromiumRoot") {
      rule = "regenerable-cache"; // e.g. chromium/Local State — Default/ only, per spec
    } else if (mode === "configRoot") {
      rule = "regenerable-cache";
    } else if (mode === "workspaces") {
      rule = "workspace-content";
    }
    if (include) includeFile(ctx, home, rel, abs);
    else exclude(ctx, rule, rel, fs.statSync(abs).size);
  }
}

function workspaceDirSizes(home) {
  const out = {};
  const root = path.join(home, "workspaces");
  try {
    for (const e of fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.isDirectory() && !e.isSymbolicLink()) out[e.name] = sumTreeBytes(path.join(root, e.name));
    }
  } catch {}
  const legacy = path.join(home, "workspace");
  if (fs.existsSync(legacy) && fs.statSync(legacy).isDirectory()) out["workspace(legacy)"] = sumTreeBytes(legacy);
  return out;
}

/** Build the core manifest for a home (hashes included files; reads contents only for hashing). */
export function buildCoreManifest(home, opts = {}) {
  const absHome = path.resolve(home);
  if (!fs.existsSync(absHome) || !fs.statSync(absHome).isDirectory()) throw new Error(`state home does not exist: ${absHome}`);
  const ctx = newCtx();
  walk(absHome, "", "top", ctx);
  ctx.files.sort((a, b) => a.rel.localeCompare(b.rel));
  const excludedByRule = {};
  for (const [rule, list] of Object.entries(ctx.excludedByRule)) excludedByRule[rule] = [...new Set(list)].sort();
  const now = opts.now ? new Date(opts.now) : new Date();
  return {
    version: 1,
    kind: "winkit-core-backup",
    takenAt: now.toISOString(),
    home: absHome,
    files: ctx.files,
    fileCount: ctx.files.length,
    totalBytes: ctx.files.reduce((a, f) => a + f.size, 0),
    credentialBearing: ctx.credentialBearing.sort(),
    excludedByRule,
    excludedBytesByRule: ctx.excludedBytesByRule,
    excludedCount: Object.values(excludedByRule).reduce((a, l) => a + l.length, 0),
    workspaceDirSizes: workspaceDirSizes(absHome),
  };
}

/* ---------------- store io ---------------- */

function timestampStamp(date) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel));
}

export function safeRelParts(rel) {
  const parts = String(rel).split(/[\\/]+/).filter(Boolean);
  if (!parts.length || parts.some((p) => p === ".." || p === ".")) throw new Error(`unsafe path in manifest: ${rel}`);
  if (path.isAbsolute(String(rel))) throw new Error(`unsafe absolute path in manifest: ${rel}`);
  return parts;
}

export function listManifests(dest) {
  const absDest = path.resolve(dest);
  const out = [];
  let names = [];
  try { names = fs.readdirSync(absDest).sort(); } catch { return out; }
  for (const name of names) {
    if (name === "_blobs") continue;
    const dir = path.join(absDest, name);
    const man = path.join(dir, "manifest.json");
    if (!fs.existsSync(man)) continue;
    try {
      out.push({ name, dir, manifest: JSON.parse(fs.readFileSync(man, "utf8")) });
    } catch {
      out.push({ name, dir, manifest: null });
    }
  }
  return out;
}

export function resolveManifestDir(dest, spec) {
  const absDest = path.resolve(dest);
  if (spec) {
    const candidate = path.isAbsolute(spec) ? path.resolve(spec) : path.join(absDest, spec);
    if (!isInside(absDest, candidate)) throw new Error(`manifest path escapes dest: ${spec}`);
    if (!fs.existsSync(path.join(candidate, "manifest.json"))) throw new Error(`no manifest.json in ${candidate}`);
    return candidate;
  }
  const complete = listManifests(absDest).filter((m) => m.manifest);
  if (!complete.length) throw new Error(`no complete manifests in ${absDest}`);
  return complete[complete.length - 1].dir;
}

function loadManifestAt(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
}

/** Backup `home` into the content-addressed store at `dest`. Returns {manifestDir, manifest, stats}. */
export function backupCore(home, dest, opts = {}) {
  const absDest = path.resolve(dest);
  const blobsDir = path.join(absDest, "_blobs");
  fs.mkdirSync(blobsDir, { recursive: true, mode: 0o700 });
  const existingBlobs = new Set(fs.readdirSync(blobsDir).filter((n) => BLOB_RE.test(n)));
  let prev = null;
  try { prev = loadManifestAt(resolveManifestDir(absDest)); } catch { prev = null; }

  const manifest = buildCoreManifest(home, opts);
  const distinct = new Map(); // sha -> first entry
  for (const f of manifest.files) if (!distinct.has(f.sha256)) distinct.set(f.sha256, f);
  let newBlobs = 0;
  let reusedBlobs = 0;
  for (const sha of distinct.keys()) {
    if (existingBlobs.has(sha)) reusedBlobs++;
    else newBlobs++;
  }
  const newRels = new Set(manifest.files.map((f) => f.rel));
  const deletedSinceLast = prev ? (prev.files || []).map((f) => f.rel).filter((r) => !newRels.has(r)).sort() : [];
  manifest.deletedSinceLast = deletedSinceLast;
  manifest.delta = { newBlobs, reusedBlobs, deletedSinceLast: deletedSinceLast.length, previousTakenAt: prev?.takenAt || null };

  // Write missing blobs atomically (staging file + rename), verifying hashes.
  for (const [sha, entry] of distinct) {
    if (existingBlobs.has(sha)) continue;
    const src = path.join(path.resolve(home), ...safeRelParts(entry.rel));
    const staging = path.join(blobsDir, `.tmp-${process.pid}-${sha}`);
    fs.copyFileSync(src, staging);
    if (hashFile(staging) !== sha) {
      fs.rmSync(staging, { force: true });
      throw new Error(`source changed during backup (hash mismatch): ${entry.rel}`);
    }
    fs.renameSync(staging, path.join(blobsDir, sha));
  }

  const stamp = timestampStamp(new Date(manifest.takenAt));
  let manDir = path.join(absDest, stamp);
  let n = 1;
  while (fs.existsSync(manDir)) manDir = path.join(absDest, `${stamp}-${++n}`);
  fs.mkdirSync(manDir, { recursive: true, mode: 0o700 });
  const tmpMan = path.join(manDir, "manifest.json.tmp");
  fs.writeFileSync(tmpMan, JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmpMan, path.join(manDir, "manifest.json"));
  return { manifestDir: manDir, manifest, stats: { files: manifest.fileCount, bytes: manifest.totalBytes, newBlobs, reusedBlobs, deletedSinceLast } };
}

/** Verify all blobs for a manifest. Reads store only. */
export function verifyStore(dest, opts = {}) {
  const absDest = path.resolve(dest);
  const manDir = resolveManifestDir(absDest, opts.manifest);
  const manifest = loadManifestAt(manDir);
  const errors = [];
  let checked = 0;
  for (const f of manifest.files || []) {
    let parts;
    try { parts = safeRelParts(f.rel); void parts; } catch (e) { errors.push(e.message); continue; }
    const blob = path.join(absDest, "_blobs", f.sha256);
    if (!fs.existsSync(blob)) { errors.push(`missing blob for ${f.rel} (${f.sha256.slice(0, 12)}…)`); continue; }
    const st = fs.statSync(blob);
    if (st.size !== f.size) { errors.push(`size mismatch for ${f.rel}: manifest ${f.size} ≠ blob ${st.size}`); continue; }
    checked++;
    const actual = hashFile(blob);
    if (actual !== f.sha256) errors.push(`hash mismatch: ${f.rel} (manifest ${f.sha256.slice(0, 12)}… ≠ blob ${actual.slice(0, 12)}…)`);
  }
  return { ok: errors.length === 0, checked, errors, manifestDir: manDir, manifest };
}

/** Restore a manifest into `toDir` after full verification. Refuses unsafe paths; never deletes extras. */
export function restoreCore(dest, toDir, opts = {}) {
  const v = verifyStore(dest, opts);
  if (!v.ok) throw new Error(`refusing to restore — store verification failed: ${v.errors[0]}${v.errors.length > 1 ? ` (+${v.errors.length - 1} more)` : ""}`);
  const absTo = path.resolve(toDir);
  let restored = 0;
  let bytes = 0;
  for (const f of v.manifest.files) {
    const parts = safeRelParts(f.rel);
    const src = path.join(path.resolve(dest), "_blobs", f.sha256);
    const dst = path.join(absTo, ...parts);
    fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
    // Overlay restores (e.g. proof step b over a 16-restored home) can meet a
    // read-only file from the earlier layer — remove it before copying.
    if (fs.existsSync(dst)) {
      try { fs.chmodSync(dst, 0o600); } catch {}
      fs.rmSync(dst, { force: true });
    }
    fs.copyFileSync(src, dst);
    if (f.mode !== undefined) fs.chmodSync(dst, f.mode);
    if (hashFile(dst) !== f.sha256) throw new Error(`restore re-hash mismatch: ${f.rel}`);
    restored++;
    bytes += f.size || 0;
  }
  return { restored, bytes, manifestDir: v.manifestDir, manifest: v.manifest };
}

/** GC: blobs referenced by NO complete manifest. Dry-run unless apply=true. */
export function gcStore(dest, opts = {}) {
  const absDest = path.resolve(dest);
  const referenced = new Set();
  for (const m of listManifests(absDest)) {
    if (!m.manifest) continue;
    for (const f of m.manifest.files || []) referenced.add(f.sha256);
  }
  const blobsDir = path.join(absDest, "_blobs");
  let names = [];
  try { names = fs.readdirSync(blobsDir); } catch { names = []; }
  const orphans = [];
  const skippedNames = [];
  let reclaimableBytes = 0;
  for (const name of names) {
    const file = path.join(blobsDir, name);
    if (!BLOB_RE.test(name) || !fs.statSync(file).isFile()) { skippedNames.push(name); continue; }
    if (!referenced.has(name)) {
      const bytes = fs.statSync(file).size;
      orphans.push({ sha256: name, bytes });
      reclaimableBytes += bytes;
    }
  }
  orphans.sort((a, b) => a.sha256.localeCompare(b.sha256));
  let deleted = 0;
  let deletedBytes = 0;
  if (opts.apply) {
    for (const o of orphans) {
      fs.unlinkSync(path.join(blobsDir, o.sha256));
      deleted++;
      deletedBytes += o.bytes;
    }
  }
  return { orphans, reclaimableBytes, deleted, deletedBytes, referencedBlobs: referenced.size, skippedNames };
}

/* ---------------- composition proof (16 metadata + 46 core -> boot) ---------------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function portListening(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host });
    const done = (v) => { sock.destroy(); resolve(v); };
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
    sock.setTimeout(600, () => done(false));
  });
}

function sanitize(text) {
  return String(text || "").replace(/#pair=[A-Za-z0-9_-]+/g, "#pair=<redacted>");
}

export async function runProof(opts) {
  const repoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const home = path.resolve(opts.home);
  const port = opts.port || 17891;
  const timeoutSec = opts.timeout || 20;
  const steps = [];
  const step = (id, result, ms, detail) => { steps.push({ id, result, ms, ok: result !== "FAIL", detail: sanitize(detail) }); };
  const report = { ok: false, proof: "winkit-core-composition-46", home, port, steps, samples: [], durationsMs: {} };
  const t0 = Date.now();
  const preHashes = {};
  for (const name of CRITICAL_JSON) {
    const f = path.join(home, name);
    preHashes[name] = fs.existsSync(f) ? hashFile(f) : null;
  }
  let tempRoot = null;
  let child = null;
  let buffer = "";
  try {
    tempRoot = fs.mkdtempSync(path.join(opts.tempRoot || os.tmpdir(), "winkit46-proof-"));
    report.tempRoot = tempRoot;
    const homeA = path.join(tempRoot, "homeA");
    fs.mkdirSync(homeA, { recursive: true });
    report.homeA = homeA;

    let s = Date.now();
    const snap = createSnapshot(home, path.join(tempRoot, "snap16"), {});
    const v16 = verifyManifest(snap.snapshotDir);
    step("a-metadata-snapshot", v16.ok ? "PASS" : "FAIL", Date.now() - s, `16-update snapshot ${snap.manifest.fileCount} files/${snap.manifest.totalBytes}B, verify ok=${v16.ok}`);
    if (!v16.ok) throw new Error("16 snapshot verify failed");

    s = Date.now();
    const r16 = restoreSnapshot(snap.snapshotDir, homeA);
    step("b-metadata-restore", "PASS", Date.now() - s, `restored ${r16.restored} metadata files into homeA`);

    s = Date.now();
    const coreDest = path.join(tempRoot, "core-dest");
    const backup = backupCore(home, coreDest, {});
    const rc = restoreCore(coreDest, homeA, {});
    report.core = { files: backup.manifest.fileCount, bytes: backup.manifest.totalBytes, newBlobs: backup.stats.newBlobs, restored: rc.restored };
    step("b-core-overlay", "PASS", Date.now() - s, `core backup ${backup.manifest.fileCount} files/${backup.manifest.totalBytes}B (newBlobs=${backup.stats.newBlobs}) overlaid, ${rc.restored} files restored`);

    s = Date.now();
    const byRel = new Map(backup.manifest.files.map((f) => [f.rel, f]));
    const claudeSample = backup.manifest.files.find((f) => f.rel.includes("/.claude/projects/") && f.rel.endsWith(".jsonl"));
    const checkpointFiles = backup.manifest.files.filter((f) => f.rel.startsWith("checkpoints/"));
    const checkpointObjects = checkpointFiles.filter((f) => f.rel.includes("/objects/"));
    const checkpointSample = [...(checkpointObjects.length ? checkpointObjects : checkpointFiles)].sort((a, b) => b.size - a.size)[0];
    const samples = [claudeSample, checkpointSample, byRel.get("sessions.json")].filter(Boolean);
    let sampleOk = true;
    const sampleDetails = [];
    for (const f of samples) {
      const srcHash = fs.existsSync(path.join(home, ...f.rel.split("/"))) ? hashFile(path.join(home, ...f.rel.split("/"))) : null;
      const dstHash = fs.existsSync(path.join(homeA, ...f.rel.split("/"))) ? hashFile(path.join(homeA, ...f.rel.split("/"))) : null;
      const eq = srcHash !== null && srcHash === f.sha256 && dstHash === f.sha256;
      if (!eq) sampleOk = false;
      sampleDetails.push(`${f.rel} ${eq ? "hash-equal" : "MISMATCH"}`);
      report.samples.push({ rel: f.rel, size: f.size, equal: eq });
    }
    const checkpointPresent = checkpointFiles.length > 0 && fs.existsSync(path.join(homeA, "checkpoints"));
    step("d-sample-hashes", sampleOk && checkpointPresent ? "PASS" : "FAIL", Date.now() - s,
      `${sampleDetails.join("; ") || "no samples found"}; checkpoint payload files in core=${checkpointFiles.length}, checkpoints/ present in homeA=${checkpointPresent}`);
    if (!sampleOk || !checkpointPresent) throw new Error("sample hash/checkpoint check failed");

    if (await portListening(port)) {
      step("boot-ping", "FAIL", 0, `port ${port} already listening`);
      throw new Error("port busy");
    }
    const bootStart = Date.now();
    child = spawn(process.execPath, [path.join(repoDir, "public", "winkit.mjs"), "http://localhost:3000", "--no-open"], {
      cwd: repoDir,
      env: {
        PATH: process.env.PATH || "",
        HOME: os.homedir(),
        TMPDIR: os.tmpdir(),
        WINKIT_HOME: homeA,
        WINKIT_PORT: String(port),
        WINKIT_HOST: "127.0.0.1",
        WINKIT_DEFER_DOCKER_START: "1",
        WINKIT_NO_AUTO_DOCKER: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const append = (d) => { buffer = (buffer + d.toString()).slice(-131072); };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    s = Date.now();
    const health = await pollHealth({ port, timeoutMs: timeoutSec * 1000, intervalMs: 250 });
    report.durationsMs.bootToPing = Date.now() - bootStart;
    step("c-boot-ping", health.ok ? "PASS" : "FAIL", Date.now() - s, health.ok ? `ping OK version=${health.body.version} in ${report.durationsMs.bootToPing}ms` : `no ping: ${health.lastError}; tail=${sanitize(buffer.trim().split("\n").slice(-2).join(" | "))}`);
    if (!health.ok) throw new Error("boot ping failed");

    s = Date.now();
    let pairCode = null;
    const codeDeadline = Date.now() + 10000;
    while (!pairCode && Date.now() < codeDeadline) {
      const m = buffer.match(/#pair=([A-Za-z0-9_-]{16,})/);
      if (m) pairCode = m[1];
      else await sleep(100);
    }
    let runsCount = null;
    let runsOk = false;
    let runsDetail = "";
    if (!pairCode) {
      runsDetail = "no pairing code in daemon stdout";
    } else {
      const pairRes = await fetch(`http://127.0.0.1:${port}/auth/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: pairCode }) });
      const pairBody = await pairRes.json().catch(() => null);
      if (pairRes.status === 200 && pairBody?.token) {
        const rr = await fetch(`http://127.0.0.1:${port}/runs`, { headers: { authorization: `Bearer ${pairBody.token}` } });
        const rb = await rr.json().catch(() => null);
        runsOk = rr.status === 200 && Array.isArray(rb?.runs);
        runsCount = runsOk ? rb.runs.length : null;
        runsDetail = runsOk ? `paired, GET /runs 200 with ${runsCount} run(s)` : `GET /runs (auth) -> ${rr.status}`;
      } else {
        runsDetail = `pairing failed -> ${pairRes.status}`;
      }
    }
    report.runsCount = runsCount;
    step("c-runs-after-pair", runsOk ? "PASS" : "FAIL", Date.now() - s, runsDetail);
    if (!runsOk) throw new Error("runs-auth check failed");

    s = Date.now();
    try { child.kill("SIGTERM"); } catch {}
    const exited = await new Promise((resolve) => {
      const t = setTimeout(() => resolve(false), 8000);
      child.once("exit", () => { clearTimeout(t); resolve(true); });
    });
    if (!exited) { try { child.kill("SIGKILL"); } catch {} }
    await sleep(150);
    const stillListening = await portListening(port);
    step("shutdown", exited && !stillListening ? "PASS" : "FAIL", Date.now() - s, `SIGTERM exit=${exited} portFree=${!stillListening}`);
  } catch (e) {
    step("proof-error", "FAIL", 0, String(e && e.message ? e.message : e));
  } finally {
    if (child && child.exitCode === null && !child.signalCode) {
      try { child.kill("SIGKILL"); } catch {}
      await sleep(200);
    }
    const changed = CRITICAL_JSON.filter((name) => {
      const f = path.join(home, name);
      const now = fs.existsSync(f) ? hashFile(f) : null;
      return now !== preHashes[name];
    });
    step("original-unchanged", changed.length === 0 ? "PASS" : "FAIL", 0, changed.length ? `CHANGED: ${changed.join(", ")}` : "real critical files byte-identical pre/post proof");
    if (tempRoot && !opts.keepTemp) {
      try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch {}
    }
    const removed = tempRoot ? !fs.existsSync(tempRoot) : false;
    report.cleanup = { tempRoot, removed, kept: !!opts.keepTemp };
    step("cleanup", removed || opts.keepTemp ? "PASS" : "FAIL", 0, opts.keepTemp ? `kept via --keep-temp: ${tempRoot}` : removed ? `${tempRoot} gone` : `${tempRoot} STILL EXISTS`);
  }
  report.durationsMs.total = Date.now() - t0;
  report.ok = steps.every((x) => x.ok);
  return report;
}

/* ---------------- CLI ---------------- */

const COMMANDS = ["backup", "restore", "verify", "gc", "proof"];
const HELP = `Winkit CORE backup (BUILDER-46) — incremental content-addressed backup of
everything in ~/.winkit except workspace content (Builder-42's domain).

Usage:
  node scripts/corebackup.mjs [backup] [options]
  node scripts/corebackup.mjs restore --dest <D> --to <DIR> [--manifest <name>]
  node scripts/corebackup.mjs verify  --dest <D> [--manifest <name>]
  node scripts/corebackup.mjs gc      --dest <D> [--apply]
  node scripts/corebackup.mjs proof   [--home H] [--port 17891]

Options:
  --home <dir>        state home (default ~/.winkit)
  --dest <dir>        backup store (default <home>/corebackups)
  --to <dir>          restore target (restore command, required there)
  --manifest <name>   manifest dir name/path under dest (default: latest complete)
  --apply             gc only: actually delete orphan blobs (default: dry-run list)
  --port <n>          proof: drill daemon port (default 17891)
  --timeout <s>       proof: seconds to wait for /ping (default 20)
  --temp-root <dir>   proof: temp parent (default OS temp)
  --keep-temp         proof: keep temp dirs (default removed + verified)
  --json              print only the JSON result to stdout
  -h, --help

Exit codes: 0 ok · 1 operation/drill failure · 2 usage error. See sprint/46-corebackup.md.`;

export function parseArgs(argv = []) {
  let command = "backup";
  const rest = [...argv];
  if (rest.length && !rest[0].startsWith("-")) {
    if (!COMMANDS.includes(rest[0])) throw new Error(`unknown command: ${rest[0]} (expected ${COMMANDS.join("|")})`);
    command = rest.shift();
  }
  const opts = { command, home: undefined, dest: undefined, to: undefined, manifest: undefined, apply: false, port: 17891, timeout: 20, tempRoot: undefined, keepTemp: false, json: false, help: false };
  const expand = (p) => (p === "~" ? os.homedir() : p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p);
  for (let i = 0; i < rest.length; i++) {
    const raw = rest[i];
    let flag = raw;
    let inline;
    if (raw.startsWith("--") && raw.includes("=")) { flag = raw.slice(0, raw.indexOf("=")); inline = raw.slice(raw.indexOf("=") + 1); }
    const value = () => { if (inline !== undefined) return inline; if (i + 1 >= rest.length) throw new Error(`missing value for ${flag}`); return rest[++i]; };
    switch (flag) {
      case "-h": case "--help": opts.help = true; break;
      case "--json": opts.json = true; break;
      case "--apply": opts.apply = true; break;
      case "--keep-temp": opts.keepTemp = true; break;
      case "--home": opts.home = path.resolve(expand(String(value()))); break;
      case "--dest": opts.dest = path.resolve(expand(String(value()))); break;
      case "--to": opts.to = path.resolve(expand(String(value()))); break;
      case "--manifest": opts.manifest = String(value()); break;
      case "--temp-root": opts.tempRoot = path.resolve(expand(String(value()))); break;
      case "--port": { const n = Number(value()); if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`--port must be 1-65535, got: ${n}`); opts.port = n; break; }
      case "--timeout": { const n = Number(value()); if (!Number.isFinite(n) || n <= 0) throw new Error(`--timeout must be positive seconds, got: ${n}`); opts.timeout = n; break; }
      default: throw new Error(`unknown flag: ${raw} (try --help)`);
    }
  }
  opts.home ||= path.join(os.homedir(), ".winkit");
  opts.dest ||= path.join(opts.home, "corebackups");
  return opts;
}

function excludedSummary(manifest) {
  return Object.entries(manifest.excludedByRule || {}).map(([rule, list]) => `${rule}=${list.length}`).join(" ");
}

async function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(`error: ${e.message}\n\n${HELP}`);
    return 2;
  }
  if (opts.help) { console.log(HELP); return 0; }
  const out = (obj, lines) => { if (opts.json) console.log(JSON.stringify(obj, null, 2)); else for (const l of lines) console.log(l); };
  try {
    if (opts.command === "backup") {
      const t = Date.now();
      const r = backupCore(opts.home, opts.dest, {});
      const ms = Date.now() - t;
      out(
        { command: "backup", manifestDir: r.manifestDir, takenAt: r.manifest.takenAt, files: r.stats.files, bytes: r.stats.bytes, newBlobs: r.stats.newBlobs, reusedBlobs: r.stats.reusedBlobs, deletedSinceLast: r.stats.deletedSinceLast, credentialBearing: r.manifest.credentialBearing, excludedByRule: Object.fromEntries(Object.entries(r.manifest.excludedByRule).map(([k, v]) => [k, v.length])), workspaceDirSizes: r.manifest.workspaceDirSizes, durationMs: ms },
        [
          `core backup: ${r.stats.files} files, ${r.stats.bytes} bytes in ${ms}ms`,
          `blobs: new=${r.stats.newBlobs} reused=${r.stats.reusedBlobs} deletions-since-last=${r.stats.deletedSinceLast.length}`,
          `manifest: ${r.manifestDir}`,
          `credential-bearing (retention: treat store as secret material): ${r.manifest.credentialBearing.join(", ") || "(none)"}`,
          `excluded: ${excludedSummary(r.manifest)}`,
          `workspace sizes (42's domain, not backed up here): ${JSON.stringify(r.manifest.workspaceDirSizes)}`,
        ],
      );
      return 0;
    }
    if (opts.command === "verify") {
      const v = verifyStore(opts.dest, { manifest: opts.manifest });
      out({ command: "verify", ok: v.ok, checked: v.checked, errors: v.errors, manifestDir: v.manifestDir }, [
        `verify: ${v.ok ? "OK" : "FAIL"} checked=${v.checked} manifest=${v.manifestDir}`,
        ...v.errors.map((e) => `  ${e}`),
      ]);
      return v.ok ? 0 : 1;
    }
    if (opts.command === "restore") {
      if (!opts.to) { console.error("error: restore requires --to <dir>\n\n" + HELP); return 2; }
      const r = restoreCore(opts.dest, opts.to, { manifest: opts.manifest });
      out({ command: "restore", restored: r.restored, bytes: r.bytes, manifestDir: r.manifestDir, to: opts.to }, [
        `restore: ${r.restored} files, ${r.bytes} bytes -> ${opts.to} (verified before + re-hashed after)`,
      ]);
      return 0;
    }
    if (opts.command === "gc") {
      const g = gcStore(opts.dest, { apply: opts.apply });
      out({ command: "gc", apply: opts.apply, orphans: g.orphans, reclaimableBytes: g.reclaimableBytes, deleted: g.deleted, deletedBytes: g.deletedBytes, referencedBlobs: g.referencedBlobs }, [
        `gc ${opts.apply ? "(apply)" : "(dry-run — pass --apply to delete)"}: ${g.orphans.length} orphan blob(s), ${g.reclaimableBytes} reclaimable bytes, ${g.referencedBlobs} referenced kept`,
        ...g.orphans.map((o) => `  orphan ${o.sha256} (${o.bytes} bytes)`),
        ...(opts.apply ? [`deleted ${g.deleted} blob(s), ${g.deletedBytes} bytes`] : []),
      ]);
      return 0;
    }
    if (opts.command === "proof") {
      const report = await runProof({ home: opts.home, port: opts.port, timeout: opts.timeout, tempRoot: opts.tempRoot, keepTemp: opts.keepTemp });
      if (opts.json) console.log(JSON.stringify(report, null, 2));
      else {
        console.log(`CORE COMPOSITION PROOF 46 — ${report.ok ? "PASS" : "FAIL"}`);
        for (const s of report.steps) console.log(`  ${s.id.padEnd(24)} ${s.result.padEnd(4)} ${String(s.ms).padStart(5)}ms  ${s.detail}`);
        if (report.core) console.log(`core: ${report.core.files} files, ${report.core.bytes} bytes, newBlobs=${report.core.newBlobs}`);
        console.log(`total ${report.durationsMs.total}ms; temp removed=${report.cleanup?.removed}`);
      }
      return report.ok ? 0 : 1;
    }
  } catch (e) {
    if (opts.json) console.log(JSON.stringify({ command: opts.command, ok: false, error: sanitize(e.message || String(e)) }, null, 2));
    else console.error(`error: ${sanitize(e.message || String(e))}`);
    return 1;
  }
  return 2;
}

const isMain = (() => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  main().then((code) => { process.exitCode = code; }).catch((e) => { console.error(sanitize(String(e && e.stack ? e.stack : e))); process.exitCode = 1; });
}
