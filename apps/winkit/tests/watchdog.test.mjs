// Tests for scripts/watchdog.mjs (pure Node builtins, temp dirs only).
//
// Covers: evaluateRun boundary cases (exactly at warn/stall thresholds), completion
// evidence (terminal meta, paused, dead daemon pid) capping verdicts honestly,
// filesystem classification of alive/silent/stalled fixtures with utimes-controlled
// mtimes, malformed last journal line, empty-dir clean exit 0, webhook dedupe
// cooldown, JSONL transition logging, and --act restart refusal.
//
// Run: node --test tests/watchdog.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  RunWatchdog,
  evaluateRun,
  formatAge,
  renderTable,
  resolveConfig,
  scanRuns,
} from "../scripts/watchdog.mjs";

const WATCHDOG = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "watchdog.mjs");
const NOW = 1_700_000_000_000; // fixed clock for deterministic pure/scan assertions
const THRESHOLDS = { warnAfterMs: 120_000, stallAfterMs: 600_000 };

function tmpDir(t, prefix = "winkit-watchdog-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * Write one run journal (+meta) with frames as of `nowMs - ageMs`.
 * opts: { status, ageMs, frames:[{seq,t,type,event}], rawTail, metaPid, noMeta, noNdjson, emptyNdjson, fileAgeMs }
 */
function makeRun(dir, id, { nowMs = NOW, status = "running", ageMs = 0, frames = null, rawTail = "", metaPid = process.pid, noMeta = false, noNdjson = false, emptyNdjson = false, fileAgeMs = null } = {}) {
  const lastT = nowMs - ageMs;
  const frameList = frames || [
    { seq: 1, t: lastT - 5000, type: "winkit", event: "run:started" },
    { seq: 2, t: lastT, type: "winkit", event: "checkpoint" },
  ];
  const ndjsonPath = path.join(dir, `${id}.ndjson`);
  const metaPath = path.join(dir, `${id}.meta.json`);
  if (!noNdjson) {
    const body = emptyNdjson ? "" : frameList.map((f) => JSON.stringify(f)).join("\n") + (frameList.length ? "\n" : "") + rawTail;
    fs.writeFileSync(ndjsonPath, body);
  }
  const terminal = ["completed", "error", "stopped"].includes(status);
  if (!noMeta) {
    fs.writeFileSync(
      metaPath,
      JSON.stringify({
        runId: id,
        status,
        startedAt: new Date(lastT - 60000).toISOString(),
        endedAt: terminal ? new Date(lastT + 1000).toISOString() : null,
        lastSeq: frameList.length ? frameList[frameList.length - 1].seq : 0,
        workspaceId: "ws-test",
        turnId: "turn-1",
        detached: true,
        pid: metaPid,
      }),
    );
  }
  const mtime = new Date(fileAgeMs !== null ? nowMs - fileAgeMs : lastT);
  for (const p of [ndjsonPath, metaPath]) {
    if (fs.existsSync(p)) fs.utimesSync(p, mtime, mtime);
  }
  return { ndjsonPath, metaPath };
}

function runCli(args, { env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [WATCHDOG, ...args], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    proc.stdout.setEncoding("utf8");
    proc.stderr.setEncoding("utf8");
    proc.stdout.on("data", (c) => (stdout += c));
    proc.stderr.on("data", (c) => (stderr += c));
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new Error(`watchdog CLI timed out: ${args.join(" ")}\n${stdout}\n${stderr}`));
    }, 20000);
    proc.once("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    proc.once("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr });
    });
  });
}

/* ─────────────── evaluateRun: boundaries & policy ─────────────── */

test("evaluateRun: exact threshold boundaries (running)", () => {
  const at = (idleMs, runState = "running") => evaluateRun({ nowMs: NOW, lastEventMs: NOW - idleMs, runState }, THRESHOLDS);
  assert.equal(at(0).verdict, "alive");
  assert.equal(at(119_999).verdict, "alive", "1ms before warn must be alive");
  assert.equal(at(119_999).idleMs, 119_999);
  assert.equal(at(120_000).verdict, "silent", "exactly at warn threshold must be silent");
  assert.equal(at(599_999).verdict, "silent", "1ms before stall must be silent");
  assert.equal(at(600_000).verdict, "stalled", "exactly at stall threshold (active run) must be stalled");
  assert.equal(at(3_600_000).verdict, "stalled");
});

