#!/usr/bin/env node
// BUILDER-78 — VM-home (.home) discovery + content-addressed backup/restore/verify.
//
// A workspace VM home is the host dir bind-mounted at /home/winkit inside the
// container (daemon: resolveWorkspace homeDir = <home>/workspaces/<id>.home,
// public/winkit.mjs:469, mount :2622; pool slots: <home>/pool/slot-<n>/home,
// :3103). 42 backs up workspace WORK content and 46 backs up core state, but
// neither owned the .home trees (Chromium profile, .claude transcripts,
// desktop config) — this tool does, with 42's discipline:
//
//   <dest>/_blobs/<sha256>                  content-addressed blob store (shared)
//   <dest>/<key>/manifests/<takenAt>.json   one immutable manifest per run
//   <dest>/<key>/manifest.json              latest-manifest pointer (copy)
//
// Exclusion rules (first match wins; every exclusion is recorded in the
// manifest under excludedByRule with paths + aggregate bytes — never silent):
//   excluded-secret      .env* / *.pem / *.pass / *.key basenames; .gnupg/** (private keys)
//   workspace-overlap    entries that are/point into the sibling work dir (42 owns work
//                        content); recorded in manifest.overlapFindings as well
//   excluded-symlink     symlinks never followed (listed)
//   excluded-nonregular  sockets/fifos/devices (listed)
//   excluded-socket-pid  *.sock, *.pid, Chromium Singleton* / LOCK files
//   excluded-log         *.log
//   excluded-cache       .cache/** at home root (daemon mounts tmpfs there, :2624);
//                        Chromium regenerable downloads (component_crx_cache,
//                        extensions_crx_cache, WasmTtsEngine, CertificateRevocation,
//                        OnDeviceHeadSuggestModel, ActorSafetyLists, hyphen-data,
//                        ZxcvbnData, OptimizationHints, PKIMetadata, Subresource Filter,
//                        Crowd Deny, SafetyTips, OptimizationGuideModelsManifest, ...);
//                        any *cache* path segment inside .config/chromium/
//                        (GPUCache, Dawn*Cache, GPUPersistentCache, Code Cache,
//                        Shared Dictionary/cache, ...); BrowserMetrics*.pma
//   excluded-vcs         .git/, node_modules/, .next/, __pycache__/ trees if found
// Everything else (Chromium Default/ profile minus caches, .claude/** incl.
// projects transcripts + settings.json, .config/xfce4, .local/share, dotfiles
// like .claude.json) is KEPT. Measured on the real home this retains ~7MiB of
// 108.20MiB; the rest is regenerable download/cache (see 78-vmhome.md).
//
// Torn-file strategy (42's): hash source -> copy to temp blob -> re-hash temp.
// Mismatch retries ONCE with a fresh source hash; a second mismatch FAILs that
// file loudly (manifest.failures, exit 1, no blob kept).
// Restore verifies ALL blob hashes before writing anything, refuses unsafe
// rel paths, requires a nonexistent-or-empty target, copies COPYFILE_EXCL,
// and re-hashes every destination file.
//
// Usage:
//   node scripts/vmhome.mjs discover [--home ~/.winkit] [--json]
//   node scripts/vmhome.mjs backup [--home ~/.winkit] --dest <root> [--workspace <key>] [--json]
//   node scripts/vmhome.mjs restore --dest <root> --workspace <key> --to <target> [--at <takenAt>] [--json]
//   node scripts/vmhome.mjs verify --dest <root> [--json]
// Exit codes: 0 ok · 1 failure/refusal/verify-fail · 2 usage.

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const SHA_RE = /^[0-9a-f]{64}$/;

/* ───────────────────── hashing / paths (42 pattern, streaming) ───────────────────── */

