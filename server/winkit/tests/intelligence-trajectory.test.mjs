import test from "node:test";
import assert from "node:assert/strict";
import {
  NODE_TYPES, PlanError, createNode, createPlan, validatePlan, topoOrder,
  findCycle, downstreamOf, upstreamOf, criticalPath, estimatePlan,
  expectedValue, nodeSignature,
  passDeadCode, passCommonSubexpression, passLoopUnroll, passSpeculation,
  passVerification, passCheckpoints, compilePlan,
  schedulePlan, createExecution, executionStart, executionComplete,
  executionFail, executionReady, preemptExecution, resumeExecution,
  createBid, bidUtility, runAuction, allocateBudget, clearMarket,
  replan, serializePlan, deserializePlan, planDigest, stableStringify,
} from "../daemon/runs/intelligence/trajectory-compiler.mjs";

const ids = (plan) => plan.nodes.map((n) => n.id);
const node = (plan, id) => plan.nodes.find((n) => n.id === id);

/** Diamond: research -> {draft, analyze} -> merge -> publish. */
function diamond(extra = {}) {
  return createPlan({
    id: "diamond", goal: "ship it", ...extra,
    nodes: [
      { id: "research", type: "think", tokens: 1000, estMs: 100, value: 10, uncertainty: 0.2 },
      { id: "draft", type: "think", deps: ["research"], tokens: 2000, estMs: 300, value: 20, uncertainty: 0.5 },
      { id: "analyze", type: "tool", deps: ["research"], tokens: 500, estMs: 100, value: 8, uncertainty: 0.1 },
      { id: "join", type: "merge", deps: ["draft", "analyze"] },
      { id: "publish", type: "tool", deps: ["join"], tokens: 100, estMs: 50, value: 30, uncertainty: 0.05, sideEffect: true, output: true },
    ],
  });
}

/* ------------------------------------------------------------------- IR */

test("createNode: per-type defaults, aliases, meta passthrough", () => {
  const think = createNode({ id: "a" });
  assert.equal(think.type, "think");
  assert.equal(think.tokens, 1000);
  assert.equal(think.estMs, 20000);
  const aliased = createNode({ id: "b", type: "tool", cost: 42, durationMs: 7, prompt: "hi", tool: "grep" });
  assert.equal(aliased.tokens, 42);
  assert.equal(aliased.estMs, 7);
  assert.equal(aliased.meta.prompt, "hi");
  assert.equal(aliased.meta.tool, "grep");
  assert.equal(createNode({ id: "c", type: "checkpoint" }).estMs, 50);
  assert.equal(createNode({ id: "d", uncertainty: 7 }).uncertainty, 1);
  assert.deepEqual(createNode({ id: "e", deps: ["x", "x", "y"] }).deps, ["x", "y"]);
  assert.deepEqual(NODE_TYPES, ["think", "tool", "verify", "branch", "merge", "checkpoint"]);
});

test("createPlan: deterministic auto ids skip collisions", () => {
  const plan = createPlan({ nodes: [{ type: "think" }, { id: "n1", type: "tool" }, { type: "verify" }] });
  assert.deepEqual(ids(plan), ["n2", "n1", "n3"]);
  assert.equal(plan.version, 1);
});

test("validatePlan: structural errors are named", () => {
  const bad = createPlan({ nodes: [
    { id: "a", type: "think", deps: ["ghost"] },
    { id: "a", type: "tool" },
    { id: "b", type: "bogus" },
  ] });
  const { ok, errors } = validatePlan(bad);
  assert.equal(ok, false);
  const codes = errors.map((e) => e.code);
  assert.ok(codes.includes("unknown-dep"));
  assert.ok(codes.includes("duplicate-id"));
  assert.ok(codes.includes("bad-type"));
  assert.equal(validatePlan(null).ok, false);
  assert.equal(validatePlan({ version: 99, nodes: [] }).ok, false);
});

test("validatePlan: cycle, self-dep, bad loop", () => {
  const cyclic = createPlan({ nodes: [
    { id: "a", deps: ["c"] }, { id: "b", deps: ["a"] }, { id: "c", deps: ["b"] },
  ] });
  assert.ok(validatePlan(cyclic).errors.some((e) => e.code === "cycle"));
  const cycle = findCycle(cyclic);
  assert.equal(cycle[0], cycle[cycle.length - 1]);
  assert.throws(() => topoOrder(cyclic), PlanError);
  assert.ok(validatePlan(createPlan({ nodes: [{ id: "x", deps: ["x"] }] }))
    .errors.some((e) => e.code === "self-dep"));
  assert.ok(validatePlan(createPlan({ nodes: [{ id: "x", meta: { loop: { iterations: 0 } } }] }))
    .errors.some((e) => e.code === "bad-loop"));
});

test("validatePlan: warnings for smells, budget, deadline", () => {
  const plan = createPlan({
    budgetTokens: 10, deadline: 10,
    nodes: [
      { id: "risky", type: "think", tokens: 5000, estMs: 5000, uncertainty: 0.9 },
      { id: "join", type: "merge", deps: ["risky"] },
      { id: "lonely", type: "branch" },
    ],
  });
  const codes = validatePlan(plan).warnings.map((w) => w.code);
  for (const code of ["unverified-risk", "merge-arity", "branch-sink", "over-budget", "deadline-infeasible"]) {
    assert.ok(codes.includes(code), `expected warning ${code}, got ${codes}`);
  }
  assert.deepEqual(validatePlan(diamond()).errors, []);
});

