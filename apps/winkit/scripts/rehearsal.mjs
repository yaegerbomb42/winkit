#!/usr/bin/env node
// BUILDER-97 — CEREMONY REHEARSAL: disaster-recovery drill on a COPY of the real home.
//
// Proves, end to end and without touching the real home's backups (which do
// not exist yet), that the first real ceremony is recoverable:
//
//   1. snapshot-copy the source home to temp (fs.cpSync, cache-filtered —
//      the copy is a *backup source*, so 78's regenerable-cache knowledge
//      prunes Chromium payloads/logs/gauntlet in the COPY only, documented)
//   2. run the 64 first-backup ceremony against the copy (16 snapshot +
//      46 core + 42 workspaces + 58 encrypted bundle, drill passphrase
//      generated in-process, never printed or stored) + a 78 vmhome pass
//      (64 alone does not content-backup .home trees — rehearsal adds it
//      and says so in the report)
//   3. 51-retention plan over the resulting stores (patched 51: ws42 +
//      vmhome78 + core46 classified explicitly)
//   4. DISASTER SIMULATION on the copy: delete every live-state entry
//      except backups/ itself
//   5. compose a fresh home: 16 restoreSnapshot + 46 restore overlay from
//      the 58-imported bundle store (layout reconstructed) + 42 restore
//      per workspace + 78 restore per VM home
//   6. boot the real daemon on the composed copy (ephemeral port,
//      Docker deferred), pair, verify /runs + sessions + workspace spot-hash
//   7. report per-phase ms; cleanup the whole temp tree (verified gone);
//      real-home sample hashes pre/post must be identical
//
// The real first ceremony differs in exactly three ways (see 97-rehearsal.md):
// dest is the real ~/.winkit/backups, the passphrase is the operator's own,
// and the bundle is kept off-box by the operator.
//
// Usage:
//   node scripts/rehearsal.mjs rehearse [--source-home ~/.winkit] [--keep-temp] [--json]
//   node scripts/rehearsal.mjs plan     [--source-home ~/.winkit] [--json]
// Exit: 0 rehearsal PASS · 1 rehearsal FAIL (phase named) · 2 usage.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { restoreSnapshot, hashFile } from "./update.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, "..");
export const SIB = {
  first64: path.join(HERE, "firstbackup.mjs"),
  ws42: path.join(HERE, "wsbackup.mjs"),
  core46: path.join(HERE, "corebackup.mjs"),
  enc58: path.join(HERE, "encbundle.mjs"),
  vmhome78: path.join(HERE, "vmhome.mjs"),
  retention51: path.join(HERE, "retention.mjs"),
  stores60: path.join(HERE, "stores.mjs"),
};
const PASS_ENV = "WINKIT_BACKUP_PASSPHRASE";
const SAMPLE_RELS = ["sessions.json", "token", "vault.enc", "vault.key", "providers.json", "connectors.json", "seccomp-winkit.json", "campaigns.json"];

// Chromium regenerable component dirs (mirrors scripts/vmhome.mjs policy).
const CHROMIUM_REGEN_DIRS = new Set([
  "component_crx_cache", "extensions_crx_cache", "WasmTtsEngine", "CertificateRevocation",
  "OnDeviceHeadSuggestModel", "ActorSafetyLists", "hyphen-data", "ZxcvbnData",
  "OptimizationHints", "OptimizationGuideModelsManifest", "PKIMetadata", "Subresource Filter",
  "Crowd Deny", "SafetyTips", "TrustTokenKeyCommitments", "MEIPreload", "FileTypePolicies",
  "FirstPartySetsPreloaded", "SSLErrorAssistant",
]);

/* ---------------- copy policy (COPY only — findings recorded, real home untouched) ---------------- */

