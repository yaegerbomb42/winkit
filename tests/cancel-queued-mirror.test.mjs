import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Mirror audit 2026-12-23 (product lane, queued triage after #789; #793
// handlePair lane in flight in parallel): server cancelQueuedRun stops the
// EXACT run a running queue item started (stopRun(w, item.runId)), treats a
// running item with no runId yet as cancelled (pump still initializing),
// flags accountingPending so usage is recorded exactly once, clears bootId,
// and cancels paused items. The apps daemon called stopRun(w) unconditionally:
// cancelling any running queue item killed whatever user run happened to be
// live in the workspace (plus a container-wide pkill), a no-runId item was
// recorded "stopped", paused items 409'd as "already finished", and
// normalizeSchedulerStore dropped accountingPending/usageRecorded/bootId and
// coerced paused -> cancelled on every read, so none of the server bookkeeping
// could survive a restart even if written.
process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-cancel-queued-home-"));
const daemon = await import("../../../apps/winkit/public/winkit.mjs");
const { cancelQueuedRun, normalizeSchedulerStore, SCHEDULER_FILE, DAEMON_BOOT_ID } = daemon;

function seed(item) {
  fs.mkdirSync(path.dirname(SCHEDULER_FILE), { recursive: true });
  fs.writeFileSync(SCHEDULER_FILE, JSON.stringify({
    version: 1,
    schedules: [],
    queue: [{
      id: "q-aaaaaa", workspaceId: "default", scheduleId: null, trigger: "manual",
      prompt: "queued work", profileId: null, model: "", priority: 0,
      status: "running", runId: null, pid: process.pid, bootId: DAEMON_BOOT_ID,
      attempts: 1, retryAt: null, error: null,
      enqueuedAt: 1000, startedAt: 2000, finishedAt: null,
      ...item,
    }],
    updatedAt: 1000,
  }));
}
const neighbour = () => ({ id: "default", name: "winkit-default", run: { runId: "run-neighbour", proc: null, stopRequested: false } });
const persisted = () => normalizeSchedulerStore(JSON.parse(fs.readFileSync(SCHEDULER_FILE, "utf8"))).queue[0];

test("apps cancelQueuedRun: running item with no runId yet is cancelled, neighbour run untouched", () => {
  seed({ runId: null });
  const w = neighbour();
  const item = cancelQueuedRun(w, "q-aaaaaa", 5000);
  assert.equal(item.status, "cancelled", "pump still initializing: nothing started to stop");
  assert.equal(w.run.stopRequested, false, "live user run must not be stopped");
  assert.equal(item.finishedAt, 5000);
  assert.equal(item.pid, null);
  assert.equal(item.bootId, null);
});

test("apps cancelQueuedRun: running item for a different run stops only that run, flags accounting", () => {
  seed({ runId: "run-other" });
  const w = neighbour();
  const item = cancelQueuedRun(w, "q-aaaaaa", 6000);
  assert.equal(item.status, "stopped");
  assert.equal(w.run.stopRequested, false, "exact-run only: neighbouring lane keeps running");
  assert.equal(item.accountingPending, true, "started run's usage must be recorded exactly once");
  assert.equal(item.bootId, null);
  const again = persisted();
  assert.equal(again.status, "stopped");
  assert.equal(again.accountingPending, true, "accountingPending survives store normalization");
  assert.equal(again.bootId, null);
});

test("apps cancelQueuedRun: running item that owns the live run does stop it", () => {
  seed({ runId: "run-neighbour" });
  const w = neighbour();
  const item = cancelQueuedRun(w, "q-aaaaaa", 7000);
  assert.equal(item.status, "stopped");
  assert.equal(w.run.stopRequested, true, "exact run is stopped");
});

test("apps cancelQueuedRun: paused item cancels instead of 409 already-finished", () => {
  seed({ status: "paused", runId: null, pid: null });
  const w = neighbour();
  const item = cancelQueuedRun(w, "q-aaaaaa", 8000);
  assert.equal(item.status, "cancelled");
  assert.equal(w.run.stopRequested, false);
  assert.equal(persisted().status, "cancelled");
});
