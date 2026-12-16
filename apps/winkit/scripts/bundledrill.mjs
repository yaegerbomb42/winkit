#!/usr/bin/env node
// BUILDER-65 — end-to-end encrypted disaster-recovery drill.
//
//   REAL home (read-only) ─ 46 core backup (destA) + 16 metadata snapshot
//     → ONE .wkenc bundle (58 encodeBundle: 46 blobs+manifests in 58 layout,
//       plus the 16 snapshot tree under snap16/)
//     → WIPE destA + snapshot temp (simulated loss, asserted gone)
//     → NEGATIVE CONTROL: wrong-passphrase import refused, dest untouched
//     → import bundle to fresh destB → verify store → compose temp home R
//       (16 restoreSnapshot, then 46 restoreCore overlay)
//     → boot the REAL daemon on R only → /ping, pair, /runs journal count
//     → SIGTERM, cleanup, real-home critical hashes identical pre/post
//
// Composition: 16 state + 46 core + 42 workspace content = bootable home.
// This drill proves 16+46 (see 46-corebackup.md); 42 completes the picture.
//
// Passphrase: env WINKIT_BACKUP_PASSPHRASE if set, else a clearly labeled
// drill-only test passphrase (the bundle is deleted with the drill; never use
// that default for real backups). Never argv, never printed.
//
//   node scripts/bundledrill.mjs [--home ~/.winkit] [--port 17895] [--json]

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { backupCore, restoreCore, verifyStore } from "./corebackup.mjs";
import { createSnapshot, verifyManifest, restoreSnapshot, hashFile, pollHealth } from "./update.mjs";
import { encodeBundle, importBundle, verifyBundle, sha256buf, BundleError } from "./encbundle.mjs";
import { CRITICAL_JSON } from "./backupdrill.mjs";

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DAEMON_ENTRY = path.join(REPO_DIR, "public", "winkit.mjs");
export const DRILL_ONLY_PASSPHRASE = "drill-only-passphrase-not-a-secret-do-not-use-for-real-backups";

export function parseArgs(argv = []) {
  for (const tok of argv) {
    if (tok === "--passphrase" || tok.startsWith("--passphrase=")) {
      throw new Error("--passphrase on argv is refused (visible in `ps`); this drill takes WINKIT_BACKUP_PASSPHRASE from the environment or a caller-supplied value");
    }
  }
  const opts = { home: path.join(os.homedir(), ".winkit"), port: 17895, timeout: 20, keepTemp: false, json: false, tempRoot: undefined, help: false };
  const expand = (p) => (p === "~" ? os.homedir() : p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p);
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    let flag = raw;
    let inline;
    if (raw.startsWith("--") && raw.includes("=")) { flag = raw.slice(0, raw.indexOf("=")); inline = raw.slice(raw.indexOf("=") + 1); }
    const value = () => { if (inline !== undefined) return inline; if (i + 1 >= argv.length) throw new Error(`missing value for ${flag}`); return argv[++i]; };
    switch (flag) {
      case "-h": case "--help": opts.help = true; break;
      case "--json": opts.json = true; break;
      case "--keep-temp": opts.keepTemp = true; break;
      case "--home": opts.home = path.resolve(expand(String(value()))); break;
      case "--temp-root": opts.tempRoot = path.resolve(expand(String(value()))); break;
      case "--port": { const n = Number(value()); if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`--port must be 1-65535, got: ${n}`); opts.port = n; break; }
      case "--timeout": { const n = Number(value()); if (!Number.isFinite(n) || n <= 0) throw new Error(`--timeout must be positive seconds, got: ${n}`); opts.timeout = n; break; }
      default: throw new Error(`unknown flag: ${raw} (try --help)`);
    }
  }
  return opts;
}

const HELP = `Winkit bundle boot drill (BUILDER-65) — 46 core + 16 metadata -> one
.wkenc bundle -> wipe sources -> wrong-passphrase negative control ->
import -> compose restored home -> boot daemon -> /ping + pair + /runs.
Real home is read-only throughout; all work happens in one temp root.

Usage:
  node scripts/bundledrill.mjs [options]

Options:
  --home <dir>       state home to drill (default ~/.winkit)
  --port <n>         drill daemon port (default 17895)
  --timeout <s>      seconds to wait for /ping after boot (default 20)
  --keep-temp        keep drill temp dirs (default removed + verified)
  --temp-root <dir>  temp parent (default OS temp)
  --json             print only the JSON report to stdout
  -h, --help

Passphrase: WINKIT_BACKUP_PASSPHRASE from the environment if set, otherwise a
clearly-labeled drill-only test passphrase (bundle is deleted with the drill).
Exit codes: 0 PASS · 1 FAIL · 2 usage error. See sprint/65-bundledrill.md.`;

