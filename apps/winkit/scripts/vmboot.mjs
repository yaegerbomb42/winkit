#!/usr/bin/env node
// BUILDER-77 — VM boot drill: the last unproven layer of the recovery chain.
//
//   PREFLIGHT (gate, always first): docker CLI reachable, docker daemon
//     reachable, the EXACT VM image the current daemon would use present
//     locally (tag computed via the daemon's own exportVmContext), drill
//     port free, ≥2GiB free disk, daemon entry + compose chain present.
//     Exact image absent ⇒ verdict SKIP-NO-IMAGE and STOP — this drill
//     NEVER builds or pulls a VM image.
//   FULL DRILL (only on GO):
//     compose a restored home via BUILDER-71 as a subprocess
//       (16 snapshot + 46 core + 42 workspaces → bundle → wipe → import →
//        compose; 71 is reused whole, its report/tempRoot consumed here)
//     → pre-seed workspace `drill77` (marker file; the daemon lazily creates
//       workspace dirs on ws(id) access — there is no create-workspace route)
//     → boot the real daemon on the composed home WITHOUT
//       WINKIT_DEFER_DOCKER_START (and with WINKIT_NO_PREBUILT_VM_IMAGE=1 so
//       a vanished image cannot trigger a pull either; the NDJSON stream is
//       watched for pull/build frames and aborted if they appear)
//     → pair via stdout code → POST /workspaces/drill77/vm/start (the real
//       route) → poll `docker inspect winkit-vm-drill77` → exec probe in VM
//       → /ping again → cleanup: `docker rm -f winkit-vm-drill77` ONLY
//       (exact name, inspect-verified), daemon SIGTERM, temps removed.
//   winkit-vm-default (and every other container) is inspected before/after
//   and must be identical. No prune commands anywhere. No image builds.
//
//   node scripts/vmboot.mjs --preflight-only
//   node scripts/grandrestore.mjs is run as a subprocess by the full drill.
//
// Exit codes: preflight GO/SKIP-NO-IMAGE 0 · NO-GO 1 · drill PASS/SKIP 0 ·
//             drill FAIL 1 · usage 2. See sprint/77-vmboot.md.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { hashFile, pollHealth } from "./update.mjs";
import { CRITICAL_JSON } from "./backupdrill.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_DIR = path.resolve(SCRIPT_DIR, "..");
const DAEMON_ENTRY = path.join(REPO_DIR, "public", "winkit.mjs");
const SCRIPT_71 = path.join(SCRIPT_DIR, "grandrestore.mjs");
export const MIN_FREE_BYTES = 2 * 1024 * 1024 * 1024;
export const IMAGE_TAG_RE = /^winkit-vm:[0-9a-f]{10}$/;
export const PREBUILT_TAG_RE = /^ghcr\.io\/yaegerbomb42\/winkit-desktop:[0-9a-f]{10}$/;
export const DRILL_WORKSPACE = "drill77";
export const DRILL_CONTAINER = "winkit-vm-drill77";
export const DRILL_MARKER = "drill77 workspace marker";
export const DRILL_ONLY_PASSPHRASE = "drill-only-passphrase-not-a-secret-do-not-use-for-real-backups";

/* ---------------- CLI ---------------- */

export function parseArgs(argv = []) {
  for (const tok of argv) {
    if (tok === "--passphrase" || tok.startsWith("--passphrase=")) {
      throw new Error("--passphrase on argv is refused (visible in `ps`); the drill passphrase comes from WINKIT_BACKUP_PASSPHRASE or the labeled drill-only default");
    }
  }
  const opts = { preflightOnly: false, home: path.join(os.homedir(), ".winkit"), port: 17995, vmTimeoutSec: 600, timeout: 20, json: false, keepTemp: false, tempRoot: undefined, help: false };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    let flag = raw;
    let inline;
    if (raw.startsWith("--") && raw.includes("=")) { flag = raw.slice(0, raw.indexOf("=")); inline = raw.slice(raw.indexOf("=") + 1); }
    const value = () => { if (inline !== undefined) return inline; if (i + 1 >= argv.length) throw new Error(`missing value for ${flag}`); return argv[++i]; };
    const expand = (p) => (p === "~" ? os.homedir() : p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p);
    switch (flag) {
      case "-h": case "--help": opts.help = true; break;
      case "--json": opts.json = true; break;
      case "--preflight-only": opts.preflightOnly = true; break;
      case "--keep-temp": opts.keepTemp = true; break;
      case "--home": opts.home = path.resolve(expand(String(value()))); break;
      case "--temp-root": opts.tempRoot = path.resolve(expand(String(value()))); break;
      case "--port": { const n = Number(value()); if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`--port must be 1-65535, got: ${n}`); opts.port = n; break; }
      case "--timeout": { const n = Number(value()); if (!Number.isFinite(n) || n <= 0) throw new Error(`--timeout must be positive seconds, got: ${n}`); opts.timeout = n; break; }
      case "--vm-timeout-sec": { const n = Number(value()); if (!Number.isFinite(n) || n <= 0) throw new Error(`--vm-timeout-sec must be positive, got: ${n}`); opts.vmTimeoutSec = n; break; }
      default: throw new Error(`unknown flag: ${raw} (try --help)`);
    }
  }
  return opts;
}

