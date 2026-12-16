#!/usr/bin/env node
// Winkit supervisor — production-grade 24/7 process supervisor (pure Node builtins, no deps).
//
// Spawns the Winkit daemon and the Next.js web app as child processes, captures their
// stdout/stderr to size-rotated log files, health-checks them over HTTP, restarts crashes
// with exponential backoff + jitter under a max-restarts-in-window policy (then alerts),
// serves a tiny status HTTP API, and guarantees a single instance via a PID lockfile.
//
// Usage:
//   node scripts/supervisor.mjs [--mode dev|prod] [--status-port 7799]
//
// Modes:
//   dev   daemon: node public/winkit.mjs <app-origin> --no-open   (fallback: ./winkit.mjs)
//         web:    node node_modules/next/dist/bin/next dev  --port $PORT --hostname 127.0.0.1
//   prod  daemon: same as dev
//         web:    node node_modules/next/dist/bin/next start --port $PORT --hostname 127.0.0.1
//         (if the local next binary is missing, falls back to `npm run dev:web` / `npm start`)
//
// Ports / origins (mirrors scripts/dev.mjs):
//   daemon  $WINKIT_DAEMON_PORT || $WINKIT_PORT || 7777      health: /health (ping fallback on 404)
//   web     $PORT || 3000                                    health: /
//   status  --status-port || $SUPERVISOR_STATUS_PORT || 7799
//
// Status API (loopback by default, --status-host / $SUPERVISOR_STATUS_HOST to change):
//   GET /health          -> { uptime, uptimeMs, startedAt, version, mode, status,
//                             children: [{ name, pid, restarts, status, ... }],
//                             healthChecks: [{ url, ok, status, lastAt, error }] }
//   GET /logs?n=200      -> { count, lines: [string], entries: [{ ts, source, stream, line }] }
//                           (&source=<child> filters; n clamped to 1..5000)
//   GET /                -> short plain-text pointer to the above
//
// Signals: SIGINT/SIGTERM/SIGHUP -> graceful stop (SIGTERM to each child process group,
// wait up to --shutdown-timeout-ms, then SIGKILL), remove lockfile, exit 0. A second
// signal forces SIGKILL + exit 130.
//
// Environment (all optional; CLI flags win over env, env wins over .env files):
//   SUPERVISOR_MODE=dev|prod
//   SUPERVISOR_STATUS_PORT, SUPERVISOR_STATUS_HOST
//   SUPERVISOR_LOG_DIR                 default <app>/logs
//   SUPERVISOR_LOCK_FILE               default <log-dir>/supervisor.pid
//   SUPERVISOR_STATE_FILE              alias for the lock/state file
//   SUPERVISOR_PID_FILE                alias for the lock/state file
//   SUPERVISOR_HEALTH_INTERVAL_MS      default 15000 (0 disables health checks)
//   SUPERVISOR_HEALTH_TIMEOUT_MS       default 3000
//   SUPERVISOR_HEALTH_FAILURES         consecutive failures before a hung child is restarted (default 3)
//   SUPERVISOR_DAEMON_HEALTH_PATH      daemon readiness path (default /health; /ping fallback on 404)
//   SUPERVISOR_DEGRADED_RESTART_AFTER_SEC  restart a daemon child degraded this long (default 0 = never; degraded alone never restarts)
//   SUPERVISOR_WATCHDOG=1                enable run-escalation watcher (default OFF; report-only, never kills runs)
//   SUPERVISOR_WATCHDOG_INTERVAL_SEC     watchdog poll interval seconds (default 30)
//   SUPERVISOR_WATCHDOG_WARN_AFTER_SEC / _STALL_AFTER_SEC   silence thresholds (default 120 / 600)
//   SUPERVISOR_WATCHDOG_WEBHOOK_URL      stall webhook (fallback: SUPERVISOR_WEBHOOK_URL)
//   SUPERVISOR_WATCHDOG_TOKEN_FILE       daemon operator token (default $WINKIT_HOME/token; never logged)
//   SUPERVISOR_HEALTH_GRACE_MS         startup grace before failures count (default: per-child)
//   SUPERVISOR_HEALTH_URLS             comma-separated extra URLs to monitor (no restart action)
//   SUPERVISOR_MAX_RESTARTS            default 10
//   SUPERVISOR_RESTART_WINDOW_MS       default 60000
//   SUPERVISOR_BACKOFF_BASE_MS         default 1000
//   SUPERVISOR_BACKOFF_MAX_MS          default 30000
//   SUPERVISOR_SHUTDOWN_TIMEOUT_MS     default 10000
//   SUPERVISOR_LOG_MAX_BYTES           default 10485760 (10 MiB per file)
//   SUPERVISOR_LOG_KEEP                rotated files kept per log (default 5)
//   SUPERVISOR_WEBHOOK_URL             POSTed JSON alert when a child exhausts restarts
//   WINKIT_SUPERVISOR_WEBHOOK_URL      alias, SUPERVISOR_ALERT_WEBHOOK alias
//   SUPERVISOR_DISABLE_DAEMON=1        do not spawn the daemon
//   SUPERVISOR_DISABLE_WEB=1           do not spawn the web app
//   SUPERVISOR_DAEMON_SCRIPT           explicit daemon script path override
//   SUPERVISOR_WEB_HOST                web bind host (default 127.0.0.1; dev honours WINKIT_DEV_EXPOSE=1)
//   SUPERVISOR_CHILDREN_JSON           replace daemon+web with a JSON array of child specs:
//     [{"name":"x","command":"node","args":["script.mjs"],"cwd":"/abs","healthUrl":null,
//       "healthGraceMs":5000,"restart":true,"env":{"K":"V"}}]
//     (command/args run without a shell unless "shell":true; used by the test-suite fixture)
//   SUPERVISOR_ROOT                    app root override (default: parent of scripts/)
//   SUPERVISOR_QUIET=1                 do not mirror child output to stdout
//
// Logs: <log-dir>/supervisor.log, <log-dir>/daemon.log, <log-dir>/web.log — each with
// stdout+stderr interleaved and timestamped. Rotation is size-based: file -> file.1 ->
// file.2 ... keeping SUPERVISOR_LOG_KEEP rotated files.
//
// Importing this module has no side effects; the supervisor only starts when executed
// directly (same IS_MAIN pattern as winkit.mjs).

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import os from "node:os";
// Run escalation (sprint/96): REPORT-ONLY — never kills runs (see scripts/watchdog-escalation.mjs).
import { SupervisorEscalation } from "./watchdog-escalation.mjs";

// Batch-3 (builder-62): minimal local logCatch (logging-only; Batch-1 daemon semantics).
function logCatch(tag, err) {
  if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return;
  const raw = String((err && err.message) || err || "").slice(0, 300);
  const msg = raw.replace(/(token|secret|password|passwd|pair|code|authorization|api[_-]?key)\b[^=\s:=]*\s*[=:]\s*\S+/gi, "$1=[redacted]");
  console.error(`[winkit:supervisor:${tag}] ${err && err.code ? err.code + " " : ""}${msg}`);
}


export const VERSION = "1.0.0";

