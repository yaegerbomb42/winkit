#!/usr/bin/env node
// BUILDER-38 — boot drill (disaster-recovery proof) for the Winkit state home.
//
// Builds on BUILDER-31 (snapshot/restore drill) and closes its stated gap —
// "daemon-boot-from-restored-home still unproven":
//
//   snapshot REAL home (16-update createSnapshot, temp parent)
//   → verifyManifest → restoreSnapshot into a temp restored-home
//   → boot the REAL daemon against the RESTORED home only
//     (WINKIT_HOME=<restored>, WINKIT_PORT=17887, WINKIT_DEFER_DOCKER_START=1)
//   → GET /ping {winkit:true} → state-survival checks on restored files
//   → GET /runs unauthenticated (401 gated = PASS-with-note, 200 = PASS)
//   → pairing write-probe (stdout code → POST /auth/pair → sessions.json
//     count +1 in the RESTORED home; counts only, never tokens/codes)
//   → SIGTERM, assert exit + port free
//   → cleanup temp dirs (verified gone); real-home critical hashes pre/post
//
// Safety: the real home is only ever read (snapshot source + hash compares).
// The daemon is never pointed at it. All writes land in the drill temp root.
// Snapshot primitives are imported from ./16-update.mjs; critical-file
// constants and the checks/halt/cleanup pattern follow ./31-backupdrill.mjs.
//
//   node scripts/bootdrill.mjs                # human table, exit 0 = PASS
//   node scripts/bootdrill.mjs --json         # JSON report only
//   node scripts/bootdrill.mjs --port 17887 --home ~/.winkit

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createSnapshot, verifyManifest, restoreSnapshot, hashFile, pollHealth } from "./update.mjs";
import { CRITICAL_JSON } from "./backupdrill.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_DIR = path.resolve(SCRIPT_DIR, "..");
const DAEMON_ENTRY = path.join(REPO_DIR, "public", "winkit.mjs");

export function parseArgs(argv = []) {
  const opts = {
    home: path.join(os.homedir(), ".winkit"),
    port: 17887,
    timeout: 20, // seconds to wait for /ping after spawn
    keepTemp: false,
    json: false,
    tempRoot: undefined,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    let flag = raw;
    let inline;
    if (raw.startsWith("--") && raw.includes("=")) {
      flag = raw.slice(0, raw.indexOf("="));
      inline = raw.slice(raw.indexOf("=") + 1);
    }
    const value = () => {
      if (inline !== undefined) return inline;
      if (i + 1 >= argv.length) throw new Error(`missing value for ${flag}`);
      return argv[++i];
    };
    const expand = (p) => (p === "~" ? os.homedir() : p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p);
    switch (flag) {
      case "-h": case "--help": opts.help = true; break;
      case "--json": opts.json = true; break;
      case "--keep-temp": opts.keepTemp = true; break;
      case "--home": opts.home = path.resolve(expand(String(value()))); break;
      case "--temp-root": opts.tempRoot = path.resolve(expand(String(value()))); break;
      case "--port": {
        const n = Number(value());
        if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`--port must be an integer 1-65535, got: ${n}`);
        opts.port = n;
        break;
      }
      case "--timeout": {
        const n = Number(value());
        if (!Number.isFinite(n) || n <= 0) throw new Error(`--timeout must be positive seconds, got: ${n}`);
        opts.timeout = n;
        break;
      }
      default: throw new Error(`unknown flag: ${raw} (try --help)`);
    }
  }
  return opts;
}

const HELP = `Winkit boot drill (BUILDER-38) — snapshot real home -> restore to temp ->
boot real daemon on the RESTORED home -> /ping + state checks + pairing
write-probe -> SIGTERM -> cleanup. Real home is read-only throughout.

Usage:
  node scripts/bootdrill.mjs [options]

Options:
  --home <dir>       state home to drill (default ~/.winkit)
  --port <n>         drill daemon port (default 17887)
  --timeout <s>      max seconds to wait for GET /ping after spawn (default 20)
  --keep-temp        keep drill temp dirs for inspection (default: removed + verified)
  --temp-root <dir>  parent dir for drill temp dir (default: OS temp dir)
  --json             print only the JSON report to stdout
  -h, --help

Exit codes: 0 drill PASS · 1 drill FAIL · 2 usage error. See sprint/38-bootdrill.md.`;