const HELP = `Winkit VM boot drill (BUILDER-77).

Usage:
  node scripts/vmboot.mjs --preflight-only
  node scripts/vmboot.mjs [--home H] [--port N] [--vm-timeout-sec S] [--json]

Preflight gates (docker CLI/daemon, exact local VM image, port, disk) run
first; the full drill only proceeds on GO. Exact image absent =>
SKIP-NO-IMAGE (this tool never builds or pulls VM images, never prunes).
Full drill composes a home via scripts/grandrestore.mjs (subprocess),
boots the daemon without Docker-defer, pairs, starts winkit-vm-drill77 via
POST /workspaces/drill77/vm/start, exec-probes it, then removes ONLY that
exact container. See sprint/77-vmboot.md.`;

/* ---------------- runners / probes ---------------- */

export function defaultRunner(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: opts.timeoutMs || 10000, maxBuffer: 4 * 1024 * 1024, env: opts.env });
  return {
    ok: !r.error && r.status === 0,
    code: r.error ? -1 : r.status,
    out: String(r.stdout || "").trim(),
    err: String(r.stderr || r.error?.message || "").trim(),
  };
}

export function portListening(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host });
    const done = (v) => { sock.destroy(); resolve(v); };
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
    sock.setTimeout(600, () => done(false));
  });
}

