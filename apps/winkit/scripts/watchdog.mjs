#!/usr/bin/env node
// Winkit run-silence watchdog — external, read-only observer for Claude Code runs.
//
// Watches ~/.winkit/runs (daemon RunJournal output: <id>.ndjson frames {seq,t,...}
// plus <id>.meta.json {status,startedAt,endedAt,lastSeq,pid,...}), tracks the age of
// each run's last journal event, and classifies it:
//   alive   — event within the warn window
//   silent  — event older than warn-after but younger than stall-after (or older than
//             stall-after when completion cannot be proven — see below)
//   stalled — no event for >= stall-after while meta says the run is active
//   done    — meta says terminal (completed/error/stopped, or an endedAt with a
//             non-active status), however old the last event is
//   unknown — no journal event timestamps at all
//
// Honesty rule: a run whose state cannot be discovered (no/unreadable meta) is capped
// at `silent` no matter how old its last event is, with reason "completion unknown".
// The watchdog never guesses `stalled` or `done` without evidence in the files, and
// it never kills or restarts anything (report-only; see 23-watchdog.md for why there
// is deliberately no --act restart: the daemon exposes no resume/restart route for an
// existing run).
//
// Usage:
//   node scripts/watchdog.mjs [--once] [--runs-dir ~/.winkit/runs]
//       [--warn-after-sec 120] [--stall-after-sec 600] [--interval-sec 10]
//       [--log scripts/watchdog.log] [--webhook <url>]
//
// Environment fallbacks: WINKIT_WATCHDOG_RUNS_DIR / WINKIT_RUNS_DIR / WINKIT_HOME/runs
// for the directory; WATCHDOG_WEBHOOK_URL / WINKIT_WATCHDOG_WEBHOOK_URL /
// SUPERVISOR_WEBHOOK_URL for the stall webhook.
//
// Importing this module has no side effects; it only runs when executed directly.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const VERSION = "1.0.0";

const IS_MAIN = (() => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const TERMINAL_STATUSES = new Set(["completed", "error", "stopped", "finished", "done", "failed", "cancelled", "canceled"]);
const ACTIVE_STATUSES = new Set(["running", "active"]);

function usageError(message) {
  const e = new Error(message);
  e.code = "EUSAGE";
  return e;
}

export const USAGE = `winkit-watchdog v${VERSION} — read-only Claude Code run-silence watchdog

Usage: node scripts/watchdog.mjs [--once] [options]

Options:
  --runs-dir <dir>            runs directory (default ~/.winkit/runs, honours $WINKIT_HOME)
  --warn-after-sec <n>        silence warn threshold in seconds (default 120)
  --stall-after-sec <n>       stall threshold in seconds (default 600)
  --interval-sec <n>          poll interval in seconds (default 10)
  --max-polls <n>             exit after N polls (loop mode)
  --once                      single poll, print table, exit
  --log <path>                JSONL transition log (default scripts/watchdog.log)
  --no-log                    disable the transition log
  --webhook <url>             POST JSON when a run stalls (env: WATCHDOG_WEBHOOK_URL)
  --webhook-cooldown-sec <n>  min seconds between stall alerts per run (default 900)
  --fail-on-stall             --once exits 3 if any run is stalled
  --act report|restart        report-only (default); restart is refused: the daemon
                              has no resume/restart route for an existing run
  -h, --help                  show this help

Exit codes: 0 = report printed, 2 = usage error / refused --act, 3 = --fail-on-stall
with a stalled run, 1 = runtime error.`;

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === "EPERM";
  }
}

/* ───────────────────────── silence policy (pure) ───────────────────────── */

export function thresholdsMs(thresholds = {}) {
  const pickMs = (...vals) => {
    for (const v of vals) if (v !== undefined && v !== null && v !== "") return Number(v);
    return undefined;
  };
  const warnAfterMs = pickMs(thresholds.warnAfterMs, thresholds.warnMs, thresholds.warnAfterSec !== undefined ? Number(thresholds.warnAfterSec) * 1000 : undefined, 120000);
  const stallAfterMs = pickMs(thresholds.stallAfterMs, thresholds.stallMs, thresholds.stallAfterSec !== undefined ? Number(thresholds.stallAfterSec) * 1000 : undefined, 600000);
  if (!Number.isFinite(warnAfterMs) || warnAfterMs < 0) throw usageError(`warn threshold must be >= 0ms (got ${thresholds.warnAfterMs ?? thresholds.warnAfterSec})`);
  if (!Number.isFinite(stallAfterMs) || stallAfterMs < warnAfterMs) throw usageError(`stall threshold (${stallAfterMs}ms) must be >= warn threshold (${warnAfterMs}ms)`);
  return { warnAfterMs, stallAfterMs };
}