function sanitize(text) {
  return String(text || "").replace(/#pair=[A-Za-z0-9_-]+/g, "#pair=<redacted>");
}

function portListening(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host });
    const done = (v) => { sock.destroy(); resolve(v); };
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
    sock.setTimeout(600, () => done(false));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function countNdjson(home) {
  try {
    return fs.readdirSync(path.join(home, "runs")).filter((n) => n.endsWith(".ndjson")).length;
  } catch {
    return 0;
  }
}

/**
 * Build 58 bundle entries from a 46 dest + a 16 snapshot dir.
 * 46 side uses 58's own layout (_blobs/<sha>, manifests/<ts>/manifest.json);
 * the 16 snapshot rides along under snap16/ (manifest.json + files/**),
 * which is exactly the layout restoreSnapshot consumes after import.
 */
export function buildBundleEntries(destA, snapDir) {
  const entries = [];
  const blobsDir = path.join(destA, "_blobs");
  for (const name of fs.readdirSync(blobsDir).sort()) {
    const file = path.join(blobsDir, name);
    if (/^[0-9a-f]{64}$/.test(name) && fs.statSync(file).isFile()) {
      entries.push({ path: `_blobs/${name}`, plaintext: fs.readFileSync(file) });
    }
  }
  let manifestName = null;
  for (const name of fs.readdirSync(destA).sort()) {
    if (name === "_blobs") continue;
    const man = path.join(destA, name, "manifest.json");
    if (fs.existsSync(man)) {
      entries.push({ path: `manifests/${name}/manifest.json`, plaintext: fs.readFileSync(man) });
      manifestName = name; // sorted: last complete manifest wins (backupCore wrote exactly one)
    }
  }
  entries.push({ path: "snap16/manifest.json", plaintext: fs.readFileSync(path.join(snapDir, "manifest.json")) });
  const walkFiles = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) walkFiles(path.join(dir, e.name), r);
      else if (e.isFile()) entries.push({ path: `snap16/files/${r}`, plaintext: fs.readFileSync(path.join(dir, e.name)) });
    }
  };
  walkFiles(path.join(snapDir, "files"), "");
  entries.sort((a, b) => a.path.localeCompare(b.path));
  return { entries, manifestName };
}

function pickSamples(manifestFiles) {
  const pick = (pred) => manifestFiles.find(pred) || null;
  return [
    pick((f) => f.rel === "sessions.json"),
    pick((f) => f.rel.startsWith("runs/") && f.rel.endsWith(".ndjson")),
    pick((f) => f.rel.includes("/objects/")) || pick((f) => f.rel.startsWith("checkpoints/")),
    pick((f) => f.rel.includes("/.claude/projects/") && f.rel.endsWith(".jsonl")),
    pick((f) => f.rel.includes("/chromium/Default/")),
  ].filter(Boolean);
}

class Halt extends Error {
  constructor(stepId) { super(`halted at ${stepId}`); this.stepId = stepId; }
}

