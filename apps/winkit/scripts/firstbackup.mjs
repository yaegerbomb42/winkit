#!/usr/bin/env node
// BUILDER-64 — FIRST BACKUP ceremony orchestrator for ~/.winkit.
//
// Composes the sibling backup tools into one deliberate first-backup ceremony,
// in order, halting loudly at the first failure (never silently continuing):
//   1. state snapshot (16-update createSnapshot, imported)     -> <dest>/state-snapshots/
//   2. core backup    (46-corebackup backup, subprocess)       -> <dest>/core/
//   3. workspace(s)   (42-wsbackup backup per workspace)       -> <dest>/ws/
//   4. encrypted bundle (58-encbundle export of the CORE dest) -> <dest>/bundle-<ts>.wkenc
//   5. verify pass    (46 verify + 42 verify + snapshot check + 58 verify
//                      + spot blob hashes + per-store inventory)
//
// Why step 4 bundles the core dest and not the whole backups/ tree: the
// .wkenc format enumerates ONE store dest (_blobs/* + <snap>/manifest.json,
// scripts/encbundle.mjs enumerateDest). <dest>/core is that store, and it
// is the credential-bearing, state-critical one. Workspace stores stay as
// plaintext content-addressed stores under <dest>/ws/ (local disk); export
// either of them off-box the same way:
//   node scripts/encbundle.mjs export --dest <dest>/ws --out <file.wkenc>
//
// Safety contract:
//   * `plan` (default) is READ-ONLY: it hashes via 16/46 manifest builders and
//     measures sizes, but writes nothing (dest is not even created).
//   * `apply` writes ONLY under <dest> (default <home>/backups). The one
//     exception is --in-place, which sends step 1 to <home>/snapshots (the
//     update train's own dir). Source home files are read-only throughout.
//   * The passphrase is read ONLY from env WINKIT_BACKUP_PASSPHRASE (inherited
//     by the 58 subprocess). It is never printed, never stored, never accepted
//     on argv (a --passphrase* flag is refused). Unset => step 4 BLOCKED.
//   * Any step failure halts the ceremony: completed steps are listed, the
//     failed/blocked step is named, remaining steps are marked not-run, exit 1.
//     The bundle is written by 58 atomically (staging+rename), and this tool
//     pre-checks the bundle path does not exist, so a halted ceremony never
//     leaves a partial .wkenc behind.
//   * scripts/stores.mjs exists but is deliberately NOT depended on: the
//     ceremony's formats are exactly 16/42/46/58 as documented above.
//
// Usage:
//   node scripts/firstbackup.mjs [plan] [--home H] [--dest D] [--json]
//   node scripts/firstbackup.mjs apply [--home H] [--dest D] [--in-place] [--json]
//   node scripts/firstbackup.mjs verify [--home H] [--dest D] [--in-place] [--json]
// Exit: 0 ok · 1 step failure / blocked / verification failure · 2 usage.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildManifest, createSnapshot, verifyManifest, hashFile } from "./update.mjs";
import { buildCoreManifest, listManifests } from "./corebackup.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SIBLINGS = {
  update16: path.join(HERE, "update.mjs"),
  ws42: path.join(HERE, "wsbackup.mjs"),
  core46: path.join(HERE, "corebackup.mjs"),
  enc58: path.join(HERE, "encbundle.mjs"),
};
export const PASS_ENV = "WINKIT_BACKUP_PASSPHRASE";

/* ---------------- small helpers ---------------- */

const expand = (p) => (p === "~" ? os.homedir() : p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p);
const stampNow = (d = new Date()) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
export const fmtBytes = (n) => {
  if (!Number.isFinite(n)) return "?B";
  if (n < 1024) return `${n}B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let v = n / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(2)}${units[i]}`;
};
const isInside = (parent, child) => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (!rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel));
};
const tail = (s, n = 600) => (s && s.length > n ? "…" + s.slice(-n) : s || "");

/** Symlink-safe recursive size (lstat; symlinks contribute their own size, never followed). */
export function measureTree(absDir) {
  let bytes = 0, files = 0, symlinks = 0, errors = 0;
  const stack = [absDir];
  while (stack.length) {
    const cur = stack.pop();
    let st;
    try { st = fs.lstatSync(cur); } catch { errors++; continue; }
    if (st.isSymbolicLink()) { symlinks++; bytes += st.size; continue; }
    if (st.isDirectory()) {
      let names = [];
      try { names = fs.readdirSync(cur); } catch { errors++; continue; }
      for (const n of names) stack.push(path.join(cur, n));
      continue;
    }
    if (st.isFile()) { files++; bytes += st.size; }
  }
  return { bytes, files, symlinks, errors };
}