function normalizeRunState(runState) {
  const out = { status: null, known: false, terminal: false, active: false, paused: false, endedAtMs: null, pidAlive: null };
  let status = null;
  if (typeof runState === "string") {
    status = runState;
  } else if (runState && typeof runState === "object") {
    status = typeof runState.status === "string" ? runState.status : typeof runState.state === "string" ? runState.state : null;
    const ended = runState.endedAt !== undefined ? runState.endedAt : runState.endedAtMs;
    const endedMs = typeof ended === "number" ? ended : Date.parse(String(ended || ""));
    if (Number.isFinite(endedMs)) out.endedAtMs = endedMs;
    if (typeof runState.pidAlive === "boolean") out.pidAlive = runState.pidAlive;
  }
  if (status) {
    const s = status.trim().toLowerCase();
    out.status = s;
    out.known = s !== "" && s !== "unknown";
    out.terminal = TERMINAL_STATUSES.has(s);
    out.active = ACTIVE_STATUSES.has(s);
    out.paused = s === "paused";
    // finish() in the daemon only writes endedAt on terminal states; an endedAt
    // alongside a non-active status is completion evidence even if the status
    // string is one this watchdog does not recognise.
    if (!out.active && !out.paused && out.endedAtMs !== null) out.terminal = true;
  }
  return out;
}

/**
 * Pure silence policy.
 * evaluateRun({ nowMs, lastEventMs, runState }, thresholds)
 *   -> { verdict: 'alive'|'silent'|'stalled'|'done'|'unknown', idleMs, reason }
 * thresholds: { warnAfterMs, stallAfterMs } (or warnAfterSec/stallAfterSec; defaults 120s/600s).
 * Boundaries: idle == warnAfterMs is already `silent`; idle == stallAfterMs is `stalled` (active runs).
 * runState may be a status string or { status, endedAt, pidAlive } (as built by scanRuns).
 */
export function evaluateRun({ nowMs = Date.now(), lastEventMs = null, runState = null } = {}, thresholds = {}) {
  const { warnAfterMs, stallAfterMs } = thresholdsMs(thresholds);
  const st = normalizeRunState(runState);
  const hasEvent = typeof lastEventMs === "number" && Number.isFinite(lastEventMs);
  const idleMs = hasEvent ? Math.max(0, Math.round(nowMs - lastEventMs)) : null;

  if (st.terminal) {
    return {
      verdict: "done",
      idleMs,
      reason: `meta status is ${st.status}${st.endedAtMs !== null ? " with endedAt" : ""} (terminal); last-event age does not matter`,
    };
  }
  if (!hasEvent) {
    return {
      verdict: "unknown",
      idleMs: null,
      reason: st.known ? `no journal event timestamps (run state: ${st.status})` : "no journal events and run state unknown",
    };
  }
  // Daemon semantics (pruneRunJournals): a 'running' journal whose recorded daemon
  // pid is dead is finalised as error. Mirrored read-only, and only once the run is
  // already past the warn window — a just-died daemon with a seconds-old event is
  // reported from its event age, not declared done.
  if (st.pidAlive === false && (st.active || st.paused) && idleMs >= warnAfterMs) {
    return {
      verdict: "done",
      idleMs,
      reason: `recorded daemon pid is dead and last event is ${idleMs}ms old; the daemon would finalise this journal as error (inferred, not observed from the run itself)`,
    };
  }
  if (idleMs < warnAfterMs) {
    return {
      verdict: "alive",
      idleMs,
      reason: st.known
        ? `last event ${idleMs}ms ago (< warn ${warnAfterMs}ms, run state: ${st.status})`
        : `last event ${idleMs}ms ago (< warn ${warnAfterMs}ms; run state unknown)`,
    };
  }
  if (st.paused) {
    return {
      verdict: "silent",
      idleMs,
      reason: `no event for ${idleMs}ms (>= warn ${warnAfterMs}ms) but run is paused; silence is expected, so this is never 'stalled'`,
    };
  }
  if (idleMs < stallAfterMs) {
    return {
      verdict: "silent",
      idleMs,
      reason: st.known
        ? `no event for ${idleMs}ms (>= warn ${warnAfterMs}ms, < stall ${stallAfterMs}ms, run state: ${st.status})`
        : `no event for ${idleMs}ms (>= warn ${warnAfterMs}ms, < stall ${stallAfterMs}ms); completion unknown (no meta state), capped at silent`,
    };
  }
  if (st.active) {
    return {
      verdict: "stalled",
      idleMs,
      reason: `no event for ${idleMs}ms (>= stall ${stallAfterMs}ms) while run state is ${st.status}`,
    };
  }
  return {
    verdict: "silent",
    idleMs,
    reason: `no event for ${idleMs}ms (>= stall ${stallAfterMs}ms) but completion unknown: ${st.known ? `run state ${JSON.stringify(st.status)} is neither active nor terminal` : "no discoverable run state"}; verdict capped at silent, not stalled`,
  };
}

