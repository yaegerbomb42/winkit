/**
 * Run-queue backpressure fairness: the global pending cap (500) alone lets
 * one workspace fill the entire queue and starve every other workspace
 * (manual enqueue 429s, schedules/proactive silently return null). At
 * platform scale that is a noisy-neighbor denial of service. Admission must
 * also bound pending work per workspace, with an honest, distinguishable
 * queue-full reason — never a fake accept, never a consumed one-off.
 */
import test from "node:test";
import assert from "node:assert/strict";

const daemon = await import("../public/winkit.mjs");
const { MAX_PENDING_QUEUE, MAX_PENDING_PER_WORKSPACE, queueAdmission } =
  await import("../daemon/runs/scheduler.mjs");

// apps tree has no enqueueProactiveRun; fill through the schedule path
// (distinct schedule ids so dedupe never masks admission).
let seq = 0;
const fillOne = (store, workspaceId) => daemon.enqueueScheduleRun(store,
  { id: "s-fill" + (++seq), workspaceId, prompt: "p", everyMinutes: 60, enabled: true }, Date.now());
const fill = (store, workspaceId, n) => {
  let accepted = 0;
  for (let i = 0; i < n; i++) if (fillOne(store, workspaceId)) accepted++;
  return accepted;
};

test("one workspace cannot fill the whole queue and starve another", () => {
  const store = { queue: [] };
  const acceptedA = fill(store, "ws-a", MAX_PENDING_QUEUE);
  assert.equal(acceptedA, MAX_PENDING_PER_WORKSPACE,
    "workspace A is bounded per-workspace, not by the global cap");
  const itemB = fillOne(store, "ws-b");
  assert.ok(itemB, "workspace B still enqueues after A hits its bound");
  assert.equal(store.queue.filter((q) => q.workspaceId === "ws-a").length, MAX_PENDING_PER_WORKSPACE);
});

test("queueAdmission reports honest distinguishable reasons", () => {
  const store = { queue: [] };
  fill(store, "ws-a", MAX_PENDING_PER_WORKSPACE);
  const a = queueAdmission(store, "ws-a");
  assert.equal(a.ok, false);
  assert.equal(a.reason, "workspace-queue-full");
  assert.equal(a.workspacePending, MAX_PENDING_PER_WORKSPACE);
  assert.equal(a.workspaceLimit, MAX_PENDING_PER_WORKSPACE);
  assert.equal(queueAdmission(store, "ws-b").ok, true);

  const full = { queue: Array.from({ length: MAX_PENDING_QUEUE }, (_, i) => (
    { workspaceId: "ws-" + (i % 20), status: "queued" })) };
  const g = queueAdmission(full, "ws-new");
  assert.equal(g.ok, false);
  assert.equal(g.reason, "queue-full", "global cap keeps its existing reason/code");
  assert.equal(g.pending, MAX_PENDING_QUEUE);
  assert.equal(g.limit, MAX_PENDING_QUEUE);
});

test("terminal/paused accounting: only active statuses count toward the bound", () => {
  const store = { queue: [
    ...Array.from({ length: MAX_PENDING_PER_WORKSPACE }, () => ({ workspaceId: "ws-a", status: "done" })),
    ...Array.from({ length: MAX_PENDING_PER_WORKSPACE - 1 }, () => ({ workspaceId: "ws-a", status: "queued" })),
  ] };
  assert.equal(queueAdmission(store, "ws-a").ok, true, "done history does not block new work");
  store.queue.push({ workspaceId: "ws-a", status: "paused" });
  assert.equal(queueAdmission(store, "ws-a").ok, false, "paused still occupies a slot");
});

test("a per-workspace-full queue does not consume a one-off schedule", () => {
  const now = Date.now();
  const store = { queue: [] };
  fill(store, "ws-a", MAX_PENDING_PER_WORKSPACE);
  const schedule = { id: "s-abcdef12", workspaceId: "ws-a", prompt: "once", runAt: now + 1000, enabled: true, nextRunAt: now + 1000 };
  assert.equal(daemon.enqueueScheduleRun(store, schedule, now), null);
  assert.equal(schedule.enabled, true, "one-off stays armed until actually enqueued");
  assert.equal(schedule.nextRunAt, now + 1000);
  // Another workspace's schedule is unaffected.
  const other = { id: "s-abcdef13", workspaceId: "ws-b", prompt: "once", runAt: now + 1000, enabled: true, nextRunAt: now + 1000 };
  assert.ok(daemon.enqueueScheduleRun(store, other, now));
});

test("load: 20 workspaces x 100 round-robin attempts all admit (not a fairness guarantee)", () => {
  const store = { queue: [] };
  const perWs = new Map();
  for (let round = 0; round < 100; round++) {
    for (let w = 0; w < 20; w++) {
      const id = "ws-" + w;
      if (fillOne(store, id)) {
        perWs.set(id, (perWs.get(id) || 0) + 1);
      }
    }
  }
  // Global cap 500 binds first here: 20 x 25 fair share if admission is
  // round-robin by arrival; crucially every workspace got in.
  assert.equal(store.queue.length, MAX_PENDING_QUEUE);
  assert.equal(perWs.size, 20, "every workspace admitted work");
  for (const [id, n] of perWs) assert.ok(n >= 20, `${id} admitted ${n}, not starved`);
});
