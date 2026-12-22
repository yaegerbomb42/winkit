import test from "node:test";
import assert from "node:assert/strict";
import {
  EXPERIMENT_REGISTRY, assignVariant, assignExperiment, assignLayered,
  validateLayers, evaluateExperiment, dedupeExposures, chiSquarePValue,
} from "../shared/experiments.mjs";

const exp = EXPERIMENT_REGISTRY[0];
const twoArm = (over = {}) => ({
  id: "two-arm", flag: "F", status: "running", primaryMetric: "second_task",
  variants: [{ id: "control", label: "C", weight: 1 }, { id: "treatment", label: "T", weight: 1 }],
  killCriteria: { minFirstRunsPerVariant: 100, killIfSecondTaskRateBelow: 0.1, winnerMargin: 0.05 },
  ...over,
});

test("step90: winner requires statistical significance, not just margin", () => {
  // 60/100 vs 50/100: 10pt margin but p~0.16 — must not declare a winner.
  const weak = evaluateExperiment(exp, {
    deadline: { first_run: 100, second_task: 60 },
    "free-local": { first_run: 100, second_task: 50 },
    brain: { first_run: 100, second_task: 40 },
  });
  assert.equal(weak.winner, null);
  assert.equal(weak.significance.significant, false);
  assert.ok(weak.significance.pValue > 0.05);
  // 300/1000 vs 200/1000 is decisive.
  const strong = evaluateExperiment(twoArm(), {
    control: { first_run: 1000, second_task: 200 },
    treatment: { first_run: 1000, second_task: 300 },
  });
  assert.equal(strong.winner, "treatment");
  assert.equal(strong.significance.significant, true);
  assert.ok(strong.significance.pValue < 0.001);
  // Declared peeking (maxLooks) tightens alpha (Bonferroni), honestly.
  const peeked = evaluateExperiment(twoArm({ maxLooks: 100 }), {
    control: { first_run: 400, second_task: 100 },
    treatment: { first_run: 400, second_task: 140 },
  });
  assert.equal(peeked.significance.alpha, 0.0005);
  assert.equal(peeked.winner, null);
});

test("step90: SRM (sample ratio mismatch) invalidates the read", () => {
  const skewed = evaluateExperiment(exp, {
    deadline: { visit: 900, first_run: 900, second_task: 450 },
    "free-local": { visit: 50, first_run: 50, second_task: 10 },
    brain: { visit: 50, first_run: 50, second_task: 10 },
  });
  assert.equal(skewed.srm.status, "fail");
  assert.ok(skewed.srm.pValue < 0.001);
  assert.equal(skewed.winner, null);
  assert.equal(skewed.state, "invalid-srm");
  const balanced = evaluateExperiment(twoArm(), {
    control: { visit: 505, first_run: 500, second_task: 100 },
    treatment: { visit: 495, first_run: 500, second_task: 100 },
  });
  assert.equal(balanced.srm.status, "pass");
  const thin = evaluateExperiment(twoArm(), {
    control: { visit: 3, first_run: 3, second_task: 1 },
    treatment: { visit: 1, first_run: 1, second_task: 0 },
  });
  assert.equal(thin.srm.status, "insufficient-data");
  assert.ok(Math.abs(chiSquarePValue(3.841, 1) - 0.05) < 0.002);
  assert.ok(Math.abs(chiSquarePValue(5.991, 2) - 0.05) < 0.002);
});

test("step90: guardrail breach auto-stops variant and blocks winner", () => {
  const e = twoArm({ guardrails: [{ id: "error-rate", maxRate: 0.02, minTotal: 100 }] });
  const r = evaluateExperiment(e, {
    control: { first_run: 1000, second_task: 200, guardrails: { "error-rate": { events: 10, total: 1000 } } },
    treatment: { first_run: 1000, second_task: 300, guardrails: { "error-rate": { events: 80, total: 1000 } } },
  });
  const t = r.variants.find((v) => v.id === "treatment");
  assert.equal(t.verdict, "guardrail-stop");
  assert.equal(t.guardrails[0].status, "breach");
  assert.equal(r.winner, null);
  assert.equal(r.state, "guardrail-stop");
  // Thin guardrail data is UNCERTAIN, never fake-green, and blocks winner.
  const thin = evaluateExperiment(e, {
    control: { first_run: 1000, second_task: 200, guardrails: { "error-rate": { events: 0, total: 10 } } },
    treatment: { first_run: 1000, second_task: 300, guardrails: { "error-rate": { events: 0, total: 10 } } },
  });
  assert.equal(thin.variants[0].guardrails[0].status, "insufficient-data");
  assert.equal(thin.winner, null);
  // Inconsistent guardrail counts (events > total) are uncertain, not a pass.
  const bad = evaluateExperiment(e, {
    control: { first_run: 1000, second_task: 200, guardrails: { "error-rate": { events: 5, total: 1000 } } },
    treatment: { first_run: 1000, second_task: 300, guardrails: { "error-rate": { events: 2000, total: 1000 } } },
  });
  assert.equal(bad.variants.find((v) => v.id === "treatment").guardrails[0].status, "insufficient-data");
  assert.equal(bad.winner, null);
});