/* ───────────────────────── filesystem scan ───────────────────────── */

const TAIL_BYTES = 1024 * 1024;

function readJournalTail(filePath) {
  // Returns { lastEventMs, lastEventSource, lastType, lastEvent, lastSeqFrame, malformedLines, frames }
  const out = { lastEventMs: null, lastEventSource: null, lastType: null, lastEvent: null, lastSeqFrame: null, malformedLines: 0, frames: 0 };
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return out;
  }
  const parseText = (text) => {
    let sawValid = false;
    const lines = text.split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      if (!line.trim()) continue;
      let frame;
      try {
        frame = JSON.parse(line);
      } catch {
        out.malformedLines += 1;
        continue;
      }
      if (!frame || typeof frame !== "object") {
        out.malformedLines += 1;
        continue;
      }
      out.frames += 1;
      if (!sawValid) {
        sawValid = true;
        out.lastType = typeof frame.type === "string" ? frame.type : null;
        out.lastEvent = typeof frame.event === "string" ? frame.event : null;
        out.lastSeqFrame = Number.isFinite(frame.seq) ? frame.seq : null;
      }
      if (out.lastEventMs === null && Number.isFinite(frame.t) && frame.t > 0) {
        out.lastEventMs = frame.t;
        out.lastEventSource = "frame-t";
      }
    }
    return sawValid;
  };

  if (stat.size <= TAIL_BYTES) {
    try {
      parseText(fs.readFileSync(filePath, "utf8"));
    } catch {}
  } else {
    try {
      const fd = fs.openSync(filePath, "r");
      try {
        const buf = Buffer.alloc(TAIL_BYTES);
        const { bytesRead } = fs.readSync(fd, buf, 0, TAIL_BYTES, stat.size - TAIL_BYTES);
        let text = buf.subarray(0, bytesRead).toString("utf8");
        const nl = text.indexOf("\n");
        if (nl >= 0) text = text.slice(nl + 1); // drop partial first line of the tail window
        parseText(text);
      } finally {
        fs.closeSync(fd);
      }
    } catch {}
    if (out.lastEventMs === null) {
      // No timestamped frame in the tail window: fall back to a full read before giving up.
      out.malformedLines = 0;
      out.frames = 0;
      try {
        parseText(fs.readFileSync(filePath, "utf8"));
      } catch {}
    }
  }
  if (out.lastEventMs === null) {
    out.lastEventMs = stat.mtimeMs;
    out.lastEventSource = "ndjson-mtime";
  }
  return out;
}

