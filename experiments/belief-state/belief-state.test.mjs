import test from "node:test";
import assert from "node:assert/strict";

const beliefs = await import("./beliefs.ts");
const projection = await import("./project.ts");

const fold = (events) => beliefs.foldEvents(events);

test("newest assertion wins and the old value is kept as superseded", () => {
  const state = fold([
    { type: "assert", subject: "api", attribute: "base", value: "v1" },
    { type: "assert", subject: "api", attribute: "base", value: "v2" },
  ]);
  const belief = state.beliefs.get("api::base");
  assert.equal(belief.active.value, "v2");
  assert.deepEqual(beliefs.staleValues(belief), ["v1"]);
});

test("re-asserting the same claim reinforces it instead of superseding it", () => {
  const state = fold([
    { type: "assert", subject: "hotspot", attribute: "packageJson", value: "ask first" },
    { type: "assert", subject: "hotspot", attribute: "packageJson", value: "ask first" },
  ]);
  const belief = state.beliefs.get("hotspot::packageJson");
  assert.equal(belief.hits, 1);
  assert.deepEqual(beliefs.staleValues(belief), []);
});

test("an observation never overwrites a decision, but a newer disagreement is flagged", () => {
  const state = fold([
    { type: "assert", subject: "port", attribute: "dev", value: "3000" },
    { type: "observe", subject: "port", attribute: "dev", value: "3001", source: "curl" },
  ]);
  const belief = state.beliefs.get("port::dev");
  assert.equal(beliefs.effectiveValue(belief), "3000");
  assert.equal(beliefs.isDisputed(belief), true);
});

test("agreeing evidence is not a dispute, and an older observation is not a dispute", () => {
  const agreeing = fold([
    { type: "assert", subject: "a", attribute: "b", value: "x" },
    { type: "observe", subject: "a", attribute: "b", value: "X" },
  ]).beliefs.get("a::b");
  assert.equal(beliefs.isDisputed(agreeing), false);

  const older = fold([
    { type: "observe", subject: "a", attribute: "b", value: "y" },
    { type: "assert", subject: "a", attribute: "b", value: "x" },
  ]).beliefs.get("a::b");
  assert.equal(beliefs.isDisputed(older), false);
});

test("resolve clears the dispute and records the resolution as the decision", () => {
  const state = fold([
    { type: "assert", subject: "port", attribute: "dev", value: "3000" },
    { type: "observe", subject: "port", attribute: "dev", value: "3001" },
    { type: "resolve", subject: "port", attribute: "dev", value: "3001" },
  ]);
  const belief = state.beliefs.get("port::dev");
  assert.equal(beliefs.isDisputed(belief), false);
  assert.equal(beliefs.effectiveValue(belief), "3001");
  assert.equal(belief.active.source, "resolution");
});

test("retract drops the decision and the newest observation becomes effective", () => {
  const state = fold([
    { type: "assert", subject: "db", attribute: "engine", value: "sqlite" },
    { type: "observe", subject: "db", attribute: "engine", value: "postgres" },
    { type: "retract", subject: "db", attribute: "engine" },
  ]);
  const belief = state.beliefs.get("db::engine");
  assert.equal(belief.active, null);
  assert.equal(beliefs.effectiveValue(belief), "postgres");
});

test("projection never exceeds the budget, including degenerate budgets", () => {
  const state = fold([
    { type: "assert", subject: "api", attribute: "base", value: "https://api.winkit.dev/v2" },
    { type: "observe", subject: "api", attribute: "base", value: "https://api.winkit.dev/v1" },
    { type: "assert", subject: "user", attribute: "style", value: "terse", kind: "constraint" },
  ]);
  const turns = Array.from({ length: 40 }, (_, i) => ({ id: "t" + i, role: i % 2 ? "assistant" : "tool", text: "turn " + i + " " + "x".repeat(400), ...(i % 5 === 0 ? { filePath: "src/f" + (i % 3) + ".ts" } : {}) }));
  for (const budget of [0, 1, 10, 64, 100, 500, 1000]) {
    const out = projection.projectBeliefs(state, { budget, task: "fix the thing", turns });
    assert.ok(out.used <= budget, `budget ${budget}: used ${out.used}`);
  }
});

test("only the newest snapshot per file path is projected", () => {
  const turns = [
    { id: "a", role: "tool", text: "old", filePath: "src/a.ts" },
    { id: "b", role: "tool", text: "mid", filePath: "src/b.ts" },
    { id: "c", role: "tool", text: "new", filePath: "src/a.ts" },
  ];
  const latest = projection.latestFileSnapshots(turns);
  assert.deepEqual(latest.map((t) => t.id), ["c", "b"]);
});

test("projection is deterministic and carries the current values verbatim", () => {
  const state = fold([
    { type: "assert", subject: "api", attribute: "base", value: "https://api.winkit.dev/v2" },
    { type: "assert", subject: "db", attribute: "engine", value: "postgres" },
  ]);
  const opts = { budget: 500, task: "continue", pinnedRules: ["use npm"], turns: [] };
  const a = projection.projectBeliefs(state, opts);
  const b = projection.projectBeliefs(state, opts);
  assert.equal(a.promptText, b.promptText);
  assert.ok(a.promptText.includes("https://api.winkit.dev/v2"));
  assert.ok(a.promptText.includes("postgres"));
  assert.ok(a.promptText.includes("Rule: use npm"));
});

test("disputed beliefs project both sides with a resolve instruction", () => {
  const state = fold([
    { type: "assert", subject: "ttl", attribute: "cache", value: "300s" },
    { type: "observe", subject: "ttl", attribute: "cache", value: "45s", source: "config" },
  ]);
  const out = projection.projectBeliefs(state, { budget: 500, task: "continue", turns: [] });
  assert.match(out.promptText, /DISPUTE \[ttl\.cache\]: decided "300s"/);
  assert.match(out.promptText, /observed "45s"/);
  assert.match(out.promptText, /resolve before proceeding/);
});