test("topoOrder respects deps and declaration order; reachability helpers", () => {
  const plan = diamond();
  const order = topoOrder(plan);
  assert.ok(order.indexOf("research") < order.indexOf("draft"));
  assert.ok(order.indexOf("draft") < order.indexOf("join"));
  assert.ok(order.indexOf("join") < order.indexOf("publish"));
  assert.deepEqual([...downstreamOf(plan, "research")].sort(), ["analyze", "draft", "join", "publish"]);
  assert.deepEqual([...upstreamOf(plan, "publish")].sort(), ["analyze", "draft", "join", "research"]);
  assert.equal(downstreamOf(plan, "publish").size, 0);
});

test("criticalPath: diamond path, slack, rank", () => {
  const cp = criticalPath(diamond());
  assert.deepEqual(cp.path, ["research", "draft", "join", "publish"]);
  assert.equal(cp.length, 100 + 300 + 10 + 50);
  assert.equal(cp.slack.analyze, 200);
  assert.equal(cp.slack.draft, 0);
  assert.equal(cp.rank.research, cp.length);
  assert.ok(cp.rank.draft > cp.rank.analyze);
  const withDeadline = criticalPath(diamond(), { deadline: 1000 });
  assert.equal(withDeadline.slack.publish, 1000 - 460);
});

test("estimatePlan: totals, success probability, outputs", () => {
  const est = estimatePlan(diamond());
  assert.equal(est.nodeCount, 5);
  assert.equal(est.totalTokens, 1000 + 2000 + 500 + 50 + 100);
  assert.equal(est.criticalPathMs, 460);
  assert.deepEqual(est.outputs, ["publish"]);
  assert.deepEqual(est.sideEffects, ["publish"]);
  assert.ok(est.successProb > 0 && est.successProb < 1);
  assert.equal(expectedValue(node(diamond(), "draft")), 10);
});

/* --------------------------------------------------------------- passes */

test("DCE: dead branches removed, live roots kept, input untouched", () => {
  const plan = createPlan({ nodes: [
    { id: "main", type: "think", value: 5 },
    { id: "out", type: "think", deps: ["main"], value: 5, output: true },
    { id: "dead1", type: "think", value: 0 },
    { id: "dead2", type: "think", deps: ["dead1"], value: 0 },
    { id: "fx", type: "tool", value: 0, sideEffect: true },
    { id: "failed", type: "think", value: 9, status: "failed" },
  ] });
  const { plan: pruned, changes } = passDeadCode(plan);
  assert.deepEqual(ids(pruned).sort(), ["fx", "main", "out"]);
  assert.deepEqual(changes.removed.sort(), ["dead1", "dead2", "failed"]);
  assert.equal(plan.nodes.length, 6);
});

test("DCE: decided branch prunes losing arm and rewires dependents", () => {
  const plan = createPlan({ nodes: [
    { id: "decide", type: "branch", meta: { decided: "fast" } },
    { id: "fast", type: "think", deps: ["decide"], value: 5, guard: { branchId: "decide", arm: "fast" } },
    { id: "slow", type: "think", deps: ["decide"], value: 5, guard: { branchId: "decide", arm: "slow" } },
    { id: "ship", type: "think", deps: ["fast", "slow"], value: 5, output: true },
  ] });
  const { plan: pruned, changes } = passDeadCode(plan);
  assert.deepEqual(changes.guardPruned, ["slow"]);
  assert.deepEqual(node(pruned, "ship").deps.sort(), ["decide", "fast"]);
  assert.equal(validatePlan(pruned).ok, true);
});

test("CSE: identical work from identical inputs dedups; side effects never", () => {
  const plan = createPlan({ nodes: [
    { id: "src", type: "think", value: 1 },
    { id: "a", type: "think", deps: ["src"], tokens: 800, value: 4, meta: { prompt: "summarize" } },
    { id: "b", type: "think", deps: ["src"], tokens: 800, value: 6, meta: { prompt: "summarize" } },
    { id: "c", type: "think", tokens: 800, value: 4, meta: { prompt: "summarize" } },
    { id: "send1", type: "tool", deps: ["src"], sideEffect: true, meta: { tool: "email", args: { to: "x" } } },
    { id: "send2", type: "tool", deps: ["src"], sideEffect: true, meta: { tool: "email", args: { to: "x" } } },
    { id: "use", type: "think", deps: ["a", "b", "c", "send1", "send2"], value: 5, output: true },
  ] });
  const { plan: deduped, changes } = passCommonSubexpression(plan);
  assert.deepEqual(changes.merged, { b: "a" }); // c differs by inputs, sends are side effects
  assert.equal(changes.savedTokens, 800);
  assert.equal(node(deduped, "a").value, 6); // keeper inherits max value
  assert.deepEqual(node(deduped, "use").deps, ["a", "c", "send1", "send2"]);
  assert.equal(nodeSignature(plan, "a"), nodeSignature(plan, "b"));
  assert.notEqual(nodeSignature(plan, "a"), nodeSignature(plan, "c"));
});

