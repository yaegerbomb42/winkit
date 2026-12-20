import test from "node:test";
import assert from "node:assert/strict";
import { createMonitorDaemon } from "../daemon/tools/monitor.mjs";

// Hunt55: one failing watcher must not starve later watchers or deadlines,
// and a poisoned interval must not turn into a fetch-every-tick storm.
// Before the fix: 5/5 ticks threw on the first watcher, the healthy watcher
// was fetched 0 times, a due deadline ran 0 times, and intervalMs: NaN
// refetched on every tick (nextCheckAt stayed NaN).

test("monitor tick: failing watcher is isolated, backed off, deadlines still fire", async () => {
  let badFetches = 0;
  let goodFetches = 0;
  const mon = createMonitorDaemon({
    now: () => 1000,
    fetchPrice: async (target) => {
      if (target === "bad") { badFetches++; throw new Error("upstream 500"); }
      goodFetches++;
      return { price: 10 };
    },
  });
  mon.addWatcher({ kind: "price", target: "bad", intervalMs: 60_000 });
  mon.addWatcher({ kind: "price", target: "good", intervalMs: 60_000 });
  mon.addDeadline({ id: "d1", dueAt: 500 });

  const first = await mon.tick(1000);
  assert.equal(first.errors.length, 1);
  assert.match(first.errors[0].error, /upstream 500/);
  assert.equal(first.runs.length, 1, "due deadline fires despite watcher failure");
  assert.equal(goodFetches, 1, "later watcher still checked");

  // Within the interval the failing watcher is backed off, not retried
  // on every tick.
  await mon.tick(2000);
  await mon.tick(3000);
  assert.equal(badFetches, 1);
  assert.equal(goodFetches, 1);

  // After the interval it retries (and fails in isolation again).
  const retry = await mon.tick(61_000);
  assert.equal(badFetches, 2);
  assert.equal(retry.errors.length, 1);
  assert.equal(goodFetches, 2);
});

test("monitor addWatcher: non-finite or non-positive interval/thresholds rejected", () => {
  const mon = createMonitorDaemon({ fetchPrice: async () => ({ price: 1 }) });
  for (const intervalMs of [NaN, Infinity, 0, -1, "60000"]) {
    assert.throws(
      () => mon.addWatcher({ kind: "price", target: "x", intervalMs }),
      /intervalMs/,
      `intervalMs=${String(intervalMs)}`,
    );
  }
  for (const patch of [{ priceAbs: NaN }, { pricePct: Infinity }, { priceAbs: -1 }]) {
    assert.throws(
      () => mon.addWatcher({ kind: "price", target: "x", ...patch }),
      /price(Abs|Pct)/,
    );
  }
  assert.equal(mon.listWatchers().length, 0, "no poisoned watcher was stored");
});