/** True if rel (posix, relative to home root) is excluded from the rehearsal COPY. */
export function isCopyExcluded(rel, isDir) {
  const segs = rel.split("/");
  if (segs[0] === "backups") return true; // stale ceremony dest must not seed the copy
  if (segs[0] === "gauntlet") return true; // regenerable scoreboards
  if (!isDir && /\.log$/i.test(segs[segs.length - 1])) return true;
  const homeIdx = segs.findIndex((s) => s.endsWith(".home"));
  if (homeIdx >= 0 && segs[homeIdx + 1] === ".cache") return true; // in-VM tmpfs shadow (daemon :2624)
  const chrIdx = segs.indexOf("chromium");
  if (chrIdx >= 0 && segs[chrIdx - 1] === ".config") {
    const under = segs.slice(chrIdx + 1);
    if (isDir && under.length === 1 && CHROMIUM_REGEN_DIRS.has(under[0])) return true;
    if (under.some((s) => /cache/i.test(s))) return true;
    if (!isDir && /^BrowserMetrics.*\.pma$/i.test(segs[segs.length - 1])) return true;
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
    if (st.isDirectory()) { let n = []; try { n = fs.readdirSync(cur); } catch { continue; } for (const x of n) stack.push(path.join(cur, x)); continue; }
    if (st.isFile()) { try { total += st.size; } catch {} }
  }
  return total;
}

/** Read-only copy plan: included scope bytes/files + excluded roots with bytes. */
export function planCopy(sourceHome) {
  const root = path.resolve(sourceHome);
  const excludedRoots = [];
  let includedBytes = 0, includedFiles = 0, totalBytes = 0;
  const stack = [{ abs: root, rel: "" }];
  while (stack.length) {
    const { abs, rel } = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { continue; }
    for (const e of entries) {
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      const childAbs = path.join(abs, e.name);
      if (e.isSymbolicLink()) { try { totalBytes += fs.lstatSync(childAbs).size; includedBytes += fs.lstatSync(childAbs).size; includedFiles++; } catch {} continue; }
      if (e.isDirectory()) {
        if (isCopyExcluded(childRel, true)) { const b = treeBytes(childAbs); excludedRoots.push({ rel: childRel, bytes: b }); totalBytes += b; continue; }
        stack.push({ abs: childAbs, rel: childRel });
        continue;
      }
      if (e.isFile()) {
        let sz = 0; try { sz = fs.statSync(childAbs).size; } catch {}
        totalBytes += sz;
        if (isCopyExcluded(childRel, false)) { excludedRoots.push({ rel: childRel, bytes: sz }); continue; }
        includedBytes += sz; includedFiles++;
      } else if (!e.isSymbolicLink()) {
        excludedRoots.push({ rel: childRel, bytes: 0, nonregular: true }); // sockets/pipes/devices — never copied
      }
    }
  }
  excludedRoots.sort((a, b) => b.bytes - a.bytes);
  return { sourceHome: root, totalBytes, includedBytes, includedFiles, excludedBytes: totalBytes - includedBytes, excludedRoots };
}

export function copyHome(sourceHome, destHome) {
  // Manual walk, NOT fs.cpSync: cpSync asserts ERR_INTERNAL_ASSERTION
  // ("Unreachable code") on the live daemon's unix socket
  // (<home>/run/*/vm.sock) — proven against the real home 2026-12-15.
  // This walk skips non-regular files, recreates symlinks as symlinks,
  // prunes excluded trees whole, and processes entries in sorted order.
  const root = path.resolve(sourceHome);
  const destRoot = path.resolve(destHome);
  fs.mkdirSync(destRoot, { recursive: true, mode: 0o700 });
  let bytes = 0, files = 0, symlinks = 0, skippedNonregular = 0, skippedExcluded = 0;
  const stack = [{ abs: root, rel: "" }];
  while (stack.length) {
    const { abs, rel } = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { continue; }
    const dirs = [];
    for (const e of entries) {
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      const src = path.join(abs, e.name);
      const dst = path.join(destRoot, ...childRel.split("/"));
      if (e.isSymbolicLink()) {
        if (isCopyExcluded(childRel, false)) { skippedExcluded++; continue; }
        try {
          fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
          fs.symlinkSync(fs.readlinkSync(src), dst);
          symlinks++; bytes += fs.lstatSync(src).size;
        } catch { /* dangling/racing link on a live home — counted in plan delta */ }
        continue;
      }
      if (e.isDirectory()) {
        if (isCopyExcluded(childRel, true)) { skippedExcluded++; continue; }
        fs.mkdirSync(dst, { recursive: true, mode: 0o700 });
        dirs.push({ abs: src, rel: childRel });
        continue;
      }
      if (e.isFile()) {
        if (isCopyExcluded(childRel, false)) { skippedExcluded++; continue; }
        try {
          fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
          fs.copyFileSync(src, dst);
          try { fs.chmodSync(dst, fs.statSync(src).mode & 0o777); } catch {}
          files++; bytes += fs.statSync(dst).size;
        } catch { /* file vanished mid-copy on a live home — delta surfaces in the byte assert */ }
        continue;
      }
      skippedNonregular++; // sockets/pipes/devices
    }
    for (let i = dirs.length - 1; i >= 0; i--) stack.push(dirs[i]);
  }
  return { bytes, files, symlinks, skippedNonregular, skippedExcluded };
}