test("evaluateRun: completion evidence beats silence; unknown completion caps at silent", () => {
  const old = NOW - 10 * 600_000;
  for (const status of ["completed", "error", "stopped"]) {
    const r = evaluateRun({ nowMs: NOW, lastEventMs: old, runState: status }, THRESHOLDS);
    assert.equal(r.verdict, "done", `${status} must be done however old the last event is`);
    assert.match(r.reason, /terminal/);
  }
  // Terminal also wins over a fresh event (run finished moments ago).
  assert.equal(evaluateRun({ nowMs: NOW, lastEventMs: NOW, runState: "completed" }, THRESHOLDS).verdict, "done");
  // endedAt evidence with an unrecognised non-active status.
  const ended = evaluateRun(
    { nowMs: NOW, lastEventMs: old, runState: { status: "wrapped-up", endedAt: new Date(old).toISOString() } },
    THRESHOLDS,
  );
  assert.equal(ended.verdict, "done");

  // No discoverable state: never stalled, capped at silent with the honest reason.
  for (const runState of [null, undefined, "unknown", { status: null }]) {
    const r = evaluateRun({ nowMs: NOW, lastEventMs: old, runState }, THRESHOLDS);
    assert.equal(r.verdict, "silent", `state ${JSON.stringify(runState)} must cap at silent`);
    assert.match(r.reason, /completion unknown/);
  }
  // Unrecognised non-terminal status string likewise caps.
  const weird = evaluateRun({ nowMs: NOW, lastEventMs: old, runState: "mysterious" }, THRESHOLDS);
  assert.equal(weird.verdict, "silent");
  assert.match(weird.reason, /completion unknown/);
});

test("evaluateRun: paused never stalls; dead daemon pid finalises only past warn", () => {
  const paused = evaluateRun({ nowMs: NOW, lastEventMs: NOW - 3_600_000, runState: "paused" }, THRESHOLDS);
  assert.equal(paused.verdict, "silent");
  assert.match(paused.reason, /paused/);

  const deadOld = evaluateRun({ nowMs: NOW, lastEventMs: NOW - 200_000, runState: { status: "running", pidAlive: false } }, THRESHOLDS);
  assert.equal(deadOld.verdict, "done", "daemon's pruneRunJournals semantics: dead recorded pid => finalised");
  assert.match(deadOld.reason, /daemon pid is dead/);
  const deadFresh = evaluateRun({ nowMs: NOW, lastEventMs: NOW - 1000, runState: { status: "running", pidAlive: false } }, THRESHOLDS);
  assert.equal(deadFresh.verdict, "alive", "seconds-old event is reported from its age, not declared done");

  const alivePid = evaluateRun({ nowMs: NOW, lastEventMs: NOW - 3_600_000, runState: { status: "running", pidAlive: true } }, THRESHOLDS);
  assert.equal(alivePid.verdict, "stalled");
});

test("evaluateRun: unknowns, future timestamps, seconds-form thresholds, validation", () => {
  const none = evaluateRun({ nowMs: NOW, lastEventMs: null, runState: "running" }, THRESHOLDS);
  assert.equal(none.verdict, "unknown");
  assert.equal(none.idleMs, null);
  assert.equal(evaluateRun({ nowMs: NOW, lastEventMs: null, runState: "completed" }, THRESHOLDS).verdict, "done");
  const future = evaluateRun({ nowMs: NOW, lastEventMs: NOW + 5000, runState: "running" }, THRESHOLDS);
  assert.equal(future.verdict, "alive");
  assert.equal(future.idleMs, 0, "future event clamps idle to 0");

  const secForm = evaluateRun({ nowMs: NOW, lastEventMs: NOW - 600_000, runState: "running" }, { warnAfterSec: 120, stallAfterSec: 600 });
  assert.equal(secForm.verdict, "stalled", "seconds-form thresholds must match ms-form");

  assert.throws(() => evaluateRun({ nowMs: NOW, lastEventMs: NOW, runState: "running" }, { warnAfterMs: 700_000, stallAfterMs: 600_000 }), /must be >= warn/);
  assert.throws(() => evaluateRun({ nowMs: NOW, lastEventMs: NOW, runState: "running" }, { warnAfterMs: -1 }), />= 0ms/);
});

