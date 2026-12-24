#!/usr/bin/env node
// Local Winkit service supervisor: start/stop/status/logs for the daemon and
// the production web server installed by scripts/install.mjs.
//
//   node scripts/local-service.mjs --prefix ~/.winkit start
//   node scripts/local-service.mjs --prefix ~/.winkit status --json
//
// Everything is recorded under <prefix>/service/*.pid (mode 0600, no secrets)
// and logged under <prefix>/logs/. It never writes into the daemon's own
// run/ directory. This is a plain background supervisor, NOT a system
// service: it does not survive a reboot (no launchd/systemd unit is
// installed); re-run `winkit start` after rebooting, or use the compose
// deployment whose containers restart with Docker.

import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readInstallConfig, scrubEnv } from "./lib/install-config.mjs";
import { writeFileAtomicSync } from "./lib/atomic-write.mjs";
export { scrubEnv };

export const DEFAULT_PORT = 7777;
export const DEFAULT_WEB_PORT = 3000;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");

export function parseArgs(argv = []) {
  const out = { prefix: process.env.WINKIT_PREFIX || path.join(os.homedir(), ".winkit"), command: null, json: false, daemonOnly: false, webOnly: false, follow: false, lines: 120, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--prefix") out.prefix = argv[++i];
    else if (a === "--json") out.json = true;
    else if (a === "--daemon-only") out.daemonOnly = true;
    else if (a === "--web-only") out.webOnly = true;
    else if (a === "--follow" || a === "-f") out.follow = true;
    else if (a === "--lines") out.lines = Number(argv[++i]) || 120;
    else if (a === "--help" || a === "-h") out.help = true;
    else if (!a.startsWith("-") && !out.command) out.command = a;
    else throw new Error(`unknown option ${a}`);
  }
  out.prefix = path.resolve(out.prefix.replace(/^~(?=$|\/)/, os.homedir()));
  return out;
}

/* ───────────────────────── context ───────────────────────── */

export function serviceContext(opts = {}) {
  const prefix = path.resolve(opts.prefix || process.env.WINKIT_PREFIX || path.join(os.homedir(), ".winkit"));
  const cfg = readInstallConfig(prefix);
  const sourceDir = path.resolve(opts.source || cfg?.sourceDir || REPO_ROOT);
  return {
    prefix,
    cfg,
    sourceDir,
    daemonScript: path.join(sourceDir, "public", "winkit.mjs"),
    nextBin: path.join(sourceDir, "node_modules", "next", "dist", "bin", "next"),
    daemonPort: Number(cfg?.daemonPort || process.env.WINKIT_PORT || DEFAULT_PORT),
    webPort: Number(cfg?.webPort || process.env.PORT || DEFAULT_WEB_PORT),
    daemonUrl: `http://127.0.0.1:${Number(cfg?.daemonPort || process.env.WINKIT_PORT || DEFAULT_PORT)}`,
    // install.json webUrl is null when no local web was built (helper
    // default): the bar is hosted, so the daemon's own pairing link
    // (WINKIT_APP) must point there, not at a localhost port nothing serves.
    webUrl: cfg && cfg.webUrl === null
      ? "https://winkit.live"
      : cfg?.webUrl || `http://127.0.0.1:${Number(cfg?.webPort || process.env.PORT || DEFAULT_WEB_PORT)}`,
    runner: !!cfg?.runner,
    logDir: path.join(prefix, "logs"),
    serviceDir: path.join(prefix, "service"),
  };
}

/* ───────────────────────── pids ───────────────────────── */

const pidPath = (ctx, name) => path.join(ctx.serviceDir, `${name}.pid`);

export function readPid(ctx, name) {
  try {
    const rec = JSON.parse(fs.readFileSync(pidPath(ctx, name), "utf8"));
    return rec && Number.isInteger(rec.pid) ? rec : null;
  } catch {
    return null;
  }
}

export function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === "EPERM";
  }
}

function ensurePrivateDir(dir) {
  try {
    const st = fs.lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`refusing non-directory/symlinked ${dir}`);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

/** Command line of a pid, or null. Linux /proc, macOS ps. Never throws. */
export function processCommand(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return null;
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean).join(" ");
  } catch { /* not Linux or gone */ }
  try {
    const r = spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" });
    return r.status === 0 ? r.stdout.trim() || null : null;
  } catch {
    return null;
  }
}

/** True only when the live command line actually runs the recorded script. */
export function commandMatchesIdentity(command, script) {
  if (!command || !script) return false;
  return String(command).split(/\s+/).includes(script) || String(command).includes(" " + script + " ") || String(command).endsWith(" " + script);
}

/**
 * Identity check before any kill: pid must be >1, not us, alive, and its
 * command line must run the script recorded in the pid file. A recycled pid
 * belonging to something else is never signalled.
 */