export function diskFreeBytes(dir) {
  const st = fs.statfsSync(dir);
  return Number(st.bsize) * Number(st.bfree);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sanitize(text) {
  return String(text || "").replace(/#pair=[A-Za-z0-9_-]+/g, "#pair=<redacted>");
}

/* ---------------- preflight ---------------- */

export async function runChecks(deps) {
  const checks = [];
  const add = (id, result, detail) => checks.push({ id, result, detail });
  const run = deps.run;
  let dockerCliOk = false;
  let dockerDaemonOk = false;
  let images = [];

  const cli = await run("docker", ["--version"], { timeoutMs: 8000 });
  dockerCliOk = !!cli?.ok;
  add("docker-cli", dockerCliOk ? "GO" : "NO-GO", dockerCliOk ? (cli.out.split("\n")[0] || "docker present") : `docker CLI unavailable (${cli?.err || "spawn failed"})`);

  if (dockerCliOk) {
    const info = await run("docker", ["info", "--format", "{{.ServerVersion}}"], { timeoutMs: 10000 });
    dockerDaemonOk = !!info?.ok;
    add("docker-daemon", dockerDaemonOk ? "GO" : "NO-GO", dockerDaemonOk ? `server ${info.out.split("\n")[0]}` : `docker daemon unreachable (${(info?.err || "").slice(0, 120)})`);
  } else {
    add("docker-daemon", "NO-GO", "skipped — no docker CLI");
  }

  if (dockerDaemonOk) {
    const list = await run("docker", ["images", "--format", "{{.Repository}}:{{.Tag}}"], { timeoutMs: 15000 });
    images = list?.ok ? list.out.split("\n").map((s) => s.trim()).filter(Boolean) : [];
    const expected = deps.expectedImage;
    if (!expected) {
      add("vm-image", "NO-GO", `could not compute expected IMAGE tag (${deps.expectedImageError || "unknown"}) — refusing to guess`);
    } else if (images.includes(expected)) {
      add("vm-image", "GO", `exact local image present: ${expected}`);
    } else {
      const matching = images.filter((i) => IMAGE_TAG_RE.test(i) || PREBUILT_TAG_RE.test(i));
      add("vm-image", "SKIP", `exact image ${expected} absent locally (matching tags: ${matching.join(", ") || "none"}); daemon would pull/build — STOP, never build in this drill`);
    }
  } else {
    add("vm-image", "SKIP", "skipped — docker daemon unreachable");
  }

  const freePort = await deps.portFree(deps.port);
  add("port-free", freePort ? "GO" : "NO-GO", freePort ? `127.0.0.1:${deps.port} free` : `127.0.0.1:${deps.port} already listening`);

  // The daemon's host secret bridge binds 127.0.0.1:8787 when a VM starts;
  // a live daemon elsewhere owning it would collide with the drill daemon.
  const bridgeFree = await deps.portFree(8787);
  add("secret-bridge-port", bridgeFree ? "GO" : "NO-GO", bridgeFree ? "127.0.0.1:8787 free" : "127.0.0.1:8787 already listening (another daemon's secret bridge?) — VM start would collide");

  let freeBytes = null;
  try { freeBytes = deps.diskFreeBytes(deps.diskPath); } catch { freeBytes = null; }
  const minFree = deps.minFreeBytes ?? MIN_FREE_BYTES;
  add("disk-space", freeBytes !== null && freeBytes >= minFree ? "GO" : "NO-GO", freeBytes !== null ? `${freeBytes} bytes free at ${deps.diskPath} (need ≥ ${minFree})` : `could not statfs ${deps.diskPath}`);

  add("daemon-entry", fs.existsSync(deps.daemonEntry) ? "GO" : "NO-GO", deps.daemonEntry);
  const missingScripts = Object.entries(deps.chainScripts || {}).filter(([, p]) => !fs.existsSync(p)).map(([n]) => n);
  add("compose-chain", missingScripts.length ? "NO-GO" : "GO", missingScripts.length ? `missing: ${missingScripts.join(", ")}` : Object.keys(deps.chainScripts || {}).join(", "));

  let verdict = "GO";
  if (checks.some((c) => c.result === "NO-GO")) verdict = "NO-GO";
  else if (checks.some((c) => c.result === "SKIP" && c.id === "vm-image")) verdict = "SKIP-NO-IMAGE";
  else if (checks.some((c) => c.result === "SKIP")) verdict = "NO-GO";
  return { verdict, checks, expectedImage: deps.expectedImage || null, imagesFound: images.filter((i) => IMAGE_TAG_RE.test(i) || PREBUILT_TAG_RE.test(i)) };
}

async function computeExpectedImage(tempBase) {
  const ctxDir = fs.mkdtempSync(path.join(tempBase, "winkit77-imgctx-"));
  try {
    const daemon = await import(path.join(REPO_DIR, "public", "winkit.mjs"));
    return daemon.exportVmContext(ctxDir);
  } finally {
    fs.rmSync(ctxDir, { recursive: true, force: true });
  }
}

/* ---------------- container helpers (exact-name only) ---------------- */

export function parseInspectJson(out) {
  try {
    const arr = JSON.parse(out);
    const o = Array.isArray(arr) ? arr[0] : arr;
    if (!o || typeof o !== "object") return null;
    return {
      exists: true,
      id: o.Id || null,
      name: String(o.Name || "").replace(/^\//, ""),
      status: o.State?.Status || null,
      running: !!o.State?.Running,
      paused: !!o.State?.Paused,
      labels: o.Config?.Labels || {},
      image: o.Config?.Image || o.Image || null,
    };
  } catch {
    return null;
  }
}

export async function inspectContainer(runner, name) {
  const r = await runner("docker", ["inspect", name], { timeoutMs: 10000 });
  if (!r?.ok) return { exists: false, id: null, name, status: null, running: false, paused: false, labels: {}, image: null };
  return parseInspectJson(r.out) || { exists: false, id: null, name, status: null, running: false, paused: false, labels: {}, image: null };
}

export function summarizeContainer(ins) {
  if (!ins?.exists) return { exists: false };
  return { exists: true, id: ins.id, name: ins.name, status: ins.status, running: ins.running, paused: ins.paused };
}

export async function listWinkitContainers(runner) {
  const r = await runner("docker", ["ps", "-a", "--filter", "name=winkit-vm", "--format", "{{.Names}}|{{.Status}}|{{.ID}}"], { timeoutMs: 15000 });
  if (!r?.ok) return [];
  return r.out.split("\n").map((s) => s.trim()).filter(Boolean).map((line) => {
    const [name, status, id] = line.split("|");
    return { name, status, id };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * HARD RULE: removes ONLY winkit-vm-drill77, and only after inspect proves
 * the container's name is exactly that and its workspace label is drill77.
 * Any mismatch refuses. Never prunes, never touches other containers.
 */
export async function removeExactDrillContainer(runner) {
  const ins = await inspectContainer(runner, DRILL_CONTAINER);
  if (!ins.exists) return { removed: false, alreadyGone: true, inspected: summarizeContainer(ins) };
  const labelOk = ins.labels?.["com.winkit.workspace"] === DRILL_WORKSPACE;
  if (ins.name !== DRILL_CONTAINER || !labelOk) {
    throw new Error(`refusing rm: inspect name=${ins.name} labels=${JSON.stringify(ins.labels)} (expected exact ${DRILL_CONTAINER} with com.winkit.workspace=${DRILL_WORKSPACE})`);
  }
  const r = await runner("docker", ["rm", "-f", DRILL_CONTAINER], { timeoutMs: 60000 });
  if (!r?.ok) throw new Error(`docker rm -f ${DRILL_CONTAINER} failed: ${(r?.err || "").slice(0, 200)}`);
  const after = await inspectContainer(runner, DRILL_CONTAINER);
  if (after.exists) throw new Error(`docker rm -f ${DRILL_CONTAINER} reported ok but container still exists`);
  return { removed: true, alreadyGone: false, id: ins.id, inspected: summarizeContainer(ins) };
}

export async function execInDrillVm(runner, script) {
  return runner("docker", ["exec", DRILL_CONTAINER, "sh", "-c", script], { timeoutMs: 30000 });
}

/* ---------------- full drill ---------------- */

class Halt extends Error {
  constructor(stepId) { super(`halted at ${stepId}`); this.stepId = stepId; }
}

function run71Compose({ home, port71, passphrase, timeoutMs = 300000 }) {
  const r = spawnSync(process.execPath, [SCRIPT_71, "--json", "--keep-temp", "--port", String(port71), "--home", home], {
    cwd: REPO_DIR,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, WINKIT_BACKUP_PASSPHRASE: passphrase },
  });
  if (r.error) throw new Error(`71 compose spawn failed: ${r.error.message}`);
  let report71;
  try {
    report71 = JSON.parse(r.stdout);
  } catch {
    throw new Error(`71 compose exit ${r.status}, non-JSON output tail: ${sanitize(String(r.stdout || "").slice(-300))}`);
  }
  if (r.status !== 0 || !report71.ok) {
    const failed = (report71.steps || []).filter((s) => s.result === "FAIL").map((s) => s.id).join(", ");
    throw new Error(`71 compose drill failed (exit ${r.status}): ${failed || "unknown"}`);
  }
  return report71;
}

async function vmStartViaDaemon({ port, token, timeoutMs, onLogLine }) {
  const ac = new AbortController();
  let abortedForBuild = false;
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const frames = [];
  try {
    const res = await fetch(`http://127.0.0.1:${port}/workspaces/${DRILL_WORKSPACE}/vm/start`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: "{}",
      signal: ac.signal,
    });
    if (!res.body) return { ok: false, detail: `vm/start HTTP ${res.status} (no NDJSON stream)`, frames, abortedForBuild };
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    let ready = null;
    let errorFrame = null;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line || line.startsWith(":")) continue;
        let fr;
        try { fr = JSON.parse(line); } catch { continue; }
        frames.push(fr.type || "?");
        if (fr.type === "log" && fr.line) {
          onLogLine?.(fr.line);
          if (/Pulling prebuilt|building|^#\d+\s|docker build|Successfully built/i.test(fr.line) && !ready) {
            abortedForBuild = true;
            ac.abort();
            break;
          }
        }
        if (fr.type === "ready") ready = fr;
        if (fr.type === "error") errorFrame = fr;
      }
      if (ready || errorFrame || abortedForBuild) {
        try { await reader.cancel(); } catch {}
        break;
      }
    }
    if (abortedForBuild) return { ok: false, abortedForBuild: true, detail: "daemon attempted image pull/build during vm/start — drill aborted (exact-image guarantee violated)", frames, ready, errorFrame };
    if (ready) return { ok: true, ready, frames, abortedForBuild: false };
    if (errorFrame) return { ok: false, detail: `vm/start error frame: ${sanitize(errorFrame.message || errorFrame.error || JSON.stringify(errorFrame).slice(0, 200))}`, frames, ready, errorFrame, abortedForBuild: false };
    return { ok: false, detail: `vm/start stream ended without ready frame (HTTP ${res.status}, frames=${frames.join(",") || "none"})`, frames, ready, errorFrame, abortedForBuild: false };
  } catch (e) {
    const aborted = e?.name === "AbortError";
    return {
      ok: false,
      abortedForBuild,
      timedOut: aborted && !abortedForBuild,
      detail: abortedForBuild ? "aborted: daemon attempted image pull/build" : aborted ? `vm/start timed out after ${timeoutMs}ms` : `vm/start request failed: ${e.message}`,
      frames,
      ready: null,
      errorFrame: null,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function runVmDrill(opts = {}, deps = {}) {
  const home = path.resolve(opts.home || path.join(os.homedir(), ".winkit"));
  const port = opts.port || 17995;
  const timeoutSec = opts.timeout || 20;
  const vmTimeoutSec = opts.vmTimeoutSec || 600;
  const passphrase = opts.passphrase || process.env.WINKIT_BACKUP_PASSPHRASE || DRILL_ONLY_PASSPHRASE;
  const passphraseSource = opts.passphrase ? "caller-supplied (test)" : process.env.WINKIT_BACKUP_PASSPHRASE ? "env:WINKIT_BACKUP_PASSPHRASE" : "DRILL-ONLY default (not a secret; bundle deleted with drill)";
  const runner = deps.run || defaultRunner;
  const steps = [];
  const report = {
    ok: false,
    verdict: "FAIL",
    drill: "winkit-vm-boot-77",
    home,
    port,
    vmTimeoutSec,
    passphraseSource,
    preflight: null,
    container: { name: DRILL_CONTAINER, id: null, transitions: [], execOutput: null, removed: false },
    defaultBefore: null,
    defaultAfter: null,
    containersBefore: null,
    containersAfter: null,
    durationsMs: {},
    steps,
    daemonLogTail: [],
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
  let child = null;
  let buffer = "";
  let temp71 = null;
  let homeR = null;
  let containerMayExist = false;
  let containerRemoved = false;
  let preflightDone = false;
  try {
    // Baseline container state BEFORE anything else (read-only inspect), so the
    // finally-block comparison is valid even on the SKIP/NO-GO early-exit paths.
    report.defaultBefore = summarizeContainer(await inspectContainer(runner, "winkit-vm-default").catch(() => ({ exists: false })));
    report.containersBefore = await listWinkitContainers(runner).catch(() => []);

    // ---- Preflight gate (nothing mutating runs before GO) ----
    let expectedImage = deps.expectedImage || null;
    let expectedImageError = deps.expectedImageError || null;
    if (!expectedImage && deps.expectedImage !== null) {
      try { expectedImage = await computeExpectedImage(opts.tempRoot || os.tmpdir()); }
      catch (e) { expectedImageError = String(e && e.message ? e.message : e); }
    }
    const pf = await runChecks({
      run: runner,
      portFree: deps.portFree || (async (p) => !(await portListening(p))),
      diskFreeBytes: deps.diskFreeBytes || ((d) => diskFreeBytes(d)),
      expectedImage,
      expectedImageError,
      port,
      diskPath: opts.tempRoot || os.tmpdir(),
      daemonEntry: DAEMON_ENTRY,
      chainScripts: {
        "71": SCRIPT_71,
        "46": path.join(SCRIPT_DIR, "corebackup.mjs"),
        "16": path.join(SCRIPT_DIR, "update.mjs"),
        "42": path.join(SCRIPT_DIR, "wsbackup.mjs"),
        "58": path.join(SCRIPT_DIR, "encbundle.mjs"),
      },
    });
    report.preflight = pf;
    preflightDone = true;
    const pfDetail = pf.checks.map((c) => `${c.id}=${c.result}`).join(", ");
    if (pf.verdict !== "GO") {
      step("preflight", pf.verdict === "SKIP-NO-IMAGE" ? "SKIP" : "FAIL", Date.now() - t0, `${pf.verdict}: ${pfDetail}; expected image ${pf.expectedImage || "?"}`);
      report.verdict = pf.verdict;
      throw new Halt("preflight"); // finally still records default-untouched/cleanup; verdict preserved below
    }
    step("preflight", "PASS", Date.now() - t0, `GO (${pfDetail}); exact image ${pf.expectedImage}`);

    // ---- Compose via BUILDER-71 subprocess (kept temps: homeR is ours to boot) ----
    const port71 = port + 1;
    await timed("compose71", async () => {
      if (await portListening(port71)) return { result: "FAIL", detail: `71-chain drill port ${port71} busy — cannot compose` };
      const r71 = run71Compose({ home, port71, passphrase });
      temp71 = r71.tempRoot;
      homeR = path.join(temp71, "homeR");
      report.compose71 = { ok: r71.ok, tempRoot: temp71, counts: r71.counts || null, recoveryMs: r71.durationsMs?.recoveryClock || null };
      return fs.existsSync(homeR)
        ? { detail: `71 chain PASS (recovery ${r71.durationsMs?.recoveryClock}ms inside 71); composed home at temp homeR` }
        : { result: "FAIL", detail: `71 reported ok but homeR missing at ${homeR}` };
    });

    await timed("preseed-drill77", async () => {
      const wsDir = path.join(homeR, "workspaces", DRILL_WORKSPACE);
      fs.mkdirSync(wsDir, { recursive: true });
      fs.writeFileSync(path.join(wsDir, "DRILL77.md"), `${DRILL_MARKER}\nseeded by scripts/vmboot.mjs before boot (daemon lazily creates workspace dirs on ws() access; no create-workspace route exists in the router)\n`);
      return { detail: `pre-seeded ${wsDir}/DRILL77.md in composed home (no create-workspace API found; ws(id) adopts pre-seeded dirs)` };
    });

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
        // Intentionally NO WINKIT_DEFER_DOCKER_START: the whole point is a real VM boot.
        WINKIT_NO_PREBUILT_VM_IMAGE: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const append = (d) => { buffer = (buffer + d.toString()).slice(-131072); };
    child.stdout.on("data", append);
    child.stderr.on("data", append);

    await timed("boot-ping", async () => {
      const health = await pollHealth({ port, timeoutMs: timeoutSec * 1000, intervalMs: 250 });
      report.durationsMs.bootToPing = Date.now() - bootStart;
      return health.ok
        ? { detail: `ping OK version=${health.body.version} in ${report.durationsMs.bootToPing}ms (no Docker-defer)` }
        : { result: "FAIL", detail: `no /ping in ${timeoutSec}s (last=${health.lastError}; tail=${sanitize(buffer.trim().split("\n").slice(-2).join(" | "))})` };
    });

    let pairToken = null;
    await timed("pair", async () => {
      const deadline = Date.now() + 10000;
      let code = null;
      while (!code && Date.now() < deadline) {
        const m = buffer.match(/#pair=([A-Za-z0-9_-]{16,})/);
        if (m) code = m[1];
        else await sleep(100);
      }
      if (!code) return { result: "FAIL", detail: "no pairing code in daemon stdout" };
      const res = await fetch(`http://127.0.0.1:${port}/auth/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) });
      const body = await res.json().catch(() => null);
      if (res.status === 200 && body?.token) {
        pairToken = body.token;
        return { detail: `paired via stdout code (method=${body.method || "?"})` };
      }
      return { result: "FAIL", detail: `POST /auth/pair -> ${res.status}` };
    });

    await timed("container-absent-check", async () => {
      const existing = await inspectContainer(runner, DRILL_CONTAINER);
      return existing.exists
        ? { result: "FAIL", detail: `pre-existing container ${DRILL_CONTAINER} id=${existing.id} status=${existing.status} — refusing to touch a container this drill did not create; inspect manually` }
        : { detail: "no pre-existing winkit-vm-drill77 container" };
    });

    const vmDeadline = Date.now() + vmTimeoutSec * 1000;
    await timed("vm-start", async () => {
      containerMayExist = true;
      const logLines = [];
      const started = Date.now();
      const r = await vmStartViaDaemon({
        port,
        token: pairToken,
        timeoutMs: Math.max(1000, vmDeadline - Date.now()),
        onLogLine: (line) => { logLines.push(line); report.daemonLogTail = [...logLines.slice(-5)].map((l) => sanitize(l)); },
      });
      report.vmStart = { ok: r.ok, abortedForBuild: !!r.abortedForBuild, timedOut: !!r.timedOut, frames: r.frames, detail: r.detail || null, elapsedMs: Date.now() - started };
      if (r.ok) return { detail: `ready frame in ${Date.now() - started}ms (action=${r.ready?.action || "?"}, frames=${r.frames.join(",")})` };
      return { result: "FAIL", detail: r.detail || "vm/start failed" };
    });

    await timed("poll-running", async () => {
      const transitions = [];
      let last = null;
      let found = null;
      while (Date.now() < vmDeadline) {
        const ins = await inspectContainer(runner, DRILL_CONTAINER);
        const state = ins.exists ? `${ins.status}${ins.paused ? "(paused)" : ""}` : "absent";
        if (state !== last) { transitions.push(state); last = state; }
        if (ins.exists && !report.container.id) report.container.id = ins.id;
        if (ins.exists && ins.running) { found = ins; break; }
        await sleep(2000);
      }
      report.container.transitions = transitions;
      if (found) report.container.id = found.id;
      return found
        ? { detail: `running (id=${found.id?.slice(0, 12)}…, transitions: ${transitions.join(" → ")})` }
        : { result: "FAIL", detail: `container not running by deadline (transitions: ${transitions.join(" → ") || "never observed"}, log tail: ${report.daemonLogTail.join(" | ") || "(none)"})` };
    });

    await timed("exec-probe", async () => {
      const r = await execInDrillVm(runner, `hostname; cat /workspace/DRILL77.md`);
      report.container.execOutput = r?.ok ? String(r.out || "").trim().slice(0, 300) : null;
      const ok = r?.ok && report.container.execOutput && report.container.execOutput.includes(DRILL_MARKER);
      return ok
        ? { detail: `docker exec output: ${report.container.execOutput.split("\n").join(" | ")}` }
        : { result: "FAIL", detail: `exec failed or marker missing (exit ok=${r?.ok}, out=${sanitize(r?.out || "").slice(0, 160)}, err=${sanitize(r?.err || "").slice(0, 160)})` };
    }, false);

    await timed("ping-again", async () => {
      const health = await pollHealth({ port, timeoutMs: 10000, intervalMs: 500 });
      return health.ok ? { detail: `daemon still answering /ping (version=${health.body.version}) after VM boot` } : { result: "FAIL", detail: `daemon /ping lost after VM boot (${health.lastError})` };
    }, false);

    await timed("container-cleanup", async () => {
      const r = await removeExactDrillContainer(runner);
      containerRemoved = r.alreadyGone ? true : r.removed;
      report.container.removed = containerRemoved;
      report.container.id = report.container.id || r.id || null;
      return { detail: r.alreadyGone ? "already gone" : `docker rm -f ${DRILL_CONTAINER} ok (id=${r.id?.slice(0, 12)}…), inspect confirms gone` };
    });

    await timed("shutdown", async () => {
      try { child.kill("SIGTERM"); } catch {}
      const exited = await new Promise((resolve) => {
        if (child.exitCode !== null || child.signalCode) return resolve(true);
        const t = setTimeout(() => resolve(false), 8000);
        child.once("exit", () => { clearTimeout(t); resolve(true); });
      });
      if (!exited) { try { child.kill("SIGKILL"); } catch {} }
      await sleep(150);
      const listening = await portListening(port);
      return exited && !listening
        ? { detail: "daemon SIGTERM exit ok, drill port free" }
        : { result: "FAIL", detail: `exit=${exited} portFree=${!listening}` };
    });
  } catch (e) {
    if (!(e instanceof Halt)) step("drill-error", "FAIL", 0, String(e && e.message ? e.message : e));
  } finally {
    // Hard-rule cleanup: exact-name container first (inspect-verified), then daemon.
    if (containerMayExist && !containerRemoved) {
      try {
        const r = await removeExactDrillContainer(runner);
        containerRemoved = true;
        report.container.removed = true;
        report.finalContainerCleanup = r.alreadyGone ? "already gone" : `removed id=${(r.id || "").slice(0, 12)}`;
      } catch (e) {
        report.finalContainerCleanup = `FAILED: ${sanitize(e.message)}`;
      }
    }
    if (child && child.exitCode === null && !child.signalCode) {
      try { child.kill("SIGTERM"); } catch {}
      const exited = await new Promise((resolve) => {
        const t = setTimeout(() => resolve(false), 3000);
        child.once("exit", () => { clearTimeout(t); resolve(true); });
      });
      if (!exited) { try { child.kill("SIGKILL"); } catch {} }
    }
    if (preflightDone) {
      report.defaultAfter = summarizeContainer(await inspectContainer(runner, "winkit-vm-default").catch(() => ({ exists: false })));
      report.containersAfter = await listWinkitContainers(runner).catch(() => []);
      const same = JSON.stringify(report.defaultBefore) === JSON.stringify(report.defaultAfter);
      const drillGone = !(await inspectContainer(runner, DRILL_CONTAINER).catch(() => ({ exists: true }))).exists;
      step("default-untouched", same && drillGone ? "PASS" : "FAIL", 0,
        `winkit-vm-default before=${JSON.stringify(report.defaultBefore)} after=${JSON.stringify(report.defaultAfter)} identical=${same}; drill77 gone=${drillGone}`);
      const changed = CRITICAL_JSON.filter((name) => {
        const f = path.join(home, name);
        const now = fs.existsSync(f) ? hashFile(f) : null;
        return now !== preHashes[name];
      });
      step("original-unchanged", changed.length === 0 ? "PASS" : "FAIL", 0, changed.length ? `CHANGED: ${changed.join(", ")}` : "source-home critical files byte-identical pre/post drill");
    }
    if (temp71 && !opts.keepTemp) {
      try { fs.rmSync(temp71, { recursive: true, force: true }); } catch {}
    }
    const removed = temp71 ? !fs.existsSync(temp71) : true;
    report.cleanup = { temp71, removed, kept: !!opts.keepTemp };
    step("cleanup", removed || opts.keepTemp ? "PASS" : "FAIL", 0, opts.keepTemp ? `kept via --keep-temp: ${temp71}` : removed ? `71 temp root gone` : `${temp71} STILL EXISTS`);
  }
  report.durationsMs.total = Date.now() - t0;
  if (report.verdict === "FAIL" || report.verdict === "NO-GO" || report.verdict === "SKIP-NO-IMAGE") {
    // verdict already set for preflight exits; preserve it through finally steps
  } else {
    report.verdict = steps.every((s) => s.ok) && report.container.removed !== false ? "PASS" : "FAIL";
    if (report.verdict === "PASS" && !report.container.id) report.verdict = "FAIL"; // boot path must have produced a container
  }
  report.ok = report.verdict === "PASS";
  return report;
}

/* ---------------- CLI ---------------- */

function printPreflight(result) {
  console.log(`VM BOOT PREFLIGHT 77 — verdict: ${result.verdict} (expected image: ${result.expectedImage || "?"})`);
  for (const c of result.checks) console.log(`  ${c.result.padEnd(6)} ${c.id.padEnd(14)} ${c.detail}`);
}

function printHuman(report) {
  if (report.preflight && !report.steps.some((s) => s.id !== "preflight")) {
    printPreflight(report.preflight);
    return;
  }
  console.log(`WINKIT VM BOOT DRILL 77 — verdict: ${report.verdict}`);
  console.log(`home: ${report.home}  port: ${report.port}  vmTimeout: ${report.vmTimeoutSec}s  passphrase: ${report.passphraseSource}`);
  if (report.container?.id || report.container?.execOutput) console.log(`container: ${report.container.name} id=${report.container.id ? report.container.id.slice(0, 12) + "…" : "?"} transitions=${(report.container.transitions || []).join(" → ")} removed=${report.container.removed}`);
  if (report.container?.execOutput) console.log(`exec: ${report.container.execOutput.split("\n").join(" | ")}`);
  console.log("steps: step | result | ms | detail");
  for (const s of report.steps) console.log(`  ${s.id.padEnd(24)} ${s.result.padEnd(4)} ${String(s.ms).padStart(5)}ms  ${s.detail}`);
  console.log(`total ${report.durationsMs.total}ms; temp removed=${report.cleanup?.removed}`);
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
    if (opts.preflightOnly) {
      let expectedImage = null;
      let expectedImageError = null;
      try { expectedImage = await computeExpectedImage(opts.tempRoot || os.tmpdir()); }
      catch (e) { expectedImageError = String(e && e.message ? e.message : e); }
      const result = await runChecks({
        run: defaultRunner,
        portFree: async (p) => !(await portListening(p)),
        diskFreeBytes: (d) => diskFreeBytes(d),
        expectedImage,
        expectedImageError,
        port: opts.port,
        diskPath: opts.tempRoot || os.tmpdir(),
        daemonEntry: DAEMON_ENTRY,
        chainScripts: {
          "71": SCRIPT_71,
          "46": path.join(SCRIPT_DIR, "corebackup.mjs"),
          "16": path.join(SCRIPT_DIR, "update.mjs"),
          "42": path.join(SCRIPT_DIR, "wsbackup.mjs"),
          "58": path.join(SCRIPT_DIR, "encbundle.mjs"),
        },
      });
      if (opts.json) console.log(JSON.stringify({ command: "preflight", ...result }, null, 2));
      else printPreflight(result);
      return result.verdict === "NO-GO" ? 1 : 0;
    }
    const report = await runVmDrill({ home: opts.home, port: opts.port, timeout: opts.timeout, vmTimeoutSec: opts.vmTimeoutSec, tempRoot: opts.tempRoot, keepTemp: opts.keepTemp });
    if (opts.json) console.log(JSON.stringify(report, null, 2));
    else printHuman(report);
    return report.verdict === "NO-GO" ? 1 : report.ok || report.verdict === "SKIP-NO-IMAGE" ? 0 : 1;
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