/* ─────────────── scanRuns: fixture classification via utimes ─────────────── */

test("scanRuns: alive/silent/stalled/done/orphan/paused/malformed classification", (t) => {
  const dir = tmpDir(t);
  makeRun(dir, "alive-run", { status: "running", ageMs: 5_000 });
  makeRun(dir, "silent-run", { status: "running", ageMs: 200_000 });
  makeRun(dir, "stalled-run", { status: "running", ageMs: 900_000 });
  makeRun(dir, "done-run", { status: "completed", ageMs: 900_000 });
  makeRun(dir, "error-run", { status: "error", ageMs: 900_000 });
  makeRun(dir, "paused-run", { status: "paused", ageMs: 900_000 });
  makeRun(dir, "orphan-run", { status: "running", ageMs: 900_000, noMeta: true });
  makeRun(dir, "malformed-run", {
    status: "running",
    ageMs: 900_000,
    frames: [
      { seq: 1, t: NOW - 905_000, type: "winkit", event: "run:started" },
      { seq: 2, t: NOW - 900_000, type: "winkit", event: "checkpoint" },
    ],
    rawTail: "{this is not json\n",
  });
  makeRun(dir, "empty-run", { status: "running", emptyNdjson: true, ageMs: 900_000, fileAgeMs: 900_000 });
  makeRun(dir, "metaonly-run", { status: "running", noNdjson: true, ageMs: 900_000 });

  const { runs, dirExists, errors } = scanRuns(dir, { nowMs: NOW, thresholds: THRESHOLDS });
  assert.equal(dirExists, true);
  assert.deepEqual(errors, []);
  assert.equal(runs.length, 10);
  const byId = new Map(runs.map((r) => [r.runId, r]));

  assert.equal(byId.get("alive-run").verdict, "alive");
  assert.equal(byId.get("alive-run").lastEventSource, "frame-t");
  assert.equal(byId.get("silent-run").verdict, "silent");
  assert.equal(byId.get("stalled-run").verdict, "stalled");
  assert.equal(byId.get("stalled-run").idleMs, 900_000);
  assert.equal(byId.get("done-run").verdict, "done", "terminal meta + ancient event = done, not stalled");
  assert.equal(byId.get("error-run").verdict, "done");
  assert.equal(byId.get("paused-run").verdict, "silent");

  const orphan = byId.get("orphan-run");
  assert.equal(orphan.verdict, "silent", "no meta => completion unknown => capped at silent");
  assert.equal(orphan.status, null);
  assert.match(orphan.reason, /completion unknown/);

  const malformed = byId.get("malformed-run");
  assert.equal(malformed.verdict, "stalled", "malformed last line must not hide the previous valid frame");
  assert.ok(malformed.malformedLines >= 1, `expected malformedLines>=1, got ${malformed.malformedLines}`);
  assert.equal(malformed.lastSeqFrame, 2);
  assert.equal(malformed.lastEventMs, NOW - 900_000);

  const empty = byId.get("empty-run");
  assert.equal(empty.lastEventSource, "ndjson-mtime", "empty journal falls back to ndjson mtime (utimes-controlled)");
  assert.equal(empty.verdict, "stalled");
  assert.equal(byId.get("metaonly-run").lastEventSource, "meta-mtime");
  assert.equal(byId.get("metaonly-run").verdict, "stalled");

  // Table renders all verdicts without throwing.
  const table = renderTable(runs, { runsDir: dir });
  assert.match(table, /last-event-age/);
  assert.match(table, /stalled-run/);
  assert.match(table, /stalled/);
  assert.equal(formatAge(null), "-");
  assert.equal(formatAge(5000), "5s");
  assert.equal(formatAge(125_000), "2m05s");
});

test("scanRuns: empty dir is empty (not an error); missing dir is flagged soft", (t) => {
  const dir = tmpDir(t);
  const empty = scanRuns(dir, { nowMs: NOW, thresholds: THRESHOLDS });
  assert.equal(empty.dirExists, true);
  assert.deepEqual(empty.runs, []);
  const missing = scanRuns(path.join(dir, "nope"), { nowMs: NOW, thresholds: THRESHOLDS });
  assert.equal(missing.dirExists, false);
  assert.deepEqual(missing.runs, []);
  assert.ok(missing.errors.length >= 1);
});

