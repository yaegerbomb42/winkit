import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { terminateRunProc } from "../daemon/runs/registry.mjs";
import { runClaudeTask } from "../daemon/runs/claude-code.mjs";

// A paused run is SIGSTOPped: SIGTERM stays pending until SIGCONT, so a
// stop that only sends SIGTERM wedges the run (and its concurrency slot)
// forever. Stop must unfreeze first, then escalate to SIGKILL if the
// proc ignores SIGTERM.

const fakeProc = () => {
  const proc = new EventEmitter();
  proc.signals = [];
  proc.kill = (signal) => { proc.signals.push(signal); return true; };
  return proc;
};

test("terminateRunProc: SIGCONT before SIGTERM, SIGKILL after grace", async () => {
  const proc = fakeProc();
  terminateRunProc(proc, { graceMs: 20 });
  assert.deepEqual(proc.signals, ["SIGCONT", "SIGTERM"]);
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(proc.signals, ["SIGCONT", "SIGTERM", "SIGKILL"]);
});

test("terminateRunProc: no SIGKILL once the proc closes within grace", async () => {
  const proc = fakeProc();
  terminateRunProc(proc, { graceMs: 20 });
  proc.emit("close", 0);
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(proc.signals, ["SIGCONT", "SIGTERM"]);
});

test("terminateRunProc: missing/unkillable proc is a no-op, kill errors swallowed", () => {
  assert.equal(terminateRunProc(null), null);
  assert.equal(terminateRunProc({}), null);
  const proc = fakeProc();
  proc.kill = () => { throw new Error("ESRCH"); };
  assert.doesNotThrow(() => terminateRunProc(proc, { graceMs: 5 }));
});

test("claude task: stop while paused unfreezes before SIGTERM", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-stop-"));
  const child = new EventEmitter();
  child.pid = 424242;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  const childSignals = [];
  child.kill = (signal) => { childSignals.push(signal); return true; };
  const processSignals = [];
  const originalProcessKill = process.kill;
  process.kill = (pid, signal) => { processSignals.push([pid, signal]); return true; };
  try {
    const control = runClaudeTask({
      prompt: "controls", workspaceDir: dir, env: process.env, killGraceMs: 20,
      adapter: { id: "fake", buildInvocation: () => ({ command: "fake", args: [], env: process.env }) },
      spawnFn: () => child,
    });
    control.pause();
    control.stop();
    const sent = process.platform !== "win32" ? processSignals.map(([, s]) => s) : childSignals;
    assert.deepEqual(sent, ["SIGSTOP", "SIGCONT", "SIGTERM"]);
    child.emit("close", 1);
    const result = await control.promise;
    assert.equal(result.outcome, "stopped");
  } finally {
    process.kill = originalProcessKill;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