test("loop unroll: bounded chain, residual, split cost, compounded uncertainty", () => {
  const plan = createPlan({ nodes: [
    { id: "seed", type: "think", value: 1 },
    { id: "loop", type: "think", deps: ["seed"], tokens: 1000, estMs: 500, value: 10,
      uncertainty: 0.5, output: true, meta: { loop: { iterations: 20, maxIterations: 20 } } },
  ] });
  const { plan: unrolled, changes } = passLoopUnroll(plan, { maxUnroll: 4 });
  assert.equal(changes.unrolled[0].iterations, 20);
  assert.equal(changes.unrolled[0].residual, 16);
  assert.deepEqual(changes.unrolled[0].into, ["loop#0", "loop#1", "loop#2", "loop#3", "loop#rest"]);
  assert.deepEqual(node(unrolled, "loop#0").deps, ["seed"]);
  assert.deepEqual(node(unrolled, "loop#1").deps, ["loop#0"]);
  assert.equal(node(unrolled, "loop#rest").output, true);
  assert.equal(node(unrolled, "loop#rest").meta.loop.iterations, 16);
  const totalTokens = unrolled.nodes.filter((n) => n.id.startsWith("loop"))
    .reduce((s, n) => s + n.tokens, 0);
  assert.ok(totalTokens >= 1000 && totalTokens <= 1005);
  const survival = unrolled.nodes.filter((n) => n.id.startsWith("loop"))
    .reduce((p, n) => p * (1 - n.uncertainty), 1);
  assert.ok(Math.abs(survival - 0.5) < 1e-9);
  assert.equal(validatePlan(unrolled).ok, true);
});

test("loop unroll: maxIterations bound and perIteration figures", () => {
  const plan = createPlan({ nodes: [
    { id: "loop", type: "tool", tokens: 100, value: 2, output: true,
      meta: { loop: { iterations: 100, maxIterations: 3, perIteration: true } } },
    { id: "join", type: "merge", deps: ["loop"], meta: { loop: { iterations: 5 } } },
  ] });
  const { plan: unrolled, changes } = passLoopUnroll(plan);
  assert.equal(changes.unrolled.length, 1); // structural merge not unrolled
  assert.deepEqual(changes.unrolled[0].into, ["loop#0", "loop#1", "loop#2"]);
  assert.equal(node(unrolled, "loop#0").tokens, 100);
  assert.deepEqual(node(unrolled, "join").deps, ["loop#2"]);
});

test("speculation: hedges risky valuable work, never unsafe side effects", () => {
  const plan = createPlan({ nodes: [
    { id: "risky", type: "think", tokens: 1000, value: 100, uncertainty: 0.8 },
    { id: "ship", type: "think", deps: ["risky"], value: 10, output: true },
    { id: "pay", type: "tool", tokens: 100, value: 100, uncertainty: 0.9, sideEffect: true },
    { id: "cheap", type: "think", tokens: 100000, value: 1, uncertainty: 0.9 },
  ] });
  const { plan: hedged, changes } = passSpeculation(plan);
  assert.deepEqual(changes.inserted.map((i) => i.nodeId), ["risky"]);
  assert.ok(node(hedged, "risky~spec"));
  assert.deepEqual(node(hedged, "risky~race").deps, ["risky", "risky~spec"]);
  assert.deepEqual(node(hedged, "ship").deps, ["risky~race"]);
  assert.equal(validatePlan(hedged).ok, true);
  const capped = passSpeculation(plan, { speculationBudgetTokens: 10 });
  assert.equal(capped.changes.inserted.length, 0);
});

test("verification placement: after risky work, not twice, final on demand", () => {
  const { plan: verified, changes } = passVerification(diamond());
  const verifiedIds = changes.inserted.map((i) => i.nodeId);
  assert.ok(verifiedIds.includes("draft")); // 0.5 * 20 = 10
  assert.ok(!verifiedIds.includes("analyze")); // 0.1 * 8 below threshold
  assert.deepEqual(node(verified, "draft~verify").deps, ["draft"]);
  assert.ok(node(verified, "join").deps.includes("draft~verify"));
  const again = passVerification(verified);
  assert.ok(!again.changes.inserted.some((i) => i.nodeId === "draft"));
  const sinkPlan = createPlan({ nodes: [
    { id: "answer", type: "think", value: 50, uncertainty: 0.8, output: true },
  ] });
  assert.equal(passVerification(sinkPlan).changes.inserted.length, 0);
  const final = passVerification(sinkPlan, { requireFinal: true });
  assert.equal(node(final.plan, "answer~verify").output, true);
  assert.equal(node(final.plan, "answer").output, false);
});

test("checkpoint placement: interval, before side effects, never at sinks", () => {
  const plan = createPlan({ nodes: [
    { id: "a", type: "think", tokens: 3000, value: 5 },
    { id: "b", type: "think", deps: ["a"], tokens: 3000, value: 5 },
    { id: "c", type: "think", deps: ["b"], tokens: 100, value: 5 },
    { id: "deploy", type: "tool", deps: ["c"], tokens: 100, value: 5, sideEffect: true, output: true },
  ] });
  const { plan: ckpt, changes } = passCheckpoints(plan, { intervalTokens: 4000 });
  const reasons = Object.fromEntries(changes.inserted.map((i) => [i.nodeId, i.reason]));
  assert.equal(reasons.b, "interval"); // 6000 accrued
  assert.equal(reasons.c, "before-side-effect");
  assert.ok(!("deploy" in reasons));
  assert.deepEqual(node(ckpt, "c").deps, ["b~ckpt"]);
  assert.deepEqual(node(ckpt, "deploy").deps, ["c~ckpt"]);
  assert.equal(validatePlan(ckpt).ok, true);
});