test("step90: kill switch / paused stops enrollment and winner", () => {
  const killed = twoArm({ killSwitch: true });
  assert.deepEqual(assignExperiment(killed, "anon-aaaaaaaa"), { enrolled: false, variant: null, reason: "kill-switch" });
  const r = evaluateExperiment(killed, {
    control: { first_run: 1000, second_task: 200 },
    treatment: { first_run: 1000, second_task: 300 },
  });
  assert.equal(r.state, "killed");
  assert.equal(r.winner, null);
  assert.equal(assignExperiment(twoArm({ status: "paused" }), "anon-aaaaaaaa").reason, "paused");
  assert.equal(assignExperiment(twoArm({ status: "draft" }), "anon-aaaaaaaa").enrolled, false);
});

test("step90: holdout + rollout ramp are deterministic and monotonic", () => {
  const e = twoArm({ holdoutPct: 10, rolloutPct: 50 });
  let holdouts = 0, enrolled = 0;
  for (let i = 0; i < 2000; i++) {
    const a = assignExperiment(e, "anon-" + i);
    if (a.reason === "holdout") holdouts++;
    if (a.enrolled) enrolled++;
    assert.deepEqual(assignExperiment(e, "anon-" + i), a); // sticky
  }
  assert.ok(holdouts > 120 && holdouts < 280, "holdout ~10%: " + holdouts);
  assert.ok(enrolled > 800 && enrolled < 1000, "rollout ~50% of non-holdout: " + enrolled);
  // Raising rollout never unenrolls anyone already in.
  const wider = twoArm({ holdoutPct: 10, rolloutPct: 90 });
  for (let i = 0; i < 500; i++) {
    if (assignExperiment(e, "anon-" + i).enrolled) assert.equal(assignExperiment(wider, "anon-" + i).enrolled, true);
  }
  // Defaults (no holdout/rollout) match legacy assignVariant exactly.
  for (let i = 0; i < 200; i++) {
    assert.equal(assignExperiment(exp, "anon-" + i).variant, assignVariant(exp, "anon-" + i));
  }
  // Garbage percents fail closed / clamp, never enroll everyone silently.
  assert.equal(assignExperiment(twoArm({ rolloutPct: NaN }), "anon-aaaaaaaa").enrolled, false);
  assert.equal(assignExperiment(twoArm({ holdoutPct: 100 }), "anon-aaaaaaaa").reason, "holdout");
});

test("step90: targeting fails closed on missing attributes", () => {
  const e = twoArm({ targeting: { allow: { plan: ["pro", "team"] }, deny: { region: ["xx"] } } });
  assert.equal(assignExperiment(e, "anon-aaaaaaaa", { plan: "pro" }).enrolled, true);
  assert.equal(assignExperiment(e, "anon-aaaaaaaa", { plan: "free" }).reason, "targeting");
  assert.equal(assignExperiment(e, "anon-aaaaaaaa", {}).reason, "targeting");
  assert.equal(assignExperiment(e, "anon-aaaaaaaa").reason, "targeting");
  assert.equal(assignExperiment(e, "anon-aaaaaaaa", { plan: "pro", region: "xx" }).reason, "targeting");
});

test("step90: mutual-exclusion layers never double-enroll", () => {
  const a = twoArm({ id: "exp-a", layer: { id: "landing", start: 0, end: 3000 } });
  const b = twoArm({ id: "exp-b", layer: { id: "landing", start: 3000, end: 6000 } });
  assert.deepEqual(validateLayers([a, b]), { valid: true, errors: [] });
  const overlap = twoArm({ id: "exp-c", layer: { id: "landing", start: 2000, end: 4000 } });
  assert.equal(validateLayers([a, overlap]).valid, false);
  let inA = 0, inB = 0, inNone = 0;
  for (let i = 0; i < 2000; i++) {
    const r = assignLayered([a, b], "anon-" + i);
    const enrolled = r.filter((x) => x.enrolled);
    assert.ok(enrolled.length <= 1, "double enrollment at " + i);
    if (enrolled[0]?.experimentId === "exp-a") inA++;
    else if (enrolled[0]?.experimentId === "exp-b") inB++;
    else inNone++;
  }
  assert.ok(inA > 450 && inA < 750 && inB > 450 && inB < 750 && inNone > 600, `${inA}/${inB}/${inNone}`);
});