const IS_MAIN = (() => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (ts = Date.now()) => new Date(ts).toISOString();

function usageError(message) {
  const e = new Error(message);
  e.code = "EUSAGE";
  return e;
}

export const USAGE = `winkit-supervisor v${VERSION} — 24/7 process supervisor for Winkit

Usage: node scripts/supervisor.mjs [--mode dev|prod] [--status-port 7799]

Options:
  --mode dev|prod            web mode: next dev | next start (default: $SUPERVISOR_MODE or dev)
  --status-port <n>          status HTTP port (default 7799)
  --status-host <host>       status HTTP bind host (default 127.0.0.1)
  --port <n>                 web port (default $PORT or 3000)
  --daemon-port <n>          daemon port (default $WINKIT_DAEMON_PORT/$WINKIT_PORT or 7777)
  --web-host <host>          web bind host (default 127.0.0.1)
  --log-dir <dir>            log directory (default <app>/logs)
  --lock-file <path>         PID/state lockfile (default <log-dir>/supervisor.pid)
  --health-interval-ms <n>   health check interval, 0 disables (default 15000)
  --health-timeout-ms <n>    per-check timeout (default 3000)
  --daemon-health-path <p>   daemon readiness path (default /health; /ping fallback on 404)
  --degraded-restart-after-sec <n> restart daemon child degraded >n sec (default 0 = never)
  --watchdog                   enable run-escalation watcher (default OFF; report-only, never kills runs)
  --watchdog-interval-sec <n>  watchdog poll interval sec (default 30)
  --watchdog-warn-after-sec <n>   silent threshold sec (default 120)
  --watchdog-stall-after-sec <n>  stalled threshold sec (default 600)
  --watchdog-webhook-cooldown-sec <n> per-run stall webhook dedupe sec (default 900)
  --watchdog-token-file <path> daemon operator token file (default $WINKIT_HOME/token)
  --max-restarts <n>         max restarts per window before giving up + alert (default 10)
  --restart-window-ms <n>    restart window (default 60000)
  --backoff-base-ms <n>      backoff base (default 1000)
  --backoff-max-ms <n>       backoff cap (default 30000)
  --shutdown-timeout-ms <n>  SIGTERM grace before SIGKILL (default 10000)
  --log-max-bytes <n>        per-file log size cap before rotation (default 10485760)
  --log-keep <n>             rotated log files kept (default 5)
  --webhook-url <url>        POST alert JSON here when restarts are exhausted
  --no-daemon / --no-web     do not spawn that child
  -h, --help                 show this help

Signals: SIGTERM/SIGINT/SIGHUP = graceful stop (kill process groups, then SIGKILL on timeout).
See the header comment of supervisor.mjs for the full environment-variable reference.`;

/* ───────────────────────── small helpers ───────────────────────── */

function pick(...values) {
  for (const v of values) if (v !== undefined && v !== null && v !== "") return v;
  return undefined;
}

function numValue(value, name, { min = 0, max = Number.MAX_SAFE_INTEGER, fallback = undefined } = {}) {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) {
    throw usageError(`${name} must be an integer between ${min} and ${max} (got ${JSON.stringify(value)})`);
  }
  return n;
}

function boolValue(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "boolean") return value;
  const s = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(s)) return true;
  if (["0", "false", "no", "off", ""].includes(s)) return false;
  return fallback;
}

function pidAlive(pid) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === "EPERM";
  }
}

/** Minimal .env loader with Next.js precedence (same behaviour as scripts/dev.mjs). */
export function loadEnvFiles(root) {
  const loaded = {};
  for (const name of [".env.development.local", ".env.local", ".env.development", ".env"]) {
    let text = "";
    try {
      text = fs.readFileSync(path.join(root, name), "utf8");
    } catch {
      continue;
    }
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (!m) continue;
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      else v = v.replace(/\s+#.*$/, "");
      if (!(m[1] in loaded)) loaded[m[1]] = v;
    }
  }
  return loaded;
}

/**
 * Exponential backoff with equal jitter: for attempt n (1-based) the cap is
 * min(baseMs * 2^(n-1), maxMs) and the delay is uniform in [cap/2, cap].
 */
export function computeBackoffDelay(attempt, { baseMs = 1000, maxMs = 30000, random = Math.random } = {}) {
  const a = Math.max(1, Math.floor(Number(attempt) || 1));
  const capped = Math.min(baseMs * 2 ** (a - 1), maxMs);
  if (capped <= 0) return 0;
  const half = capped / 2;
  return Math.round(half + random() * half);
}

/* ───────────────────────── CLI parsing ───────────────────────── */

const VALUE_FLAGS = {
  "--mode": "mode",
  "--status-port": "statusPort",
  "--status-host": "statusHost",
  "--port": "webPort",
  "-p": "webPort",
  "--web-port": "webPort",
  "--daemon-port": "daemonPort",
  "--web-host": "webHost",
  "--log-dir": "logDir",
  "--lock-file": "lockFile",
  "--state-file": "lockFile",
  "--health-interval-ms": "healthIntervalMs",
  "--health-timeout-ms": "healthTimeoutMs",
  "--health-failure-threshold": "healthFailureThreshold",
  "--health-failures": "healthFailureThreshold",
  "--health-grace-ms": "healthGraceMs",
  "--daemon-health-path": "daemonHealthPath",
  "--degraded-restart-after-sec": "degradedRestartAfterSec",
  "--watchdog-interval-sec": "watchdogIntervalSec",
  "--watchdog-warn-after-sec": "watchdogWarnAfterSec",
  "--watchdog-stall-after-sec": "watchdogStallAfterSec",
  "--watchdog-webhook-cooldown-sec": "watchdogWebhookCooldownSec",
  "--watchdog-token-file": "watchdogTokenFile",
  "--max-restarts": "maxRestarts",
  "--restart-window-ms": "restartWindowMs",
  "--backoff-base-ms": "backoffBaseMs",
  "--backoff-max-ms": "backoffMaxMs",
  "--shutdown-timeout-ms": "shutdownTimeoutMs",
  "--log-max-bytes": "logMaxBytes",
  "--log-keep": "logKeep",
  "--webhook-url": "webhookUrl",
  "--children-json": "childrenJson",
  "--root": "root",
};

const BOOL_FLAGS = {
  "--no-daemon": "disableDaemon",
  "--no-web": "disableWeb",
  "--quiet": "quiet",
  "--watchdog": "watchdog",
};

export function parseArgs(argv = []) {
  const out = {};
  const args = [...argv];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    let flag = a;
    let inline = undefined;
    const eq = a.indexOf("=");
    if (a.startsWith("--") && eq > 2) {
      flag = a.slice(0, eq);
      inline = a.slice(eq + 1);
    }
    if (flag === "-h" || flag === "--help") {
      out.help = true;
      continue;
    }
    if (flag in BOOL_FLAGS) {
      out[BOOL_FLAGS[flag]] = inline === undefined ? true : boolValue(inline, true);
      continue;
    }
    if (flag in VALUE_FLAGS) {
      const key = VALUE_FLAGS[flag];
      if (inline !== undefined && inline !== "") out[key] = inline;
      else if (inline !== undefined) out[key] = inline;
      else {
        if (i + 1 >= args.length) throw usageError(`missing value for ${flag}`);
        out[key] = args[++i];
      }
      continue;
    }
    throw usageError(`unknown argument: ${a}\n\n${USAGE}`);
  }
  return out;
}

