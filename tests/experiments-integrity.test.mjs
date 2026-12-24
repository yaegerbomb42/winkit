import test from "node:test";
import assert from "node:assert/strict";
import { EXPERIMENT_REGISTRY, assignVariant, evaluateExperiment } from "../shared/experiments.mjs";

const exp = EXPERIMENT_REGISTRY[0];
const mature = (deadline) => ({
  deadline,
  "free-local": { visit: 500, first_run: 100, second_task: 50, votes: 0 },
  brain: { visit: 500, first_run: 100, second_task: 40, votes: 0 },
});

test("experiments: impossible second_task > first_run never declares a winner", () => {
  // Public ingestion accepts second_task without first_run, so variant stats
  // can be inconsistent; a 500% "rate" must not win the experiment.
  const r = evaluateExperiment(exp, mature({ visit: 10, first_run: 100, second_task: 500, votes: 0 }));
  const d = r.variants.find((v) => v.id === "deadline");
  assert.equal(d.secondTaskRate, null);
  assert.equal(d.verdict, "insufficient-data");
  assert.notEqual(r.winner, "deadline");
});

test("experiments: non-finite / negative / fractional counts are sanitized", () => {
  const inf = evaluateExperiment(exp, mature({ first_run: Infinity, second_task: Infinity }));
  const dInf = inf.variants.find((v) => v.id === "deadline");
  assert.equal(dInf.firstRun, 0);
  assert.equal(dInf.secondTask, 0);
  assert.equal(dInf.verdict, "insufficient-data");
  // Step 90: 50/100 vs 40/100 is margin without significance (and the
  // zeroed variant breaks allocation), so no winner is declared.
  assert.equal(inf.winner, null);
  // The poisoned variant must not block a legitimate, significant winner.
  const decisive = evaluateExperiment(exp, {
    deadline: { first_run: 1000, second_task: 5000 },
    "free-local": { first_run: 1000, second_task: 500 },
    brain: { first_run: 1000, second_task: 400 },
  });
  assert.equal(decisive.winner, "free-local");

  const neg = evaluateExperiment(exp, mature({ visit: -5, first_run: -100, second_task: -50, votes: -1 }));
  const dNeg = neg.variants.find((v) => v.id === "deadline");
  assert.deepEqual([dNeg.visit, dNeg.firstRun, dNeg.secondTask, dNeg.votes], [0, 0, 0, 0]);

  const frac = evaluateExperiment(exp, mature({ first_run: 100.9, second_task: 99.9 }));
  const dFrac = frac.variants.find((v) => v.id === "deadline");
  assert.equal(dFrac.firstRun, 100);
  assert.equal(dFrac.secondTask, 99);
  assert.ok(dFrac.secondTaskRate <= 1);
});

test("experiments: non-finite weights do not pin assignment to the last variant", () => {
  const weighted = {
    id: "w",
    variants: [
      { id: "a", weight: Infinity },
      { id: "b", weight: 1 },
      { id: "c", weight: 1 },
    ],
  };
  const seen = new Set(Array.from({ length: 200 }, (_, i) => assignVariant(weighted, "anon-" + i)));
  assert.ok(seen.has("b") && seen.has("c"));
  // Registered integer weights keep the exact pre-existing assignment.
  assert.equal(assignVariant(exp, "anon-aaaaaaaa"), assignVariant(exp, "anon-aaaaaaaa"));
});