export function verifyPidIdentity(rec, { command = processCommand } = {}) {
  if (!rec || !Number.isInteger(rec.pid) || rec.pid <= 1) return { ok: false, reason: "invalid pid" };
  if (rec.pid === process.pid) return { ok: false, reason: "pid is this process" };
  if (!processAlive(rec.pid)) return { ok: false, reason: "not running" };
  const script = rec.script || null;
  if (!script) return { ok: false, reason: "pid file records no script identity" };
  const cmd = command(rec.pid);
  if (!commandMatchesIdentity(cmd, script)) return { ok: false, reason: "pid now belongs to a different process" };
  return { ok: true };
}

function writePid(ctx, name, rec) {
  ensurePrivateDir(ctx.serviceDir);
  const file = pidPath(ctx, name);
  writeFileAtomicSync(file, JSON.stringify(rec, null, 2) + "\n", { mode: 0o600 });
}

function clearPid(ctx, name) {
  fs.rmSync(pidPath(ctx, name), { force: true });
}

/* ───────────────────────── probes ───────────────────────── */

export async function fetchJson(url, timeoutMs = 1500) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    const j = await r.json().catch(() => null);
    return { ok: r.ok, status: r.status, json: j };
  } catch (e) {
    return { ok: false, status: 0, json: null, error: String(e && e.message ? e.message : e) };
  }
}

