import { test } from "node:test";
import assert from "node:assert/strict";
import { CentralController, INVARIANTS, validateEvent } from "../daemon/runs/intelligence/controller.mjs";

const routes = [
  { id: "A", p: 0.72, cost: 1, latencySec: 2 },
  { id: "B", p: 0.68, cost: 0.6, latencySec: 3 },
];
test("I1/I2: no dispatch without reservation; quota infeasible = UNCERTAIN", async () => {
  const c = new CentralController({ capacities: { "groq:rpd": 1 } });
  let dispatched = false;
  const r = await c.step({ runId: "r1", provider: "groq", amounts: { rpd: 2 },
    routes, dispatch: async () => { dispatched = true; return { ok: true }; } });
  assert.equal(dispatched, false);
  assert.equal(r.outcome, "UNCERTAIN");
});
test("unified loop: reserve->dispatch->settle, replay deterministic", async () => {
  let t = 1000;
  const c = new CentralController({ capacities: { "groq:rpd": 10 },
    verifySamples: [100, 200, 300], now: () => t++ });
  const r = await c.step({ runId: "r2", provider: "groq", amounts: { rpd: 1 },
    routes, deadlineSec: 5, dispatch: async () => ({ ok: true, verified: true }) });
  assert.equal(r.outcome, "VERIFIED_PASS");
  assert.ok(c.events.every((e) => validateEvent(e).ok));
  const s1 = CentralController.replay(c.events);
  const s2 = CentralController.replay([...c.events].reverse());
  assert.deepEqual(s1, s2);
  assert.equal(s1.reserved, 1); assert.equal(s1.settled, 1);
});
test("I3/I4: verify reserve carved first; protected context kept", () => {
  const c = new CentralController({ verifySamples: Array(100).fill(200) });
  const a = c.allocateTokens([{ id: "plan", rate: 0.8 }, { id: "exec", rate: 0.4 }], 1000);
  assert.equal(a.verifyReserve, 200);
  assert.ok(a.allocated <= 800);
  const ev = c.pageContext([
    { id: "keep", size: 100, pReuse: 0.9, refaultCost: 999, protected: true },
    { id: "drop", size: 500, pReuse: 0.01, refaultCost: 10 },
  ], 400, "r3");
  assert.deepEqual(ev.evict, ["drop"]);
});
test("plan enumeration includes cascade/race/hedge; invariants listed", () => {
  const c = new CentralController({});
  const plans = c.enumeratePlans(routes, { deadlineSec: 5 });
  assert.ok(plans.some((p) => p.mode === "cascade"));
  assert.ok(plans.some((p) => p.mode === "hedge"));
  assert.equal(INVARIANTS.length, 10);
});
test("dispatch error releases exactly once, UNCERTAIN honest", async () => {
  const c = new CentralController({ capacities: { "groq:rpd": 10 } });
  const r = await c.step({ runId: "r4", provider: "groq", amounts: { rpd: 1 },
    routes, dispatch: async () => { throw new Error("boom"); } });
  assert.equal(r.outcome, "UNCERTAIN");
  assert.equal(CentralController.replay(c.events).released, 1);
});
