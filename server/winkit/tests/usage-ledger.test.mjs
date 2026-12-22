/**
 * Daily usage ledger integrity: the ledger is what daily token/spend caps
 * read, and it is persisted inside the scheduler snapshot. A workspace id
 * that collides with an inherited Object.prototype member ("constructor"
 * is a valid workspace id) must still get its own bucket — otherwise its
 * spend is written onto the global Object constructor, persists as
 * {"usage":{}}, and its caps reset on every daemon restart. Likewise a
 * poisoned jobs counter, an invalid clock, or future-dated buckets must
 * not silently erase today's spend.
 */
import test from "node:test";
import assert from "node:assert/strict";

const { recordUsage, usageForDay, normalizeUsageLedger, budgetDayKey } =
  await import("../daemon/runs/scheduler.mjs");

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);
const DAY = budgetDayKey(NOW, "UTC");

test("constructor workspace spend persists and does not pollute Object", () => {
  const store = { usage: {} };
  recordUsage(store, "constructor", NOW, { tokens: 5000, costUsd: 2.5, timeZone: "UTC" });
  assert.ok(Object.hasOwn(store.usage, "constructor"), "own bucket, not the inherited constructor");
  assert.equal(Object.hasOwn(Object, DAY), false, "day bucket must not land on global Object");
  const persisted = JSON.parse(JSON.stringify(store));
  assert.equal(persisted.usage.constructor[DAY].tokens, 5000, "spend survives snapshot persist");
  const restored = { usage: normalizeUsageLedger(persisted.usage) };
  assert.deepEqual(usageForDay(restored, "constructor", NOW, { timeZone: "UTC" }),
    { tokens: 5000, cacheTokens: 0, costUsd: 2.5, unknownCostJobs: 0, jobs: 1 });
});

test("__proto__ workspace in a persisted ledger normalizes to an own bucket", () => {
  const raw = JSON.parse(`{"__proto__":{"${DAY}":{"tokens":7,"cacheTokens":0,"costUsd":1,"unknownCostJobs":0,"jobs":1}}}`);
  const out = normalizeUsageLedger(raw);
  assert.ok(Object.hasOwn(out, "__proto__"));
  assert.equal(JSON.parse(JSON.stringify(out))["__proto__"][DAY].tokens, 7);
  assert.equal({}.tokens, undefined, "no prototype pollution");
  const store = { usage: out };
  recordUsage(store, "__proto__", NOW, { tokens: 3, timeZone: "UTC" });
  assert.equal(usageForDay(store, "__proto__", NOW, { timeZone: "UTC" }).tokens, 10);
});

test("poisoned jobs counter cannot persist as null or NaN", () => {
  const store = { usage: { alice: { [DAY]: { tokens: 0, cacheTokens: 0, costUsd: 0, unknownCostJobs: 0, jobs: NaN } } } };
  recordUsage(store, "alice", NOW, { tokens: 1, timeZone: "UTC" });
  assert.equal(store.usage.alice[DAY].jobs, 1);
  assert.equal(JSON.parse(JSON.stringify(store)).usage.alice[DAY].jobs, 1);
});

test("invalid clock attributes usage to a real day, never a NaN bucket", () => {
  for (const bad of [NaN, Infinity, -Infinity, 9e15]) {
    assert.match(budgetDayKey(bad, "UTC"), /^\d{4}-\d{2}-\d{2}$/, `budgetDayKey(${bad})`);
  }
  const store = { usage: {} };
  recordUsage(store, "alice", NaN, { tokens: 10, timeZone: "UTC" });
  assert.deepEqual(Object.keys(store.usage.alice), [budgetDayKey(Date.now(), "UTC")]);
});

test("future-dated buckets cannot evict today's spend from retention", () => {
  const days = {};
  for (let i = 1; i <= 31; i++) {
    days[`9999-01-${String(i).padStart(2, "0")}`] =
      { tokens: 1, cacheTokens: 0, costUsd: 0, unknownCostJobs: 0, jobs: 1 };
  }
  const store = { usage: { alice: days } };
  recordUsage(store, "alice", NOW, { tokens: 777, timeZone: "UTC" });
  assert.equal(usageForDay(store, "alice", NOW, { timeZone: "UTC" }).tokens, 777,
    "today's bucket is retained so caps can accumulate");
  assert.ok(Object.keys(store.usage.alice).length <= 31, "retention stays bounded");
});

test("usageForDay sanitizes poisoned counters instead of returning NaN", () => {
  const store = { usage: { alice: { [DAY]: { tokens: NaN, cacheTokens: "x", costUsd: Infinity, unknownCostJobs: -3, jobs: "2" } } } };
  assert.deepEqual(usageForDay(store, "alice", NOW, { timeZone: "UTC" }),
    { tokens: 0, cacheTokens: 0, costUsd: 0, unknownCostJobs: 0, jobs: 2 });
  // Inherited members are not usage: an unrecorded constructor workspace reads zero.
  assert.deepEqual(usageForDay({ usage: {} }, "constructor", NOW, { timeZone: "UTC" }),
    { tokens: 0, cacheTokens: 0, costUsd: 0, unknownCostJobs: 0, jobs: 0 });
});