function sanitize(text) {
  return String(text || "")
    .replace(/#pair=[A-Za-z0-9_-]+/g, "#pair=<redacted>")
    .replace(/(token|code)["'=:\s]+[A-Za-z0-9._-]{16,}/gi, "$1=<redacted>");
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

function criticalHashes(home) {
  const out = {};
  for (const name of CRITICAL_JSON) {
    const file = path.join(home, name);
    out[name] = fs.existsSync(file) ? { present: true, sha256: hashFile(file), bytes: fs.statSync(file).size } : { present: false };
  }
  return out;
}

/** Count/shape only — session digests (the JSON keys) are never returned. */
function sessionStats(file) {
  if (!fs.existsSync(file)) return { present: false, count: 0, valid: 0, parseOk: false, shapeOk: false };
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { present: true, count: 0, valid: 0, parseOk: true, shapeOk: false };
  }
  const values = Object.values(parsed);
  const valid = values.filter((v) => v && typeof v === "object" && typeof v.expiresAt === "number").length;
  return { present: true, count: values.length, valid, parseOk: true, shapeOk: true };
}

function jsonFileStats(file) {
  if (!fs.existsSync(file)) return { present: false, parseOk: false, shapeOk: false };
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  const shapeOk = !!parsed && typeof parsed === "object" && !Array.isArray(parsed);
  return { present: true, parseOk: true, shapeOk, keys: shapeOk ? Object.keys(parsed).length : 0 };
}

async function waitForPairCode(getBuffer, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const m = getBuffer().match(/#pair=([A-Za-z0-9_-]{16,})/);
    if (m) return m[1];
    if (Date.now() >= deadline) return null;
    await sleep(100);
  }
}

function waitExit(child, timeoutMs) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode) return resolve({ exited: true, code: child.exitCode, signal: child.signalCode, escalated: false });
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch {}
      resolve({ exited: false, code: child.exitCode, signal: child.signalCode, escalated: true });
    }, timeoutMs);
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ exited: true, code, signal, escalated: false });
    });
  });
}

class Halt extends Error {
  constructor(stepId) {
    super(`halted at ${stepId}`);
    this.stepId = stepId;
  }
}