test("compilePlan: full pipeline, report, purity, pass disabling", () => {
  const plan = diamond();
  plan.nodes.push(
    { ...createNode({ id: "draft-copy", type: "think", deps: ["research"], tokens: 2000, value: 20, uncertainty: 0.5 }) },
    { ...createNode({ id: "dead", type: "think", value: 0 }) },
  );
  node(plan, "draft").meta.prompt = "write it";
  node(plan, "draft-copy").meta.prompt = "write it";
  const snapshot = stableStringify(plan);
  const { plan: compiled, report } = compilePlan(plan);
  assert.equal(stableStringify(plan), snapshot);
  assert.equal(report.before.nodeCount, 7);
  assert.ok(!ids(compiled).includes("dead"));
  assert.ok(!ids(compiled).includes("draft-copy"));
  assert.ok(ids(compiled).some((id) => id.endsWith("~verify")));
  assert.equal(validatePlan(compiled).ok, true);
  assert.deepEqual(report.passes.map((p) => p.name),
    ["loop-unroll", "common-subexpression", "dead-code", "speculation",
     "verification", "checkpoint", "dead-code-final"]);
  const noSpec = compilePlan(diamond(), { passes: { speculation: false, verification: false } });
  assert.ok(noSpec.report.passes.find((p) => p.name === "speculation").skipped);
  assert.ok(!ids(noSpec.plan).some((id) => id.includes("~spec") || id.includes("~verify")));
});

/* ------------------------------------------------------------ scheduler */

test("schedule: serial chain and parallel diamond under concurrency", () => {
  const serial = schedulePlan(diamond(), { concurrency: 1 });
  assert.equal(serial.assignments.length, 5);
  assert.equal(serial.makespan, 100 + 300 + 100 + 10 + 50);
  const parallel = schedulePlan(diamond(), { concurrency: 2, deadline: 500 });
  assert.equal(parallel.makespan, 460);
  assert.equal(parallel.deadlineMet, true);
  assert.equal(parallel.slackMs, 40);
  const at = Object.fromEntries(parallel.assignments.map((a) => [a.nodeId, a]));
  assert.equal(at.draft.start, 100);
  assert.equal(at.analyze.start, 100);
  assert.notEqual(at.draft.worker, at.analyze.worker);
  assert.equal(at.publish.onCriticalPath, true);
  assert.ok(parallel.utilization > 0 && parallel.utilization <= 1);
  const missed = schedulePlan(diamond(), { concurrency: 2, deadline: 400 });
  assert.equal(missed.deadlineMet, false);
  assert.equal(missed.slackMs, -60);
});

test("schedule: critical-path priority beats declaration order", () => {
  const plan = createPlan({ nodes: [
    { id: "side", type: "think", estMs: 100, value: 1 },
    { id: "long1", type: "think", estMs: 100, value: 1 },
    { id: "long2", type: "think", deps: ["long1"], estMs: 500, value: 1, output: true },
  ] });
  const s = schedulePlan(plan, { concurrency: 1 });
  assert.equal(s.assignments[0].nodeId, "long1"); // rank 600 > side 100
  assert.equal(s.makespan, 700);
});

test("schedule: quota windows delay starts and cap tokens per window", () => {
  const plan = createPlan({ nodes: [
    { id: "a", type: "think", tokens: 600, estMs: 10, value: 5 },
    { id: "b", type: "think", tokens: 600, estMs: 10, value: 5 },
    { id: "c", type: "think", deps: ["a", "b"], tokens: 100, estMs: 10, value: 5, output: true },
  ] });
  const s = schedulePlan(plan, {
    concurrency: 4,
    quotaWindows: [
      { start: 0, end: 1000, tokenCap: 1000 },
      { start: 1000, end: 2000, tokenCap: 1000 },
    ],
  });
  const at = Object.fromEntries(s.assignments.map((a) => [a.nodeId, a]));
  assert.equal(at.a.start, 0);
  assert.equal(at.b.start, 1000); // 600 + 600 exceeds first window
  assert.equal(at.c.start, 1010);
  assert.equal(s.quota[0].tokensUsed, 600);
  assert.equal(s.quota[1].tokensUsed, 700);
  assert.equal(s.unscheduled.length, 0);
});

test("schedule: node larger than every window is unscheduled, dependents blocked", () => {
  const plan = createPlan({ nodes: [
    { id: "huge", type: "think", tokens: 5000, estMs: 10, value: 5 },
    { id: "after", type: "think", deps: ["huge"], tokens: 10, estMs: 10, value: 5, output: true },
    { id: "free", type: "think", tokens: 10, estMs: 10, value: 5 },
  ] });
  const s = schedulePlan(plan, { quotaWindows: [{ start: 0, end: 100, tokenCap: 1000 }] });
  const reasons = Object.fromEntries(s.unscheduled.map((u) => [u.nodeId, u.reason]));
  assert.equal(reasons.huge, "exceeds-quota-window");
  assert.equal(reasons.after, "blocked-by-unscheduled");
  assert.deepEqual(s.assignments.map((a) => a.nodeId), ["free"]);
  const overdraft = schedulePlan(plan, {
    quotaWindows: [{ start: 0, end: 100, tokenCap: 1000 }], allowQuotaOverdraft: true,
  });
  assert.equal(overdraft.unscheduled.length, 0);
});