export async function runBundleDrill(opts = {}) {
  const home = path.resolve(opts.home || path.join(os.homedir(), ".winkit"));
  const port = opts.port || 17895;
  const timeoutSec = opts.timeout || 20;
  const passphrase = opts.passphrase || process.env.WINKIT_BACKUP_PASSPHRASE || DRILL_ONLY_PASSPHRASE;
  const passphraseSource = opts.passphrase ? "caller-supplied (test)" : process.env.WINKIT_BACKUP_PASSPHRASE ? "env:WINKIT_BACKUP_PASSPHRASE" : "DRILL-ONLY default (not a secret; bundle deleted with drill)";
  const steps = [];
  const report = {
    ok: false,
    drill: "winkit-bundle-boot-65",
    home,
    port,
    passphraseSource,
    startedAt: new Date().toISOString(),
    tempRoot: null,
    counts: {},
    durationsMs: {},
    steps,
    cleanup: null,
  };
  const step = (id, result, ms, detail) => {
    steps.push({ id, result, ms, ok: result !== "FAIL", detail: sanitize(detail) });
    return result !== "FAIL";
  };
  const timed = async (id, fn, haltOnFail = true) => {
    const s = Date.now();
    try {
      const r = await fn();
      const ok = step(id, r.result || "PASS", Date.now() - s, r.detail || "");
      if (!ok && haltOnFail) throw new Halt(id);
      return r;
    } catch (e) {
      if (e instanceof Halt) throw e;
      step(id, "FAIL", Date.now() - s, String(e && e.message ? e.message : e));
      if (haltOnFail) throw new Halt(id);
      return null;
    }
  };

  const t0 = Date.now();
  const preHashes = {};
  for (const name of CRITICAL_JSON) {
    const f = path.join(home, name);
    preHashes[name] = fs.existsSync(f) ? hashFile(f) : null;
  }
  const expectedRuns = countNdjson(home);
  let tempRoot = null;
  let child = null;
  let buffer = "";
  try {
    if (!fs.existsSync(home) || !fs.statSync(home).isDirectory()) {
      step("home-exists", "FAIL", 0, `state home missing: ${home}`);
      throw new Halt("home-exists");
    }
    step("home-exists", "PASS", 0, home);
    if (!fs.existsSync(DAEMON_ENTRY)) {
      step("daemon-entry", "FAIL", 0, DAEMON_ENTRY);
      throw new Halt("daemon-entry");
    }
    tempRoot = fs.mkdtempSync(path.join(opts.tempRoot || os.tmpdir(), "winkit65-bundle-"));
    report.tempRoot = tempRoot;
    const destA = path.join(tempRoot, "destA");
    const snapParent = path.join(tempRoot, "snap16parent");
    const destB = path.join(tempRoot, "destB");
    const homeR = path.join(tempRoot, "homeR");
    const bundlePath = path.join(tempRoot, "drill.wkenc");
    fs.mkdirSync(homeR, { recursive: true });

    let manifestName = null;
    let coreManifest = null;
    await timed("backup46", async () => {
      const b = backupCore(home, destA, {});
      coreManifest = b.manifest;
      manifestName = b.manifestDir.split(path.sep).pop();
      report.counts.core = { files: b.manifest.fileCount, bytes: b.manifest.totalBytes, newBlobs: b.stats.newBlobs };
      return { detail: `46 core: ${b.manifest.fileCount} files, ${b.manifest.totalBytes}B, newBlobs=${b.stats.newBlobs} -> destA` };
    });

    let snapDir = null;
    await timed("snap16", async () => {
      const snap = createSnapshot(home, snapParent, {});
      snapDir = snap.snapshotDir;
      const v = verifyManifest(snapDir);
      report.counts.snap16 = { files: snap.manifest.fileCount, bytes: snap.manifest.totalBytes, verifyOk: v.ok, checked: v.checked };
      return v.ok
        ? { detail: `16 snapshot: ${snap.manifest.fileCount} files, ${snap.manifest.totalBytes}B, verify ${v.checked}/${snap.manifest.fileCount}` }
        : { result: "FAIL", detail: `verify failed: ${v.errors[0]}` };
    });

    await timed("encrypt", async () => {
      const { entries, manifestName: mn } = buildBundleEntries(destA, snapDir);
      manifestName = mn || manifestName;
      const plaintextBytes = entries.reduce((a, e) => a + e.plaintext.length, 0);
      const bundle = encodeBundle({ entries, passphrase });
      fs.writeFileSync(bundlePath, bundle, { mode: 0o600 });
      report.counts.bundle = { entries: entries.length, plaintextBytes, bundleBytes: bundle.length, bundleSha256: sha256buf(bundle) };
      return { detail: `${entries.length} entries, ${plaintextBytes} plaintext bytes -> ${bundle.length}-byte bundle sha256 ${sha256buf(bundle).slice(0, 12)}… (passphrase: ${passphraseSource})` };
    });

    await timed("wipe", async () => {
      const trash = path.join(tempRoot, "trash");
      fs.mkdirSync(trash, { recursive: true });
      fs.renameSync(destA, path.join(trash, "destA"));
      fs.renameSync(snapParent, path.join(trash, "snap16parent"));
      fs.rmSync(trash, { recursive: true, force: true });
      const gone = !fs.existsSync(destA) && !fs.existsSync(snapDir) && !fs.existsSync(trash);
      return gone
        ? { detail: "destA + 16 snapshot moved to trash and deleted; asserted gone (bundle is the only copy)" }
        : { result: "FAIL", detail: `wipe incomplete: destA=${!fs.existsSync(destA)} snap=${!fs.existsSync(snapDir)} trash=${!fs.existsSync(trash)}` };
    });

    await timed("negative-control", async () => {
      const negDest = path.join(tempRoot, "neg-dest");
      let refused = false;
      let detail = "";
      try {
        importBundle(bundlePath, negDest, passphrase + "-wrong-drill");
        detail = "wrong-passphrase import unexpectedly SUCCEEDED";
      } catch (e) {
        refused = e instanceof BundleError && e.kind === "auth";
        detail = `wrong passphrase refused (${e.kind || e.name}); dest untouched=${!fs.existsSync(negDest) || fs.readdirSync(negDest).length === 0}`;
      }
      const untouched = !fs.existsSync(negDest) || fs.readdirSync(negDest).length === 0;
      return refused && untouched ? { detail } : { result: "FAIL", detail };
    });

    await timed("import", async () => {
      const v = verifyBundle(bundlePath, passphrase);
      const imp = importBundle(bundlePath, destB, passphrase);
      report.counts.imported = { entries: imp.entries, bytes: imp.bytes, hashMatches: v.hashMatches };
      return { detail: `verify ${v.hashMatches} hash matches; imported ${imp.entries} entries (${imp.bytes}B) to destB` };
    });

    await timed("verify-store", async () => {
      const v = verifyStore(destB, { manifest: `manifests/${manifestName}` });
      return v.ok
        ? { detail: `46 store in destB verifies: ${v.checked} blobs hash-OK (manifest ${manifestName})` }
        : { result: "FAIL", detail: `store verify failed: ${v.errors[0]}` };
    });

    await timed("restore16", async () => {
      const r = restoreSnapshot(path.join(destB, "snap16"), homeR);
      return { detail: `16 restoreSnapshot: ${r.restored} files into homeR` };
    });

    await timed("overlay46", async () => {
      const r = restoreCore(destB, homeR, { manifest: `manifests/${manifestName}` });
      return { detail: `46 restoreCore overlay: ${r.restored} files, ${r.bytes}B into homeR` };
    });

    await timed("sample-hashes", async () => {
      const samples = pickSamples(coreManifest.files);
      let ok = samples.length > 0;
      const parts = [];
      for (const f of samples) {
        const src = path.join(home, ...f.rel.split("/"));
        const dst = path.join(homeR, ...f.rel.split("/"));
        const eq = fs.existsSync(src) && fs.existsSync(dst) && hashFile(src) === f.sha256 && hashFile(dst) === f.sha256;
        if (!eq) ok = false;
        parts.push(`${f.rel} ${eq ? "hash-equal" : "MISMATCH"}`);
      }
      report.samples = samples.map((f) => f.rel);
      return ok
        ? { detail: `${samples.length} sampled file(s) hash-equal source=manifest=homeR: ${parts.join("; ")}` }
        : { result: "FAIL", detail: parts.join("; ") || "no samples found in core manifest" };
    });

    if (await portListening(port)) {
      step("boot-ping", "FAIL", 0, `port ${port} already listening`);
      throw new Halt("boot-ping");
    }
    const bootStart = Date.now();
    child = spawn(process.execPath, [DAEMON_ENTRY, "http://localhost:3000", "--no-open"], {
      cwd: REPO_DIR,
      env: {
        PATH: process.env.PATH || "",
        HOME: os.homedir(),
        TMPDIR: os.tmpdir(),
        WINKIT_HOME: homeR,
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

    await timed("boot-ping", async () => {
      const health = await pollHealth({ port, timeoutMs: timeoutSec * 1000, intervalMs: 250 });
      report.daemon = { version: health.body?.version || null, attempts: health.attempts };
      report.durationsMs.bootToPing = Date.now() - bootStart;
      report.durationsMs.recoveryClock = Date.now() - t0;
      return health.ok
        ? { detail: `ping OK version=${health.body.version} in ${report.durationsMs.bootToPing}ms; recovery clock (drill start → ping) ${report.durationsMs.recoveryClock}ms` }
        : { result: "FAIL", detail: `no /ping in ${timeoutSec}s (last=${health.lastError}; tail=${sanitize(buffer.trim().split("\n").slice(-2).join(" | "))})` };
    });

    await timed("pair-runs", async () => {
      const codeDeadline = Date.now() + 10000;
      let code = null;
      while (!code && Date.now() < codeDeadline) {
        const m = buffer.match(/#pair=([A-Za-z0-9_-]{16,})/);
        if (m) code = m[1];
        else await sleep(100);
      }
      if (!code) return { result: "FAIL", detail: "no pairing code in daemon stdout" };
      const pairRes = await fetch(`http://127.0.0.1:${port}/auth/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) });
      const pairBody = await pairRes.json().catch(() => null);
      if (pairRes.status !== 200 || !pairBody?.token) return { result: "FAIL", detail: `pairing failed -> ${pairRes.status}` };
      const rr = await fetch(`http://127.0.0.1:${port}/runs`, { headers: { authorization: `Bearer ${pairBody.token}` } });
      const rb = await rr.json().catch(() => null);
      const actual = rr.status === 200 && Array.isArray(rb?.runs) ? rb.runs.length : null;
      report.runs = { expected: expectedRuns, actual };
      return actual === expectedRuns
        ? { detail: `paired; GET /runs 200 listing ${actual} run(s) (source home ndjson count=${expectedRuns})` }
        : { result: "FAIL", detail: `GET /runs -> ${rr.status}, count=${actual} (expected ${expectedRuns} from source runs/)` };
    }, false);

    await timed("shutdown", async () => {
      try { child.kill("SIGTERM"); } catch {}
      const exited = await new Promise((resolve) => {
        const t = setTimeout(() => resolve(false), 8000);
        child.once("exit", () => { clearTimeout(t); resolve(true); });
      });
      if (!exited) { try { child.kill("SIGKILL"); } catch {} }
      await sleep(150);
      const listening = await portListening(port);
      return exited && !listening
        ? { detail: "SIGTERM exit ok, port free" }
        : exited
          ? { detail: "SIGTERM exit ok, but port still listening" , result: "FAIL" }
          : { result: "FAIL", detail: "daemon did not exit on SIGTERM" };
    });
  } catch (e) {
    if (!(e instanceof Halt)) step("drill-error", "FAIL", 0, String(e && e.message ? e.message : e));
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
    step("original-unchanged", changed.length === 0 ? "PASS" : "FAIL", 0, changed.length ? `CHANGED during drill: ${changed.join(", ")}` : "real critical files byte-identical pre/post drill");
    if (tempRoot && !opts.keepTemp) {
      try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch {}
    }
    const removed = tempRoot ? !fs.existsSync(tempRoot) : false;
    report.cleanup = { tempRoot, removed, kept: !!opts.keepTemp };
    step("cleanup", removed || opts.keepTemp ? "PASS" : "FAIL", 0, opts.keepTemp ? `kept via --keep-temp: ${tempRoot}` : removed ? `${tempRoot} gone` : `${tempRoot} STILL EXISTS`);
  }
  report.durationsMs.total = Date.now() - t0;
  report.ok = steps.every((s) => s.ok);
  return report;
}

function printHuman(report) {
  console.log(`WINKIT BUNDLE BOOT DRILL 65 — ${report.ok ? "PASS" : "FAIL"}`);
  console.log(`home: ${report.home}  port: ${report.port}  passphrase: ${report.passphraseSource}`);
  if (report.counts.bundle) console.log(`bundle: ${report.counts.bundle.entries} entries, ${report.counts.bundle.plaintextBytes} plaintext bytes -> ${report.counts.bundle.bundleBytes}-byte .wkenc sha256 ${report.counts.bundle.bundleSha256.slice(0, 12)}…`);
  if (report.durationsMs.recoveryClock) console.log(`recovery clock (drill start → /ping): ${report.durationsMs.recoveryClock}ms; drill total ${report.durationsMs.total}ms`);
  console.log("steps: step | result | ms | detail");
  for (const s of report.steps) console.log(`  ${s.id.padEnd(24)} ${s.result.padEnd(4)} ${String(s.ms).padStart(5)}ms  ${s.detail}`);
  if (report.runs) console.log(`runs: source ndjson=${report.runs.expected} restored /runs listed=${report.runs.actual}`);
  if (report.cleanup) console.log(`temp: ${report.cleanup.tempRoot} removed=${report.cleanup.removed}`);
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
  try {
    const report = await runBundleDrill({ home: opts.home, port: opts.port, timeout: opts.timeout, tempRoot: opts.tempRoot, keepTemp: opts.keepTemp });
    if (opts.json) console.log(JSON.stringify(report, null, 2));
    else printHuman(report);
    return report.ok ? 0 : 1;
  } catch (e) {
    console.error(`error: ${sanitize(e.message || String(e))}`);
    return 1;
  }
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