export function portOpen(port, host = "127.0.0.1", timeoutMs = 800) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host });
    const done = (v) => {
      s.destroy();
      resolve(v);
    };
    s.setTimeout(timeoutMs, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

export async function daemonHealth(ctx) {
  const ping = await fetchJson(ctx.daemonUrl + "/ping");
  if (!ping.ok || !ping.json || ping.json.winkit !== true) return { up: false, ...ping };
  const health = await fetchJson(ctx.daemonUrl + "/health");
  return { up: true, version: ping.json.version || null, mode: health.json?.mode || null, runner: health.json?.runner ?? null, vmAttach: health.json?.vmAttach ?? null };
}

export async function webHealth(ctx) {
  const r = await fetchJson(ctx.webUrl + "/api/health", 2000);
  return { up: r.ok && r.json?.ok === true, ...r };
}

async function waitFor(fn, timeoutMs, everyMs = 250) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    if (await fn()) return true;
    if (Date.now() >= end) return false;
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

/* ───────────────────────── start / stop ───────────────────────── */

function openLog(ctx, name) {
  ensurePrivateDir(ctx.logDir);
  const file = path.join(ctx.logDir, `${name}.log`);
  try {
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink() || !st.isFile()) throw new Error(`refusing symlinked/non-file log ${file}`);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  const fd = fs.openSync(file, "a", 0o600);
  try {
    fs.fchmodSync(fd, 0o600);
  } catch {}
  return { fd, file };
}

// The web server legitimately needs its own config; everything else
// secret-looking is scrubbed so provider keys in the operator's shell never
// reach daemon/web children (the vault owns provider keys).
const WEB_ENV_ALLOW = ["DATABASE_URL", "ALLOW_SIGNUP", "WINKIT_VPS_URL", "WINKIT_VPS_TOKEN", "WINKIT_VPS_MAX_SLOTS_PER_USER", "WINKIT_VPS_MAX_USERS", "WINKIT_LOCAL_AUTOPAIR"];

function spawnDetached(ctx, name, script, args, env) {
  const { fd } = openLog(ctx, name);
  const child = spawn(process.execPath, [script, ...args], {
    cwd: ctx.sourceDir,
    detached: true,
    stdio: ["ignore", fd, fd],
    env: { ...scrubEnv(process.env, { allow: name === "web" ? WEB_ENV_ALLOW : [] }), ...env },
  });
  child.unref();
  fs.closeSync(fd);
  writePid(ctx, name, { pid: child.pid, startedAt: new Date().toISOString(), cmd: path.basename(script), script, port: name === "daemon" ? ctx.daemonPort : ctx.webPort });
  return child.pid;
}

export async function startDaemon(ctx) {
  const health = await daemonHealth(ctx);
  if (health.up) return { ok: true, already: true, detail: `daemon already running (${health.version || "version unknown"})` };
  if (await portOpen(ctx.daemonPort)) return { ok: false, detail: `port ${ctx.daemonPort} is already used by another process` };
  if (!fs.existsSync(ctx.daemonScript)) return { ok: false, detail: `daemon not found at ${ctx.daemonScript}` };
  const env = { WINKIT_HOME: ctx.prefix, WINKIT_PORT: String(ctx.daemonPort), WINKIT_HOST: "127.0.0.1", WINKIT_APP: ctx.webUrl, WINKIT_VM_PERSIST: ctx.runner ? "0" : (ctx.cfg?.persist === false ? "0" : "1"), WINKIT_DOCKER_PROVIDER: process.env.WINKIT_DOCKER_PROVIDER || "", ...(ctx.runner ? { WINKIT_RUNNER: "1" } : {}) };
  if (!env.WINKIT_DOCKER_PROVIDER) delete env.WINKIT_DOCKER_PROVIDER;
  let pid;
  try { pid = spawnDetached(ctx, "daemon", ctx.daemonScript, ["--no-open"], env); }
  catch (e) { return { ok: false, detail: String(e.message || e) }; }
  const up = await waitFor(async () => (await daemonHealth(ctx)).up, 25_000);
  if (!up) return { ok: false, pid, detail: `daemon did not answer on ${ctx.daemonUrl} (see ${path.join(ctx.logDir, "daemon.log")})` };
  const h = await daemonHealth(ctx);
  return { ok: true, pid, detail: `daemon up on ${ctx.daemonUrl} (${h.version || "version unknown"}${h.runner ? ", runner mode" : ""})` };
}

export async function startWeb(ctx) {
  const health = await webHealth(ctx);
  if (health.up) return { ok: true, already: true, detail: "web already running" };
  if (await portOpen(ctx.webPort)) return { ok: false, detail: `port ${ctx.webPort} is already used by another process` };
  if (!fs.existsSync(path.join(ctx.sourceDir, ".next", "BUILD_ID"))) return { ok: false, detail: `no production build in ${ctx.sourceDir} (run npm run build, or install without --skip-build)` };
  if (!fs.existsSync(ctx.nextBin)) return { ok: false, detail: "next is not installed (run npm ci)" };
  let pid;
  try { pid = spawnDetached(ctx, "web", ctx.nextBin, ["start", "-H", "127.0.0.1", "-p", String(ctx.webPort)], { NEXT_TELEMETRY_DISABLED: "1", NODE_ENV: "production", WINKIT_HOME: ctx.prefix, WINKIT_LOCAL_AUTOPAIR: "1" }); }
  catch (e) { return { ok: false, detail: String(e.message || e) }; }
  const up = await waitFor(async () => (await webHealth(ctx)).up, 30_000);
  if (!up) return { ok: false, pid, detail: `web did not answer on ${ctx.webUrl}/api/health (see ${path.join(ctx.logDir, "web.log")})` };
  return { ok: true, pid, detail: `web up on ${ctx.webUrl}` };
}

/** Start everything an install asked for. Used by install.mjs and the launcher. */
export async function startServices({ prefix, quiet = false, daemonOnly = false, webOnly = false } = {}) {
  const ctx = serviceContext({ prefix });
  const results = [];
  if (!webOnly) results.push({ name: "daemon", ...(await startDaemon(ctx)) });
  if (!daemonOnly && ctx.cfg?.webUrl !== null) results.push({ name: "web", ...(await startWeb(ctx)) });
  const ok = results.every((r) => r.ok);
  const summary = results.map((r) => `${r.name}: ${r.detail}`).join("; ") || "nothing to start";
  if (!quiet) for (const r of results) console.log(`  ${r.ok ? "ok  " : "FAIL"} ${r.name.padEnd(7)} ${r.detail}`);
  return { ok, summary, results, ctx };
}

function terminate(pid, signal) {
  try {
    process.kill(pid, signal);
    return true;
  } catch {
    return false;
  }
}

async function stopOne(ctx, name) {
  const rec = readPid(ctx, name);
  if (!rec || !processAlive(rec.pid)) {
    clearPid(ctx, name);
    return { name, ok: true, detail: "not running" };
  }
  const identity = verifyPidIdentity(rec);
  if (!identity.ok) {
    clearPid(ctx, name);
    return { name, ok: false, detail: `refusing to signal pid ${rec.pid}: ${identity.reason} (stale pid file removed)` };
  }
  terminate(rec.pid, "SIGTERM");
  const gone = await waitFor(() => !processAlive(rec.pid), 6000);
  if (!gone && verifyPidIdentity(rec).ok) terminate(rec.pid, "SIGKILL");
  clearPid(ctx, name);
  return { name, ok: true, detail: `stopped pid ${rec.pid}` };
}

export async function stopServices({ prefix, quiet = false } = {}) {
  const ctx = serviceContext({ prefix });
  const results = [await stopOne(ctx, "web"), await stopOne(ctx, "daemon")];
  const summary = results.map((r) => `${r.name}: ${r.detail}`).join("; ");
  if (!quiet) for (const r of results) console.log(`  ${r.ok ? "ok  " : "FAIL"}   ${r.name.padEnd(7)} ${r.detail}`);
  return { ok: results.every((r) => r.ok), summary, results, ctx };
}

export async function statusServices({ prefix } = {}) {
  const ctx = serviceContext({ prefix });
  const daemon = await daemonHealth(ctx);
  const web = await webHealth(ctx);
  const dpid = readPid(ctx, "daemon");
  const wpid = readPid(ctx, "web");
  return {
    prefix: ctx.prefix,
    sourceDir: ctx.sourceDir,
    daemon: { ...daemon, pid: dpid && verifyPidIdentity(dpid).ok ? dpid.pid : null, url: ctx.daemonUrl },
    web: { ...web, pid: wpid && verifyPidIdentity(wpid).ok ? wpid.pid : null, url: ctx.webUrl },
    runner: ctx.runner,
  };
}

function printStatus(s) {
  console.log(`\nWinkit service  ${s.prefix}\n`);
  const line = (name, x, extra) =>
    console.log(`  ${name.padEnd(7)} ${(x.up ? "running" : "stopped").padEnd(8)} ${x.url}${x.pid ? `  pid ${x.pid}` : ""}${extra || ""}`);
  line("daemon", s.daemon, s.daemon.up ? `${s.daemon.version ? `  v${s.daemon.version}` : ""}${s.daemon.runner ? "  runner mode" : ""}` : "");
  line("web", s.web);
  console.log("");
}

/* ───────────────────────── logs ───────────────────────── */

export function tailLines(file, n = 120) {
  try {
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink() || !st.isFile()) return "";
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
    while (lines.length && lines[lines.length - 1] === "") lines.pop();
    return lines.slice(-Math.max(1, n)).join("\n");
  } catch {
    return "";
  }
}