/* ───────────────────────── config resolution ───────────────────────── */

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function resolveConfig(overrides = {}) {
  const env = overrides.env || process.env;
  const root = path.resolve(String(pick(overrides.root, env.SUPERVISOR_ROOT, DEFAULT_ROOT)));
  const fileEnv = overrides.fileEnv || loadEnvFiles(root);

  const modeRaw = pick(overrides.mode, env.SUPERVISOR_MODE, "dev");
  const mode = String(modeRaw).trim().toLowerCase();
  if (mode !== "dev" && mode !== "prod") throw usageError(`--mode must be "dev" or "prod" (got ${JSON.stringify(modeRaw)})`);

  const logDirRaw = pick(overrides.logDir, env.SUPERVISOR_LOG_DIR, env.WINKIT_SUPERVISOR_LOG_DIR, path.join(root, "logs"));
  const logDir = path.resolve(root, String(logDirRaw));

  const lockFileRaw = pick(
    overrides.lockFile,
    overrides.stateFile,
    env.SUPERVISOR_LOCK_FILE,
    env.SUPERVISOR_STATE_FILE,
    env.SUPERVISOR_PID_FILE,
    path.join(logDir, "supervisor.pid"),
  );

  const healthUrlsRaw = pick(overrides.healthUrls, env.SUPERVISOR_HEALTH_URLS, "");
  const healthUrls = (Array.isArray(healthUrlsRaw) ? healthUrlsRaw : String(healthUrlsRaw).split(","))
    .map((u) => String(u).trim())
    .filter(Boolean);

  return {
    root,
    fileEnv,
    mode,
    statusPort: numValue(pick(overrides.statusPort, env.SUPERVISOR_STATUS_PORT, env.WINKIT_SUPERVISOR_STATUS_PORT), "status port", { min: 1, max: 65535, fallback: 7799 }),
    statusHost: String(pick(overrides.statusHost, env.SUPERVISOR_STATUS_HOST, "127.0.0.1")),
    daemonPort: numValue(pick(overrides.daemonPort, env.WINKIT_DAEMON_PORT, env.WINKIT_PORT, fileEnv.WINKIT_DAEMON_PORT, fileEnv.WINKIT_PORT), "daemon port", { min: 1, max: 65535, fallback: 7777 }),
    webPort: numValue(pick(overrides.webPort, env.PORT, fileEnv.PORT), "web port", { min: 1, max: 65535, fallback: 3000 }),
    webHost: pick(overrides.webHost, env.SUPERVISOR_WEB_HOST, env.WINKIT_WEB_HOST, undefined),
    logDir,
    lockFile: path.resolve(root, String(lockFileRaw)),
    healthIntervalMs: numValue(pick(overrides.healthIntervalMs, env.SUPERVISOR_HEALTH_INTERVAL_MS), "SUPERVISOR_HEALTH_INTERVAL_MS", { min: 0, fallback: 15000 }),
    healthTimeoutMs: numValue(pick(overrides.healthTimeoutMs, env.SUPERVISOR_HEALTH_TIMEOUT_MS), "SUPERVISOR_HEALTH_TIMEOUT_MS", { min: 1, fallback: 3000 }),
    healthFailureThreshold: numValue(pick(overrides.healthFailureThreshold, env.SUPERVISOR_HEALTH_FAILURES, env.SUPERVISOR_HEALTH_FAILURE_THRESHOLD), "SUPERVISOR_HEALTH_FAILURES", { min: 1, fallback: 3 }),
    daemonHealthPath: (() => { const v = String(pick(overrides.daemonHealthPath, env.SUPERVISOR_DAEMON_HEALTH_PATH, "/health")); if (!/^\/[^\s]*$/.test(v) || v.includes("..")) throw usageError(`daemon health path must be an absolute URL path (got ${JSON.stringify(v)})`); return v; })(),
    degradedRestartAfterSec: numValue(pick(overrides.degradedRestartAfterSec, env.SUPERVISOR_DEGRADED_RESTART_AFTER_SEC), "SUPERVISOR_DEGRADED_RESTART_AFTER_SEC", { min: 0, fallback: 0 }),
    watchdog: boolValue(pick(overrides.watchdog, env.SUPERVISOR_WATCHDOG), false),
    watchdogIntervalSec: numValue(pick(overrides.watchdogIntervalSec, env.SUPERVISOR_WATCHDOG_INTERVAL_SEC), "SUPERVISOR_WATCHDOG_INTERVAL_SEC", { min: 1, fallback: 30 }),
    watchdogWarnAfterSec: numValue(pick(overrides.watchdogWarnAfterSec, env.SUPERVISOR_WATCHDOG_WARN_AFTER_SEC), "SUPERVISOR_WATCHDOG_WARN_AFTER_SEC", { min: 0, fallback: 120 }),
    watchdogStallAfterSec: numValue(pick(overrides.watchdogStallAfterSec, env.SUPERVISOR_WATCHDOG_STALL_AFTER_SEC), "SUPERVISOR_WATCHDOG_STALL_AFTER_SEC", { min: 0, fallback: 600 }),
    watchdogWebhookCooldownSec: numValue(pick(overrides.watchdogWebhookCooldownSec, env.SUPERVISOR_WATCHDOG_WEBHOOK_COOLDOWN_SEC), "SUPERVISOR_WATCHDOG_WEBHOOK_COOLDOWN_SEC", { min: 0, fallback: 900 }),
    watchdogWebhookUrl: String(pick(overrides.watchdogWebhookUrl, env.SUPERVISOR_WATCHDOG_WEBHOOK_URL, env.WINKIT_WATCHDOG_WEBHOOK_URL, overrides.webhookUrl, env.SUPERVISOR_WEBHOOK_URL, "") || ""),
    watchdogTokenFile: path.resolve(String(pick(overrides.watchdogTokenFile, env.SUPERVISOR_WATCHDOG_TOKEN_FILE, path.join(env.WINKIT_HOME || path.join(os.homedir(), ".winkit"), "token")))),
    healthGraceMs: numValue(pick(overrides.healthGraceMs, env.SUPERVISOR_HEALTH_GRACE_MS), "SUPERVISOR_HEALTH_GRACE_MS", { min: 0, fallback: null }),
    healthUrls,
    maxRestarts: numValue(pick(overrides.maxRestarts, env.SUPERVISOR_MAX_RESTARTS), "SUPERVISOR_MAX_RESTARTS", { min: 0, fallback: 10 }),
    restartWindowMs: numValue(pick(overrides.restartWindowMs, env.SUPERVISOR_RESTART_WINDOW_MS), "SUPERVISOR_RESTART_WINDOW_MS", { min: 1, fallback: 60000 }),
    backoffBaseMs: numValue(pick(overrides.backoffBaseMs, env.SUPERVISOR_BACKOFF_BASE_MS), "SUPERVISOR_BACKOFF_BASE_MS", { min: 0, fallback: 1000 }),
    backoffMaxMs: numValue(pick(overrides.backoffMaxMs, env.SUPERVISOR_BACKOFF_MAX_MS), "SUPERVISOR_BACKOFF_MAX_MS", { min: 0, fallback: 30000 }),
    shutdownTimeoutMs: numValue(pick(overrides.shutdownTimeoutMs, env.SUPERVISOR_SHUTDOWN_TIMEOUT_MS, env.SUPERVISOR_KILL_TIMEOUT_MS), "SUPERVISOR_SHUTDOWN_TIMEOUT_MS", { min: 0, fallback: 10000 }),
    logMaxBytes: numValue(pick(overrides.logMaxBytes, env.SUPERVISOR_LOG_MAX_BYTES), "SUPERVISOR_LOG_MAX_BYTES", { min: 0, fallback: 10 * 1024 * 1024 }),
    logKeep: numValue(pick(overrides.logKeep, env.SUPERVISOR_LOG_KEEP, env.SUPERVISOR_LOG_FILES), "SUPERVISOR_LOG_KEEP", { min: 0, fallback: 5 }),
    webhookUrl: String(pick(overrides.webhookUrl, env.SUPERVISOR_WEBHOOK_URL, env.WINKIT_SUPERVISOR_WEBHOOK_URL, env.SUPERVISOR_ALERT_WEBHOOK, "") || ""),
    disableDaemon: boolValue(pick(overrides.disableDaemon, env.SUPERVISOR_DISABLE_DAEMON, env.SUPERVISOR_NO_DAEMON), false),
    disableWeb: boolValue(pick(overrides.disableWeb, env.SUPERVISOR_DISABLE_WEB, env.SUPERVISOR_NO_WEB), false),
    quiet: boolValue(pick(overrides.quiet, env.SUPERVISOR_QUIET), false),
    daemonScript: pick(overrides.daemonScript, env.SUPERVISOR_DAEMON_SCRIPT, undefined),
    childrenInput: overrides.children !== undefined ? overrides.children : pick(overrides.childrenJson, env.SUPERVISOR_CHILDREN_JSON, undefined),
    ringSize: numValue(pick(overrides.ringSize, env.SUPERVISOR_RING_SIZE), "SUPERVISOR_RING_SIZE", { min: 10, fallback: 1000 }),
    version: VERSION,
  };
}