export async function runDrill(opts) {
  const startedAt = new Date();
  const t0 = Date.now();
  const steps = [];
  const report = {
    ok: false,
    drill: "winkit-boot-drill-38",
    home: opts.home,
    port: opts.port,
    startedAt: startedAt.toISOString(),
    tempRoot: null,
    snapshotDir: null,
    restoredHome: null,
    snapshot: null,
    daemon: { version: null, pingAttempts: null, exitCode: null, exitSignal: null },
    state: { sessions: null, autonomous: null, scheduler: null },
    pairing: null,
    runs: { unauthStatus: null, authStatus: null, authRunCount: null },
    durationsMs: {},
    steps,
    cleanup: null,
  };
  const step = (id, label, result, ms, detail) => {
    steps.push({ id, label, result, ms, ok: result !== "FAIL", detail: sanitize(detail) });
    return result !== "FAIL";
  };
  const timed = async (id, label, fn, haltOnFail = true) => {
    const s = Date.now();
    try {
      const r = await fn();
      const ok = step(id, label, r.result || "PASS", Date.now() - s, r.detail || "");
      if (!ok && haltOnFail) throw new Halt(id);
      return r;
    } catch (e) {
      if (e instanceof Halt) throw e;
      step(id, label, "FAIL", Date.now() - s, String(e && e.message ? e.message : e));
      if (haltOnFail) throw new Halt(id);
      return null;
    }
  };

  let tempRoot = null;
  let child = null;
  let getBuffer = () => "";
  let preHashes = null;
  let pairToken = null; // memory only, never reported
  try {
    if (!fs.existsSync(opts.home) || !fs.statSync(opts.home).isDirectory()) {
      step("home-exists", "real state home exists", "FAIL", 0, opts.home);
      throw new Halt("home-exists");
    }
    step("home-exists", "real state home exists", "PASS", 0, opts.home);
    if (!fs.existsSync(DAEMON_ENTRY)) {
      step("daemon-entry", "daemon entry exists", "FAIL", 0, DAEMON_ENTRY);
      throw new Halt("daemon-entry");
    }

    tempRoot = fs.mkdtempSync(path.join(opts.tempRoot || os.tmpdir(), "winkit38-boot-"));
    report.tempRoot = tempRoot;
    const snapshotParent = path.join(tempRoot, "snapshots");
    const restoredHome = path.join(tempRoot, "restored-home");
    report.restoredHome = restoredHome;
    fs.mkdirSync(restoredHome, { recursive: true });

    preHashes = criticalHashes(opts.home);
    report.preCritical = preHashes;
    const origSessions = sessionStats(path.join(opts.home, "sessions.json"));

    await timed("snapshot", "snapshot real home (16-update createSnapshot → temp)", async () => {
      const snap = createSnapshot(opts.home, snapshotParent, {});
      report.snapshotDir = snap.snapshotDir;
      report.snapshot = { files: snap.manifest.fileCount, bytes: snap.manifest.totalBytes, skipped: (snap.manifest.skipped || []).length };
      return { detail: `${snap.manifest.fileCount} files, ${snap.manifest.totalBytes} bytes -> ${snap.snapshotDir}` };
    });
    await timed("verify", "verifyManifest on snapshot copy", async () => {
      const v = verifyManifest(report.snapshotDir);
      return v.ok && v.checked === report.snapshot.files
        ? { detail: `${v.checked}/${report.snapshot.files} hashes OK` }
        : { result: "FAIL", detail: `checked ${v.checked}/${report.snapshot.files}: ${v.errors[0] || "mismatch"}` };
    });
    await timed("restore", "restoreSnapshot into temp restored-home", async () => {
      const r = restoreSnapshot(report.snapshotDir, restoredHome);
      return { detail: `${r.restored} files, ${r.bytes} bytes` };
    });

    // State-survival checks against the RESTORED home (files on disk, pre-boot).
    const restoredSessions0 = sessionStats(path.join(restoredHome, "sessions.json"));
    report.state.sessions = { ...restoredSessions0, originalCount: origSessions.present ? origSessions.count : null };
    await timed("state-sessions", "restored sessions.json parses, valid shape (counts only)", async () => {
      if (!restoredSessions0.present) return origSessions.present
        ? { result: "FAIL", detail: "present in original, missing in restored home" }
        : { result: "NOTE", detail: "absent in original and restored (nothing to survive)" };
      return restoredSessions0.parseOk && restoredSessions0.shapeOk && restoredSessions0.valid === restoredSessions0.count
        ? { detail: `${restoredSessions0.count} session(s), all ${restoredSessions0.valid} well-formed (original count at drill start: ${origSessions.present ? origSessions.count : "(absent)"})` }
        : { result: "FAIL", detail: `shape invalid: count=${restoredSessions0.count} valid=${restoredSessions0.valid}` };
    }, false);
    for (const name of ["autonomous", "scheduler"]) {
      const stats = jsonFileStats(path.join(restoredHome, `${name}.json`));
      report.state[name] = stats;
      await timed(`state-${name}`, `restored ${name}.json parses if present`, async () => {
        if (!stats.present) return { result: "NOTE", detail: `absent in restored home (absent=noted, not a failure)` };
        return stats.parseOk && stats.shapeOk
          ? { detail: `parses, top-level object (${stats.keys} key(s))` }
          : { result: "FAIL", detail: "present but not a JSON object" };
      }, false);
    }

    const portBusy = await portListening(opts.port);
    await timed("port-precheck", `drill port ${opts.port} free before boot`, async () =>
      portBusy ? { result: "FAIL", detail: `port ${opts.port} already listening — refusing to boot over a live daemon` } : { detail: `127.0.0.1:${opts.port} free` });

    // Boot the real daemon against the RESTORED home only.
    let buffer = "";
    getBuffer = () => buffer;
    const bootStart = Date.now();
    child = spawn(process.execPath, [DAEMON_ENTRY, "http://localhost:3000", "--no-open"], {
      cwd: REPO_DIR,
      env: {
        PATH: process.env.PATH || "",
        HOME: os.homedir(),
        TMPDIR: os.tmpdir(),
        WINKIT_HOME: restoredHome,
        WINKIT_PORT: String(opts.port),
        WINKIT_HOST: "127.0.0.1",
        WINKIT_DEFER_DOCKER_START: "1",
        WINKIT_NO_AUTO_DOCKER: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let childExited = null;
    child.on("exit", (code, signal) => { childExited = { code, signal }; });
    const append = (d) => { buffer = (buffer + d.toString()).slice(-131072); };
    child.stdout.on("data", append);
    child.stderr.on("data", append);

    await timed("boot-ping", "boot restored daemon, GET /ping {winkit:true}", async () => {
      const health = await pollHealth({ port: opts.port, timeoutMs: opts.timeout * 1000, intervalMs: 250 });
      report.daemon.pingAttempts = health.attempts;
      report.daemon.version = health.body?.version || null;
      report.durationsMs.bootToPing = Date.now() - bootStart;
      if (health.ok) return { detail: `ping OK in ${report.durationsMs.bootToPing}ms (attempt ${health.attempts}), version=${health.body.version}` };
      const tail = sanitize(buffer.trim().split("\n").slice(-3).join(" | "));
      return { result: "FAIL", detail: `no /ping within ${opts.timeout}s (attempts=${health.attempts}, last=${health.lastError}; childExited=${JSON.stringify(childExited)}; tail: ${tail || "(no output)"})` };
    });

    await timed("runs-gated", "GET /runs unauthenticated (401 gated = PASS-note, 200 = PASS)", async () => {
      const res = await fetch(`http://127.0.0.1:${opts.port}/runs`).catch((e) => { throw new Error(`connection failed: ${e.message}`); });
      report.runs.unauthStatus = res.status;
      await res.text().catch(() => "");
      if (res.status === 401) return { result: "PASS", detail: "401 without auth — alive but gated (expected)" };
      if (res.status === 200) return { detail: "200 without auth (unexpectedly open, but alive)" };
      return { result: "FAIL", detail: `unexpected status ${res.status}` };
    });

    await timed("pair-probe", "pairing write-probe into RESTORED home (stdout code)", async () => {
      const code = await waitForPairCode(getBuffer, Math.min(10000, opts.timeout * 1000));
      if (!code) return { result: "FAIL", detail: "no #pair= code seen in daemon stdout before timeout" };
      const res = await fetch(`http://127.0.0.1:${opts.port}/auth/pair`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const body = await res.json().catch(() => null);
      if (res.status !== 200 || !body || typeof body.token !== "string") {
        return { result: "FAIL", detail: `POST /auth/pair -> ${res.status} ${body?.error ? `(${sanitize(body.error)})` : "(no token issued)"}` };
      }
      pairToken = body.token; // memory only — never written to the report
      const after = sessionStats(path.join(restoredHome, "sessions.json"));
      report.pairing = { method: body.method || null, sessionsBefore: restoredSessions0.count, sessionsAfter: after.present ? after.count : null };
      const delta = after.present ? after.count - restoredSessions0.count : null;
      return delta === 1
        ? { detail: `paired (method=${body.method || "?"}); restored sessions.json count ${restoredSessions0.count} -> ${after.count} (+1, counts only)` }
        : { result: "FAIL", detail: `paired but restored sessions count ${restoredSessions0.count} -> ${after.present ? after.count : "(missing)"} (expected +1)` };
    }, false);

    await timed("runs-auth", "GET /runs with paired token against restored journals", async () => {
      if (!pairToken) return { result: "NOTE", detail: "skipped — pairing probe did not issue a token" };
      const res = await fetch(`http://127.0.0.1:${opts.port}/runs`, { headers: { authorization: `Bearer ${pairToken}` } });
      const body = await res.json().catch(() => null);
      report.runs.authStatus = res.status;
      report.runs.authRunCount = body && Array.isArray(body.runs) ? body.runs.length : null;
      return res.status === 200 && Array.isArray(body?.runs)
        ? { detail: `200, ${body.runs.length} run(s) listed from restored home` }
        : { result: "FAIL", detail: `GET /runs (auth) -> ${res.status}` };
    }, false);

    await timed("shutdown", "SIGTERM daemon, assert exit", async () => {
      try { child.kill("SIGTERM"); } catch {}
      const exit = await waitExit(child, 8000);
      report.daemon.exitCode = exit.code;
      report.daemon.exitSignal = exit.signal;
      await sleep(150); // let the OS release the listen socket
      if (exit.escalated) {
        const gone = child.exitCode !== null || child.signalCode !== null;
        return gone
          ? { result: "NOTE", detail: "did not exit on SIGTERM within 8s; SIGKILL sent, process gone" }
          : { result: "FAIL", detail: "daemon still running after SIGTERM + SIGKILL" };
      }
      return { detail: `exited (code=${exit.code}, signal=${exit.signal || "none"})` };
    });

    await timed("port-free", "drill port free after shutdown", async () => {
      const deadline = Date.now() + 5000;
      let listening = await portListening(opts.port);
      while (listening && Date.now() < deadline) {
        await sleep(200);
        listening = await portListening(opts.port);
      }
      return listening ? { result: "FAIL", detail: `127.0.0.1:${opts.port} still listening after shutdown` } : { detail: "connection refused — port free" };
    });
  } catch (e) {
    if (!(e instanceof Halt)) {
      step("drill-error", "unexpected drill error", "FAIL", 0, String(e && e.message ? e.message : e));
    }
  } finally {
    // Always stop the drill daemon before touching temp state.
    if (child && child.exitCode === null && !child.signalCode) {
      try { child.kill("SIGTERM"); } catch {}
      const exit = await waitExit(child, 3000).catch(() => ({ escalated: true }));
      if (exit.escalated && child.exitCode === null && !child.signalCode) {
        try { child.kill("SIGKILL"); } catch {}
      }
    }
    if (preHashes && tempRoot) {
      const postHashes = criticalHashes(opts.home);
      report.postCritical = postHashes;
      const changed = CRITICAL_JSON.filter((name) => {
        const a = preHashes[name];
        const b = postHashes[name];
        return a.present !== b.present || (a.present && a.sha256 !== b.sha256);
      });
      const snapshotsDir = path.join(opts.home, "snapshots");
      const snapshotsTouchedByDrill = fs.existsSync(snapshotsDir) && fs.readdirSync(snapshotsDir).some((n) => n.includes("winkit38"));
      step("original-unchanged", "real-home critical files byte-identical pre/post drill", changed.length === 0 && !snapshotsTouchedByDrill ? "PASS" : "FAIL", 0,
        changed.length ? `CHANGED during drill: ${changed.join(", ")}` : snapshotsTouchedByDrill ? "drill snapshot leaked into real home snapshots/" : "critical files unchanged; real home read-only throughout");
    }
    if (tempRoot) {
      if (!opts.keepTemp) {
        try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch { /* verified below */ }
      }
      const removed = !fs.existsSync(tempRoot);
      report.cleanup = { tempRoot, removed, kept: !!opts.keepTemp };
      step("cleanup", "temp dirs removed and verified gone", removed || opts.keepTemp ? "PASS" : "FAIL", 0,
        opts.keepTemp ? `kept via --keep-temp: ${tempRoot}` : removed ? `${tempRoot} gone` : `${tempRoot} STILL EXISTS`);
    }
  }
  for (const s of steps) report.durationsMs[s.id] = s.ms;
  report.durationsMs.total = Date.now() - t0;
  report.ok = steps.every((s) => s.ok);
  return report;
}

function printHuman(report) {
  console.log(`WINKIT BOOT DRILL 38 — ${report.ok ? "PASS" : "FAIL"}`);
  console.log(`home: ${report.home}  drill port: ${report.port}`);
  if (report.snapshot) console.log(`snapshot: ${report.snapshot.files} files, ${report.snapshot.bytes} bytes -> ${report.snapshotDir}`);
  console.log(`recovery clock: snapshot+verify+restore+boot-to-ping = ${report.durationsMs.bootToPing !== undefined ? `${(report.durationsMs.snapshot || 0) + (report.durationsMs.verify || 0) + (report.durationsMs.restore || 0) + report.durationsMs.bootToPing}ms` : "(boot not reached)"}; drill total ${report.durationsMs.total}ms`);
  console.log("steps: step | result | ms | detail");
  for (const s of report.steps) console.log(`  ${s.id.padEnd(24)} ${s.result.padEnd(4)} ${String(s.ms).padStart(6)}ms  ${s.detail}`);
  if (report.state?.sessions) console.log(`state: sessions=${report.state.sessions.present ? report.state.sessions.count : "(absent)"} autonomous=${report.state.autonomous?.present ? "present" : "absent"} scheduler=${report.state.scheduler?.present ? "present" : "absent"}`);
  if (report.pairing) console.log(`pairing: sessions ${report.pairing.sessionsBefore} -> ${report.pairing.sessionsAfter} in restored home (counts only)`);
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
  if (opts.help) {
    console.log(HELP);
    return 0;
  }
  return runDrill(opts).then((report) => {
    if (opts.json) console.log(JSON.stringify(report, null, 2));
    else printHuman(report);
    return report.ok ? 0 : 1;
  });
}

const isMain = (() => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  main().then((code) => { process.exitCode = code; }).catch((e) => {
    console.error(sanitize(String(e && e.stack ? e.stack : e)));
    process.exitCode = 1;
  });
}