function readMeta(metaPath, aliveFn) {
  const out = { status: null, startedAt: null, endedAt: null, pid: null, pidAlive: null, workspaceId: null, turnId: null, lastSeqMeta: null, metaError: null, metaMtimeMs: null };
  let stat;
  try {
    stat = fs.statSync(metaPath);
    out.metaMtimeMs = stat.mtimeMs;
  } catch {
    out.metaError = "missing";
    return out;
  }
  let meta;
  try {
    meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  } catch (e) {
    out.metaError = `unreadable: ${e.message}`;
    return out;
  }
  if (!meta || typeof meta !== "object") {
    out.metaError = "not an object";
    return out;
  }
  out.status = typeof meta.status === "string" ? meta.status : null;
  out.startedAt = meta.startedAt || null;
  out.endedAt = meta.endedAt || null;
  out.pid = Number.isInteger(meta.pid) ? meta.pid : null;
  out.pidAlive = out.pid !== null ? !!aliveFn(out.pid) : null;
  out.workspaceId = meta.workspaceId || null;
  out.turnId = meta.turnId || null;
  out.lastSeqMeta = Number.isFinite(meta.lastSeq) ? meta.lastSeq : null;
  return out;
}

/**
 * Scan a runs directory (read-only). Returns
 * { runsDir, dirExists, errors: [string], runs: [observation] } sorted newest-event first.
 */
export function scanRuns(runsDir, { nowMs = Date.now(), thresholds = {}, aliveFn = pidAlive } = {}) {
  let names;
  try {
    names = fs.readdirSync(runsDir);
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return { runsDir, dirExists: false, errors: [`runs dir ${runsDir} does not exist`], runs: [] };
    return { runsDir, dirExists: false, errors: [`cannot read runs dir ${runsDir}: ${e.message}`], runs: [] };
  }
  const byId = new Map();
  for (const name of names) {
    let id = null;
    let kind = null;
    if (name.endsWith(".ndjson")) {
      id = name.slice(0, -".ndjson".length);
      kind = "ndjson";
    } else if (name.endsWith(".meta.json")) {
      id = name.slice(0, -".meta.json".length);
      kind = "meta";
    }
    if (!id) continue;
    if (!byId.has(id)) byId.set(id, {});
    byId.get(id)[kind] = path.join(runsDir, name);
  }

  const runs = [];
  for (const [runId, files] of byId) {
    const meta = files.meta ? readMeta(files.meta, aliveFn) : { status: null, startedAt: null, endedAt: null, pid: null, pidAlive: null, workspaceId: null, turnId: null, lastSeqMeta: null, metaError: "missing", metaMtimeMs: null };
    const tail = files.ndjson
      ? readJournalTail(files.ndjson)
      : { lastEventMs: meta.metaMtimeMs, lastEventSource: meta.metaMtimeMs !== null ? "meta-mtime" : null, lastType: null, lastEvent: null, lastSeqFrame: null, malformedLines: 0, frames: 0 };
    const runState = { status: meta.status, endedAt: meta.endedAt, pidAlive: meta.pidAlive };
    const ev = evaluateRun({ nowMs, lastEventMs: tail.lastEventMs, runState }, thresholds);
    runs.push({
      run: runId,
      runId,
      status: meta.status,
      runState,
      startedAt: meta.startedAt,
      endedAt: meta.endedAt,
      workspaceId: meta.workspaceId,
      turnId: meta.turnId,
      pid: meta.pid,
      pidAlive: meta.pidAlive,
      metaError: meta.metaError,
      lastSeqMeta: meta.lastSeqMeta,
      lastSeqFrame: tail.lastSeqFrame,
      framesScanned: tail.frames,
      malformedLines: tail.malformedLines,
      lastEventMs: tail.lastEventMs,
      lastEventAt: tail.lastEventMs !== null && tail.lastEventMs !== undefined ? new Date(tail.lastEventMs).toISOString() : null,
      lastEventSource: tail.lastEventSource,
      lastType: tail.lastType,
      lastEvent: tail.lastEvent,
      idleMs: ev.idleMs,
      verdict: ev.verdict,
      reason: ev.reason,
    });
  }
  runs.sort((a, b) => {
    const av = a.lastEventMs ?? -1;
    const bv = b.lastEventMs ?? -1;
    if (bv !== av) return bv - av;
    return a.runId.localeCompare(b.runId);
  });
  return { runsDir, dirExists: true, errors: [], runs };
}

/* ───────────────────────── rendering ───────────────────────── */

export function formatAge(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "-";
  const s = Math.floor(Math.max(0, ms) / 1000);
  const pad = (n) => String(n).padStart(2, "0");
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${pad(s % 60)}s`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h${pad(m % 60)}m`;
  return `${Math.floor(h / 24)}d${pad(h % 24)}h`;
}