test("schedule: quota exhaustion after last window; zero-duration chains", () => {
  const plan = createPlan({ nodes: [
    { id: "a", type: "think", tokens: 900, estMs: 10, value: 5 },
    { id: "b", type: "think", deps: ["a"], tokens: 900, estMs: 10, value: 5, output: true },
  ] });
  const s = schedulePlan(plan, { quotaWindows: [{ start: 0, end: 100, tokenCap: 1000 }] });
  assert.deepEqual(s.unscheduled.map(({ nodeId, reason }) => ({ nodeId, reason })),
    [{ nodeId: "b", reason: "quota-exhausted" }]);
  const zero = createPlan({ nodes: [
    { id: "z1", type: "branch", estMs: 0 },
    { id: "z2", type: "merge", deps: ["z1"], estMs: 0 },
    { id: "z3", type: "think", deps: ["z2"], estMs: 5, value: 1, output: true },
  ] });
  const zs = schedulePlan(zero);
  assert.equal(zs.assignments.length, 3);
  assert.equal(zs.makespan, 5);
});

test("schedule: completedIds are not rescheduled; deadline shedding", () => {
  const s = schedulePlan(diamond(), { concurrency: 2, completedIds: ["research", "draft"] });
  assert.ok(!s.assignments.some((a) => a.nodeId === "research"));
  assert.equal(s.assignments.find((a) => a.nodeId === "analyze").start, 0);

  const plan = createPlan({ nodes: [
    { id: "core", type: "think", estMs: 400, tokens: 100, value: 50 },
    { id: "polish", type: "think", estMs: 400, tokens: 10000, value: 1, optional: true, uncertainty: 0.9 },
    { id: "ship", type: "think", deps: ["core", "polish"], estMs: 50, value: 50, output: true },
  ] });
  // polish is on the critical path here, so shedding must not touch it...
  const noShed = schedulePlan(plan, { deadline: 440, shedToDeadline: true });
  assert.equal(noShed.dropped.length, 0);
  assert.equal(noShed.deadlineMet, false);
  // ...but an optional side branch off the path sheds cleanly.
  const plan2 = createPlan({ nodes: [
    { id: "core", type: "think", estMs: 400, tokens: 100, value: 50 },
    { id: "extra", type: "think", estMs: 300, tokens: 10000, value: 1, optional: true, uncertainty: 0.9 },
    { id: "ship", type: "think", deps: ["core"], estMs: 50, value: 50, output: true },
  ] });
  const shed = schedulePlan(plan2, { deadline: 460, shedToDeadline: true, concurrency: 1 });
  assert.deepEqual(shed.dropped.map((d) => d.nodeId), ["extra"]);
  assert.equal(shed.deadlineMet, true);
  const kept = schedulePlan(plan2, { deadline: 460, concurrency: 1 });
  assert.equal(kept.dropped.length, 0); // shedding is opt-in
});

/* ---------------------------------------------------- execution / resume */

test("execution: lifecycle guards and ready set", () => {
  const plan = diamond();
  const state = createExecution(plan, { now: 0 });
  assert.deepEqual(executionReady(state, plan), ["research"]);
  assert.throws(() => executionStart(state, plan, "draft"), /unfinished deps/);
  executionStart(state, plan, "research", { now: 0 });
  assert.throws(() => executionStart(state, plan, "research"), /already started/);
  executionComplete(state, "research", { now: 100, output: "notes" });
  assert.deepEqual(executionReady(state, plan).sort(), ["analyze", "draft"]);
  assert.throws(() => executionComplete(state, "draft"), /not running/);
  executionStart(state, plan, "draft", { now: 100 });
  executionFail(state, "draft", { now: 150, error: "boom" });
  assert.equal(state.failed.draft.error, "boom");
});

test("preempt/resume: progress kept, completed skipped, restart named", () => {
  const plan = diamond();
  node(plan, "analyze").meta.checkpointable = false;
  const state = createExecution(plan, { now: 0 });
  executionStart(state, plan, "research", { now: 0 });
  executionComplete(state, "research", { now: 100 });
  executionStart(state, plan, "draft", { now: 100 }); // estMs 300
  executionStart(state, plan, "analyze", { now: 100 }); // estMs 100
  const snapshot = preemptExecution(state, { now: 250, reason: "quota-window-closed" });
  assert.equal(snapshot.status, "preempted");
  assert.equal(snapshot.running.draft.progress, 0.5);
  assert.equal(snapshot.running.analyze.progress, 1);
  const resumed = resumeExecution(plan, snapshot, { now: 1000, concurrency: 2 });
  assert.deepEqual(resumed.completedIds, ["research"]);
  assert.deepEqual(resumed.resumed, ["draft"]);
  assert.deepEqual(resumed.restarted, ["analyze"]); // not checkpointable
  assert.equal(resumed.digestMismatch, false);
  const at = Object.fromEntries(resumed.schedule.assignments.map((a) => [a.nodeId, a]));
  assert.equal(at.draft.durationMs, 150); // half the work remains
  assert.equal(at.analyze.durationMs, 100); // full restart
  assert.ok(!at.research);
  assert.equal(at.publish.finish, resumed.schedule.makespan);
  // Snapshot is JSON-safe and digest mismatch is surfaced.
  const revived = JSON.parse(JSON.stringify(snapshot));
  const changed = diamond();
  node(changed, "draft").tokens = 9999;
  assert.equal(resumeExecution(changed, revived, { now: 0 }).digestMismatch, true);
});

