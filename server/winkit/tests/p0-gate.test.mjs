import test from "node:test";
import assert from "node:assert/strict";
import { evaluateP0Gate, formatP0Gate, P0_STEPS, P0_TOTAL_BUDGET_MS } from "../shared/p0-gate.mjs";

const all = (ms, source = "live") => P0_STEPS.map((s) => ({ id: s.id, ms, source }));

test("step budgets sum under the 2-minute gate", () => {
  assert.ok(P0_STEPS.reduce((a, s) => a + s.budgetMs, 0) <= P0_TOTAL_BUDGET_MS);
  assert.equal(P0_TOTAL_BUDGET_MS, 120_000);
});

test("all steps live and in budget = live pass", () => {
  const r = evaluateP0Gate(all(5_000));
  assert.equal(r.pass, true); assert.equal(r.livePass, true);
  assert.equal(r.totalMs, 30_000); assert.deepEqual(r.blockers, []);
  assert.match(formatP0Gate(r), /LIVE PASS/);
});

test("fixture timings can never produce a live pass", () => {
  const r = evaluateP0Gate(all(5_000, "fixture"));
  assert.equal(r.pass, true); assert.equal(r.livePass, false);
  assert.match(formatP0Gate(r), /FIXTURE PASS ONLY/);
});

test("unmeasured steps are unverified blockers, not zero", () => {
  const r = evaluateP0Gate([{ id: "detect", ms: 100, source: "live" }]);
  assert.equal(r.pass, false); assert.equal(r.livePass, false);
  assert.equal(r.steps.filter((s) => s.status === "unverified").length, 5);
  assert.match(r.blockers.join(" "), /unverified step: landing/);
});

test("over-budget step and total both block, slowest named", () => {
  const timings = all(5_000); timings.find((t) => t.id === "model").ms = 90_000;
  const r = evaluateP0Gate(timings);
  assert.equal(r.pass, false); assert.equal(r.slowest, "model");
  assert.match(r.blockers.join(" "), /model took 90000ms/);
});

test("unknown, duplicate and invalid timings are blockers", () => {
  const r = evaluateP0Gate([
    { id: "nope", ms: 1 }, { id: "detect", ms: 1 }, { id: "detect", ms: 2 },
    { id: "boot", ms: -5 }, { id: "size", ms: NaN },
  ]);
  assert.equal(r.pass, false);
  assert.match(r.blockers.join(" "), /unknown step/);
  assert.match(r.blockers.join(" "), /duplicate step/);
  assert.match(r.blockers.join(" "), /invalid timing/);
});