export function measureTree(absDir) {
  let bytes = 0, files = 0, symlinks = 0;
  const stack = [absDir];
  while (stack.length) {
    const cur = stack.pop();
    let st;
    try { st = fs.lstatSync(cur); } catch { continue; }
    if (st.isSymbolicLink()) { symlinks++; bytes += st.size; continue; }
    if (st.isDirectory()) { let n = []; try { n = fs.readdirSync(cur); } catch { continue; } for (const x of n) stack.push(path.join(cur, x)); continue; }
    if (st.isFile()) { files++; bytes += st.size; }
  }
  return { bytes, files, symlinks };
}

export function hashSamples(home, rels = SAMPLE_RELS) {
  const out = {};
  for (const rel of rels) {
    const p = path.join(home, ...rel.split("/"));
    try { out[rel] = hashFile(p); } catch { out[rel] = null; }
  }
  return out;
}
const shaFile = (p) => hashFile(p);
function countRuns(home) {
  try { return fs.readdirSync(path.join(home, "runs")).filter((n) => n.endsWith(".ndjson")).length; } catch { return 0; }
}
function sessionsInfo(home) {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(home, "sessions.json"), "utf8"));
    const n = Array.isArray(d) ? d.length : Array.isArray(d?.sessions) ? d.sessions.length : Object.keys(d || {}).length;
    return { count: n, sha256: shaFile(path.join(home, "sessions.json")) };
  } catch { return { count: null, sha256: null }; }
}
function runSub(script, args, env, timeoutMs = 300000) {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env, maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs });
  let json = null;
  const txt = r.stdout || "";
  try { json = JSON.parse(txt); } catch {
    const a = txt.indexOf("{"), b = txt.lastIndexOf("}");
    if (a >= 0 && b > a) { try { json = JSON.parse(txt.slice(a, b + 1)); } catch { json = null; } }
  }
  return { status: r.status ?? 1, stdout: txt, stderr: String(r.stderr || ""), json };
}
const tail = (s, n = 700) => (s && s.length > n ? "…" + s.slice(-n) : s || "");

/* ---------------- phases ---------------- */

export function disasterSimulate(copyHomeAbs) {
  const deleted = [];
  for (const name of fs.readdirSync(copyHomeAbs).sort()) {
    if (name === "backups") continue;
    fs.rmSync(path.join(copyHomeAbs, name), { recursive: true, force: true });
    deleted.push(name);
  }
  return { deleted, remaining: fs.readdirSync(copyHomeAbs).sort() };
}

function latestBundleFile(backupsDir) {
  let names = [];
  try { names = fs.readdirSync(backupsDir).filter((n) => /^bundle-.*\.wkenc$/.test(n)).sort(); } catch { return null; }
  return names.length ? path.join(backupsDir, names[names.length - 1]) : null;
}
function latestSnapshotDir(backupsDir) {
  const parent = path.join(backupsDir, "state-snapshots");
  let names = [];
  try { names = fs.readdirSync(parent).sort(); } catch { return null; }
  const dirs = names.map((n) => path.join(parent, n)).filter((p) => { try { return fs.statSync(p).isDirectory() && fs.existsSync(path.join(p, "manifest.json")); } catch { return false; } });
  return dirs.length ? dirs[dirs.length - 1] : null;
}
function subKeys(root) {
  try { return fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name !== "_blobs").map((e) => e.name).sort(); } catch { return []; }
}