/* ───────────────────────── child specs ───────────────────────── */

function normalizeChildrenJson(input, root) {
  let list = input;
  if (typeof input === "string") {
    try {
      list = JSON.parse(input);
    } catch (e) {
      throw usageError(`SUPERVISOR_CHILDREN_JSON is not valid JSON: ${e.message}`);
    }
  }
  if (!Array.isArray(list) || list.length === 0) throw usageError("SUPERVISOR_CHILDREN_JSON must be a non-empty JSON array of child specs");
  const seen = new Set();
  return list.map((raw, i) => {
    if (!raw || typeof raw !== "object") throw usageError(`child spec #${i} must be an object`);
    const name = String(pick(raw.name, `child-${i}`));
    if (seen.has(name)) throw usageError(`duplicate child name ${JSON.stringify(name)} in SUPERVISOR_CHILDREN_JSON`);
    seen.add(name);
    const command = pick(raw.command, raw.cmd, undefined);
    if (!command) throw usageError(`child ${JSON.stringify(name)} is missing "command"`);
    const args = raw.args === undefined ? [] : raw.args;
    if (!Array.isArray(args)) throw usageError(`child ${JSON.stringify(name)}: "args" must be an array`);
    const env = {};
    if (raw.env && typeof raw.env === "object") for (const [k, v] of Object.entries(raw.env)) env[k] = String(v);
    return {
      name,
      command: String(command),
      args: args.map((a) => String(a)),
      cwd: raw.cwd ? path.resolve(root, String(raw.cwd)) : root,
      env,
      shell: boolValue(raw.shell, false),
      healthUrl: raw.healthUrl ? String(raw.healthUrl) : null,
      daemonHealth: boolValue(raw.daemonHealth, false),
      daemonHealth: boolValue(raw.daemonHealth, false),
      healthGraceMs: raw.healthGraceMs === undefined ? null : numValue(raw.healthGraceMs, `child ${name} healthGraceMs`, { min: 0, fallback: null }),
      restart: raw.restart === undefined ? true : boolValue(raw.restart, true),
    };
  });
}

export function buildChildSpecs(config) {
  if (config.childrenInput !== undefined && config.childrenInput !== null && config.childrenInput !== "") {
    return normalizeChildrenJson(config.childrenInput, config.root);
  }
  const { root, mode, daemonPort, webPort, fileEnv } = config;
  const specs = [];

  if (!config.disableDaemon) {
    const candidates = config.daemonScript
      ? [path.resolve(root, String(config.daemonScript))]
      : [path.join(root, "public", "winkit.mjs"), path.join(root, "winkit.mjs")];
    const daemonScript = candidates.find((p) => fs.existsSync(p)) || candidates[candidates.length - 1];
    const appOrigin = "http://localhost:" + webPort;
    specs.push({
      name: "daemon",
      command: process.execPath,
      args: [daemonScript, appOrigin, "--no-open"],
      cwd: root,
      env: {
        ...fileEnv,
        ...process.env,
        WINKIT_PORT: String(daemonPort),
        WINKIT_APP: appOrigin,
        WINKIT_DEFER_DOCKER_START: pick(process.env.WINKIT_DEFER_DOCKER_START, fileEnv.WINKIT_DEFER_DOCKER_START, "1"),
      },
      shell: false,
      healthUrl: `http://127.0.0.1:${daemonPort}${config.daemonHealthPath}`,
      daemonHealth: true,
      healthGraceMs: 15000,
      restart: true,
    });
  }

  if (!config.disableWeb) {
    const webHost = String(pick(config.webHost, mode === "dev" && pick(process.env.WINKIT_DEV_EXPOSE, fileEnv.WINKIT_DEV_EXPOSE) === "1" ? "0.0.0.0" : undefined, "127.0.0.1"));
    const nextBin = path.join(root, "node_modules", "next", "dist", "bin", "next");
    const sub = mode === "prod" ? "start" : "dev";
    const portArgs = ["--port", String(webPort), "--hostname", webHost];
    const useNextBin = fs.existsSync(nextBin);
    specs.push({
      name: "web",
      command: useNextBin ? process.execPath : process.platform === "win32" ? "npm.cmd" : "npm",
      args: useNextBin ? [nextBin, sub, ...portArgs] : mode === "prod" ? ["start", "--", ...portArgs] : ["run", "dev:web", "--", ...portArgs],
      cwd: root,
      env: {
        ...process.env,
        PORT: String(webPort),
        ...(mode === "dev" ? { WINKIT_LOCAL_AUTOPAIR: pick(process.env.WINKIT_LOCAL_AUTOPAIR, "1") } : {}),
      },
      shell: false,
      healthUrl: `http://127.0.0.1:${webPort}/`,
      healthGraceMs: mode === "prod" ? 20000 : 60000,
      restart: true,
    });
  }

  if (specs.length === 0) throw usageError("no children to supervise (daemon and web both disabled and SUPERVISOR_CHILDREN_JSON unset)");
  return specs;
}

/* ───────────────────────── rotating log writer ───────────────────────── */

export class RotatingLogWriter {
  constructor(filePath, { maxBytes = 10 * 1024 * 1024, keep = 5 } = {}) {
    this.filePath = filePath;
    this.maxBytes = maxBytes;
    this.keep = keep;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    try {
      this.size = fs.statSync(filePath).size;
    } catch {
      this.size = 0;
    }
  }

  rotate() {
    if (this.keep <= 0) {
      try { fs.unlinkSync(this.filePath); } catch (e) { logCatch("rotate", e); }
      this.size = 0;
      return;
    }
    for (let i = this.keep - 1; i >= 1; i--) {
      const src = `${this.filePath}.${i}`;
      const dst = `${this.filePath}.${i + 1}`;
      try {
        fs.renameSync(src, dst);
      } catch (e) { logCatch("rotate", e); }
    }
    try {
      fs.renameSync(this.filePath, `${this.filePath}.1`);
    } catch (e) { logCatch("rotate", e); }
    this.size = 0;
  }

  write(data) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
    if (buf.length === 0) return;
    try {
      if (this.maxBytes > 0 && this.size > 0 && this.size + buf.length > this.maxBytes) this.rotate();
      fs.appendFileSync(this.filePath, buf);
      this.size += buf.length;
    } catch (e) {
      try { process.stderr.write(`[supervisor] log write failed for ${this.filePath}: ${e.message}\n`); } catch {}
    }
  }

  close() {
    // Writes are synchronous, so there is nothing buffered to flush.
  }
}

/* ───────────────────────── supervisor ───────────────────────── */

function sanitizeLogName(name) {
  return String(name).replace(/[^a-zA-Z0-9._-]/g, "_") || "child";
}

export class Supervisor {
  constructor(config) {
    this.config = config;
    this.root = config.root;
    this.startedAt = Date.now();
    this.started = false;
    this.shuttingDown = false;
    this.stopPromise = null;
    this.ring = [];
    this.healthResults = new Map();
    this.healthInFlight = false;
    this.pendingAlerts = new Set();
    this.statusServer = null;
    this.healthTimer = null;
    this.stateTimer = null;
    this.watchdogTimer = null;
    this.watchdogInFlight = false;
    this.watchdogLastRunAtMs = null;
    this.watchdogRuns = [];
    this.watchdogEpisodeSince = new Map();
    this.watchdogEvents = [];
    this._watchdogAuthWarned = false;
    this._watchdogLastError = null;
    // REPORT-ONLY escalation: emits events/webhooks, never kills or restarts runs.
    // The supervisor kills only its own children via existing paths (91 health,
    // crash backoff); run-level action stays in the daemon/user domain (53 contract).
    this.runEscalation = config.watchdog ? new SupervisorEscalation({
      thresholds: { warnAfterSec: config.watchdogWarnAfterSec, stallAfterSec: config.watchdogStallAfterSec },
      webhookUrl: config.watchdogWebhookUrl,
      webhookCooldownMs: config.watchdogWebhookCooldownSec * 1000,
      logger: (m) => this.log("warn", `watchdog: ${m}`),
      onEvent: (e) => { this.watchdogEvents.push(e); if (this.watchdogEvents.length > 50) this.watchdogEvents.splice(0, this.watchdogEvents.length - 50); },
    }) : null;
    this.supervisorWriter = null;
    this.writers = new Map();
    this.children = new Map();
    for (const spec of buildChildSpecs(config)) {
      this.children.set(spec.name, {
        spec,
        child: null,
        pid: null,
        status: "down",
        restarts: 0,
        restartTimes: [],
        restartTimer: null,
        spawnedCount: 0,
        childStartedAt: null,
        lastExitCode: null,
        lastExitSignal: null,
        lastError: null,
        consecutiveHealthFailures: 0,
        lastHealthOk: null,
        lastHealthAt: null,
        lastHealthStatus: null,
        lastHealthError: null,
        lastHealthVerdict: null,
        lastHealthSource: null,
        degradedReasons: [],
        consecutiveDegraded: 0,
        degradedSinceMs: null,
        alerted: false,
        exitHandledFor: null,
      });
    }
  }