function showLogs(ctx, opts) {
  const files = ["daemon", "web"].map((n) => path.join(ctx.logDir, `${n}.log`));
  if (!opts.follow) {
    for (const f of files) {
      const text = tailLines(f, opts.lines);
      if (text) console.log(`\n==> ${f} <==\n${text}`);
    }
    return 0;
  }
  const existing = files.filter((f) => fs.existsSync(f));
  if (!existing.length) {
    console.error(`no logs in ${ctx.logDir}`);
    return 1;
  }
  const child = spawn("tail", ["-n", String(opts.lines), "-f", ...existing], { stdio: "inherit" });
  return new Promise((resolve) => child.on("close", (code) => resolve(code ?? 0)));
}

/* ───────────────────────── CLI ───────────────────────── */

const HELP = `Winkit local service

Usage: node scripts/local-service.mjs --prefix ~/.winkit <command> [options]

Commands:
  start      Start the daemon and the web app (already-running services are left alone).
             Not a system service: does not survive reboot; run start again after rebooting.
  stop       Stop both (SIGTERM, then SIGKILL after 6s)
  restart    stop + start
  status     Health, pid and URL of both services (--json for machines)
  logs       Last 120 lines of daemon/web logs (--follow to stream, --lines N)
  doctor     Run scripts/doctor.mjs against this install

Options:
  --prefix <dir>   Install root (default: ~/.winkit)
  --daemon-only    Skip the web app
  --web-only       Skip the daemon
  --json           Machine-readable output (status only)
`;

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(String(e.message || e));
    process.exitCode = 2;
    return;
  }
  if (opts.help || !opts.command) {
    console.log(HELP);
    return;
  }
  const ctx = serviceContext(opts);
  switch (opts.command) {
    case "start": {
      const r = await startServices({ prefix: opts.prefix, daemonOnly: opts.daemonOnly, webOnly: opts.webOnly });
      process.exitCode = r.ok ? 0 : 1;
      break;
    }
    case "stop":
      await stopServices({ prefix: opts.prefix });
      break;
    case "restart":
      await stopServices({ prefix: opts.prefix });
      {
        const r = await startServices({ prefix: opts.prefix, daemonOnly: opts.daemonOnly, webOnly: opts.webOnly });
        process.exitCode = r.ok ? 0 : 1;
      }
      break;
    case "status": {
      const s = await statusServices({ prefix: opts.prefix });
      if (opts.json) console.log(JSON.stringify(s, null, 2));
      else printStatus(s);
      break;
    }
    case "logs":
      process.exitCode = await showLogs(ctx, opts);
      break;
    case "doctor": {
      const r = spawnSync(process.execPath, [path.join(ctx.sourceDir, "scripts", "doctor.mjs"), "--prefix", opts.prefix, ...(opts.json ? ["--json"] : [])], { stdio: "inherit" });
      process.exitCode = r.status ?? 1;
      break;
    }
    default:
      console.error(`unknown command ${opts.command}\n`);
      console.log(HELP);
      process.exitCode = 2;
  }
}

// Symlink-safe self-invocation (see install.mjs invokedDirectly).
function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (invokedDirectly()) {
  await main();
}