export function discoverWorkspaces(home) {
  const root = path.join(path.resolve(home), "workspaces");
  const workspaces = [];
  const vmHomes = [];
  let names = [];
  try { names = fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { names = []; }
  for (const e of names) {
    if (!e.isDirectory() || e.isSymbolicLink()) continue;
    const abs = path.join(root, e.name);
    const m = measureTree(abs);
    if (e.name.endsWith(".home")) vmHomes.push({ id: e.name, bytes: m.bytes, files: m.files });
    else workspaces.push({ id: e.name, bytes: m.bytes, files: m.files });
  }
  const legacyAbs = path.join(path.resolve(home), "workspace");
  let legacy = null;
  try {
    if (fs.statSync(legacyAbs).isDirectory() && !fs.lstatSync(legacyAbs).isSymbolicLink()) {
      const m = measureTree(legacyAbs);
      legacy = { bytes: m.bytes, files: m.files };
    }
  } catch { legacy = null; }
  return { workspaces, vmHomes, legacy };
}

export function measureHome(home) {
  const absHome = path.resolve(home);
  const topFiles = [];
  const dirs = {};
  let names = [];
  try { names = fs.readdirSync(absHome, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { names = []; }
  for (const e of names) {
    const abs = path.join(absHome, e.name);
    if (e.isFile()) { try { topFiles.push({ name: e.name, bytes: fs.statSync(abs).size }); } catch {} }
    else if (e.isDirectory() && !e.isSymbolicLink()) dirs[e.name] = measureTree(abs);
    else if (e.isSymbolicLink()) { try { topFiles.push({ name: e.name, bytes: fs.lstatSync(abs).size, symlink: true }); } catch {} }
  }
  const totalBytes = topFiles.reduce((a, f) => a + f.bytes, 0) + Object.values(dirs).reduce((a, d) => a + d.bytes, 0);
  return { totalBytes, topFiles, dirs };
}

/* ---------------- plan ---------------- */

export function buildPlan({ home, dest, inPlace = false, env = process.env } = {}) {
  const absHome = path.resolve(expand(home || env.WINKIT_HOME || path.join(os.homedir(), ".winkit")));
  const absDest = dest ? path.resolve(expand(dest)) : path.join(absHome, "backups");
  const passSet = typeof env[PASS_ENV] === "string" && env[PASS_ENV].length > 0;
  const t0 = Date.now();
  let core = null, coreError = null, snapshot = null, snapError = null;
  try {
    const m = buildCoreManifest(absHome);
    core = { files: m.fileCount, bytes: m.totalBytes, credentialBearing: m.credentialBearing.length, excludedCount: m.excludedCount, excludedBytes: Object.values(m.excludedBytesByRule || {}).reduce((a, b) => a + b, 0), workspaceDirSizes: m.workspaceDirSizes };
  } catch (e) { coreError = String(e.message || e); }
  try {
    const m = buildManifest(absHome);
    snapshot = { files: m.fileCount, bytes: m.totalBytes, skipped: (m.skipped || []).length };
  } catch (e) { snapError = String(e.message || e); }
  const manifestMs = Date.now() - t0;
  const hue = measureHome(absHome);
  const ws = discoverWorkspaces(absHome);
  const wsBytesUpper = ws.workspaces.reduce((a, w) => a + w.bytes, 0);
  const coreBytes = core?.bytes || 0;
  const bundleEstBytes = coreBytes + Math.max(1, core?.files || 0) * 220;
  const totalEstBytes = coreBytes + (snapshot?.bytes || 0) + wsBytesUpper + bundleEstBytes;
  const hashedBytes = coreBytes + (snapshot?.bytes || 0);
  const estSeconds = hashedBytes > 0 && manifestMs > 0 ? Math.round((manifestMs / hashedBytes) * hashedBytes * 2 / 100) / 10 : null;
  const q = (p) => `"${p}"`;
  const steps = [
    { n: 1, id: "state-snapshot", title: "16-style state snapshot (createSnapshot import)", status: snapshot ? "READY" : "BLOCKED", estBytes: snapshot?.bytes || 0, cmd: `import createSnapshot(home, ${inPlace ? q(path.join(absHome, "snapshots")) : q(path.join(absDest, "state-snapshots"))})`, note: inPlace ? "in-place: writes into the update train's <home>/snapshots" : "dest under backups/ — update train dirs untouched" },
    { n: 2, id: "core-backup", title: "46 core backup", status: core ? "READY" : "BLOCKED", estBytes: coreBytes, cmd: `node ${q(SIBLINGS.core46)} backup --home ${q(absHome)} --dest ${q(path.join(absDest, "core"))} --json`, note: core ? `${core.files} files; ${core.credentialBearing} credential-bearing (store is secret material)` : coreError },
    ...ws.workspaces.map((w, i) => ({ n: 3 + i, id: `ws:${w.id}`, title: `42 workspace backup (${w.id})`, status: "READY", estBytes: w.bytes, cmd: `node ${q(SIBLINGS.ws42)} backup --workspace ${w.id} --home ${q(absHome)} --dest ${q(path.join(absDest, "ws"))} --json`, note: "upper bound — 42 excludes node_modules/.git/secrets at run time" })),
    ...(ws.workspaces.length ? [] : [{ n: 3, id: "ws:none", title: "42 workspace backups", status: "SKIP", estBytes: 0, cmd: null, note: "no workspace dirs under <home>/workspaces" }]),
    { n: 4, id: "encrypted-bundle", title: "58 encrypted export of the CORE dest", status: passSet ? "READY" : "BLOCKED", estBytes: bundleEstBytes, cmd: `node ${q(SIBLINGS.enc58)} export --dest ${q(path.join(absDest, "core"))} --out ${q(path.join(absDest, `bundle-<ts>.wkenc`))}  (passphrase via env ${PASS_ENV})`, note: passSet ? `env ${PASS_ENV} is set (value never shown)` : `BLOCKED: env ${PASS_ENV} is unset — export it in your shell first (e.g. export ${PASS_ENV}=…); this tool never invents or stores a passphrase` },
    { n: 5, id: "verify", title: "verify pass (46 verify + 42 verify + snapshot + 58 verify + spot hashes + inventory)", status: "READY", estBytes: 0, cmd: `node ${q(fileURLToPath(import.meta.url))} verify --home ${q(absHome)} --dest ${q(absDest)}`, note: "re-reads and re-hashes stores; creates nothing" },
  ];
  steps.forEach((s, i) => { s.n = i + 1; });
  return {
    home: absHome, dest: absDest, inPlace: !!inPlace,
    passphrase: { env: PASS_ENV, set: passSet },
    sizes: { homeTotalBytes: hue.totalBytes, topLevelFiles: hue.topFiles, dirs: Object.fromEntries(Object.entries(hue.dirs).map(([k, v]) => [k, { bytes: v.bytes, files: v.files }])) },
    core, coreError, snapshot, snapError,
    workspaces: ws.workspaces, vmHomesSkipped: ws.vmHomes,
    legacyWorkspace: ws.legacy ? { ...ws.legacy, note: "legacy <home>/workspace is NOT addressed by 42 (it backs up <home>/workspaces/<id>); back up manually or migrate" } : null,
    steps, totalEstBytes, bundleEstBytes,
    timing: { manifestHashMs: manifestMs, hashedBytes, estCopySecondsApprox: estSeconds, note: "manifest builders hash every included file (read-only); copy passes are the same order" },
  };
}

export function printPlan(plan) {
  const L = [];
  L.push(`FIRST BACKUP PLAN (dry-run — nothing written)`);
  L.push(`  home: ${plan.home}  (${fmtBytes(plan.sizes.homeTotalBytes)} total)`);
  L.push(`  dest: ${plan.dest}${plan.inPlace ? "  [--in-place snapshots]" : ""}`);
  L.push(`  passphrase env ${PASS_ENV}: ${plan.passphrase.set ? "SET (value hidden)" : "UNSET"}`);
  L.push(`  top-level state files: ${plan.sizes.topLevelFiles.map((f) => `${f.name} ${fmtBytes(f.bytes)}`).join(", ") || "(none)"}`);
  for (const [name, d] of Object.entries(plan.sizes.dirs)) L.push(`  dir ${name}/: ${fmtBytes(d.bytes)} (${d.files} files)`);
  if (plan.core) L.push(`  core scope (46 rules): ${plan.core.files} files, ${fmtBytes(plan.core.bytes)}, ${plan.core.credentialBearing} credential-bearing, excluded ${plan.core.excludedCount} paths / ${fmtBytes(plan.core.excludedBytes)}`);
  else L.push(`  core scope: ERROR ${plan.coreError}`);
  if (plan.snapshot) L.push(`  snapshot scope (16 rules): ${plan.snapshot.files} files, ${fmtBytes(plan.snapshot.bytes)}, skipped ${plan.snapshot.skipped}`);
  else L.push(`  snapshot scope: ERROR ${plan.snapError}`);
  for (const w of plan.workspaces) L.push(`  workspace ${w.id}: ${fmtBytes(w.bytes)} (${w.files} files, upper bound for step 3)`);
  for (const v of plan.vmHomesSkipped) L.push(`  vm-home ${v.id}: ${fmtBytes(v.bytes)} — NOT a 42 workspace (transcripts ride in 16/46 scope)`);
  if (plan.legacyWorkspace) L.push(`  legacy <home>/workspace: ${fmtBytes(plan.legacyWorkspace.bytes)} — ${plan.legacyWorkspace.note}`);
  L.push(`  estimated new bytes: ${fmtBytes(plan.totalEstBytes)} (core + snapshot + workspaces-upper + bundle est ${fmtBytes(plan.bundleEstBytes)}; snapshot/core overlap included — see md)`);
  L.push(`  measured manifest hash pass: ${plan.timing.manifestHashMs}ms for ${fmtBytes(plan.timing.hashedBytes)} → est. copy time ~${plan.timing.estCopySecondsApprox ?? "?"}s`);
  L.push(`  steps:`);
  for (const s of plan.steps) {
    L.push(`    ${s.n}. [${s.status}] ${s.title} est ${fmtBytes(s.estBytes)}`);
    if (s.cmd) L.push(`       ${s.cmd}`);
    if (s.note) L.push(`       note: ${s.note}`);
  }
  const blocked = plan.steps.filter((s) => s.status === "BLOCKED");
  L.push(blocked.length ? `  BLOCKED: ${blocked.map((s) => s.id).join(", ")} — resolve above, then: node scripts/firstbackup.mjs apply --home "${plan.home}" --dest "${plan.dest}"` : `  all READY — apply with: node scripts/firstbackup.mjs apply --home "${plan.home}" --dest "${plan.dest}"`);
  return L.join("\n");
}

/* ---------------- subprocess + ceremony ---------------- */

function runSibling(script, args, env) {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env, maxBuffer: 64 * 1024 * 1024 });
  let json = null;
  const txt = r.stdout || "";
  try { json = JSON.parse(txt); } catch {
    const a = txt.indexOf("{"), b = txt.lastIndexOf("}");
    if (a >= 0 && b > a) { try { json = JSON.parse(txt.slice(a, b + 1)); } catch { json = null; } }
  }
  return { status: r.status ?? 1, stdout: txt, stderr: String(r.stderr || ""), json };
}

function destGuard(home, dest) {
  const absHome = path.resolve(home), absDest = path.resolve(dest);
  if (absDest === absHome) return `refusing --dest equal to --home (${absDest})`;
  if (isInside(absHome, absDest) && isInside(path.join(absHome, "workspaces"), absDest)) return `refusing --dest inside a workspace source tree (${absDest})`;
  if (isInside(absDest, absHome)) return `refusing --dest that contains the home (${absDest})`;
  return null;
}

function latestBundle(dest) {
  let names = [];
  try { names = fs.readdirSync(dest).filter((n) => /^bundle-.*\.wkenc$/.test(n)).sort(); } catch { return null; }
  if (!names.length) return null;
  const withM = names.map((n) => { const p = path.join(dest, n); let m = 0; try { m = fs.statSync(p).mtimeMs; } catch {} return { p, m }; }).sort((a, b) => a.m - b.m);
  return withM[withM.length - 1].p;
}

function latestSnapshotDir(parent) {
  let names = [];
  try { names = fs.readdirSync(parent).sort(); } catch { return null; }
  const dirs = names.map((n) => path.join(parent, n)).filter((p) => { try { return fs.statSync(p).isDirectory() && fs.existsSync(path.join(p, "manifest.json")); } catch { return false; } });
  return dirs.length ? dirs[dirs.length - 1] : null;
}

function spotHashes(coreDest, count = 5) {
  const mans = listManifests(coreDest).filter((m) => m.manifest);
  if (!mans.length) return { checked: 0, errors: ["no complete core manifest"] };
  const man = mans[mans.length - 1].manifest;
  const files = (man.files || []).filter((f) => f.sha256);
  if (!files.length) return { checked: 0, errors: [], manifestDir: mans[mans.length - 1].dir };
  const picks = new Set([0, files.length - 1, Math.floor(files.length / 2), Math.floor(files.length / 4), Math.max(0, files.length - 2)]);
  const errors = [];
  let checked = 0;
  for (const i of [...picks].slice(0, count)) {
    const f = files[i];
    const blob = path.join(coreDest, "_blobs", f.sha256);
    if (!fs.existsSync(blob)) { errors.push(`missing blob ${f.rel}`); continue; }
    checked++;
    if (hashFile(blob) !== f.sha256) errors.push(`hash mismatch ${f.rel}`);
  }
  return { checked, errors, manifestDir: mans[mans.length - 1].dir };
}

function inventory(dest) {
  const m = measureHome(dest);
  return {
    destBytes: m.totalBytes,
    stores: Object.fromEntries(Object.entries(m.dirs).map(([k, v]) => [k, { bytes: v.bytes, files: v.files }])),
    topFiles: m.topFiles,
  };
}

export async function applyCeremony({ home, dest, inPlace = false, env = process.env, now = new Date() } = {}) {
  const absHome = path.resolve(expand(home));
  const absDest = dest ? path.resolve(expand(dest)) : path.join(absHome, "backups");
  const guard = destGuard(absHome, absDest);
  const steps = [];
  const rec = (id, status, detail, extra = {}) => { const r = { id, status, detail, ...extra }; steps.push(r); return r; };
  const halt = (failedId) => {
    for (const id of ["state-snapshot", "core-backup", "ws-backups", "encrypted-bundle", "verify"]) {
      if (!steps.some((s) => s.id === id)) rec(id, "not-run", `halted at ${failedId}`);
    }
    return { ok: false, steps, haltedAt: failedId, home: absHome, dest: absDest };
  };
  if (guard) { rec("preflight", "fail", guard); return { ok: false, steps, haltedAt: "preflight", home: absHome, dest: absDest }; }
  if (!fs.existsSync(absHome) || !fs.statSync(absHome).isDirectory()) { rec("preflight", "fail", `home does not exist: ${absHome}`); return { ok: false, steps, haltedAt: "preflight", home: absHome, dest: absDest }; }
  rec("preflight", "ok", `home ${absHome}; writes only under ${absDest}${inPlace ? " + <home>/snapshots (step 1, --in-place)" : ""}`);
  fs.mkdirSync(absDest, { recursive: true, mode: 0o700 });

  // 1 — state snapshot via imported createSnapshot (dest under backups unless --in-place)
  const snapshotParent = inPlace ? path.join(absHome, "snapshots") : path.join(absDest, "state-snapshots");
  let snapshotDir = null;
  try {
    const t = Date.now();
    const r = createSnapshot(absHome, snapshotParent, {});
    snapshotDir = r.snapshotDir;
    const v = verifyManifest(snapshotDir);
    if (!v.ok) { rec("state-snapshot", "fail", `verify failed: ${v.errors[0] || "?"}`, { snapshotDir }); return { ...halt("state-snapshot"), snapshotDir }; }
    rec("state-snapshot", "ok", `${r.manifest.fileCount} files, ${r.manifest.totalBytes} bytes -> ${snapshotDir} (verified ${v.checked})`, { snapshotDir, ms: Date.now() - t });
  } catch (e) { rec("state-snapshot", "fail", String(e.message || e)); return halt("state-snapshot"); }

  // 2 — core backup via 46 subprocess
  const coreDest = path.join(absDest, "core");
  {
    const t = Date.now();
    const r = runSibling(SIBLINGS.core46, ["backup", "--home", absHome, "--dest", coreDest, "--json"], env);
    if (r.status !== 0 || !r.json || r.json.command === undefined) { rec("core-backup", "fail", `exit ${r.status}: ${tail(r.stderr || r.stdout)}`); return { ...halt("core-backup"), snapshotDir }; }
    rec("core-backup", "ok", `${r.json.files} files, ${r.json.bytes} bytes (newBlobs=${r.json.newBlobs}) -> ${coreDest}`, { ms: Date.now() - t, manifestDir: r.json.manifestDir });
  }

  // 3 — workspace backups via 42 subprocess per workspace
  const wsRoot = path.join(absDest, "ws");
  const disc = discoverWorkspaces(absHome);
  if (!disc.workspaces.length) {
    rec("ws-backups", "skipped", "no workspace dirs under <home>/workspaces");
  } else {
    const done = [];
    for (const w of disc.workspaces) {
      const t = Date.now();
      const r = runSibling(SIBLINGS.ws42, ["backup", "--workspace", w.id, "--home", absHome, "--dest", wsRoot, "--json"], env);
      if (r.status !== 0) { rec("ws-backups", "fail", `workspace ${w.id}: exit ${r.status}: ${tail(r.stderr || r.stdout, 800)}`, { completedWorkspaces: done }); return { ...halt("ws-backups"), snapshotDir }; }
      done.push(w.id);
      rec(`ws:${w.id}`, "ok", `manifest ${r.json?.manifestPath || "(see ws store)"}`, { ms: Date.now() - t });
    }
    rec("ws-backups", "ok", `backed up: ${done.join(", ")} -> ${wsRoot}`, { completedWorkspaces: done });
  }

  // 4 — encrypted bundle of the CORE dest via 58 subprocess (env passphrase only)
  const bundlePath = path.join(absDest, `bundle-${stampNow(now)}.wkenc`);
  if (!(typeof env[PASS_ENV] === "string" && env[PASS_ENV].length > 0)) {
    rec("encrypted-bundle", "blocked", `env ${PASS_ENV} is unset — export it in your shell, then re-run apply (steps 1-3 outputs above are kept; no bundle was started, none is partial)`);
    fs.mkdirSync(absDest, { recursive: true }); // dest already exists; explicit no-bundle guarantee below
    return { ...halt("encrypted-bundle"), snapshotDir, bundlePath, bundleCreated: false };
  }
  if (fs.existsSync(bundlePath)) { rec("encrypted-bundle", "fail", `bundle path already exists, refusing to overwrite: ${bundlePath}`); return { ...halt("encrypted-bundle"), snapshotDir, bundlePath, bundleCreated: false }; }
  {
    const t = Date.now();
    const r = runSibling(SIBLINGS.enc58, ["export", "--dest", coreDest, "--out", bundlePath], env);
    if (r.status !== 0 || !fs.existsSync(bundlePath)) { rec("encrypted-bundle", "fail", `exit ${r.status}: ${tail(r.stderr || r.stdout, 800)}`); return { ...halt("encrypted-bundle"), snapshotDir, bundlePath, bundleCreated: false }; }
    const st = fs.statSync(bundlePath);
    rec("encrypted-bundle", "ok", `${bundlePath} (${st.size} bytes, core dest encrypted)`, { ms: Date.now() - t, bundlePath });
  }

  // 5 — verify pass
  const vdetail = [];
  let verifyOk = true;
  const v46 = runSibling(SIBLINGS.core46, ["verify", "--dest", coreDest, "--json"], env);
  vdetail.push(`46 verify: ${v46.json?.ok ? `OK checked=${v46.json.checked}` : `FAIL exit=${v46.status} ${tail(v46.stderr || v46.stdout, 300)}`}`);
  if (!(v46.status === 0 && v46.json?.ok)) verifyOk = false;
  if (disc.workspaces.length) {
    const v42 = runSibling(SIBLINGS.ws42, ["verify", "--dest", wsRoot, "--json"], env);
    vdetail.push(`42 verify: ${v42.json?.verdict || `exit=${v42.status}`}`);
    if (!(v42.status === 0 && v42.json?.verdict === "PASS")) verifyOk = false;
  } else vdetail.push("42 verify: skipped (no workspaces)");
  const sv = verifyManifest(snapshotDir);
  vdetail.push(`snapshot verify: ${sv.ok ? `OK checked=${sv.checked}` : `FAIL ${sv.errors[0] || "?"}`}`);
  if (!sv.ok) verifyOk = false;
  const v58 = runSibling(SIBLINGS.enc58, ["verify", "--bundle", bundlePath], env);
  vdetail.push(`58 verify: ${v58.status === 0 ? "OK" : `FAIL exit=${v58.status} ${tail(v58.stderr || v58.stdout, 300)}`}`);
  if (v58.status !== 0) verifyOk = false;
  const spot = spotHashes(coreDest);
  vdetail.push(`spot hashes: checked=${spot.checked} errors=${spot.errors.length}`);
  if (spot.errors.length) verifyOk = false;
  const inv = inventory(absDest);
  vdetail.push(`inventory: dest ${fmtBytes(inv.destBytes)}; stores ${Object.entries(inv.stores).map(([k, v]) => `${k}=${fmtBytes(v.bytes)}/${v.files}f`).join(", ") || "(none)"}; top files ${inv.topFiles.map((f) => f.name).join(", ") || "(none)"}`);
  rec("verify", verifyOk ? "ok" : "fail", vdetail.join(" | "), { inventory: inv });
  if (!verifyOk) return { ...halt("verify"), snapshotDir, bundlePath, bundleCreated: true };
  return { ok: true, steps, home: absHome, dest: absDest, snapshotDir, bundlePath, bundleCreated: true, inventory: inv };
}

export async function verifyCeremony({ home, dest, inPlace = false, env = process.env } = {}) {
  const absHome = path.resolve(expand(home));
  const absDest = dest ? path.resolve(expand(dest)) : path.join(absHome, "backups");
  const checks = [];
  const add = (id, ok, detail) => checks.push({ id, ok, detail });
  const coreDest = path.join(absDest, "core");
  if (!fs.existsSync(coreDest)) {
    add("core-store", false, `no core store at ${coreDest} — run apply first (verify creates nothing)`);
    return { ok: false, checks, home: absHome, dest: absDest };
  }
  const v46 = runSibling(SIBLINGS.core46, ["verify", "--dest", coreDest, "--json"], env);
  add("core-46-verify", v46.status === 0 && !!v46.json?.ok, v46.json?.ok ? `OK checked=${v46.json.checked}` : `FAIL exit=${v46.status} ${tail(v46.stderr || v46.stdout, 400)}`);
  const snapParent = inPlace ? path.join(absHome, "snapshots") : path.join(absDest, "state-snapshots");
  const snapDir = latestSnapshotDir(snapParent);
  if (!snapDir) add("state-snapshot", false, `no snapshot with manifest.json under ${snapParent}`);
  else { const v = verifyManifest(snapDir); add("state-snapshot", v.ok, v.ok ? `OK checked=${v.checked} (${snapDir})` : `FAIL ${v.errors[0] || "?"}`); }
  const disc = (() => { try { return discoverWorkspaces(absHome); } catch { return { workspaces: [] }; } })();
  const wsRoot = path.join(absDest, "ws");
  if (fs.existsSync(wsRoot)) {
    const v42 = runSibling(SIBLINGS.ws42, ["verify", "--dest", wsRoot, "--json"], env);
    add("ws-42-verify", v42.status === 0 && v42.json?.verdict === "PASS", `verdict=${v42.json?.verdict || `exit=${v42.status}`} ${tail(v42.stderr || "", 300)}`);
  } else if (disc.workspaces.length) add("ws-42-verify", false, `home has workspaces (${disc.workspaces.map((w) => w.id).join(", ")}) but no ws store at ${wsRoot} — ceremony incomplete`);
  else add("ws-42-verify", true, "skipped (no workspaces in home, no ws store)");
  const bundle = latestBundle(absDest);
  if (!bundle) add("encrypted-bundle", false, `no bundle-*.wkenc under ${absDest} — ceremony step 4 missing`);
  else if (!(typeof env[PASS_ENV] === "string" && env[PASS_ENV].length > 0)) add("encrypted-bundle", false, `latest bundle ${bundle} present but env ${PASS_ENV} is unset — cannot verify (set it in your shell; value never shown)`);
  else {
    const v58 = runSibling(SIBLINGS.enc58, ["verify", "--bundle", bundle], env);
    add("encrypted-bundle", v58.status === 0, v58.status === 0 ? `OK ${bundle}` : `FAIL exit=${v58.status} ${tail(v58.stderr || v58.stdout, 400)}`);
  }
  const spot = spotHashes(coreDest);
  add("spot-hashes", spot.errors.length === 0, `checked=${spot.checked} errors=${spot.errors.length}${spot.errors[0] ? `: ${spot.errors[0]}` : ""}`);
  add("inventory", true, JSON.stringify(inventory(absDest)));
  return { ok: checks.every((c) => c.ok), checks, home: absHome, dest: absDest };
}

/* ---------------- CLI ---------------- */

const HELP = `First-backup ceremony (BUILDER-64) — plan | apply | verify.

Usage:
  node scripts/firstbackup.mjs [plan] [--home H] [--dest D] [--json]
  node scripts/firstbackup.mjs apply  [--home H] [--dest D] [--in-place] [--json]
  node scripts/firstbackup.mjs verify [--home H] [--dest D] [--in-place] [--json]
Defaults: plan (dry-run, read-only). --home $WINKIT_HOME || ~/.winkit.
--dest default <home>/backups. --in-place sends step 1 to <home>/snapshots.
Passphrase: env ${PASS_ENV} only (never a flag, never printed).`;

export function parseArgs(argv = []) {
  const opts = { command: "plan", home: undefined, dest: undefined, inPlace: false, json: false, help: false };
  let seenCmd = false;
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    if (raw === "--passphrase" || raw.startsWith("--passphrase")) throw new Error("--passphrase* flags are refused (visible in ps): export " + PASS_ENV + " in your shell instead");
    if (["plan", "apply", "verify"].includes(raw) && !seenCmd && !raw.startsWith("-")) { opts.command = raw; seenCmd = true; continue; }
    const take = () => { if (i + 1 >= argv.length) throw new Error(`missing value for ${raw}`); return argv[++i]; };
    const inline = raw.includes("=") ? raw.slice(raw.indexOf("=") + 1) : undefined;
    const flag = inline !== undefined ? raw.slice(0, raw.indexOf("=")) : raw;
    const val = () => (inline !== undefined ? inline : take());
    switch (flag) {
      case "-h": case "--help": opts.help = true; break;
      case "--json": opts.json = true; break;
      case "--in-place": opts.inPlace = true; break;
      case "--home": opts.home = expand(String(val())); break;
      case "--dest": opts.dest = expand(String(val())); break;
      default: throw new Error(`unknown flag: ${raw} (try --help)`);
    }
  }
  return opts;
}