export function renderTable(runs, { runsDir = null } = {}) {
  const header = ["run", "last-event-age", "verdict", "state", "last-event"];
  const rows = runs.map((r) => {
    const lastEvent = r.lastType || r.lastEvent ? [r.lastType, r.lastEvent].filter(Boolean).join("/") : r.lastEventSource || "-";
    const state = r.status || "unknown";
    return [r.runId, formatAge(r.idleMs), r.verdict, state, lastEvent];
  });
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length), 0));
  const fmt = (cols) => cols.map((c, i) => String(c).padEnd(widths[i])).join("  ").trimEnd();
  const lines = [fmt(header), fmt(widths.map((w) => "-".repeat(w)))];
  for (const row of rows) lines.push(fmt(row));
  if (rows.length === 0) lines.push(`(no runs found${runsDir ? ` in ${runsDir}` : ""})`);
  return lines.join("\n");
}

/* ───────────────────────── config / CLI ───────────────────────── */

function numFrom(value, name, { min = 0, fallback } = {}) {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min) throw usageError(`${name} must be a number >= ${min} (got ${JSON.stringify(value)})`);
  return n;
}

export function defaultRunsDir(env = process.env) {
  const home = env.WINKIT_HOME ? path.resolve(env.WINKIT_HOME) : path.join(os.homedir(), ".winkit");
  return path.join(home, "runs");
}

export function resolveConfig(overrides = {}, env = process.env) {
  const pick = (...vals) => {
    for (const v of vals) if (v !== undefined && v !== null && v !== "") return v;
    return undefined;
  };
  const runsDirRaw = pick(overrides.runsDir, env.WINKIT_WATCHDOG_RUNS_DIR, env.WINKIT_RUNS_DIR, defaultRunsDir(env));
  const warnAfterSec = numFrom(pick(overrides.warnAfterSec, env.WINKIT_WATCHDOG_WARN_AFTER_SEC), "--warn-after-sec", { min: 0, fallback: 120 });
  const stallAfterSec = numFrom(pick(overrides.stallAfterSec, env.WINKIT_WATCHDOG_STALL_AFTER_SEC), "--stall-after-sec", { min: 0, fallback: 600 });
  const intervalSec = numFrom(pick(overrides.intervalSec, env.WINKIT_WATCHDOG_INTERVAL_SEC), "--interval-sec", { min: 0.001, fallback: 10 });
  const act = String(pick(overrides.act, env.WINKIT_WATCHDOG_ACT, "report")).trim().toLowerCase();
  if (act !== "report" && act !== "restart") throw usageError(`--act must be "report" or "restart" (got ${JSON.stringify(act)})`);
  const noLog = overrides.noLog === true || String(pick(env.WINKIT_WATCHDOG_NO_LOG, "")).toLowerCase() === "1";
  const logFile = noLog ? null : path.resolve(String(pick(overrides.logFile, env.WINKIT_WATCHDOG_LOG, path.join(SCRIPT_DIR, "watchdog.log"))));
  const config = {
    runsDir: path.resolve(String(runsDirRaw)),
    warnAfterSec,
    stallAfterSec,
    thresholds: thresholdsMs({ warnAfterSec, stallAfterSec }),
    intervalMs: Math.round(intervalSec * 1000),
    intervalSec,
    maxPolls: overrides.once === true ? 1 : overrides.maxPolls !== undefined ? numFrom(overrides.maxPolls, "--max-polls", { min: 1, fallback: null }) : null,
    once: overrides.once === true,
    logFile,
    noLog,
    webhookUrl: String(pick(overrides.webhookUrl, env.WATCHDOG_WEBHOOK_URL, env.WINKIT_WATCHDOG_WEBHOOK_URL, env.SUPERVISOR_WEBHOOK_URL, "") || ""),
    webhookCooldownMs: Math.round(numFrom(pick(overrides.webhookCooldownSec, env.WINKIT_WATCHDOG_WEBHOOK_COOLDOWN_SEC), "--webhook-cooldown-sec", { min: 0, fallback: 900 }) * 1000),
    failOnStall: overrides.failOnStall === true,
    act,
    quiet: overrides.quiet === true,
    logger: typeof overrides.logger === "function" ? overrides.logger : null,
    version: VERSION,
  };
  return config;
}

