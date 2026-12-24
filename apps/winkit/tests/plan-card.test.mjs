import test from "node:test";
import assert from "node:assert/strict";

// Plan checklist card: competitor parity (Claude Code TodoWrite / Codex
// update_plan, clean-room pattern only). The agent's own plan tool calls
// used to collapse to a raw "N items" row — items and states were dropped.
// Now the latest plan renders as a pinned checklist with honest states:
// exactly what the agent reported, never inferred progress.
const plan = await import("../src/lib/planCard.ts");
const { classify } = await import("../src/lib/catalog.ts");
const { TrajectoryProjector } = await import("../src/lib/trajectory.ts");

const TODOS = [
  { content: "Read the failing test", status: "completed", activeForm: "Reading the failing test" },
  { content: "Fix the parser", status: "in_progress", activeForm: "Fixing the parser" },
  { content: "Run the full suite", status: "pending", activeForm: "Running the full suite" },
];

test("TodoWrite todos parse verbatim with honest states", () => {
  assert.deepEqual(plan.parsePlanItems("TodoWrite", { todos: TODOS }), [
    { content: "Read the failing test", status: "completed", activeForm: "Reading the failing test" },
    { content: "Fix the parser", status: "in_progress", activeForm: "Fixing the parser" },
    { content: "Run the full suite", status: "pending", activeForm: "Running the full suite" },
  ]);
});

test("update_plan steps parse (Codex shape), unknown status stays pending", () => {
  const items = plan.parsePlanItems("update_plan", {
    plan: [
      { step: "Survey the repo", status: "completed" },
      { step: "Ship it", status: "in_progress" },
      { step: "Mystery", status: "whatever" },
    ],
  });
  assert.deepEqual(items.map((i) => [i.content, i.status]), [
    ["Survey the repo", "completed"],
    ["Ship it", "in_progress"],
    ["Mystery", "pending"],
  ]);
});

test("malformed plan input never invents items", () => {
  for (const [name, input] of [
    ["TodoWrite", {}],
    ["TodoWrite", { todos: "nope" }],
    ["TodoWrite", { todos: [{ status: "completed" }, { content: "  ", status: "pending" }, null, 42] }],
    ["update_plan", { plan: [] }],
    ["Bash", { todos: TODOS }],
    ["TodoWrite", null],
  ]) assert.deepEqual(plan.parsePlanItems(name, input), [], `${name} ${JSON.stringify(input)}`);
});

test("classify attaches the plan and summarises counts, not raw N items", () => {
  const c = classify("TodoWrite", { todos: TODOS });
  assert.equal(c.tag, "plan");
  assert.equal(c.plan.length, 3);
  assert.match(c.text, /1 of 3 done/);
  const c2 = classify("update_plan", { plan: [{ step: "A", status: "completed" }] });
  assert.equal(c2.tag, "plan");
  assert.equal(c2.plan.length, 1);
  assert.equal(classify("Bash", { command: "ls" }).plan, undefined);
});

test("summary counts and headline name the active step only when reported", () => {
  const s = plan.planSummary(plan.parsePlanItems("TodoWrite", { todos: TODOS }));
  assert.deepEqual(
    { done: s.done, active: s.active, pending: s.pending, total: s.total, allDone: s.allDone },
    { done: 1, active: 1, pending: 1, total: 3, allDone: false },
  );
  assert.equal(s.activeLabel, "Fixing the parser");
  assert.match(s.headline, /1 of 3 done/);

  const done = plan.planSummary([
    { content: "A", status: "completed" },
    { content: "B", status: "completed" },
  ]);
  assert.equal(done.allDone, true);
  assert.equal(done.activeLabel, null);
  assert.match(done.headline, /2 of 2 done/);
});

test("latest plan wins; entries without a plan yield null (no card)", () => {
  const older = { tag: "plan", plan: [{ content: "Old", status: "pending" }] };
  const newer = { tag: "plan", plan: [{ content: "New", status: "in_progress" }] };
  assert.equal(plan.latestPlan([{ tag: "bash" }, older, { tag: "assistant" }, newer])[0].content, "New");
  assert.equal(plan.latestPlan([{ tag: "bash" }, { tag: "plan", plan: [] }]), null);
  assert.equal(plan.latestPlan([]), null);
});

test("projector carries the plan through hydrate (same as live classify)", () => {
  const p = new TrajectoryProjector({ classifyTool: (n, i) => classify(n, i) });
  p.push("r1", {
    type: "assistant", seq: 1,
    message: { content: [{ type: "tool_use", id: "t1", name: "TodoWrite", input: { todos: TODOS } }] },
  });
  const e = p.entries.find((x) => x.tag === "plan");
  assert.ok(e, "plan entry projected");
  assert.equal(e.plan.length, 3);
  assert.equal(e.plan[1].status, "in_progress");
});