/* ─────────────── CLI subprocess: exit codes, --act refusal, log ─────────────── */

test("CLI --once: empty dir exits 0 cleanly", async (t) => {
  const dir = tmpDir(t);
  const r = await runCli(["--once", "--no-log", "--runs-dir", dir]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /\(no runs found/);
  assert.match(r.stdout, /summary: \{\}/);
});

test("CLI --once: classification table, JSONL transitions, --fail-on-stall exit 3", async (t) => {
  const dir = tmpDir(t);
  const now = Date.now();
  makeRun(dir, "cli-alive", { nowMs: now, status: "running", ageMs: 5_000 });
  makeRun(dir, "cli-stalled", { nowMs: now, status: "running", ageMs: 900_000 });
  makeRun(dir, "cli-done", { nowMs: now, status: "completed", ageMs: 900_000 });
  const logFile = path.join(dir, "out", "watch.log");

  const plain = await runCli(["--once", "--no-log", "--runs-dir", dir]);
  assert.equal(plain.code, 0, plain.stderr);
  assert.match(plain.stdout, /cli-stalled\s+15m00s\s+stalled\s+running/);
  assert.match(plain.stdout, /cli-done\s+15m00s\s+done\s+completed/);

  const failing = await runCli(["--once", "--runs-dir", dir, "--log", logFile, "--fail-on-stall"]);
  assert.equal(failing.code, 3, `expected exit 3 with --fail-on-stall:\n${failing.stdout}\n${failing.stderr}`);
  const entries = fs.readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(entries.length, 3, "first sighting of each run is a transition");
  const stalledEntry = entries.find((e) => e.run === "cli-stalled");
  assert.equal(stalledEntry.verdict, "stalled");
  assert.equal(stalledEntry.prevVerdict, null);
  assert.equal(typeof stalledEntry.ts, "string");
});

test("CLI --act restart refuses with exit 2 and a clear reason (no daemon route exists)", async (t) => {
  const dir = tmpDir(t);
  const r = await runCli(["--once", "--no-log", "--runs-dir", dir, "--act", "restart"]);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /refusing --act restart/);
  assert.match(r.stderr, /no daemon route exists to resume or restart/);
  assert.match(r.stderr, /POST \/runs\/:id\/stop/);
  const bad = await runCli(["--once", "--act", "explode"]);
  assert.equal(bad.code, 2);
  assert.match(bad.stderr, /--act must be/);
});

/* ─────────────── webhook dedupe + transition-only logging (in-process) ─────────────── */

test("RunWatchdog: stall webhook fires once per cooldown window; log only on transitions", async (t) => {
  const dir = tmpDir(t);
  makeRun(dir, "hooked-run", { status: "running", ageMs: 900_000 });
  const bodies = [];
  const server = http.createServer((req, res) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      bodies.push(JSON.parse(data));
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  const port = server.address().port;
  const logFile = path.join(dir, "watch.log");
  const config = resolveConfig({
    runsDir: dir,
    logFile,
    webhookUrl: `http://127.0.0.1:${port}/hook`,
    webhookCooldownSec: 3600,
    warnAfterSec: 120,
    stallAfterSec: 600,
    logger: () => {},
  });
  const watchdog = new RunWatchdog(config);

  const p1 = await watchdog.pollOnce(NOW);
  assert.equal(p1.runs[0].verdict, "stalled");
  assert.equal(bodies.length, 1, "first stalled sighting must POST the webhook");
  assert.equal(bodies[0].type, "winkit-watchdog:run-stalled");
  assert.equal(bodies[0].run, "hooked-run");

  const p2 = await watchdog.pollOnce(NOW + 10_000);
  assert.equal(p2.runs[0].verdict, "stalled");
  assert.deepEqual(p2.transitions, [], "unchanged verdict is not a transition");
  assert.equal(bodies.length, 1, "cooldown must dedupe repeat stall alerts");

  await watchdog.pollOnce(NOW + 3_601_000);
  assert.equal(bodies.length, 2, "after cooldown expires, a still-stalled run alerts again");

  const logLines = fs.readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean);
  assert.equal(logLines.length, 1, "watch log appends on transitions only (first sighting)");
  assert.equal(JSON.parse(logLines[0]).verdict, "stalled");
});