test("resume: failed nodes excluded unless retryFailed", () => {
  const plan = diamond();
  const state = createExecution(plan);
  executionStart(state, plan, "research", { now: 0 });
  executionComplete(state, "research", { now: 10 });
  executionStart(state, plan, "analyze", { now: 10 });
  executionFail(state, "analyze", { now: 20, error: "tool down" });
  const snapshot = preemptExecution(state, { now: 20 });
  const resumed = resumeExecution(plan, snapshot, { now: 100 });
  assert.deepEqual(resumed.failedIds, ["analyze"]);
  assert.ok(!resumed.schedule.assignments.some((a) => a.nodeId === "analyze"));
  const retried = resumeExecution(plan, snapshot, { now: 100, retryFailed: true });
  assert.ok(retried.schedule.assignments.some((a) => a.nodeId === "analyze"));
});

/* ----------------------------------------------------------- token market */

const bids = () => ([
  { modelId: "frontier", pricePerToken: 0.02, quality: 1, speedTokPerSec: 50, capacityTokens: 100000 },
  { modelId: "cheap", pricePerToken: 0.015, quality: 0.5, speedTokPerSec: 200, capacityTokens: 100000 },
]);

test("auction: utility winner, quality-adjusted second-price clearing", () => {
  const plan = createPlan({ nodes: [
    { id: "hard", type: "think", tokens: 1000, value: 100, uncertainty: 0 },
    { id: "join", type: "merge", deps: ["hard"] },
  ] });
  const [frontier, cheap] = bids().map(createBid);
  assert.equal(bidUtility(node(plan, "hard"), frontier), 80);
  assert.equal(bidUtility(node(plan, "hard"), cheap), 35);
  const result = runAuction(plan, bids());
  assert.equal(result.assignments.length, 1); // merge is structural, not auctioned
  const [a] = result.assignments;
  assert.equal(a.modelId, "frontier");
  assert.equal(a.askPrice, 0.02);
  assert.equal(a.clearingPrice, 0.03); // 0.015 * (1 / 0.5)
  assert.equal(a.payment, 30);
  assert.equal(a.estMs, 20000);
  assert.equal(result.byModel.frontier.tokens, 1000);
});

test("auction: lone bidder clears at ask; quality gate and capabilities", () => {
  const plan = createPlan({ nodes: [
    { id: "hard", type: "think", tokens: 100, value: 100, minQuality: 0.9 },
    { id: "fetch", type: "tool", tokens: 100, value: 100 },
  ] });
  const result = runAuction(plan, [
    { modelId: "cheap", pricePerToken: 0.01, quality: 0.5, capabilities: ["think"] },
    { modelId: "frontier", pricePerToken: 0.02, quality: 1, capabilities: ["think", "tool"] },
  ]);
  const byNode = Object.fromEntries(result.assignments.map((a) => [a.nodeId, a]));
  assert.equal(byNode.hard.modelId, "frontier"); // cheap fails minQuality
  assert.equal(byNode.hard.clearingPrice, 0.02); // no eligible runner-up
  assert.equal(byNode.fetch.modelId, "frontier"); // cheap lacks tool capability
  const none = runAuction(plan, [{ modelId: "x", pricePerToken: 1, quality: 0.1 }]);
  assert.deepEqual(none.unassigned.map((u) => u.reason), ["negative-utility", "no-eligible-bid"]);
});

test("auction: capacity respected in regret order; budget cap", () => {
  const plan = createPlan({ nodes: [
    { id: "critical", type: "think", tokens: 1000, value: 1000, minQuality: 0.9 },
    { id: "routine", type: "think", tokens: 1000, value: 100 },
  ] });
  const result = runAuction(plan, [
    { modelId: "frontier", pricePerToken: 0.01, quality: 1, capacityTokens: 1000 },
    { modelId: "cheap", pricePerToken: 0.01, quality: 0.5, capacityTokens: 100000 },
  ]);
  const byNode = Object.fromEntries(result.assignments.map((a) => [a.nodeId, a.modelId]));
  assert.equal(byNode.critical, "frontier"); // highest regret claims scarce capacity
  assert.equal(byNode.routine, "cheap");
  const capped = runAuction(plan, bids(), { budget: 1 });
  assert.ok(capped.unassigned.every((u) => u.reason === "over-budget"));
  assert.equal(capped.budgetRemaining, 1);
});