async function sha256File(p) {
  const h = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(p)) h.update(chunk);
  return h.digest("hex");
}
function syncHashFile(p) { // small files only (manifest spot checks in verify of tiny trees)
  return crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
}
const within = (base, p) => {
  const a = path.resolve(p), b = path.resolve(base);
  return a === b || a.startsWith(b + path.sep);
};
/** Manifest rel validation (32/42 discipline). Returns null if safe, else reason. */
function unsafeRelReason(rel) {
  if (typeof rel !== "string" || rel.length === 0) return "empty/non-string path";
  if (rel.includes("\0") || rel.includes("\\")) return "NUL/backslash in path";
  if (rel.startsWith("/") || path.posix.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) return "absolute path";
  if (rel.split("/").some((s) => s === "" || s === "." || s === "..")) return "empty/./.. segment";
  return null;
}
function hasSymlinkComponent(baseAbs, rel) {
  let cur = baseAbs;
  for (const seg of rel.split("/")) {
    cur = path.join(cur, seg);
    let st;
    try { st = fs.lstatSync(cur); } catch { return false; }
    if (st.isSymbolicLink()) return true;
  }
  return false;
}
function treeBytes(absDir) {
  let total = 0;
  const stack = [absDir];
  while (stack.length) {
    const cur = stack.pop();
    let st;
    try { st = fs.lstatSync(cur); } catch { continue; }
    if (st.isSymbolicLink()) { total += st.size; continue; }
    if (st.isDirectory()) {
      let names = [];
      try { names = fs.readdirSync(cur); } catch { continue; }
      for (const n of names) stack.push(path.join(cur, n));
      continue;
    }
    if (st.isFile()) { try { total += st.size; } catch {} }
  }
  return total;
}

/* ───────────────────── exclusion policy ───────────────────── */

const SECRET_BASENAME = /^(?:\.env(?:\..*)?|.*\.(?:pem|pass|key))$/i;
// Chromium downloadable component payloads re-fetched on demand (measured
// 2026-12-15 on default.home: component_crx_cache 46.81MiB, WasmTtsEngine
// 23.86MiB, CertificateRevocation 9.20MiB, OnDeviceHeadSuggestModel 7.56MiB...).
const CHROMIUM_REGEN_DIRS = new Set([
  "component_crx_cache", "extensions_crx_cache", "WasmTtsEngine", "CertificateRevocation",
  "OnDeviceHeadSuggestModel", "ActorSafetyLists", "hyphen-data", "ZxcvbnData",
  "OptimizationHints", "OptimizationGuideModelsManifest", "PKIMetadata", "Subresource Filter",
  "Crowd Deny", "SafetyTips", "TrustTokenKeyCommitments", "MEIPreload", "FileTypePolicies",
  "FirstPartySetsPreloaded", "SSLErrorAssistant", "ZxcvbnData",
]);
const VCS_DIR_NAMES = new Set([".git", "node_modules", ".next", "__pycache__"]);
const isChromiumTree = (rel) => rel === ".config/chromium" || rel.startsWith(".config/chromium/");

/**
 * Classify a rel path (dir or file) against exclusion rules.
 * Returns rule name or null (keep). Tree rules (cache/vcs/gnupg) match dirs
 * and prune the whole subtree, recorded once at the tree root.
 * `ctx` = { srcAbs, workAbs } for the overlap guard.
 */
function classifyRel(rel, isDir, ctx) {
  const segs = rel.split("/");
  const base = segs[segs.length - 1];
  if (segs[0] === ".gnupg") return "excluded-secret";
  if (!isDir && SECRET_BASENAME.test(base)) return "excluded-secret";
  if (segs[0] === "workspace") return "workspace-overlap"; // top-level workspace/ inside .home = work-content leak guard
  if (isDir) {
    if (segs[0] === ".cache") return "excluded-cache";
    if (VCS_DIR_NAMES.has(base)) return "excluded-vcs";
    if (isChromiumTree(rel)) {
      const underChromium = segs.slice(2); // .config/chromium/<...>
      if (underChromium.length === 1 && CHROMIUM_REGEN_DIRS.has(underChromium[0])) return "excluded-cache";
      if (underChromium.some((s) => /cache/i.test(s))) return "excluded-cache";
    }
  }
  if (!isDir) {
    if (/\.(?:sock|pid)$/i.test(base) || /^Singleton/i.test(base) || base === "LOCK") return "excluded-socket-pid";
    if (/\.log$/i.test(base)) return "excluded-log";
    if (isChromiumTree(rel) && /^BrowserMetrics.*\.pma$/i.test(base)) return "excluded-cache";
  }
  return null;
}

/* ───────────────────── discovery ───────────────────── */

