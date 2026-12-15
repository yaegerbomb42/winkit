import test from "node:test";
import assert from "node:assert/strict";

const extract = await import("./extract.ts");
const beliefs = await import("./beliefs.ts");

const turn = (id, role, text, extra = {}) => ({ id: "t" + id, role, text, at: id, ...extra });

test("structural extraction: files, commands, URLs and error signatures", () => {
  const turns = [
    turn(0, "assistant", "Write(/workspace/app.ts)"),
    turn(1, "tool", "File created successfully at: /workspace/app.ts", { toolName: "Write", filePath: "/workspace/app.ts" }),
    turn(2, "assistant", "Bash(npm run build)"),
    turn(3, "tool", "Exit code 1\nModule not found: ./missing", { toolName: "Bash" }),
    turn(4, "assistant", "Fetching https://api.winkit.dev/v2/health now."),
  ];
  const { events, stats } = extract.extractBeliefs(turns);
  assert.equal(stats.files, 1);
  assert.equal(stats.commands, 1);
  assert.equal(stats.errors, 1);
  assert.equal(stats.urls, 1);
  assert.ok(events.some((e) => e.type === "assert" && e.subject === "file" && e.value === "/workspace/app.ts"));
  assert.ok(events.some((e) => e.type === "assert" && e.subject === "cmd" && e.attribute === "npm"));
  assert.ok(events.some((e) => e.type === "assert" && e.subject === "error"));
  assert.ok(events.some((e) => e.type === "assert" && e.subject === "url" && e.value === "https://api.winkit.dev/v2/health"));
});

test("prose extraction keeps assertions and skips questions and stack traces", () => {
  const turns = [
    turn(0, "assistant", "The API base is https://api.winkit.dev/v2 for this workspace."),
    turn(1, "assistant", "Should I delete the old mirror?"),
    turn(2, "tool", "    at Object.run (/app/x.js:1:1)\nnode:internal/modules/cjs/loader:1"),
    turn(3, "user", "Use npm, not pnpm, and never edit package.json without asking."),
  ];
  const { events, stats } = extract.extractBeliefs(turns);
  assert.equal(stats.prose, 2);
  assert.ok(events.some((e) => e.value.startsWith("The API base is")));
  assert.ok(events.some((e) => e.value.includes("Use npm")));
  assert.ok(!events.some((e) => e.value.includes("Should I delete")));
  assert.ok(!events.some((e) => e.value.includes("at Object.run")));
});

test("per-turn prose cap bounds the belief volume", () => {
  const text = Array.from({ length: 10 }, (_, i) => `Service ${i} is configured with mode ${i} for the run.`).join(" ");
  const { stats } = extract.extractBeliefs([turn(0, "assistant", text)]);
  assert.ok(stats.prose <= 4, `prose ${stats.prose}`);
});

test("topic keys group revisions of the same fact", () => {
  assert.equal(extract.topicKey("The API base is https://api.winkit.dev/v1."), extract.topicKey("The API base is now https://api.winkit.dev/v2."));
  assert.notEqual(extract.topicKey("The API base is v2."), extract.topicKey("The database engine is postgres."));
});

test("repeated identical sentences reinforce instead of duplicating state", () => {
  const turns = [turn(0, "assistant", "The API base is https://api.winkit.dev/v2."), turn(1, "assistant", "The API base is https://api.winkit.dev/v2.")];
  const { state } = extract.extractedState(turns);
  const belief = state.beliefs.get("note::api-base");
  assert.ok(belief, [...state.beliefs.keys()].join(","));
  assert.equal(belief.hits, 1);
});

test("extraction is deterministic", () => {
  const turns = [turn(0, "assistant", "The API base is v2 and the timeout is 60s."), turn(1, "tool", "Exit code 1\nboom")];
  assert.deepEqual(extract.extractBeliefs(turns).events, extract.extractBeliefs(turns).events);
});

test("extracted values are bounded", () => {
  const turns = [
    turn(0, "tool", "Exit code 1\n" + "E".repeat(1000), { toolName: "Bash" }),
    turn(1, "assistant", "A" + " long sentence is ".repeat(60) + "here."),
  ];
  for (const e of extract.extractBeliefs(turns).events) {
    if (e.type === "assert") assert.ok(e.value.length <= 240, `value ${e.value.length}`);
  }
});