const VALUE_FLAGS = {
  "--runs-dir": "runsDir",
  "--warn-after-sec": "warnAfterSec",
  "--stall-after-sec": "stallAfterSec",
  "--interval-sec": "intervalSec",
  "--max-polls": "maxPolls",
  "--log": "logFile",
  "--webhook": "webhookUrl",
  "--webhook-cooldown-sec": "webhookCooldownSec",
  "--act": "act",
};
const BOOL_FLAGS = {
  "--once": "once",
  "--no-log": "noLog",
  "--fail-on-stall": "failOnStall",
  "--quiet": "quiet",
};

export function parseArgs(argv = []) {
  const out = {};
  const args = [...argv];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    let flag = a;
    let inline;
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
      out[BOOL_FLAGS[flag]] = true;
      continue;
    }
    if (flag in VALUE_FLAGS) {
      const key = VALUE_FLAGS[flag];
      if (inline !== undefined) out[key] = inline;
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

export const ACT_RESTART_REFUSAL = [
  "refusing --act restart: no daemon route exists to resume or restart an existing run.",
  "Evidence in public/winkit.mjs: POST /runs starts a NEW detached run; GET /runs/:id/status and",
  "GET /runs/:id/stream only observe; POST /runs/:id/stop only stops (and this watchdog never kills).",
  "Claude --resume <sessionId> (via POST /run with a body) starts a new run from a session and",
  "needs a workspace + prompt — it is not a restart of a stalled run, so it is not used here.",
  "Run without --act (report-only) and let the daemon's own autonomous/scheduler resume handle recovery.",
].join("\n");

/* ───────────────────────── watchdog loop ───────────────────────── */

const defaultLogger = (msg) => {
  try { process.stderr.write(`[watchdog] ${msg}\n`); } catch {}
};

export class RunWatchdog {
  constructor(config, { aliveFn = pidAlive, fetchFn = fetch } = {}) {
    this.config = config;
    this.aliveFn = aliveFn;
    this.fetchFn = fetchFn;
    this.logger = config.logger || defaultLogger;
    this.prevVerdict = new Map();
    this.lastAlertAt = new Map();
    this.pollCount = 0;
    this._logDirReady = false;
  }

  appendTransition(entry) {
    if (!this.config.logFile) return;
    try {
      if (!this._logDirReady) {
        fs.mkdirSync(path.dirname(this.config.logFile), { recursive: true });
        this._logDirReady = true;
      }
      fs.appendFileSync(this.config.logFile, JSON.stringify(entry) + "\n", "utf8");
    } catch (e) {
      this.logger(`could not append to watch log ${this.config.logFile}: ${e.message}`);
    }
  }

  async maybeAlert(run, nowMs) {
    if (run.verdict !== "stalled" || !this.config.webhookUrl) return false;
    const last = this.lastAlertAt.get(run.runId);
    if (last !== undefined && nowMs - last < this.config.webhookCooldownMs) return false;
    this.lastAlertAt.set(run.runId, nowMs);
    const payload = {
      type: "winkit-watchdog:run-stalled",
      run: run.runId,
      verdict: run.verdict,
      idleMs: run.idleMs,
      lastEventAt: run.lastEventAt,
      lastEventSource: run.lastEventSource,
      runState: run.status,
      workspaceId: run.workspaceId,
      reason: run.reason,
      thresholds: this.config.thresholds,
      at: new Date(nowMs).toISOString(),
    };
    try {
      const res = await this.fetchFn(this.config.webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5000),
      });
      try { res.body?.cancel(); } catch (e) { this.logger(`stall webhook body cancel failed: ${e && e.message ? e.message : e}`); }
      this.logger(`stall webhook for run ${run.runId} responded HTTP ${res.status}`);
      return true;
    } catch (e) {
      this.logger(`stall webhook for run ${run.runId} failed: ${e.message}`);
      return false;
    }
  }

  async pollOnce(nowMs = Date.now()) {
    this.pollCount += 1;
    const scan = scanRuns(this.config.runsDir, { nowMs, thresholds: this.config.thresholds, aliveFn: this.aliveFn });
    const transitions = [];
    const seen = new Set();
    for (const run of scan.runs) {
      seen.add(run.runId);
      const prev = this.prevVerdict.has(run.runId) ? this.prevVerdict.get(run.runId) : null;
      if (prev !== run.verdict) {
        const entry = {
          ts: new Date(nowMs).toISOString(),
          poll: this.pollCount,
          run: run.runId,
          verdict: run.verdict,
          prevVerdict: prev,
          idleMs: run.idleMs,
          lastEventAt: run.lastEventAt,
          lastEventSource: run.lastEventSource,
          lastType: run.lastType,
          lastEvent: run.lastEvent,
          runState: run.status,
          workspaceId: run.workspaceId,
          reason: run.reason,
        };
        transitions.push(entry);
        this.appendTransition(entry);
      }
      this.prevVerdict.set(run.runId, run.verdict);
      await this.maybeAlert(run, nowMs);
    }
    // Runs pruned by the daemon's retention (7d) simply disappear; forget them quietly.
    for (const id of [...this.prevVerdict.keys()]) if (!seen.has(id)) this.prevVerdict.delete(id);
    return { ...scan, transitions, poll: this.pollCount, at: nowMs };
  }

  async run({ maxPolls = this.config.maxPolls, onPoll = null, sleepFn = null } = {}) {
    const doSleep = sleepFn || ((ms) => new Promise((r) => setTimeout(r, ms)));
    let last = null;
    let count = 0;
    while (maxPolls === null || count < maxPolls) {
      last = await this.pollOnce(Date.now());
      count += 1;
      if (onPoll) await onPoll(last);
      if (maxPolls !== null && count >= maxPolls) break;
      await doSleep(this.config.intervalMs);
    }
    return last;
  }
}

