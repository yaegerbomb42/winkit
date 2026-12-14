import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.mjs";

const agent = await import("../src/lib/agent.ts");
const daemon = await import("../public/winkit.mjs");

test("mapDaemonStatus only finalizes real daemon terminal states", () => {
  for (const s of ["completed", "error", "stopped"]) {
    assert.equal(agent.mapDaemonStatus(s), s);
    assert.equal(agent.isTerminalRunStatus(agent.mapDaemonStatus(s)), true, s);
  }
  assert.equal(agent.mapDaemonStatus("running"), "running");
  assert.equal(agent.mapDaemonStatus("paused"), "paused");
  assert.equal(agent.isTerminalRunStatus("running"), false);
  assert.equal(agent.isTerminalRunStatus("paused"), false);
  // Reconnect exhaustion / aborts / missing replies must never look like a successful run.
  for (const unknown of [undefined, null, "", "reconnecting", "unknown", "stopping"]) {
    assert.equal(agent.mapDaemonStatus(unknown), "error", String(unknown));
  }
});

test("hydrating a paused run keeps it paused instead of completing it", () => {
  const mapped = agent.mapDaemonStatus("paused");
  assert.equal(mapped, "paused");
  assert.equal(agent.isTerminalRunStatus(mapped), false, "paused retains the active session key");
});

test("resetRunScopedState clears per-run state but leaves the HITL lock alone", () => {
  const w = { runDir: tmp("winkit-reset-"), loopGuard: new daemon.LoopGuard(), pendingTools: { t1: { name: "Bash" } }, seenApprovals: new Set(["appr-1"]) };
  w.loopGuard.strikes = 3;
  const previous = w.loopGuard;
  daemon.hitlTakeOver(w);
  assert.equal(fs.existsSync(path.join(w.runDir, "hitl.lock")), true);

  daemon.resetRunScopedState(w);
  assert.notEqual(w.loopGuard, previous, "a fresh LoopGuard is installed");
  assert.equal(w.loopGuard.strikes, 0);
  assert.deepEqual(w.pendingTools, {});
  assert.equal(w.seenApprovals.size, 0);
  // The human-control lock is separate run-external state and survives.
  assert.equal(daemon.hitlStatus(w).locked, true);
  assert.equal(fs.existsSync(path.join(w.runDir, "hitl.lock")), true);
  daemon.hitlResume(w);
});
