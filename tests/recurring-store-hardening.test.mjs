import test from "node:test";
import assert from "node:assert/strict";
import {
  createRecurringTask, createStore, addTask, serializeStore, deserializeStore,
  evaluateTask, recordRunStart, recordRunFinish, MAX_RECURRING_TASKS,
} from "../daemon/runs/recurring.mjs";

const base = (over = {}) => createRecurringTask({
  id: "brief", title: "Brief", prompt: "brief me",
  schedule: { kind: "interval", intervalMs: 60_000, anchorMs: 0 },
  createdAt: 0, ...over,
});
const corrupt = (mutate) => {
  const raw = JSON.parse(serializeStore(createStore([base({ maxRuns: 1 })])));
  mutate(raw.tasks[0]);
  return JSON.stringify(raw);
};

test("deserialize fails closed on corrupt counters (maxRuns cannot be bypassed)", () => {
  for (const bad of ["x", NaN, -1, 1.5, null, {}]) {
    assert.throws(() => deserializeStore(corrupt((t) => { t.runCount = bad; })), /runCount/, String(bad));
  }
  assert.throws(() => deserializeStore(corrupt((t) => { t.maxRuns = "1"; })), /maxRuns/);
  assert.throws(() => deserializeStore(corrupt((t) => { t.nextRunAt = "soon"; })), /nextRunAt/);
  assert.throws(() => deserializeStore(corrupt((t) => { t.endAt = "never"; })), /endAt/);
  assert.throws(() => deserializeStore(corrupt((t) => { t.missedPolicy = "run-all"; })), /missedPolicy/);
  assert.throws(() => deserializeStore(corrupt((t) => { t.prompt = ""; })), /prompt/);
  assert.throws(() => deserializeStore(corrupt((t) => { t.runningRunId = 42; })), /runningRunId/);
  assert.throws(() => deserializeStore(corrupt((t) => { t.createdAt = null; })), /createdAt/);
});

test("deserialize strips unknown fields and bounds the store", () => {
  const restored = deserializeStore(corrupt((t) => { t.evil = "x".repeat(10_000); t.__proto__ = { polluted: true }; }));
  assert.equal("evil" in restored.tasks[0], false);
  assert.equal({}.polluted, undefined);
  const many = { tasks: Array.from({ length: MAX_RECURRING_TASKS + 1 }, (_, i) => ({ ...JSON.parse(serializeStore(createStore([base()]))).tasks[0], id: `t-${i}` })) };
  assert.throws(() => deserializeStore(JSON.stringify(many)), /too many/);
});

test("evaluate never runs a task with corrupt in-memory counters", () => {
  const t = base({ maxRuns: 1 });
  t.runCount = "x";
  const d = evaluateTask(t, t.nextRunAt);
  assert.equal(d.action, "complete");
  assert.match(d.reason, /corrupt/);
  assert.throws(() => recordRunStart(base(), { nowMs: 0, runId: "r" }) && recordRunStart({ ...base(), runCount: "x" }, { nowMs: 0, runId: "r" }), /runCount/);
});

test("catchup-once after >10k missed intervals runs for the most recent miss, exact count", () => {
  const t = base({ missedPolicy: "catchup-once" });
  const now = 60_000 * 20_000 + 30_000; // 20001 occurrences due (0..20000), half-step late
  const d = evaluateTask(t, now);
  assert.equal(d.action, "run");
  assert.equal(d.scheduledFor, 60_000 * 20_000);
  assert.equal(d.missedCount, 20_001);
  assert.ok(d.nextRunAt > now);
});

test("catchup-once respects endAt when computing the most recent miss", () => {
  const t = base({ missedPolicy: "catchup-once", endAt: 60_000 * 15_000 });
  const d = evaluateTask(t, 60_000 * 20_000);
  assert.equal(d.scheduledFor, 60_000 * 15_000);
  assert.equal(d.missedCount, 15_001);
  assert.equal(d.nextRunAt, null);
});

test("task ids that collide in the scheduler queue are rejected", () => {
  const store = createStore();
  addTask(store, base({ id: "a".repeat(40) + "-one" }));
  // Same first 40 chars -> same s-recurring-<id> queue scheduleId -> dedupe starvation.
  assert.throws(() => addTask(store, base({ id: "a".repeat(40) + "-two" })), /collid/);
  assert.throws(() => createRecurringTask({
    id: "bad/id", title: "t", prompt: "p",
    schedule: { kind: "interval", intervalMs: 60_000 }, createdAt: 0,
  }), /id/);
  assert.throws(() => base({ id: "x".repeat(65) }), /id/);
});

test("create bounds title/prompt and addTask bounds store size", () => {
  assert.throws(() => base({ title: "t".repeat(501) }), /title/);
  assert.throws(() => base({ prompt: "p".repeat(100_001) }), /prompt/);
  const store = createStore();
  for (let i = 0; i < MAX_RECURRING_TASKS; i++) addTask(store, base({ id: `t-${i}` }));
  assert.throws(() => addTask(store, base({ id: "one-more" })), /too many|limit/);
});

test("valid store round-trips unchanged and maxRuns still completes", () => {
  const t = base({ maxRuns: 1 });
  const restored = deserializeStore(serializeStore(createStore([t]))).tasks[0];
  assert.deepEqual(restored, t);
  const d = evaluateTask(restored, restored.nextRunAt);
  recordRunStart(restored, { nowMs: restored.nextRunAt, runId: "r1", scheduledFor: d.scheduledFor });
  recordRunFinish(restored, { nowMs: restored.lastRunAt + 1 });
  assert.equal(restored.status, "completed");
});