export async function composeHome({ copyHomeAbs, tempRoot, env }) {
  const backupsDir = path.join(copyHomeAbs, "backups");
  const composed = path.join(tempRoot, "composed-home");
  fs.mkdirSync(composed, { recursive: true, mode: 0o700 });
  const details = [];
  // (a) 58 import of the bundle -> core store; reconstruct 46 dest layout
  //     (58 writes manifests/<ts>/manifest.json; 46 expects <ts>/manifest.json).
  const bundle = latestBundleFile(backupsDir);
  if (!bundle) throw new Error(`no bundle-*.wkenc under ${backupsDir}`);
  const imported = path.join(tempRoot, "bundle-imported");
  const imp = runSub(SIB.enc58, ["import", "--bundle", bundle, "--to", imported, "--json"], env);
  if (imp.status !== 0) throw new Error(`58 import failed exit=${imp.status}: ${tail(imp.stderr || imp.stdout, 500)}`);
  details.push(`58 import: ${imp.json?.entries ?? "?"} entries verified-before-write`);
  const stageCore = path.join(tempRoot, "core-from-bundle");
  fs.mkdirSync(stageCore, { recursive: true });
  fs.cpSync(path.join(imported, "_blobs"), path.join(stageCore, "_blobs"), { recursive: true });
  const manRoot = path.join(imported, "manifests");
  for (const snap of subKeys(manRoot)) {
    const srcMan = path.join(manRoot, snap, "manifest.json");
    if (!fs.existsSync(srcMan)) continue;
    const dstDir = path.join(stageCore, snap);
    fs.mkdirSync(dstDir, { recursive: true });
    fs.copyFileSync(srcMan, path.join(dstDir, "manifest.json"));
  }
  // (b) 78 restore FIRST: 16+46 also populate .claude/** inside VM homes, and
  //     78 restore requires a nonexistent-or-empty target. Overlays after it
  //     rewrite identical bytes (46 chmods+replaces; 16 copies over).
  const vmRoot = path.join(backupsDir, "vmhome");
  for (const key of subKeys(vmRoot)) {
    const to = key.startsWith("slot-") ? path.join(composed, "pool", key, "home") : path.join(composed, "workspaces", `${key}.home`);
    const r = runSub(SIB.vmhome78, ["restore", "--dest", vmRoot, "--workspace", key, "--to", to, "--json"], env);
    if (r.status !== 0) throw new Error(`78 restore ${key} failed exit=${r.status}: ${tail(r.stderr || r.stdout, 500)}`);
    details.push(`78 restore ${key}: ${r.json?.restored?.length ?? "?"} files`);
  }
  // (c) 42 restore per workspace (before 16: 16 also writes workspaces/<id>/.winkit metadata)
  const wsRoot = path.join(backupsDir, "ws");
  const spot = { candidates: [] };
  for (const key of subKeys(wsRoot)) {
    const to = path.join(composed, "workspaces", key);
    const r = runSub(SIB.ws42, ["restore", "--dest", wsRoot, "--workspace", key, "--to", to, "--json"], env);
    if (r.status !== 0) throw new Error(`42 restore ${key} failed exit=${r.status}: ${tail(r.stderr || r.stdout, 500)}`);
    details.push(`42 restore ${key}: ${r.json?.restored?.length ?? "?"} files`);
    try {
      const man = JSON.parse(fs.readFileSync(path.join(wsRoot, key, "manifest.json"), "utf8"));
      for (const f of man.files || []) spot.candidates.push({ ws: key, rel: f.rel, sha256: f.sha256, size: f.size });
    } catch {}
  }
  // (d) 16 snapshot restore (overlay — after empty-target restores; writes identical workspaces/<id>/.winkit + *.json)
  const snapDir = latestSnapshotDir(backupsDir);
  if (!snapDir) throw new Error("no 16 snapshot under backups/state-snapshots");
  const r16 = restoreSnapshot(snapDir, composed);
  details.push(`16 restore: ${r16.restored} files (${snapDir})`);
  // (d) 46 core overlay restore from the bundle-imported store
  const r46 = runSub(SIB.core46, ["restore", "--dest", stageCore, "--to", composed, "--json"], env);
  if (r46.status !== 0) throw new Error(`46 restore failed exit=${r46.status}: ${tail(r46.stderr || r46.stdout, 500)}`);
  details.push(`46 overlay restore (from bundle): ${r46.json?.restored} files`);
  spot.candidates.sort((a, b) => (b.size || 0) - (a.size || 0));
  spot.largest = spot.candidates[0] || null;
  return { composed, details, bundlePath: bundle, snapshotDir: snapDir, spot };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function bootCheck(composedHome) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    WINKIT_HOME: composedHome,
    WINKIT_PORT: String(port),
    WINKIT_DEFER_DOCKER_START: "1",
    WINKIT_NO_AUTO_DOCKER: "1",
  };
  const child = spawn(process.execPath, [path.join(APP_ROOT, "public", "winkit.mjs"), "http://localhost:3000", "--no-open"], { cwd: APP_ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  let pairCode = "";
  child.stdout.on("data", (d) => { const s = String(d); log += s; const m = s.match(/pair=([A-Za-z0-9_-]+)/g); if (m) pairCode = m[m.length - 1].slice(5); });
  child.stderr.on("data", (d) => { log += String(d); });
  const exitP = new Promise((res) => child.once("exit", (code, signal) => res({ code, signal })));
  try {
    const t0 = Date.now();
    let ping = null;
    while (Date.now() - t0 < 20000) {
      try {
        const r = await fetch(`${base}/ping`, { headers: { host: `127.0.0.1:${port}` }, signal: AbortSignal.timeout(2000) });
        const j = await r.json().catch(() => ({}));
        if (r.status === 200 && j.winkit === true) { ping = j; break; }
      } catch {}
      await sleep(150);
    }
    if (!ping) throw new Error(`no /ping within 20s; daemon log tail: ${tail(log, 500)}`);
    // pair (code printed to stdout by the daemon, drills pattern)
    const t1 = Date.now();
    while (!pairCode && Date.now() - t1 < 8000) await sleep(50);
    if (!pairCode) throw new Error(`no pairing code in daemon stdout; tail: ${tail(log, 500)}`);
    const pr = await fetch(`${base}/auth/pair`, { method: "POST", headers: { origin: "http://localhost:3000", "content-type": "application/json" }, body: JSON.stringify({ code: pairCode }), signal: AbortSignal.timeout(5000) });
    const pj = await pr.json().catch(() => ({}));
    if (pr.status !== 200 || typeof pj.token !== "string") throw new Error(`POST /auth/pair -> ${pr.status} ${JSON.stringify(pj).slice(0, 160)}`);
    const rr = await fetch(`${base}/runs`, { headers: { origin: "http://localhost:3000", authorization: `Bearer ${pj.token}` }, signal: AbortSignal.timeout(5000) });
    const rj = await rr.json().catch(() => ({}));
    const apiRunsCount = Array.isArray(rj) ? rj.length : Array.isArray(rj.runs) ? rj.runs.length : null;
    if (rr.status !== 200) throw new Error(`GET /runs -> ${rr.status}`);
    return { port, version: ping.version, pairStatus: pr.status, runsStatus: rr.status, apiRunsCount, bootMs: Date.now() - t0 };
  } finally {
    try { child.kill("SIGTERM"); } catch {}
    const done = await Promise.race([exitP, sleep(5000).then(() => null)]);
    if (!done) { try { child.kill("SIGKILL"); } catch {}; await Promise.race([exitP, sleep(3000)]); }
  }
}

/* ---------------- orchestration ---------------- */

export async function runRehearsal({ sourceHome, keepTemp = false, planOnly = false, tmpParent } = {}) {
  const src = path.resolve(expandHome(sourceHome || process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit")));
  const phases = [];
  const rec = (id, status, detail, extra = {}) => { const r = { id, status, detail, ...extra }; phases.push(r); return r; };
  const total0 = Date.now();
  if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) {
    rec("preflight", "fail", `source home does not exist: ${src}`);
    return { ok: false, phases, haltedAt: "preflight", totalMs: Date.now() - total0 };
  }
  const preHash = hashSamples(src);
  const plan = planCopy(src);
  if (planOnly) {
    rec("plan-copy", "ok", `included ${fmtNum(plan.includedBytes)}B/${plan.includedFiles}f; excluded ${fmtNum(plan.excludedBytes)}B in ${plan.excludedRoots.length} roots (policy in code)`, { plan });
    return { ok: true, planOnly: true, plan, preHash, phases, totalMs: Date.now() - total0 };
  }
  rec("plan-copy", "ok", `included ${fmtNum(plan.includedBytes)}B/${plan.includedFiles}f; excluded ${fmtNum(plan.excludedBytes)}B in ${plan.excludedRoots.length} roots`, { plan });

  const tempRoot = fs.mkdtempSync(path.join(tmpParent || os.tmpdir(), "winkit-rehearsal97-"));
  const copyHomeAbs = path.join(tempRoot, "copy-home");
  const drillPass = crypto.randomBytes(24).toString("hex"); // in-process only, never printed/stored
  const drillEnv = { ...process.env, [PASS_ENV]: drillPass };
  const report = { ok: false, phases, tempRoot, keptTemp: !!keepTemp, sourceHome: src, plan };
  const cleanup = () => {
    if (keepTemp) return { kept: true };
    fs.rmSync(tempRoot, { recursive: true, force: true });
    return { kept: false, gone: !fs.existsSync(tempRoot) };
  };
  try {
    // 1 copy
    {
      const t = Date.now();
      const c = copyHome(src, copyHomeAbs);
      const delta = c.bytes - plan.includedBytes;
      const ok = Math.abs(delta) <= Math.max(1024 * 1024, plan.includedBytes * 0.01);
      rec("snapshot-copy", ok ? "ok" : "fail", `copied ${fmtNum(c.bytes)}B/${c.files}f (included-scope expect ${fmtNum(plan.includedBytes)}B; delta ${delta >= 0 ? "+" : ""}${delta}B — live-home races possible, judged with 1% tolerance)`, { ms: Date.now() - t, copy: c });
      if (!ok) { report.haltedAt = "snapshot-copy"; return finish(report, cleanup, total0, preHash, src); }
      report.copy = c;
    }
    // pre-disaster baselines from the COPY
    const runsBefore = countRuns(copyHomeAbs);
    const sessBefore = sessionsInfo(copyHomeAbs);
    report.runsBefore = runsBefore;
    report.sessionsBefore = sessBefore;
    // 2 ceremony: 64 apply on the copy, then 78 vmhome pass (documented addition)
    {
      const t = Date.now();
      const r = runSub(SIB.first64, ["apply", "--home", copyHomeAbs, "--dest", path.join(copyHomeAbs, "backups"), "--json"], drillEnv);
      if (r.status !== 0 || !r.json?.ok) { rec("ceremony-64", "fail", `exit=${r.status}: ${tail(r.stderr || r.stdout, 700)}`, { ms: Date.now() - t }); report.haltedAt = "ceremony-64"; return finish(report, cleanup, total0, preHash, src); }
      rec("ceremony-64", "ok", `steps ok=${r.json.steps.filter((s) => s.status === "ok").length}; bundle=${path.basename(r.json.bundlePath || "?")} (DRILL passphrase, in-process only)`, { ms: Date.now() - t, bundlePath: r.json.bundlePath });
      report.bundlePath = r.json.bundlePath;
    }
    {
      const t = Date.now();
      const vmDest = path.join(copyHomeAbs, "backups", "vmhome");
      const disc = runSub(SIB.vmhome78, ["discover", "--home", copyHomeAbs, "--json"], drillEnv);
      const trees = disc.json?.trees || [];
      if (!trees.length) rec("ceremony-78", "skipped", "no VM-home trees in copy");
      else {
        const r = runSub(SIB.vmhome78, ["backup", "--home", copyHomeAbs, "--dest", vmDest, "--json"], drillEnv);
        if (r.status !== 0) { rec("ceremony-78", "fail", `exit=${r.status}: ${tail(r.stderr || r.stdout, 700)}`, { ms: Date.now() - t }); report.haltedAt = "ceremony-78"; return finish(report, cleanup, total0, preHash, src); }
        const tot = (r.json?.results || []).reduce((a, x) => a + (x.retainedBytes || 0), 0);
        rec("ceremony-78", "ok", `${trees.length} tree(s) backed up to backups/vmhome (retained ${fmtNum(tot)}B)`, { ms: Date.now() - t });
      }
    }
    // 3 retention plan over resulting stores (read-only; patched 51 incl. vmhome78)
    {
      const t = Date.now();
      const backupsDir = path.join(copyHomeAbs, "backups");
      const args = ["plan", "--home", copyHomeAbs, "--ws-dest", path.join(backupsDir, "ws"), "--core-dest", path.join(backupsDir, "core"), "--keep-last", "5", "--json"];
      if (fs.existsSync(path.join(backupsDir, "vmhome"))) args.splice(args.length - 1, 0, "--vmhome-dest", path.join(backupsDir, "vmhome"));
      const r = runSub(SIB.retention51, args, drillEnv);
      if (r.status !== 0 || !r.json) { rec("retention-plan", "fail", `exit=${r.status}: ${tail(r.stderr || r.stdout, 700)}`, { ms: Date.now() - t }); report.haltedAt = "retention-plan"; return finish(report, cleanup, total0, preHash, src); }
      const kinds = (r.json.stores || []).filter((s) => s.present).map((s) => s.kind);
      rec("retention-plan", "ok", `stores classified: ${kinds.join(", ") || "(none present)"}; totals keep=${r.json.totals?.manifestsKept} del=${r.json.totals?.manifestsDeleted}`, { ms: Date.now() - t, kinds });
      report.retentionKinds = kinds;
    }
    // 4 disaster simulation
    {
      const t = Date.now();
      const d = disasterSimulate(copyHomeAbs);
      rec("disaster-sim", "ok", `deleted ${d.deleted.length} top-level entries; remaining: ${d.remaining.join(", ")}`, { ms: Date.now() - t, deleted: d.deleted });
    }
    // 5 compose
    let composedInfo;
    {
      const t = Date.now();
      try {
        composedInfo = await composeHome({ copyHomeAbs, tempRoot, env: drillEnv });
        rec("compose", "ok", composedInfo.details.join(" | "), { ms: Date.now() - t });
      } catch (e) {
        rec("compose", "fail", String(e.message || e), { ms: Date.now() - t });
        report.haltedAt = "compose";
        return finish(report, cleanup, total0, preHash, src);
      }
      report.composedHome = composedInfo.composed;
      report.spot = composedInfo.spot?.largest || null;
    }
    // 6 boot check on composed copy
    {
      const t = Date.now();
      try {
        // Sessions must be compared BEFORE boot: pairing legitimately appends a new session digest.
        const sessAfter = sessionsInfo(composedInfo.composed);
        const b = await bootCheck(composedInfo.composed);
        const runsComposed = countRuns(composedInfo.composed);
        let spotOk = null;
        if (composedInfo.spot?.largest) {
          const f = composedInfo.spot.largest;
          const p = path.join(composedInfo.composed, "workspaces", f.ws, ...f.rel.split("/"));
          try { spotOk = hashFile(p) === f.sha256; } catch { spotOk = false; }
        }
        const sessionsOk = sessBefore.sha256 !== null && sessAfter.sha256 === sessBefore.sha256;
        const runsOk = runsComposed === runsBefore;
        const ok = runsOk && sessionsOk && spotOk !== false;
        rec("boot-check", ok ? "ok" : "fail", `/ping v${b.version} port=${b.port}; pair=${b.pairStatus}; /runs API count=${b.apiRunsCount} (status ${b.runsStatus}); runs journals ${runsBefore}->${runsComposed}; sessions preserved=${sessionsOk} (count ${sessBefore.count}->${sessAfter.count}); workspace spot-hash=${spotOk}`, { ms: Date.now() - t, boot: b, runsComposed, sessionsAfter: sessAfter, spotOk });
        report.boot = b; report.runsAfter = runsComposed; report.sessionsAfter = sessAfter; report.spotOk = spotOk;
        if (!ok) { report.haltedAt = "boot-check"; return finish(report, cleanup, total0, preHash, src); }
      } catch (e) {
        rec("boot-check", "fail", String(e.message || e), { ms: Date.now() - t });
        report.haltedAt = "boot-check";
        return finish(report, cleanup, total0, preHash, src);
      }
    }
    // 7 stores inventory (informational, 60 read-only)
    {
      const t = Date.now();
      const r = runSub(SIB.stores60, ["--home", composedInfo.composed, "--json"], drillEnv);
      let kinds = [];
      try {
        const found = new Set();
        const walkJson = (v) => {
          if (!v || typeof v !== "object") return;
          if (typeof v.kind === "string") found.add(v.kind);
          for (const x of Object.values(v)) walkJson(x);
        };
        walkJson(r.json);
        kinds = [...found];
      } catch {}
      rec("stores-inventory", r.status === 0 ? "ok" : "warn", r.status === 0 ? `60-stores kinds on composed home: ${[...new Set(kinds)].join(", ") || "(parsed none — see raw)"}` : `60 exit=${r.status} (informational): ${tail(r.stderr || r.stdout, 300)}`, { ms: Date.now() - t, kinds: [...new Set(kinds)] });
    }
    report.ok = true;
    return finish(report, cleanup, total0, preHash, src);
  } catch (e) {
    rec("rehearsal", "fail", String(e.message || e));
    report.haltedAt = report.haltedAt || "rehearsal";
    return finish(report, cleanup, total0, preHash, src);
  }
}

function finish(report, cleanup, total0, preHash, src) {
  const postHash = hashSamples(src);
  const changed = Object.entries(preHash).filter(([k, v]) => v !== null && postHash[k] !== v).map(([k]) => k);
  report.realHomeUnchanged = changed.length === 0;
  report.realHomeChangedSamples = changed;
  report.cleanup = cleanup();
  report.totalMs = Date.now() - total0;
  if (changed.length) report.ok = false;
  return report;
}

const fmtNum = (n) => (Number.isFinite(n) ? String(n) : "?");
function expandHome(p) { return p === "~" ? os.homedir() : p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p; }

/* ---------------- CLI ---------------- */

const USAGE = `Usage:
  node scripts/rehearsal.mjs rehearse [--source-home ~/.winkit] [--keep-temp] [--json]
  node scripts/rehearsal.mjs plan [--source-home ~/.winkit] [--json]
Rehearsal copies the source home to temp, runs the full backup ceremony on
the COPY, destroys the copy's live state, recomposes it from backups, boots
the daemon on the composed copy, then deletes the temp tree. The real home
is only read. --keep-temp is for debugging (temp path printed).`;

function parseArgs(argv) {
  const F = { cmd: "rehearse", sourceHome: undefined, keepTemp: false, json: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if ((a === "rehearse" || a === "plan") && !a.startsWith("-")) { F.cmd = a; continue; }
    const eq = a.indexOf("=");
    const key = eq > 0 ? a.slice(0, eq) : a;
    const val = () => { if (eq > 0) return a.slice(eq + 1); if (i + 1 >= argv.length) throw new Error(`missing value for ${key}`); return argv[++i]; };
    switch (key) {
      case "-h": case "--help": F.help = true; break;
      case "--json": F.json = true; break;
      case "--keep-temp": F.keepTemp = true; break;
      case "--source-home": F.sourceHome = expandHome(String(val())); break;
      case "--home": F.sourceHome = expandHome(String(val())); break;
      default: throw new Error(`unknown flag: ${key}`);
    }
  }
  return F;
}

async function main(argv) {
  let F;
  try { F = parseArgs(argv); } catch (e) { console.error(`error: ${e.message}\n\n${USAGE}`); return 2; }
  if (F.help) { console.log(USAGE); return 0; }
  const sourceHome = F.sourceHome || process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit");
  if (F.cmd === "plan") {
    const r = await runRehearsal({ sourceHome, planOnly: true });
    if (F.json) console.log(JSON.stringify(r, null, 2));
    else {
      console.log(`REHEARSAL COPY PLAN (read-only) — source ${r.plan.sourceHome}`);
      console.log(`  total ${fmtNum(r.plan.totalBytes)}B; included ${fmtNum(r.plan.includedBytes)}B/${r.plan.includedFiles}f; excluded ${fmtNum(r.plan.excludedBytes)}B`);
      console.log(`  excluded roots (top): ${r.plan.excludedRoots.slice(0, 12).map((x) => `${x.rel}=${fmtNum(x.bytes)}B`).join(", ") || "(none)"}`);
      console.log(`  phases: ${r.phases.map((p) => `${p.id}=${p.status}`).join(", ")}`);
    }
    return r.ok ? 0 : 1;
  }
  const r = await runRehearsal({ sourceHome, keepTemp: F.keepTemp });
  if (F.json) console.log(JSON.stringify(r, null, 2));
  else {
    console.log(`CEREMONY REHEARSAL — ${r.ok ? "PASS" : "FAIL" + (r.haltedAt ? " at " + r.haltedAt : "")}  total=${r.totalMs}ms  temp=${r.tempRoot} cleanup=${JSON.stringify(r.cleanup)}`);
    for (const p of r.phases) console.log(`  [${p.status}] ${p.id} (${p.ms ?? "?"}ms): ${p.detail}`);
    console.log(`  runs ${r.runsBefore} -> ${r.runsAfter}; sessions preserved=${r.realHomeUnchanged !== undefined && r.sessionsBefore?.sha256 === r.sessionsAfter?.sha256}; workspace spot=${r.spotOk}; real-home unchanged=${r.realHomeUnchanged} (changed samples: ${r.realHomeChangedSamples?.join(", ") || "none"})`);
    if (F.keepTemp) console.log(`  KEPT temp tree at ${r.tempRoot} (debug)`);
  }
  return r.ok ? 0 : 1;
}

const isMain = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) main(process.argv.slice(2)).then((c) => process.exit(c ?? 0), (e) => { console.error(e); process.exit(1); });