function depth2Breakdown(absDir) {
  const rows = [];
  let names = [];
  try { names = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { return rows; }
  for (const e of names) {
    const p = path.join(absDir, e.name);
    if (e.isSymbolicLink()) {
      let target = null;
      try { target = fs.lstatSync(p).size; } catch {}
      rows.push({ name: e.name, bytes: target ?? 0, files: 0, symlink: true, children: [] });
      continue;
    }
    if (e.isFile()) {
      let st; try { st = fs.statSync(p); } catch { continue; }
      rows.push({ name: e.name, bytes: st.size, files: 1, children: [] });
      continue;
    }
    if (!e.isDirectory()) continue;
    // bytes/files + immediate children (depth 2)
    let bytes = 0, files = 0;
    const children = [];
    let subs = [];
    try { subs = fs.readdirSync(p, { withFileTypes: true }); } catch { subs = []; }
    for (const s of subs) {
      const sp = path.join(p, s.name);
      if (s.isSymbolicLink()) { let sz = 0; try { sz = fs.lstatSync(sp).size; } catch {} children.push({ name: s.name, bytes: sz, files: 0, symlink: true }); bytes += sz; continue; }
      if (s.isFile()) { let sz = 0; try { sz = fs.statSync(sp).size; } catch {} children.push({ name: s.name, bytes: sz, files: 1 }); bytes += sz; files++; continue; }
      if (s.isDirectory()) { const b = treeBytes(sp); let f = 0; try { f = countFilesShallow(sp); } catch {} children.push({ name: s.name, bytes: b, files: f }); bytes += b; files += f; }
    }
    children.sort((a, b) => b.bytes - a.bytes);
    rows.push({ name: e.name, bytes, files, children: children.slice(0, 5) });
  }
  rows.sort((a, b) => b.bytes - a.bytes);
  return rows;
}
function countFilesShallow(absDir) {
  // Count files under a dir (for depth-2 summaries); lstat walk, bounded by tree size.
  let n = 0;
  const stack = [absDir];
  while (stack.length) {
    const cur = stack.pop();
    let names = [];
    try { names = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of names) {
      const p = path.join(cur, e.name);
      if (e.isDirectory() && !e.isSymbolicLink()) stack.push(p);
      else if (e.isFile()) n++;
    }
  }
  return n;
}
function newestMtime(absDir) {
  let newest = 0;
  const stack = [absDir];
  while (stack.length) {
    const cur = stack.pop();
    let st;
    try { st = fs.lstatSync(cur); } catch { continue; }
    newest = Math.max(newest, st.mtimeMs);
    if (st.isDirectory() && !st.isSymbolicLink()) {
      let names = [];
      try { names = fs.readdirSync(cur); } catch { continue; }
      for (const n of names) stack.push(path.join(cur, n));
    }
  }
  return newest ? new Date(newest).toISOString() : null;
}

/** Enumerate VM-home trees: satellites <home>/workspaces/<id>.home + pool <home>/pool/slot-<n>/home. */
export function discoverHomes(home) {
  const absHome = path.resolve(home);
  const trees = [];
  const wsRoot = path.join(absHome, "workspaces");
  let names = [];
  try { names = fs.readdirSync(wsRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { names = []; }
  for (const e of names) {
    if (!e.isDirectory() || e.isSymbolicLink() || !e.name.endsWith(".home")) continue;
    const key = e.name.slice(0, -".home".length) || e.name;
    const abs = path.join(wsRoot, e.name);
    const workAbs = path.join(wsRoot, key);
    trees.push({ key, kind: "satellite", dir: abs, workDir: workAbs, workExists: fs.existsSync(workAbs) });
  }
  const poolRoot = path.join(absHome, "pool");
  let slots = [];
  try { slots = fs.readdirSync(poolRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { slots = []; }
  for (const e of slots) {
    if (!e.isDirectory() || e.isSymbolicLink() || !/^slot-\d+$/.test(e.name)) continue;
    const abs = path.join(poolRoot, e.name, "home");
    let st = null;
    try { st = fs.statSync(abs); } catch { continue; }
    if (!st.isDirectory()) continue;
    trees.push({ key: e.name, kind: "pool", dir: abs, workDir: path.join(poolRoot, e.name, "work"), workExists: fs.existsSync(path.join(poolRoot, e.name, "work")) });
  }
  return trees.map((t) => {
    const rows = depth2Breakdown(t.dir);
    return {
      ...t,
      totalBytes: rows.reduce((a, r) => a + r.bytes, 0) + topFileBytesOutside(t.dir, rows),
      fileCount: countFilesShallow(t.dir),
      newestMtime: newestMtime(t.dir),
      breakdown: rows,
    };
  });
}
// depth2 rows already sum every top entry's tree bytes; this is 0 by construction
// (kept as an explicit no-op guard against future breakdown changes double-counting).
function topFileBytesOutside() { return 0; }

/* ───────────────────── backup ───────────────────── */

async function doBackupTree({ srcAbs, key, kind, workAbs, destAbs }) {
  const blobsDir = path.join(destAbs, "_blobs");
  await fsp.mkdir(blobsDir, { recursive: true });
  const ctx = { srcAbs, workAbs };
  const files = [];
  const failures = [];
  const excludedByRule = {};
  const excludedBytesByRule = {};
  const overlapFindings = [];
  const exclude = (rule, rel, bytes) => {
    (excludedByRule[rule] ||= []).push(rel);
    excludedBytesByRule[rule] = (excludedBytesByRule[rule] || 0) + (bytes || 0);
    if (rule === "workspace-overlap") overlapFindings.push({ rel, bytes, note: "inside .home tree at top-level workspace/ — belongs to 42 work scope, excluded here" });
  };

  // Iterative walk (sorted for determinism). Dirs classified as tree-excluded are pruned whole.
  const stack = [{ abs: srcAbs, rel: "" }];
  const entries = [];
  while (stack.length) {
    const { abs, rel } = stack.pop();
    let names = [];
    try { names = (await fsp.readdir(abs, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name)); }
    catch (e) { failures.push({ rel: rel || ".", error: `readdir failed: ${e.message}` }); continue; }
    const dirs = [];
    for (const e of names) {
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      const childAbs = path.join(abs, e.name);
      if (e.isSymbolicLink()) {
        // Overlap guard: symlink resolving into the sibling work dir is a finding.
        let resolved = null;
        try { resolved = await fsp.realpath(childAbs); } catch { resolved = null; }
        if (resolved && workAbs && within(path.resolve(workAbs), resolved)) {
          overlapFindings.push({ rel: childRel, bytes: (() => { try { return fs.lstatSync(childAbs).size; } catch { return 0; } })(), note: `symlink resolves into work dir (${resolved}) — not followed` });
          exclude("workspace-overlap", childRel, (() => { try { return fs.lstatSync(childAbs).size; } catch { return 0; } })());
        } else {
          exclude("excluded-symlink", childRel, (() => { try { return fs.lstatSync(childAbs).size; } catch { return 0; } })());
        }
        continue;
      }
      if (e.isDirectory()) {
        const rule = classifyRel(childRel, true, ctx);
        if (rule) { exclude(rule, childRel, treeBytes(childAbs)); continue; }
        dirs.push({ abs: childAbs, rel: childRel });
        continue;
      }
      if (e.isFile()) {
        const rule = classifyRel(childRel, false, ctx);
        if (rule) {
          let sz = 0; try { sz = fs.statSync(childAbs).size; } catch {}
          exclude(rule, childRel, sz);
          continue;
        }
        entries.push({ abs: childAbs, rel: childRel });
        continue;
      }
      exclude("excluded-nonregular", childRel, 0);
    }
    // push dirs reversed so traversal order is deterministic
    for (let i = dirs.length - 1; i >= 0; i--) stack.push(dirs[i]);
  }
  entries.sort((a, b) => a.rel.localeCompare(b.rel));

  const existingBlobs = new Set((await fsp.readdir(blobsDir).catch(() => [])).filter((n) => SHA_RE.test(n)));
  let newBlobs = 0, reusedBlobs = 0;
  for (const ent of entries) {
    let st;
    try { st = await fsp.stat(ent.abs); } catch (e) { failures.push({ rel: ent.rel, error: `stat failed: ${e.message}` }); continue; }
    let sha = null;
    let lastErr = null;
    for (let attempt = 0; attempt < 2 && !sha; attempt++) {
      try {
        const srcHash = await sha256File(ent.abs);
        if (existingBlobs.has(srcHash)) { sha = srcHash; reusedBlobs++; break; }
        const staging = path.join(blobsDir, `.tmp-${process.pid}-${srcHash}`);
        await fsp.copyFile(ent.abs, staging);
        const copyHash = await sha256File(staging);
        if (copyHash !== srcHash) {
          await fsp.rm(staging, { force: true }).catch(() => {});
          lastErr = `hash changed during copy (src ${srcHash.slice(0, 12)}… ≠ copy ${copyHash.slice(0, 12)}…)`;
          continue; // torn-file retry once with a fresh source hash
        }
        await fsp.rename(staging, path.join(blobsDir, srcHash));
        existingBlobs.add(srcHash);
        sha = srcHash; newBlobs++;
      } catch (e) { lastErr = e.message; }
    }
    if (!sha) { failures.push({ rel: ent.rel, error: `torn/unstable file after retry: ${lastErr || "unknown"}` }); continue; }
    files.push({ rel: ent.rel, size: st.size, sha256: sha, mode: st.mode & 0o777 });
  }

  const takenAt = new Date().toISOString();
  const stamp = takenAt.replace(/[-:]/g, ""); // keeps .sssZ millis — same-second runs never collide
  const manifest = {
    version: 1,
    kind: "winkit-vmhome-backup",
    workspaceId: key,
    treeKind: kind,
    src: srcAbs,
    workDir: workAbs || null,
    takenAt,
    files,
    fileCount: files.length,
    totalBytes: files.reduce((a, f) => a + f.size, 0),
    failures,
    excludedByRule, excludedBytesByRule,
    excludedCount: Object.values(excludedByRule).reduce((a, l) => a + l.length, 0),
    excludedBytes: Object.values(excludedBytesByRule).reduce((a, b) => a + b, 0),
    overlapFindings,
    stats: { newBlobs, reusedBlobs },
  };
  const manDir = path.join(destAbs, key, "manifests");
  await fsp.mkdir(manDir, { recursive: true, mode: 0o700 });
  const manPath = path.join(manDir, `${stamp}.json`);
  const payload = JSON.stringify(manifest, null, 2) + "\n";
  await fsp.writeFile(`${manPath}.tmp-${process.pid}`, payload, { mode: 0o600 });
  await fsp.rename(`${manPath}.tmp-${process.pid}`, manPath);
  await fsp.copyFile(manPath, path.join(destAbs, key, "manifest.json"));
  return { manifest, manifestPath: manPath, failures };
}

/* ───────────────────── manifests / restore / verify ───────────────────── */

function loadManifestsFor(destAbs, key) {
  const dir = path.join(destAbs, key, "manifests");
  let names = [];
  try { names = fs.readdirSync(dir).sort(); } catch { return { manifests: [], parseErrors: [`no manifests dir for ${key}: ${dir}`] }; }
  const manifests = [];
  const parseErrors = [];
  for (const n of names) {
    if (!n.endsWith(".json")) continue;
    const p = path.join(dir, n);
    try { manifests.push({ path: p, manifest: JSON.parse(fs.readFileSync(p, "utf8")) }); }
    catch (e) { parseErrors.push(`${p}: ${e.message}`); }
  }
  // Fall back to the legacy single-file pointer layout if manifests/ is empty.
  if (!manifests.length) {
    const single = path.join(destAbs, key, "manifest.json");
    if (fs.existsSync(single)) {
      try { manifests.push({ path: single, manifest: JSON.parse(fs.readFileSync(single, "utf8")) }); }
      catch (e) { parseErrors.push(`${single}: ${e.message}`); }
    }
  }
  return { manifests, parseErrors };
}
function pickManifest(destAbs, key, at) {
  const { manifests, parseErrors } = loadManifestsFor(destAbs, key);
  if (parseErrors.length) throw Object.assign(new Error(`unparseable manifest(s) for ${key}: ${parseErrors.join("; ")}`), { code: 1 });
  if (!manifests.length) throw Object.assign(new Error(`no manifests for workspace "${key}" in ${destAbs}`), { code: 1 });
  if (at) {
    const hit = manifests.find((m) => m.manifest.takenAt === at || path.basename(m.path).replace(/\.json$/, "") === at);
    if (!hit) throw Object.assign(new Error(`--at "${at}" not found; available: ${manifests.map((m) => m.manifest.takenAt).join(", ")}`), { code: 1 });
    return hit;
  }
  return manifests[manifests.length - 1];
}

async function doVerifyDest(destAbs, onlyKey) {
  const blobsDir = path.join(destAbs, "_blobs");
  const keys = [];
  let topNames = [];
  try { topNames = fs.readdirSync(destAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { topNames = []; }
  for (const e of topNames) if (e.isDirectory() && e.name !== "_blobs") keys.push(e.name);
  const useKeys = onlyKey ? keys.filter((k) => k === onlyKey) : keys;
  const referenced = new Set();
  const missing = [];
  const corrupt = [];
  const parseErrors = [];
  let checkedBlobs = 0;
  for (const key of useKeys) {
    const { manifests, parseErrors: pe } = loadManifestsFor(destAbs, key);
    parseErrors.push(...pe);
    for (const { manifest } of manifests) for (const f of manifest.files || []) referenced.add(f.sha256);
  }
  const present = new Set();
  let blobNames = [];
  try { blobNames = fs.readdirSync(blobsDir).sort(); } catch { blobNames = []; }
  const foreign = [];
  for (const n of blobNames) {
    if (!SHA_RE.test(n)) { foreign.push(n); continue; }
    present.add(n);
  }
  for (const sha of referenced) {
    const p = path.join(blobsDir, sha);
    if (!present.has(sha)) { missing.push(sha); continue; }
    checkedBlobs++;
    const actual = await sha256File(p);
    if (actual !== sha) corrupt.push(sha);
  }
  const orphans = [...present].filter((s) => !referenced.has(s)).sort();
  return {
    dest: destAbs,
    workspacesChecked: useKeys,
    referencedBlobs: referenced.size,
    checkedBlobs,
    missing: missing.sort(), corrupt: corrupt.sort(), parseErrors, orphans, foreign: foreign.sort(),
  };
}

async function doRestore({ destAbs, key, to, at }) {
  const blobsDir = path.join(destAbs, "_blobs");
  const { manifest, path: manPath } = pickManifest(destAbs, key, at);
  // Verify ALL blobs before writing anything.
  const failures = [];
  const restored = [];
  for (const f of manifest.files || []) {
    const bad = unsafeRelReason(f.rel);
    if (bad) { failures.push({ rel: f.rel, error: `unsafe path: ${bad}` }); continue; }
    if (hasSymlinkComponent(String(to), f.rel)) { /* target may not exist yet; check below after create */ }
    const blob = path.join(blobsDir, f.sha256);
    if (!SHA_RE.test(f.sha256) || !fs.existsSync(blob)) { failures.push({ rel: f.rel, error: `missing blob ${f.sha256}` }); continue; }
    const actual = await sha256File(blob);
    if (actual !== f.sha256) failures.push({ rel: f.rel, error: `blob hash mismatch (manifest ${String(f.sha256).slice(0, 12)}… ≠ blob ${actual.slice(0, 12)}…)` });
  }
  if (failures.length) {
    return { refused: true, phase: "verify", manifest, manifestPath: manPath, failures, restored, reason: `restore refused: ${failures.length} pre-write verification failure(s); first: ${failures[0].rel} — ${failures[0].error}` };
  }
  const absTo = path.resolve(to);
  if (fs.existsSync(absTo)) {
    const st = fs.statSync(absTo);
    if (!st.isDirectory()) return { refused: true, phase: "target", manifest, manifestPath: manPath, failures: [], restored, reason: `target exists and is not a directory: ${absTo}` };
    const names = fs.readdirSync(absTo);
    if (names.length) return { refused: true, phase: "target", manifest, manifestPath: manPath, failures: [], restored, reason: `target exists and is non-empty (${names.length} entries: ${names.slice(0, 5).join(", ")}) — refusing; empty it yourself or pick a fresh --to path.` };
  } else {
    await fsp.mkdir(absTo, { recursive: true, mode: 0o700 });
  }
  for (const f of manifest.files || []) {
    const dst = path.join(absTo, ...f.rel.split("/"));
    if (!within(absTo, dst)) { failures.push({ rel: f.rel, error: "dest escapes target" }); continue; }
    if (hasSymlinkComponent(absTo, f.rel)) { failures.push({ rel: f.rel, error: "symlink component in target path" }); continue; }
    await fsp.mkdir(path.dirname(dst), { recursive: true, mode: 0o700 });
    await fsp.copyFile(path.join(blobsDir, f.sha256), dst, fs.constants.COPYFILE_EXCL);
    try { await fsp.chmod(dst, f.mode ?? 0o600); } catch (e) { failures.push({ rel: f.rel, error: `chmod failed: ${e.code || e.message}` }); }
    const actual = await sha256File(dst);
    if (actual !== f.sha256) { failures.push({ rel: f.rel, error: "dest re-hash mismatch after copy" }); continue; }
    restored.push(f.rel);
  }
  return { refused: false, phase: failures.length ? "copy" : "done", manifest, manifestPath: manPath, failures, restored, anyMismatch: failures.length > 0 };
}

/* ───────────────────── CLI ───────────────────── */

const USAGE = `Usage:
  node scripts/vmhome.mjs discover [--home ~/.winkit] [--json]
  node scripts/vmhome.mjs backup [--home ~/.winkit] --dest <root> [--workspace <key>] [--json]
  node scripts/vmhome.mjs restore --dest <root> --workspace <key> --to <target> [--at <takenAt>] [--json]
  node scripts/vmhome.mjs verify --dest <root> [--json]
Keys: satellite workspace ids (from <id>.home) or pool-slot-<n>. Secrets (.env*, *.pem, *.pass, *.key, .gnupg/**) are never copied.`;

function expandHome(p) { return p === "~" ? os.homedir() : p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p; }
function parseArgs(argv) {
  const F = { cmd: null, home: path.join(os.homedir(), ".winkit"), dest: null, workspace: null, to: null, at: null, json: false, help: false };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const take = () => { if (i + 1 >= argv.length) throw new Error(`missing value for ${a}`); return argv[++i]; };
    const inline = a.includes("=") ? a.slice(a.indexOf("=") + 1) : undefined;
    const flag = inline !== undefined ? a.slice(0, a.indexOf("=")) : a;
    const val = () => (inline !== undefined ? inline : take());
    switch (flag) {
      case "--json": F.json = true; break;
      case "--help": case "-h": F.help = true; break;
      case "--home": F.home = expandHome(String(val())); break;
      case "--dest": F.dest = expandHome(String(val())); break;
      case "--workspace": F.workspace = String(val()); break;
      case "--to": F.to = expandHome(String(val())); break;
      case "--at": F.at = String(val()); break;
      default:
        if (!F.cmd && ["discover", "backup", "restore", "verify"].includes(a)) F.cmd = a;
        else rest.push(a);
    }
  }
  if (rest.length) throw new Error(`unknown arguments: ${rest.join(" ")}`);
  if (!F.cmd) F.cmd = "discover";
  if (!["discover", "backup", "restore", "verify"].includes(F.cmd)) throw new Error(`unknown command: ${F.cmd}`);
  if (F.cmd === "backup" && !F.dest) throw new Error("backup requires --dest <root>");
  if (F.cmd === "restore" && !F.dest) throw new Error("restore requires --dest <root>");
  if (F.cmd === "restore" && !F.workspace) throw new Error("restore requires --workspace <key>");
  if (F.cmd === "restore" && !F.to) throw new Error("restore requires --to <target>");
  if (F.cmd === "verify" && !F.dest) throw new Error("verify requires --dest <root>");
  if (F.workspace && (F.workspace.includes("/") || F.workspace.includes("\\") || F.workspace === "." || F.workspace === ".." || F.workspace.includes("\0"))) {
    throw new Error(`invalid --workspace "${F.workspace}" (no separators, not . or ..)`);
  }
  F.homeAbs = path.resolve(F.home);
  F.destAbs = F.dest ? path.resolve(F.dest) : null;
  if (F.cmd === "discover" && !fs.existsSync(F.homeAbs)) throw Object.assign(new Error(`home does not exist: ${F.homeAbs}`), { code: 1 });
  return F;
}

const fmtBytes = (n) => {
  if (n < 1024) return `${n}B`;
  const u = ["KiB", "MiB", "GiB"]; let v = n / 1024, i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(2)}${u[i]}`;
};

async function main(argv) {
  let F;
  try { F = parseArgs(argv); } catch (e) { console.error(`${e.message}\n\n${USAGE}`); return 2; }
  if (F.help) { console.log(USAGE); return 0; }
  try {
    if (F.cmd === "discover") {
      const trees = discoverHomes(F.homeAbs);
      const legacyWork = path.join(F.homeAbs, "workspace");
      const out = { home: F.homeAbs, trees, legacyWorkAsWorkDir: fs.existsSync(legacyWork) ? { present: true, note: "<home>/workspace is the legacy default WORK dir (daemon :461-462), not a VM home" } : { present: false } };
      if (F.json) console.log(JSON.stringify(out, null, 2));
      else {
        console.log(`vm-home discover — ${F.homeAbs}: ${trees.length} tree(s)`);
        for (const t of trees) {
          console.log(`\n${t.key} (${t.kind}) ${t.dir} — ${fmtBytes(t.totalBytes)} (${t.fileCount} files, newest ${t.newestMtime || "?"}, workDir ${t.workDir} exists=${t.workExists})`);
          for (const r of t.breakdown) {
            const kids = (r.children || []).slice(0, 3).map((c) => `${c.name}=${fmtBytes(c.bytes)}`).join(", ");
            console.log(`  ${r.name}: ${fmtBytes(r.bytes)}${r.symlink ? " (symlink)" : ""}${kids ? `  [${kids}]` : ""}`);
          }
        }
        if (out.legacyWorkAsWorkDir.present) console.log(`\nnote: ${out.legacyWorkAsWorkDir.note}`);
      }
      return 0;
    }
    if (F.cmd === "backup") {
      const trees = discoverHomes(F.homeAbs);
      const selected = F.workspace ? trees.filter((t) => t.key === F.workspace) : trees;
      if (F.workspace && !selected.length) throw Object.assign(new Error(`workspace "${F.workspace}" not discovered under ${F.homeAbs} (run discover)`), { code: 1 });
      if (!selected.length) throw Object.assign(new Error(`no VM-home trees discovered under ${F.homeAbs}`), { code: 1 });
      const results = [];
      let anyFail = false;
      for (const t of selected) {
        const r = await doBackupTree({ srcAbs: t.dir, key: t.key, kind: t.kind, workAbs: t.workDir, destAbs: F.destAbs });
        if (r.failures.length) anyFail = true;
        results.push({ key: t.key, kind: t.kind, manifestPath: r.manifestPath, files: r.manifest.fileCount, retainedBytes: r.manifest.totalBytes, excludedBytes: r.manifest.excludedBytes, excludedByRuleBytes: r.manifest.excludedBytesByRule, failures: r.failures, overlapFindings: r.manifest.overlapFindings });
        if (!F.json) {
          console.log(`backup ${t.key} (${t.kind}): retained ${r.manifest.fileCount} files / ${fmtBytes(r.manifest.totalBytes)}; excluded ${r.manifest.excludedCount} paths / ${fmtBytes(r.manifest.excludedBytes)} by rule ${JSON.stringify(r.manifest.excludedBytesByRule)}; failures=${r.failures.length}`);
          for (const f of r.failures) console.log(`  FAIL ${f.rel}: ${f.error}`);
          if (r.manifest.overlapFindings.length) console.log(`  overlap findings: ${JSON.stringify(r.manifest.overlapFindings)}`);
        }
      }
      if (F.json) console.log(JSON.stringify({ command: "backup", dest: F.destAbs, results }, null, 2));
      return anyFail ? 1 : 0;
    }
    if (F.cmd === "restore") {
      const r = await doRestore({ destAbs: F.destAbs, key: F.workspace, to: F.to, at: F.at });
      if (F.json) console.log(JSON.stringify({ command: "restore", workspace: F.workspace, takenAt: r.manifest?.takenAt ?? null, refused: r.refused, phase: r.phase, reason: r.reason || null, failures: r.failures, restored: r.restored, verdict: r.refused ? "REFUSED" : r.anyMismatch ? "FAIL" : "PASS" }, null, 2));
      else if (r.refused) console.log(`restore REFUSED (${r.phase}) — ${r.reason}`);
      else {
        console.log(`restore ${F.workspace}: ${r.restored.length} files -> ${path.resolve(F.to)} (pre-verified + re-hashed)`);
        for (const f of r.failures) console.log(`  FAIL ${f.rel}: ${f.error}`);
      }
      return r.refused || r.anyMismatch ? 1 : 0;
    }
    // verify
    const v = await doVerifyDest(F.destAbs, null);
    const bad = v.missing.length || v.corrupt.length || v.parseErrors.length;
    if (F.json) console.log(JSON.stringify({ command: "verify", ...v, verdict: bad ? "FAIL" : "PASS" }, null, 2));
    else {
      console.log(`verify ${v.dest} — workspaces checked: ${v.workspacesChecked.join(", ") || "(none)"}, referenced blobs: ${v.referencedBlobs}, checked: ${v.checkedBlobs}, missing: ${v.missing.length}, corrupt: ${v.corrupt.length}, orphans: ${v.orphans.length}, foreign: ${v.foreign.length}`);
      for (const m of v.missing) console.log(`  MISSING ${m}`);
      for (const c of v.corrupt) console.log(`  CORRUPT ${c}`);
      for (const p of v.parseErrors) console.log(`  PARSE-ERROR ${p}`);
      console.log(bad ? "verify FAIL" : "verify PASS (orphans are unreferenced blobs, reported not fatal)");
    }
    return bad ? 1 : 0;
  } catch (e) {
    if (e.code === 1 || /refusing|not found|no manifests|unparseable|--at|does not exist/.test(String(e.message || ""))) {
      console.error(`${F.cmd} REFUSED — ${e.message}`);
      return 1;
    }
    console.error("vmhome error:", e && e.message ? e.message : e);
    return 1;
  }
}

const isMain = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) main(process.argv.slice(2)).then((c) => process.exit(c ?? 0), (e) => { console.error(e); process.exit(1); });

export { parseArgs, classifyRel, CHROMIUM_REGEN_DIRS };