  /* ----- logging ----- */

  ensureWriters() {
    if (this.supervisorWriter) return;
    fs.mkdirSync(this.config.logDir, { recursive: true });
    const opts = { maxBytes: this.config.logMaxBytes, keep: this.config.logKeep };
    this.supervisorWriter = new RotatingLogWriter(path.join(this.config.logDir, "supervisor.log"), opts);
    for (const name of this.children.keys()) {
      this.writers.set(name, new RotatingLogWriter(path.join(this.config.logDir, `${sanitizeLogName(name)}.log`), opts));
    }
  }

  pushRing(source, stream, line) {
    this.ring.push({ ts: iso(), source, stream: stream || null, line: String(line) });
    const cap = this.config.ringSize;
    if (this.ring.length > cap) this.ring.splice(0, this.ring.length - cap);
  }

  log(level, message) {
    const line = String(message);
    const ts = iso();
    this.pushRing("supervisor", level, line);
    try {
      this.supervisorWriter?.write(`${ts} [supervisor:${level}] ${line}\n`);
    } catch (e) { logCatch("log", e); }
    const prefix = level === "info" ? "[supervisor]" : `[supervisor:${level}]`;
    try { process.stdout.write(`${prefix} ${line}\n`); } catch (e) { logCatch("log", e); }
  }