test("allocateBudget: water-filling equalizes marginal value, respects caps", () => {
  const plan = createPlan({ nodes: [
    { id: "big", type: "think", tokens: 2000, value: 100, uncertainty: 0 },
    { id: "small", type: "think", tokens: 2000, value: 50, uncertainty: 0 },
    { id: "join", type: "merge", deps: ["big", "small"], output: true },
  ] });
  // Equal floors isolate the water-filling from critical-path floor policy.
  const alloc = allocateBudget(plan, 2000, { floorFraction: 0.1, criticalFloorFraction: 0.1 });
  assert.equal(alloc.allocatedTokens, 2000);
  assert.equal(alloc.feasible, true);
  const byNode = Object.fromEntries(alloc.allocations.map((a) => [a.nodeId, a]));
  assert.ok(byNode.big.tokens > byNode.small.tokens); // value pulls tokens
  assert.ok(byNode.big.tokens <= byNode.big.cap);
  // Interior optimum: marginal values roughly equal (rounding aside).
  const ratio = byNode.big.marginalValue / byNode.small.marginalValue;
  assert.ok(ratio > 0.5 && ratio < 2, `marginal ratio ${ratio}`);
  const rich = allocateBudget(plan, 100000);
  assert.equal(rich.allocatedTokens, rich.capTotal);
  assert.ok(rich.unallocatedTokens > 0);
});

test("allocateBudget: starved budget flags infeasibility, critical floors higher", () => {
  const plan = diamond();
  const alloc = allocateBudget(plan, 100);
  assert.equal(alloc.feasible, false);
  assert.ok(alloc.starved.length > 0);
  assert.equal(alloc.allocatedTokens, 100);
  const byNode = Object.fromEntries(alloc.allocations.map((a) => [a.nodeId, a]));
  assert.equal(byNode.draft.floor, Math.floor(2000 * 0.6)); // on critical path
  assert.equal(byNode.analyze.floor, Math.floor(500 * 0.25));
  assert.throws(() => allocateBudget(plan, -1), PlanError);
});

const cheapBids = () => ([
  { modelId: "frontier", pricePerToken: 0.002, quality: 1, speedTokPerSec: 50, capacityTokens: 100000 },
  { modelId: "cheap", pricePerToken: 0.001, quality: 0.5, speedTokPerSec: 200, capacityTokens: 100000 },
]);

test("clearMarket: allocation funds the plan the auction prices", () => {
  const { allocation, auction, plan: funded, estMsByNode } = clearMarket(
    diamond(), cheapBids(), { budgetTokens: 3000 });
  assert.equal(allocation.allocatedTokens, 3000);
  assert.ok(auction.assignments.length >= 3);
  assert.equal(node(funded, "draft").tokens,
    allocation.allocations.find((a) => a.nodeId === "draft").tokens);
  assert.ok(estMsByNode.draft > 0);
  const schedule = schedulePlan(funded, {
    concurrency: 2,
    durationOf: (n) => estMsByNode[n.id] ?? n.estMs,
  });
  assert.equal(schedule.unscheduled.length, 0);
});

/* -------------------------------------------------------------- replanning */

test("replan failure: escalated retry rewires dependents, failure kept for audit", () => {
  const { plan: next, changes, invalidated, needsReschedule } = replan(diamond(),
    { type: "failure", nodeId: "draft", error: "model timeout" });
  assert.equal(node(next, "draft").status, "failed");
  const retry = node(next, "draft~retry1");
  assert.equal(retry.tokens, 3000);
  assert.equal(retry.minQuality, 0.1);
  assert.ok(retry.uncertainty < 0.5);
  assert.deepEqual(retry.deps, ["research"]);
  assert.ok(node(next, "join").deps.includes("draft~retry1"));
  assert.deepEqual(changes.added, ["draft~retry1"]);
  assert.ok(invalidated.includes("publish"));
  assert.equal(needsReschedule, true);
  const schedule = schedulePlan(next, { concurrency: 2 });
  assert.ok(!schedule.assignments.some((a) => a.nodeId === "draft"));
  assert.ok(schedule.assignments.some((a) => a.nodeId === "draft~retry1"));
});

test("replan failure: retries exhausted / side effect prunes and degrades", () => {
  const plan = createPlan({ nodes: [
    { id: "a", type: "think", value: 5, meta: { attempt: 3 } },
    { id: "only-a", type: "think", deps: ["a"], value: 5 },
    { id: "b", type: "think", value: 5 },
    { id: "shared", type: "think", deps: ["a", "b"], value: 5, output: true },
  ] });
  const { plan: next, changes } = replan(plan, { type: "failure", nodeId: "a" });
  assert.equal(node(next, "only-a").status, "cancelled");
  assert.deepEqual(changes.cancelled, ["only-a"]);
  assert.deepEqual(changes.degraded, ["shared"]);
  assert.deepEqual(node(next, "shared").deps, ["b"]);

  const fx = replan(diamond(), { type: "failure", nodeId: "publish", error: "deploy rejected" });
  assert.equal(fx.changes.added.length, 0); // side effects never auto-retry
  assert.match(fx.changes.notes[0], /side effect/);
});

test("replan failure: caller fallback splices in", () => {
  const { plan: next, changes } = replan(diamond(), {
    type: "failure", nodeId: "analyze", retryable: false,
    fallback: { type: "tool", label: "cached analysis", tokens: 10, value: 4 },
  });
  assert.deepEqual(changes.added, ["analyze~fallback"]);
  assert.deepEqual(node(next, "analyze~fallback").deps, ["research"]);
  assert.ok(node(next, "join").deps.includes("analyze~fallback"));
});