export function createWatchdog(overrides = {}) {
  return new RunWatchdog(resolveConfig(overrides));
}

/* ───────────────────────── main ───────────────────────── */

export async function main(argv = process.argv.slice(2)) {
  let cli;
  try {
    cli = parseArgs(argv);
  } catch (e) {
    process.stderr.write(`[watchdog] ${e.message}\n`);
    return 2;
  }
  if (cli.help) {
    process.stdout.write(USAGE + "\n");
    return 0;
  }

  let config;
  try {
    config = resolveConfig(cli);
  } catch (e) {
    process.stderr.write(`[watchdog] invalid configuration: ${e.message}\n`);
    return 2;
  }
  if (config.act === "restart") {
    process.stderr.write(`[watchdog] ${ACT_RESTART_REFUSAL}\n`);
    return 2;
  }

  const watchdog = new RunWatchdog(config);
  let stopping = false;
  const onSignal = (sig) => {
    if (stopping) process.exit(130);
    stopping = true;
    process.stderr.write(`[watchdog] received ${sig}; finishing current poll and exiting\n`);
    // The in-flight poll/sleep finishes promptly (sleep is at most one interval);
    // exit directly rather than dangling a promise that nothing awaits.
    setTimeout(() => process.exit(0), 250);
  };
  process.on("SIGINT", () => onSignal("SIGINT"));
  process.on("SIGTERM", () => onSignal("SIGTERM"));

  const onPoll = async (result) => {
    if (!config.quiet) {
      process.stdout.write(`[watchdog] ${new Date(result.at).toISOString()} poll #${result.poll} runs-dir=${config.runsDir}\n`);
      for (const err of result.errors) process.stderr.write(`[watchdog] warning: ${err}\n`);
      process.stdout.write(renderTable(result.runs, { runsDir: config.runsDir }) + "\n");
      const counts = {};
      for (const r of result.runs) counts[r.verdict] = (counts[r.verdict] || 0) + 1;
      process.stdout.write(`[watchdog] summary: ${JSON.stringify(counts)}\n`);
    }
    return result;
  };

  try {
    const last = await watchdog.run({ onPoll });
    if (config.failOnStall && last && last.runs.some((r) => r.verdict === "stalled")) return 3;
    return 0;
  } catch (e) {
    process.stderr.write(`[watchdog] fatal: ${e && e.stack ? e.stack : e}\n`);
    return 1;
  }
}

if (IS_MAIN) {
  main().then(
    (code) => process.exit(typeof code === "number" ? code : 0),
    (e) => {
      process.stderr.write(`[watchdog] fatal: ${e && e.stack ? e.stack : e}\n`);
      process.exit(1);
    },
  );
}