test("step90: exposure dedupe keeps first, flags contamination", () => {
  const r = dedupeExposures([
    { experimentId: "e1", anonId: "anon-aaaaaaaa", variant: "control", at: 2 },
    { experimentId: "e1", anonId: "anon-aaaaaaaa", variant: "control", at: 1 },
    { experimentId: "e1", anonId: "anon-bbbbbbbb", variant: "treatment", at: 1 },
    { experimentId: "e1", anonId: "anon-bbbbbbbb", variant: "control", at: 3 },
    { experimentId: "e1", anonId: "", variant: "control", at: 1 },
    { experimentId: "e1", anonId: "anon-cccccccc", variant: "control", at: NaN },
    null, "junk",
  ]);
  assert.equal(r.exposures.length, 2);
  assert.equal(r.exposures.find((x) => x.anonId === "anon-aaaaaaaa").at, 1);
  assert.equal(r.duplicates, 1);
  assert.equal(r.contaminated, 1);
  assert.equal(r.invalid, 4);
  assert.deepEqual(dedupeExposures(null), { exposures: [], duplicates: 0, contaminated: 0, invalid: 0 });
});

test("audit fix: SRM insufficient-data blocks winner; zero-weight variant cannot win", async () => {
  const { evaluateExperiment } = await import("../shared/experiments.mjs");
  const thin = evaluateExperiment(twoArm(), {
    a: { visit: 1, first_run: 1000, second_task: 200 },
    b: { visit: 0, first_run: 1000, second_task: 300 },
  });
  assert.equal(thin.srm.status, "insufficient-data");
  assert.equal(thin.winner, null);
  const zeroWeight = { ...twoArm(), variants: [{ id: "a", weight: 0 }, { id: "b", weight: 1 }, { id: "c", weight: 1 }] };
  const zw = evaluateExperiment(zeroWeight, {
    a: { visit: 1000, first_run: 1000, second_task: 300 },
    b: { visit: 1000, first_run: 1000, second_task: 200 },
    c: { visit: 1000, first_run: 1000, second_task: 200 },
  });
  assert.equal(zw.winner, null);
  assert.equal(zw.srm.status, "fail"); // observed on never-assignable variant
});

test("audit fix: kill switch / status / anon / percent fail closed", () => {
  assert.equal(assignExperiment(twoArm({ killSwitch: "true" }), "anon-x").enrolled, false);
  assert.equal(assignExperiment(twoArm({ status: undefined }), "anon-x").enrolled, false);
  assert.equal(assignExperiment(twoArm(), null).reason, "invalid");
  assert.equal(assignExperiment(twoArm({ rolloutPct: 10000 }), "anon-x").enrolled, false);
  assert.equal(assignExperiment(twoArm({ holdoutPct: -5 }), "anon-x").enrolled, false);
  assert.equal(assignExperiment(twoArm({ rolloutPct: "50" }), "anon-x").enrolled, false);
  assert.equal(assignExperiment(twoArm({ targeting: { allow: { constructor: ["function Object() { [native code] }"] } } }), "anon-x", {}).enrolled, false);
});

test("audit fix: colon layer id overlap fails closed; dedupe keys cannot collide", async () => {
  const { assignLayered, dedupeExposures, assignVariant } = await import("../shared/experiments.mjs");
  const layered = [
    { ...twoArm(), id: "e1", layer: { id: "a:b", start: 0, end: 6000 } },
    { ...twoArm(), id: "e2", layer: { id: "a:b", start: 4000, end: 10000 } },
  ];
  for (let i = 0; i < 50; i++) {
    assert.ok(assignLayered(layered, "anon-" + i).every((r) => !r.enrolled));
  }
  const d = dedupeExposures([
    { experimentId: "a:b", anonId: "c", variant: "v", at: 1 },
    { experimentId: "a", anonId: "b:c", variant: "v", at: 2 },
  ]);
  assert.equal(d.exposures.length, 2);
  assert.equal(d.duplicates, 0);
  // Fractional weights are invalid, never pinning everyone to variant one.
  assert.equal(assignVariant({ id: "f", variants: [{ id: "a", weight: 0.5 }, { id: "b", weight: 0.5 }] }, "anon-x"), null);
});