async function main(argv = process.argv.slice(2)) {
  let opts;
  try { opts = parseArgs(argv); } catch (e) { console.error(`error: ${e.message}\n\n${HELP}`); return 2; }
  if (opts.help) { console.log(HELP); return 0; }
  try {
    if (opts.command === "plan") {
      const plan = buildPlan({ home: opts.home, dest: opts.dest, inPlace: opts.inPlace });
      console.log(opts.json ? JSON.stringify(plan, null, 2) : printPlan(plan));
      return 0;
    }
    if (opts.command === "apply") {
      const r = await applyCeremony({ home: opts.home || process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit"), dest: opts.dest, inPlace: opts.inPlace });
      if (opts.json) console.log(JSON.stringify(r, null, 2));
      else {
        console.log(`FIRST BACKUP CEREMONY — ${r.ok ? "PASS" : "HALTED at " + r.haltedAt}`);
        for (const s of r.steps) console.log(`  [${s.status}] ${s.id}: ${s.detail}`);
        if (r.ok) console.log(`  bundle: ${r.bundlePath}\n  verify it anytime with: node scripts/firstbackup.mjs verify --home "${r.home}" --dest "${r.dest}"`);
        else console.log(`  completed steps kept under ${r.dest}; fix the halted step and re-run apply (stores are incremental/content-addressed, re-runs are safe).`);
      }
      return r.ok ? 0 : 1;
    }
    const r = await verifyCeremony({ home: opts.home || process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit"), dest: opts.dest, inPlace: opts.inPlace });
    if (opts.json) console.log(JSON.stringify(r, null, 2));
    else {
      console.log(`FIRST BACKUP VERIFY — ${r.ok ? "PASS" : "FAIL"}`);
      for (const c of r.checks) console.log(`  [${c.ok ? "ok" : "FAIL"}] ${c.id}: ${c.detail}`);
    }
    return r.ok ? 0 : 1;
  } catch (e) {
    console.error(`error: ${String(e.message || e).slice(0, 800)}`);
    return 1;
  }
}

const isMain = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) main().then((c) => process.exit(c ?? 0), (e) => { console.error(e); process.exit(1); });