  pipeStream(stream, state, streamName) {
    if (!stream) return;
    const writer = this.writers.get(state.spec.name);
    let buf = "";
    const emit = (line) => {
      writer?.write(`${iso()} [${streamName}] ${line}\n`);
      this.pushRing(state.spec.name, streamName, line);
      if (!this.config.quiet) {
        try { process.stdout.write(`[${state.spec.name}:${streamName}] ${line}\n`); } catch (e) { logCatch("emit", e); }
      }
    };
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      buf += String(chunk);
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, "");
        buf = buf.slice(i + 1);
        emit(line);
      }
    });
    stream.on("end", () => {
      if (buf) {
        emit(buf.replace(/\r$/, ""));
        buf = "";
      }
    });
  }

  /* ----- lockfile / state file ----- */

  statePayload() {
    const s = this.getStatus();
    return {
      pid: process.pid,
      startedAt: iso(this.startedAt),
      version: this.config.version,
      mode: this.config.mode,
      statusPort: this.config.statusPort,
      logDir: this.config.logDir,
      children: s.children.map((c) => ({ name: c.name, pid: c.pid, status: c.status, restarts: c.restarts })),
    };
  }

  writeState() {
    try {
      fs.mkdirSync(path.dirname(this.config.lockFile), { recursive: true });
      fs.writeFileSync(this.config.lockFile, JSON.stringify(this.statePayload(), null, 2) + "\n", "utf8");
    } catch (e) {
      this.log("warn", `could not write state file ${this.config.lockFile}: ${e.message}`);
    }
  }

  async acquireLock() {
    const lockPath = this.config.lockFile;
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    for (let attempt = 0; attempt < 8; attempt++) {
      let fd = null;
      try {
        fd = fs.openSync(lockPath, "wx");
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
        // Someone else's (or a stale) lockfile exists. Read it, tolerating a
        // concurrent creator that has not written its contents yet.
        let existing = null;
        for (let r = 0; r < 5 && !existing; r++) {
          try {
            existing = JSON.parse(fs.readFileSync(lockPath, "utf8") || "{}");
          } catch {
            await sleep(100);
          }
        }
        const pid = existing && Number(existing.pid);
        if (pid && pid !== process.pid && pidAlive(pid)) {
          const err = new Error(`another winkit-supervisor is already running (pid ${pid}, lockfile ${lockPath}); refusing to start a second instance`);
          err.code = "ELOCKED";
          throw err;
        }
        if (pid === process.pid) return; // our own file from a same-process restart path
        this.log("warn", `removing stale lockfile ${lockPath}${pid ? ` (pid ${pid} is not alive)` : " (unreadable)"}`);
        try { fs.unlinkSync(lockPath); } catch (e) { logCatch("acquireLock", e); }
        continue;
      }
      try {
        fs.writeFileSync(fd, JSON.stringify(this.statePayload(), null, 2) + "\n", "utf8");
      } finally {
        try { fs.closeSync(fd); } catch (e) { logCatch("acquireLock", e); }
      }
      return;
    }
    const err = new Error(`could not acquire lockfile ${lockPath} after several attempts`);
    err.code = "ELOCKED";
    throw err;
  }

  releaseLock() {
    try {
      const existing = JSON.parse(fs.readFileSync(this.config.lockFile, "utf8") || "{}");
      if (existing && Number(existing.pid) === process.pid) fs.unlinkSync(this.config.lockFile);
    } catch (e) { logCatch("releaseLock", e); }
  }

  /* ----- alerts ----- */

  alert(state, reason) {
    if (state.alerted) return;
    state.alerted = true;
    const payload = {
      type: "winkit-supervisor:max-restarts-exceeded",
      child: state.spec.name,
      reason: String(reason),
      restarts: state.restarts,
      pid: process.pid,
      mode: this.config.mode,
      at: iso(),
    };
    this.log("error", `ALERT child ${state.spec.name} exhausted restarts (${state.restarts} in ${this.config.restartWindowMs}ms window): ${reason}`);
    if (!this.config.webhookUrl) return;
    const p = (async () => {
      try {
        const res = await fetch(this.config.webhookUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(5000),
        });
        try { res.body?.cancel(); } catch (e) { logCatch("p", e); }
        this.log(res.ok ? "info" : "warn", `alert webhook for ${state.spec.name} responded HTTP ${res.status}`);
      } catch (e) {
        this.log("warn", `alert webhook for ${state.spec.name} failed: ${e.message}`);
      }
    })();
    this.pendingAlerts.add(p);
    p.then(() => this.pendingAlerts.delete(p), () => this.pendingAlerts.delete(p));
  }

  /* ----- child lifecycle ----- */

  startChild(state) {
    if (this.shuttingDown) return;
    const spec = state.spec;
    if (state.restartTimer) {
      clearTimeout(state.restartTimer);
      state.restartTimer = null;
    }
    state.status = "starting";
    state.spawnedCount += 1;
    state.childStartedAt = Date.now();
    state.consecutiveHealthFailures = 0;
    state.alerted = false;
    state.lastError = null;

    let child;
    try {
      child = spawn(spec.command, spec.args, {
        cwd: spec.cwd || this.root,
        env: { ...process.env, ...(spec.env || {}) },
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
        shell: !!spec.shell,
      });
    } catch (e) {
      state.lastError = e.message;
      this.log("error", `could not spawn ${spec.name}: ${e.message}`);
      this.handleExit(state, null, null, e.message);
      return;
    }

    state.child = child;
    state.pid = child.pid || null;
    state.status = child.pid ? "running" : "starting";
    this.log("info", `starting ${spec.name}${child.pid ? ` (pid ${child.pid})` : ""}: ${spec.command} ${spec.args.join(" ")}`.trim());
    this.pipeStream(child.stdout, state, "stdout");
    this.pipeStream(child.stderr, state, "stderr");

    child.on("error", (e) => {
      state.lastError = e.message;
      this.log("error", `${spec.name} process error: ${e.message}`);
      this.handleExit(state, child, null, null);
    });
    child.on("exit", (code, signal) => {
      this.handleExit(state, child, code, signal);
    });
    this.writeState();
  }

  handleExit(state, child, code, signal) {
    if (state.exitHandledFor === child && child !== null) return;
    if (child !== null) state.exitHandledFor = child;
    if (state.child === child) {
      state.child = null;
      state.pid = null;
    }
    state.lastExitCode = code;
    state.lastExitSignal = signal || null;

    if (this.shuttingDown) {
      state.status = "stopped";
      return;
    }

    const how = signal ? `signal ${signal}` : `code ${code}`;
    this.log("warn", `${state.spec.name} exited (${how}); total restarts so far: ${state.restarts}`);
    this.scheduleRestart(state, `${state.spec.name} exited (${how})`);
    this.writeState();
  }

  scheduleRestart(state, reason) {
    if (this.shuttingDown) {
      state.status = "stopped";
      return;
    }
    if (!state.spec.restart) {
      state.status = "down";
      this.log("warn", `${state.spec.name} restart disabled; leaving it down (${reason})`);
      this.writeState();
      return;
    }
    const now = Date.now();
    const cutoff = now - this.config.restartWindowMs;
    state.restartTimes = state.restartTimes.filter((t) => t > cutoff);
    if (state.restartTimes.length >= this.config.maxRestarts) {
      state.status = "failed";
      this.log("error", `${state.spec.name} exceeded max restarts (${this.config.maxRestarts} in ${this.config.restartWindowMs}ms); marking failed and alerting`);
      this.alert(state, reason);
      this.writeState();
      return;
    }
    state.restartTimes.push(now);
    state.restarts += 1;
    const attempt = state.restartTimes.length;
    const delay = computeBackoffDelay(attempt, { baseMs: this.config.backoffBaseMs, maxMs: this.config.backoffMaxMs });
    state.status = "restarting";
    this.log("warn", `restarting ${state.spec.name} in ${delay}ms (attempt ${attempt}/${this.config.maxRestarts} in window, total ${state.restarts})`);
    state.restartTimer = setTimeout(() => {
      state.restartTimer = null;
      if (!this.shuttingDown) this.startChild(state);
    }, delay);
    state.restartTimer.unref?.();
    this.writeState();
  }

  killChild(state, signal) {
    const child = state.child;
    if (!child || child.exitCode !== null || child.signalCode) return;
    try {
      if (process.platform !== "win32" && child.pid) process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch {
      try { child.kill(signal); } catch (e) { logCatch("killChild", e); }
    }
  }

  killAll(signal) {
    for (const state of this.children.values()) this.killChild(state, signal);
  }

  async waitForChildrenExit(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const anyAlive = [...this.children.values()].some((s) => s.child && s.child.exitCode === null && !s.child.signalCode);
      if (!anyAlive) return true;
      await sleep(25);
    }
    return ![...this.children.values()].some((s) => s.child && s.child.exitCode === null && !s.child.signalCode);
  }

  /* ----- health checks ----- */

  async checkUrl(url) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(this.config.healthTimeoutMs), redirect: "follow" });
      const status = res.status;
      try { res.body?.cancel(); } catch {}
      return { url, ok: status < 400, status, error: null, lastAt: new Date().toISOString() };
    } catch (e) {
      return { url, ok: false, status: null, error: e && e.message ? e.message : String(e), lastAt: new Date().toISOString() };
    }
  }

  /**
   * Daemon readiness probe (sprint/91): GET the daemon /health path.
   * 404 -> /ping liveness fallback (older daemon; recorded as source). Malformed
   * JSON / unknown status on 200 -> failure. 503 or status not-ready -> failure
   * toward the existing threshold. degraded -> ok:true with verdict "degraded"
   * (handled by the caller via the separate degraded counter).
   */
  async checkDaemonHealth(url) {
    const lastAt = new Date().toISOString();
    const done = (o) => ({ url, lastAt, ...o });
    let res;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(this.config.healthTimeoutMs), redirect: "follow" });
    } catch (e) {
      return done({ ok: false, verdict: "failure", source: "health", status: null, reasons: [], error: e && e.message ? e.message : String(e) });
    }
    if (res.status === 404) {
      let pingUrl = url;
      try { const u = new URL(url); u.pathname = "/ping"; u.search = ""; pingUrl = u.href; } catch {}
      try {
        const pr = await fetch(pingUrl, { signal: AbortSignal.timeout(this.config.healthTimeoutMs), redirect: "follow" });
        try { await pr.text(); } catch {}
        const ok = pr.status < 400;
        return done({ ok, verdict: ok ? "ready" : "failure", source: "ping-fallback", status: pr.status, reasons: ok ? [] : ["ping fallback failed"], error: ok ? null : `HTTP ${pr.status}` });
      } catch (e) {
        return done({ ok: false, verdict: "failure", source: "ping-fallback", status: null, reasons: [], error: e && e.message ? e.message : String(e) });
      }
    }
    let text = "";
    try { text = await res.text(); } catch {}
    let body = null;
    try { body = JSON.parse(text); } catch {}
    const st = body && typeof body === "object" ? body.status : undefined;
    const reasons = body && Array.isArray(body.reasons) ? body.reasons.map(String) : [];
    if (res.status === 503 || st === "not-ready") {
      return done({ ok: false, verdict: "not-ready", source: "health", status: res.status, reasons, error: `not-ready (HTTP ${res.status})` });
    }
    if (res.status !== 200) return done({ ok: false, verdict: "failure", source: "health", status: res.status, reasons: [], error: `HTTP ${res.status}` });
    if (st !== "ready" && st !== "degraded") {
      return done({ ok: false, verdict: "failure", source: "health", status: res.status, reasons: [], error: `malformed /health payload (status=${JSON.stringify(st)})` });
    }
    if (st === "degraded") return done({ ok: true, verdict: "degraded", source: "health", status: res.status, reasons, error: null });
    return done({ ok: true, verdict: "ready", source: "health", status: res.status, reasons: [], error: null });
  }

  async healthCheckOnce() {
    if (this.healthInFlight || this.shuttingDown) return;
    this.healthInFlight = true;
    try {
      const tasks = [];
      for (const state of this.children.values()) {
        const url = state.spec.healthUrl;
        if (!url) continue;
        if (!state.child || state.status !== "running" && state.status !== "starting") continue;
        tasks.push(
          (state.spec.daemonHealth ? this.checkDaemonHealth(url) : this.checkUrl(url)).then((result) => {
            this.healthResults.set(url, result);
            state.lastHealthOk = result.ok;
            state.lastHealthAt = result.lastAt;
            state.lastHealthStatus = result.status;
            state.lastHealthError = result.error;
            if (state.spec.daemonHealth) {
              state.lastHealthVerdict = result.verdict || null;
              state.lastHealthSource = result.source || null;
              state.degradedReasons = result.verdict === "degraded" ? [...(result.reasons || [])] : [];
            }
            const graceMs = this.config.healthGraceMs ?? state.spec.healthGraceMs ?? 20000;
            const inGrace = state.childStartedAt !== null && Date.now() - state.childStartedAt < graceMs;
            const degradedTooLong = result.verdict === "degraded" && state.spec.daemonHealth && this.config.degradedRestartAfterSec > 0 && state.degradedSinceMs !== null && Date.now() - state.degradedSinceMs >= this.config.degradedRestartAfterSec * 1000;
            if (result.verdict === "degraded" && state.spec.daemonHealth && !inGrace && !degradedTooLong) {
              if (state.consecutiveDegraded === 0) state.degradedSinceMs = Date.now();
              state.consecutiveDegraded += 1;
              state.consecutiveHealthFailures = 0;
              this.log("warn", `${state.spec.name} health degraded ${state.consecutiveDegraded} (${url}: ${(result.reasons || []).join("; ") || "no reasons given"}); not restarting on degraded alone`);
            } else if (result.ok && !degradedTooLong) {
              if (state.consecutiveHealthFailures > 0) {
                this.log("info", `${state.spec.name} health check recovered (${url} -> HTTP ${result.status})`);
              }
              state.consecutiveHealthFailures = 0;
              state.consecutiveDegraded = 0;
              state.degradedSinceMs = null;
              state.degradedReasons = [];
            } else if (inGrace) {
              this.log("warn", `${state.spec.name} health check failing during startup grace (${url}: ${result.error || "HTTP " + result.status})`);
            } else {
              state.consecutiveHealthFailures += 1;
              this.log("warn", `${state.spec.name} health check failed ${state.consecutiveHealthFailures}/${this.config.healthFailureThreshold} (${url}: ${result.error || "HTTP " + result.status})`);
              if (state.consecutiveHealthFailures >= this.config.healthFailureThreshold) {
                state.consecutiveHealthFailures = 0;
                state.consecutiveDegraded = 0;
                state.degradedSinceMs = null;
                this.log("error", `${state.spec.name} appears hung (health checks failing); terminating for restart`);
                this.killChild(state, "SIGTERM");
              }
            }
          }),
        );
      }
      for (const url of this.config.healthUrls) {
        tasks.push(this.checkUrl(url).then((result) => this.healthResults.set(url, result)));
      }
      if (tasks.length) await Promise.allSettled(tasks);
    } finally {
      this.healthInFlight = false;
    }
  }

  /* ----- status HTTP server ----- */

  /* ── run watchdog (sprint/96): REPORT-ONLY — never kills/restarts runs.
   * Auth: reads the daemon operator token from watchdogTokenFile
   * (default $WINKIT_HOME/token, same OS user) fresh each tick and sends it as
   * Bearer; the token is never logged or surfaced in status/events. Fetches
   * GET /runs, keeps ONLY enumerated v2 fields (daemon run objects may carry
   * prompt text — never spread/log them), and feeds SupervisorEscalation. */
  async watchdogTick() {
    if (!this.runEscalation || this.watchdogInFlight || this.shuttingDown) return;
    this.watchdogInFlight = true;
    try {
      let token = "";
      try { token = fs.readFileSync(this.config.watchdogTokenFile, "utf8").trim(); } catch {}
      if (!token) {
        if (!this._watchdogAuthWarned) { this._watchdogAuthWarned = true; this.log("warn", `watchdog: operator token unreadable at ${this.config.watchdogTokenFile}; run escalation idle`); }
        this.watchdogLastRunAtMs = Date.now();
        return;
      }
      this._watchdogAuthWarned = false;
      const url = `http://127.0.0.1:${this.config.daemonPort}/runs`;
      let runs = [];
      try {
        const res = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(this.config.healthTimeoutMs) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = await res.json();
        runs = Array.isArray(body?.runs) ? body.runs : [];
      } catch (e) {
        const msg = `watchdog fetch /runs failed: ${e.message}`;
        if (this._watchdogLastError !== msg) { this._watchdogLastError = msg; this.log("warn", msg); }
        this.watchdogLastRunAtMs = Date.now();
        return;
      }
      this._watchdogLastError = null;
      const fields = runs.map((r) => ({
        runId: r.runId ?? r.run ?? null,
        status: r.status ?? r.state ?? null,
        state: r.state ?? r.status ?? null,
        workspaceId: typeof r.workspaceId === "string" ? r.workspaceId : null,
        startedAt: r.startedAt ?? null,
        endedAt: r.endedAt ?? null,
        lastEventAt: r.lastEventAt ?? null,
        lastEventSeq: typeof r.lastEventSeq === "number" ? r.lastEventSeq : null,
        procAlive: typeof r.procAlive === "boolean" ? r.procAlive : null,
        hitlHeld: typeof r.hitlHeld === "boolean" ? r.hitlHeld : undefined,
        detached: typeof r.detached === "boolean" ? r.detached : undefined,
      })).filter((r) => r.runId !== null && r.runId !== undefined);
      const nowMs = Date.now();
      const result = await this.runEscalation.tick(fields, { nowMs });
      const seen = new Set();
      this.watchdogRuns = result.verdicts.map((v) => {
        seen.add(v.runId);
        const prevEp = this.watchdogEpisodeSince.get(v.runId);
        if (!prevEp || prevEp.verdict !== v.verdict) this.watchdogEpisodeSince.set(v.runId, { verdict: v.verdict, sinceMs: nowMs });
        const ep = this.watchdogEpisodeSince.get(v.runId);
        return { runId: v.runId, verdict: v.verdict, episodeAgeSec: Math.max(0, Math.floor((nowMs - ep.sinceMs) / 1000)) };
      });
      for (const id of [...this.watchdogEpisodeSince.keys()]) if (!seen.has(id)) this.watchdogEpisodeSince.delete(id);
      this.watchdogLastRunAtMs = nowMs;
      // Interplay with 91 health verdicts: stalled runs while the daemon child
      // itself reports degraded get one combined warn line (still report-only).
      const stalledCount = this.watchdogRuns.filter((r) => r.verdict === "stalled").length;
      if (stalledCount > 0 && this.children.get("daemon")?.lastHealthVerdict === "degraded") {
        this.log("warn", `watchdog: ${stalledCount} stalled run(s) while daemon health is degraded — report-only; restart stays with the daemon/user`);
      }
    } finally {
      this.watchdogInFlight = false;
    }
  }

  getStatus() {
    const now = Date.now();
    const cutoff = now - this.config.restartWindowMs;
    const children = [...this.children.values()].map((s) => ({
      name: s.spec.name,
      pid: s.pid,
      restarts: s.restarts,
      status: s.status,
      spawnedCount: s.spawnedCount,
      restartsInWindow: s.restartTimes.filter((t) => t > cutoff).length,
      startedAt: s.childStartedAt ? iso(s.childStartedAt) : null,
      lastExitCode: s.lastExitCode,
      lastExitSignal: s.lastExitSignal,
      lastError: s.lastError,
      health: {
        url: s.spec.healthUrl || null,
        ok: s.lastHealthOk,
        lastCheckedAt: s.lastHealthAt,
        statusCode: s.lastHealthStatus,
        error: s.lastHealthError,
        consecutiveFailures: s.consecutiveHealthFailures,
        verdict: s.lastHealthVerdict || null,
        healthVerdict: s.lastHealthVerdict || null,
        lastHealthAt: s.lastHealthAt,
        degradedReasons: s.degradedReasons || [],
        consecutiveDegraded: s.consecutiveDegraded || 0,
        source: s.lastHealthSource || null,
      },
    }));
    const anyFailed = children.some((c) => c.status === "failed");
    const anyDegraded = children.some((c) => ["restarting", "down", "starting"].includes(c.status) || c.health?.verdict === "degraded");
    return {
      ok: !anyFailed,
      status: this.shuttingDown ? "stopping" : anyFailed ? "failed" : anyDegraded ? "degraded" : "ok",
      uptime: Math.floor((now - this.startedAt) / 1000),
      uptimeMs: now - this.startedAt,
      startedAt: iso(this.startedAt),
      version: this.config.version,
      mode: this.config.mode,
      children,
      watchdog: {
        enabled: !!this.config.watchdog,
        lastRunAt: this.watchdogLastRunAtMs ? iso(this.watchdogLastRunAtMs) : null,
        runs: this.watchdogRuns,
        events: this.watchdogEvents,
      },
      healthChecks: [...this.healthResults.values()],
    };
  }

  getLogs(n = 200, source = null) {
    const count = Math.max(1, Math.min(5000, Number.isFinite(n) ? Math.floor(n) : 200));
    const filtered = source ? this.ring.filter((e) => e.source === source) : this.ring;
    const entries = filtered.slice(-count);
    return {
      count: entries.length,
      lines: entries.map((e) => `${e.ts} [${e.source}${e.stream && e.stream !== "info" ? ":" + e.stream : ""}] ${e.line}`),
      entries,
    };
  }

  sendJson(res, code, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(body);
  }

  handleStatusRequest(req, res) {
    try {
      const url = new URL(req.url || "/", "http://x");
      const p = url.pathname;
      if (req.method !== "GET") return this.sendJson(res, 405, { error: "method not allowed" });
      if (p === "/health" || p === "/healthz") return this.sendJson(res, 200, this.getStatus());
      if (p === "/logs") {
        const nRaw = url.searchParams.get("n");
        const n = nRaw === null ? 200 : Number(nRaw);
        return this.sendJson(res, 200, this.getLogs(Number.isFinite(n) ? n : 200, url.searchParams.get("source")));
      }
      if (p === "/") {
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
        return res.end(`winkit-supervisor v${this.config.version} (${this.config.mode})\nGET /health\nGET /logs?n=200\n`);
      }
      return this.sendJson(res, 404, { error: "not found" });
    } catch (e) {
      return this.sendJson(res, 500, { error: String(e && e.message ? e.message : e) });
    }
  }

  startStatusServer() {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this.handleStatusRequest(req, res));
      server.once("error", reject);
      server.listen(this.config.statusPort, this.config.statusHost, () => {
        server.removeListener("error", reject);
        server.on("error", (e) => this.log("error", `status server error: ${e.message}`));
        this.statusServer = server;
        resolve(server);
      });
    });
  }

  async closeStatusServer() {
    const server = this.statusServer;
    this.statusServer = null;
    if (!server) return;
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          resolve();
        }
      };
      try { server.close(finish); } catch { finish(); }
      try { server.closeAllConnections?.(); } catch (e) { logCatch("finish", e); }
      setTimeout(finish, 2000).unref?.();
    });
  }

  /* ----- lifecycle ----- */

  async start() {
    if (this.started) throw new Error("supervisor already started");
    this.ensureWriters();
    await this.acquireLock();
    try {
      await this.startStatusServer();
    } catch (e) {
      this.releaseLock();
      throw e;
    }
    this.started = true;
    const { mode, statusPort, statusHost } = this.config;
    this.log("info", `winkit-supervisor v${this.config.version} ready (mode=${mode}, status=http://${statusHost}:${statusPort}/health, lock=${this.config.lockFile})`);
    if (mode === "prod" && !fs.existsSync(path.join(this.root, ".next", "BUILD_ID"))) {
      this.log("warn", "prod mode but no .next/BUILD_ID found; `next start` will fail until you run `npm run build`");
    }
    for (const state of this.children.values()) this.startChild(state);
    if (this.config.healthIntervalMs > 0) {
      this.healthTimer = setInterval(() => {
        this.healthCheckOnce().catch((e) => this.log("error", `health check error: ${e.message}`));
      }, this.config.healthIntervalMs);
      this.healthTimer.unref?.();
    }
    if (this.config.watchdog && this.runEscalation) {
      this.watchdogTimer = setInterval(() => {
        this.watchdogTick().catch((e) => this.log("error", `watchdog tick error: ${e.message}`));
      }, this.config.watchdogIntervalSec * 1000);
      this.watchdogTimer.unref?.();
      this.log("info", `run watchdog enabled (interval ${this.config.watchdogIntervalSec}s, REPORT-ONLY: never kills runs)`);
    }
    this.stateTimer = setInterval(() => {
      if (!this.shuttingDown) this.writeState();
    }, 30000);
    this.stateTimer.unref?.();
    this.writeState();
    return this;
  }

  async stop(signal = "SIGTERM") {
    if (this.stopPromise) return this.stopPromise;
    this.stopPromise = (async () => {
      this.shuttingDown = true;
      this.log("info", `shutting down (${signal}); stopping ${[...this.children.keys()].join(", ") || "children"}...`);
      if (this.healthTimer) {
        clearInterval(this.healthTimer);
        this.healthTimer = null;
      }
      if (this.watchdogTimer) {
        clearInterval(this.watchdogTimer);
        this.watchdogTimer = null;
      }
      if (this.stateTimer) {
        clearInterval(this.stateTimer);
        this.stateTimer = null;
      }
      for (const state of this.children.values()) {
        if (state.restartTimer) {
          clearTimeout(state.restartTimer);
          state.restartTimer = null;
        }
      }
      await this.closeStatusServer();
      this.killAll("SIGTERM");
      const exited = await this.waitForChildrenExit(this.config.shutdownTimeoutMs);
      if (!exited) {
        this.log("warn", `children did not exit within ${this.config.shutdownTimeoutMs}ms; sending SIGKILL to process groups`);
        this.killAll("SIGKILL");
        await this.waitForChildrenExit(2000);
      }
      for (const state of this.children.values()) {
        if (state.status === "running" || state.status === "starting") state.status = "stopped";
      }
      if (this.pendingAlerts.size) {
        await Promise.race([Promise.allSettled([...this.pendingAlerts]), sleep(1000)]);
      }
      this.log("info", "shutdown complete");
      for (const w of this.writers.values()) w.close();
      this.supervisorWriter?.close();
      this.releaseLock();
    })();
    return this.stopPromise;
  }
}

