import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

// Provider routing numerics arrive from persisted browser settings and from
// the browser-supplied routing config the daemon resolves per request
// (roundRobinCursor / health / poolCursors). JSON can carry 1e999, which
// parses to Infinity, and imported/corrupt settings can carry strings or
// NaN-shaped values. Out-of-contract numerics must never crash ordering,
// wedge round-robin on the first model forever, demote a route forever,
// or bypass the failover attempt cap.

const router = await import("../src/lib/providers/router.ts");
const mr = await import("../src/lib/modelRouter.ts");
const daemon = await import("../public/winkit.mjs");

const active = [
  { profileId: "a", model: "m1" },
  { profileId: "a", model: "m2" },
  { profileId: "b", model: "m1" },
];
const keys = (refs) => refs.map((r) => router.routeKey(r));

for (const [name, orderModelRefs] of [["router.ts", router.orderModelRefs], ["daemon", daemon.orderModelRefs]]) {
  test(`${name} orderModelRefs: non-finite cursor restarts rotation instead of wedging on NaN`, () => {
    for (const cursor of [Infinity, -Infinity, NaN, "2", null]) {
      const r = orderModelRefs({ active, strategy: "round-robin", cursor });
      assert.deepEqual(keys(r.order), ["a::m1", "a::m2", "b::m1"], `cursor=${String(cursor)}`);
      assert.equal(r.cursor, 1, `cursor=${String(cursor)}`);
    }
    const frac = orderModelRefs({ active, strategy: "round-robin", cursor: 1.9 });
    assert.deepEqual(keys(frac.order), ["a::m2", "b::m1", "a::m1"]);
    assert.equal(frac.cursor, 2);
  });

  test(`${name} orderModelRefs: out-of-contract RNG cannot inject undefined candidates`, () => {
    for (const random of [() => 1, () => NaN, () => -1, () => Infinity]) {
      const r = orderModelRefs({ active, strategy: "random", random });
      assert.equal(r.order.length, 3);
      assert.deepEqual(new Set(keys(r.order)), new Set(["a::m1", "a::m2", "b::m1"]));
    }
  });

  test(`${name} orderModelRefs: non-finite/string cooldownUntil never demotes a route`, () => {
    const health = {
      "a::m1": { cooldownUntil: Infinity },
      "a::m2": { cooldownUntil: 2000 },
      "b::m1": { cooldownUntil: "999999" },
    };
    const r = orderModelRefs({ active, strategy: "priority", health, now: 1000 });
    // Only the finite future cooldown (a::m2) is demoted.
    assert.deepEqual(keys(r.order), ["a::m1", "b::m1", "a::m2"]);
    const nanNow = orderModelRefs({ active, strategy: "priority", health: { "a::m1": { cooldownUntil: 9e15 } }, now: NaN });
    assert.equal(nanNow.order.length, 3);
    assert.equal(keys(nanNow.order).at(-1), "a::m1", "finite cooldown still demotes when now is corrupt");
  });
}

test("recordRouteOutcome: corrupt persisted failures cannot produce NaN cooldown", () => {
  for (const failures of [NaN, "3", -2, Infinity, null]) {
    const h = router.recordRouteOutcome(
      { "a::m1": { status: "error", failures } }, "a::m1",
      { ok: false, status: 429, now: 1000 },
    );
    assert.equal(h["a::m1"].failures, 1, `failures=${String(failures)}`);
    assert.equal(h["a::m1"].cooldownUntil, 1000 + 15_000);
  }
  const strRetry = router.recordRouteOutcome({}, "a::m1", { ok: false, status: 429, retryAfterMs: "60000", now: 1000 });
  assert.equal(strRetry["a::m1"].cooldownUntil, 1000 + 15_000, "string retry-after is not honoured");
  const infRetry = router.recordRouteOutcome({}, "a::m1", { ok: false, status: 429, retryAfterMs: Infinity, now: 1000 });
  assert.ok(Number.isFinite(infRetry["a::m1"].cooldownUntil));
  assert.ok(infRetry["a::m1"].cooldownUntil <= 1000 + 5 * 60_000);
});

test("daemon recordRouteOutcome: __proto__ key is stored, not written onto the prototype", () => {
  const h = {};
  daemon.recordRouteOutcome(h, "__proto__", { ok: false, status: 500, now: 1000 });
  assert.ok(Object.prototype.hasOwnProperty.call(h, "__proto__"));
  assert.equal(h.status, undefined, "health object prototype untouched");
  assert.equal(Object.getPrototypeOf(h), Object.prototype);
  const h2 = {};
  daemon.recordRouteOutcome(h2, "a::m1", { ok: false, status: 429, now: 1000 });
  assert.equal(h2["a::m1"].cooldownUntil, 1000 + 15_000);
});

test("orderModelPool: non-finite cursor/RNG/price cannot wedge or crash the pool", () => {
  const pool = [
    { profileId: "a", model: "claude-opus-4-1" },
    { profileId: "b", model: "gemini-2.5-flash" },
    { profileId: "c", model: "gpt-4.1" },
  ];
  const rr = mr.orderModelPool(pool, "round-robin", { cursor: Infinity });
  assert.deepEqual(rr.order.map((r) => r.profileId), ["a", "b", "c"]);
  assert.equal(rr.cursor, 1);
  for (const random of [() => 1, () => NaN]) {
    const r = mr.orderModelPool(pool, "random", { random });
    assert.deepEqual(new Set(r.order.map((x) => x.profileId)), new Set(["a", "b", "c"]));
  }
  // A NaN price must rank as unknown (last), never as cheapest-by-position.
  const priced = mr.orderModelPool(pool, "cost-first", {
    price: (ref) => (ref.profileId === "a" ? { input: NaN, output: NaN } : { input: 5, output: 5 }),
  });
  assert.equal(priced.order.at(-1).profileId, "a");
  const cooled = mr.orderModelPool(pool, "ranked", {
    now: 1000,
    health: { "a::claude-opus-4-1": { cooldownUntil: Infinity } },
  });
  assert.equal(cooled.order[0].profileId, "a", "infinite cooldown does not demote");
});

test("circuit helpers: non-finite cooldown/now are closed/zero, never NaN", () => {
  assert.equal(mr.circuitOpen({ k: { cooldownUntil: Infinity } }, "k", 1000), false);
  assert.equal(mr.circuitOpen({ k: { cooldownUntil: Date.now() + 60_000 } }, "k", NaN), true, "corrupt now falls back to wall clock");
  assert.equal(mr.cooldownRemainingMs({ k: { cooldownUntil: Infinity } }, "k", 1000), 0);
  assert.ok(mr.cooldownRemainingMs({ k: { cooldownUntil: Date.now() + 60_000 } }, "k", NaN) > 0);
});

test("runWithFailover: NaN maxAttempts cannot bypass the attempt cap", async () => {
  const candidates = Array.from({ length: 8 }, (_, i) => ({ profileId: "p" + i, model: "m" }));
  let calls = 0;
  const r = await mr.runWithFailover(candidates, async () => {
    calls++;
    const e = new Error("boom");
    e.status = 500;
    throw e;
  }, { maxAttempts: NaN });
  assert.equal(r.ok, false);
  assert.ok(calls <= 5, `attempts=${calls} exceeds cap 5`);
  assert.equal(r.attempts.length, calls);
});
