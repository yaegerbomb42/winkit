// Bounded retention for the computer scheduler stack (hunt58).
// A 24h run releases/reserves per LLM wait: history, snapshots and metric
// samples grew without bound and get()/view() copy them per op, so cycle
// cost was quadratic in run length (measured: 100 cycles 9ms, next 2000
// cycles 1524ms). Terminal sessions/tasks were also retained forever, so
// request()/enroll() scans grew with daemon lifetime.
import test from "node:test";
import assert from "node:assert/strict";
import { ComputerSessionManager } from "../daemon/computer/session-manager.mjs";
import { ComputerScheduler } from "../daemon/computer/scheduler.mjs";

test("session history + snapshots retain only the latest window, totals kept", () => {
  let t = 0;
  const m = new ComputerSessionManager({ slots: 1, now: () => t });
  const { session } = m.request({ userId: "u1" });
  m.transition(session.id, "running");
  for (let i = 0; i < 1000; i++) {
    t += 1;
    m.transition(session.id, "snapshotting");
    m.recordSnapshot(session.id, { snapshotId: `snap-${i}` });
    m.transition(session.id, "yielded");
    m.requeueYielded(session.id); // queued -> starting (slot free)
    m.transition(session.id, "running");
  }
  const view = m.get(session.id);
  assert.ok(view.history.length <= 256, `history retained ${view.history.length}`);
  assert.ok(view.snapshots.length <= 128, `snapshots retained ${view.snapshots.length}`);
  assert.equal(view.snapshots.at(-1).snapshotId, "snap-999", "latest snapshot kept");
  assert.equal(view.history.at(-1).state, "running", "latest transition kept");
  assert.ok(view.historyTotal > 4000, `historyTotal ${view.historyTotal}`);
  assert.equal(view.snapshotsTotal, 1000);
});

test("terminal sessions are pruned to a bounded window", () => {
  let t = 0;
  const m = new ComputerSessionManager({ slots: 1, now: () => t });
  for (let i = 0; i < 600; i++) {
    const { session } = m.request({ userId: `u${i}` });
    m.transition(session.id, "stopped");
    t += 1;
  }
  assert.ok(m.sessions.size <= 257, `sessions retained ${m.sessions.size}`);
  // live admission still works after pruning
  const { ok, session } = m.request({ userId: "live" });
  assert.equal(ok, true);
  assert.equal(m.get(session.id).state, "starting");
});

test("scheduler metric samples + task snapshots bounded, totals kept", async () => {
  let t = 0;
  const s = new ComputerScheduler({ slots: 1, now: () => t });
  s.enroll({ taskId: "a", userId: "u" });
  for (let i = 0; i < 3000; i++) {
    t += 10;
    await s.reserve("a", "act");
    t += 10;
    await s.release("a", "llm");
  }
  assert.ok(s.snapshotOverheadMs.length <= 1024, `snapshot samples ${s.snapshotOverheadMs.length}`);
  assert.ok(s.resumeOverheadMs.length <= 1024, `resume samples ${s.resumeOverheadMs.length}`);
  assert.ok(s.queueWaitsMs.length <= 1024, `queue waits ${s.queueWaitsMs.length}`);
  assert.ok(s.view("a").snapshots.length <= 128, `task snapshots ${s.view("a").snapshots.length}`);
  const m = s.metrics();
  assert.equal(m.snapshotOverheadMs.n, 3000, "n is the true total, not the window");
  assert.ok(m.snapshotOverheadMs.window <= 1024);
  assert.equal(m.resumeOverheadMs.n, 2999);
  assert.equal(m.queueWaits, s.queueWaitsTotal, "queueWaits is the true total");
  assert.equal(m.queueWaitsWindow, s.queueWaitsMs.length);
});

test("completed scheduler tasks pruned; taskId reusable after eviction", async () => {
  let t = 0;
  const s = new ComputerScheduler({ slots: 1, now: () => t });
  for (let i = 0; i < 600; i++) {
    assert.equal(s.enroll({ taskId: `t${i}`, userId: `u${i}` }).ok, true);
    await s.complete(`t${i}`, { success: true });
    t += 1;
  }
  assert.ok(s.tasks.size <= 257, `tasks retained ${s.tasks.size}`);
  assert.equal(s.metrics().successes, 600, "success count survives pruning");
  assert.equal(s.enroll({ taskId: "t0", userId: "u0-again" }).ok, true, "evicted taskId reusable");
});

test("long-lived task completing late does not prune itself", async () => {
  let t = 0;
  const s = new ComputerScheduler({ slots: 1, now: () => t });
  s.enroll({ taskId: "long", userId: "u" });
  for (let i = 0; i < 300; i++) {
    s.enroll({ taskId: `t${i}`, userId: `u${i}` });
    await s.complete(`t${i}`, { success: true });
    t += 1;
  }
  const r = await s.complete("long", { success: true });
  assert.equal(r.ok, true);
  assert.equal(r.task.taskId, "long");
  assert.equal(r.task.done, true);
  assert.equal(s.view("long").done, true, "latest completion retained");
});