export function createSupervisor(overrides = {}) {
  return new Supervisor(resolveConfig(overrides));
}

/* ───────────────────────── main ───────────────────────── */

export async function main(argv = process.argv.slice(2)) {
  let cli;
  try {
    cli = parseArgs(argv);
  } catch (e) {
    process.stderr.write(`[supervisor] ${e.message}\n`);
    return 2;
  }
  if (cli.help) {
    process.stdout.write(USAGE + "\n");
    return 0;
  }

  let supervisor;
  try {
    supervisor = createSupervisor(cli);
  } catch (e) {
    process.stderr.write(`[supervisor] invalid configuration: ${e.message}\n`);
    return 2;
  }

  let stopping = false;
  const onSignal = (sig) => {
    if (stopping) {
      try { process.stdout.write("[supervisor] second signal received; forcing SIGKILL\n"); } catch (e) { logCatch("onSignal", e); }
      supervisor.killAll("SIGKILL");
      setTimeout(() => process.exit(130), 500);
      return;
    }
    stopping = true;
    supervisor
      .stop(sig)
      .then(() => process.exit(0))
      .catch(() => process.exit(1));
  };
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => onSignal(sig));
  process.on("uncaughtException", (e) => {
    try { process.stderr.write(`[supervisor] uncaughtException: ${e && e.stack ? e.stack : e}\n`); } catch {}
    if (!stopping) {
      stopping = true;
      supervisor.stop("uncaughtException").then(() => process.exit(1), () => process.exit(1));
    }
  });
  process.on("unhandledRejection", (e) => {
    try { process.stderr.write(`[supervisor] unhandledRejection: ${e && e.stack ? e.stack : e}\n`); } catch {}
  });

  try {
    await supervisor.start();
  } catch (e) {
    process.stderr.write(`[supervisor] failed to start: ${e && e.message ? e.message : e}\n`);
    return e && e.code === "ELOCKED" ? 1 : e && e.code === "EUSAGE" ? 2 : 1;
  }

  // Stay alive until a signal drives stop() -> process.exit().
  return new Promise(() => {});
}

if (IS_MAIN) {
  main().then(
    (code) => {
      if (typeof code === "number") process.exit(code);
    },
    (e) => {
      process.stderr.write(`[supervisor] fatal: ${e && e.stack ? e.stack : e}\n`);
      process.exit(1);
    },
  );
}