test("replan observation: updates, discovered work, surprise propagation", () => {
  const { plan: next, changes, invalidated } = replan(diamond(), {
    type: "observation",
    updates: { research: { uncertainty: 0.6, tokens: 1500 } },
    discovered: [{ id: "factcheck", type: "verify", deps: ["draft"], before: ["join"], value: 3 }],
    surprise: 0.5,
  });
  assert.equal(node(next, "research").tokens, 1500);
  assert.deepEqual(changes.added, ["factcheck"]);
  assert.ok(node(next, "join").deps.includes("factcheck"));
  assert.ok(node(next, "draft").uncertainty > 0.5); // surprise raised it
  assert.ok(node(next, "publish").uncertainty > 0.05);
  assert.ok(invalidated.includes("join"));
  assert.equal(validatePlan(next).ok, true);
  assert.throws(() => replan(diamond(), { type: "observation", updates: { ghost: {} } }), PlanError);
});

test("replan observation: branch decision + recompile prunes losing arm", () => {
  const plan = createPlan({ nodes: [
    { id: "decide", type: "branch" },
    { id: "fast", type: "think", deps: ["decide"], value: 5, guard: { branchId: "decide", arm: "fast" } },
    { id: "slow", type: "think", deps: ["decide"], value: 5, guard: { branchId: "decide", arm: "slow" } },
    { id: "ship", type: "think", deps: ["fast"], value: 5, output: true },
  ] });
  const { plan: next, compileReport } = replan(plan,
    { type: "observation", branchDecision: { branchId: "decide", arm: "fast" } },
    { recompile: true });
  assert.ok(!ids(next).includes("slow"));
  assert.ok(compileReport);
});

test("replan: budget cut, deadline change, unknown events", () => {
  const cut = replan(diamond(), { type: "budget-cut", budgetTokens: 500 });
  assert.equal(cut.plan.budgetTokens, 500);
  assert.equal(cut.invalidated.length, 5);
  const moved = replan(diamond(), { type: "deadline-change", deadline: 9999 });
  assert.equal(moved.plan.deadline, 9999);
  assert.throws(() => replan(diamond(), { type: "meteor" }), PlanError);
  assert.throws(() => replan(diamond(), { type: "failure", nodeId: "ghost" }), PlanError);
});

/* ----------------------------------------------------------- serialization */

test("serialization: canonical roundtrip, digest stability, tamper detection", () => {
  const plan = diamond({ budgetTokens: 5000, deadline: 10000 });
  const json = serializePlan(plan);
  assert.equal(serializePlan(deserializePlan(json)), json);
  const restored = deserializePlan(json);
  assert.deepEqual(ids(restored), ids(plan));
  assert.equal(restored.budgetTokens, 5000);
  assert.equal(planDigest(plan), planDigest(diamond({ budgetTokens: 5000, deadline: 10000 })));
  const tampered = json.replace('"tokens":2000', '"tokens":2001');
  assert.throws(() => deserializePlan(tampered), /checksum/);
  assert.throws(() => deserializePlan("{nope"), PlanError);
  assert.throws(() => deserializePlan(JSON.stringify({ version: 99, nodes: [] })), /newer/);
});

test("serialization: v0 migration fills IR defaults", () => {
  const v0 = JSON.stringify({
    id: "legacy",
    nodes: [
      { id: "a", type: "think", cost: 300 },
      { id: "b", type: "tool", deps: ["a"], cost: 50 },
    ],
  });
  const plan = deserializePlan(v0);
  assert.equal(plan.version, 1);
  assert.equal(plan.meta.migratedFrom, 0);
  assert.equal(node(plan, "a").tokens, 300);
  assert.equal(node(plan, "a").status, "pending");
  assert.equal(validatePlan(plan).ok, true);
  assert.throws(() => deserializePlan(JSON.stringify({
    version: 1, nodes: [{ id: "a", deps: ["ghost"] }],
  })), PlanError);
});

test("end to end: compile -> market -> schedule -> preempt -> replan -> resume", () => {
  const { plan: compiled } = compilePlan(diamond({ budgetTokens: 6000, deadline: 100000 }));
  const { plan: funded, auction, estMsByNode } = clearMarket(compiled, cheapBids(), { budgetTokens: 6000 });
  assert.equal(auction.unassigned.length, 0);
  const schedule = schedulePlan(funded, {
    concurrency: 2, deadline: 100000,
    durationOf: (n) => estMsByNode[n.id] ?? n.estMs,
    quotaWindows: [{ start: 0, end: 100000, tokenCap: 100000 }],
  });
  assert.equal(schedule.deadlineMet, true);
  assert.equal(schedule.unscheduled.length, 0);

  const state = createExecution(funded, { now: 0 });
  executionStart(state, funded, "research", { now: 0 });
  executionComplete(state, "research", { now: 5000 });
  const snapshot = preemptExecution(state, { now: 5000 });
  const resumed = resumeExecution(funded, snapshot, { now: 6000, concurrency: 2 });
  assert.ok(!resumed.schedule.assignments.some((a) => a.nodeId === "research"));

  const { plan: replanned } = replan(funded, { type: "failure", nodeId: "draft", error: "timeout" });
  const restored = deserializePlan(serializePlan(replanned));
  assert.ok(node(restored, "draft~retry1"));
  assert.equal(validatePlan(restored).ok, true);
});
