import test from "node:test";
import assert from "node:assert/strict";
import { roleForStep, summarizeRoleLanes, ROLE_LANES } from "../daemon/runs/role-events.mjs";
import { buildReplaySteps } from "../daemon/runs/library.mjs";

test("role lanes: derived from real journal steps, not prompt text", () => {
  const frames = [
    { seq: 1, t: 1000, type: "system", subtype: "init", model: "m", tools: ["Bash"] },
    { seq: 2, t: 2000, type: "assistant", message: { content: [{ type: "tool_use", name: "WebSearch", input: { query: "x" } }] } },
    { seq: 3, t: 3000, type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: "a.js" } }] } },
    { seq: 4, t: 4000, type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "npm test" } }] } },
    { seq: 5, t: 5000, type: "winkit", event: "approval:pending", tool: "browser.act" },
    { seq: 6, t: 6000, type: "assistant", message: { content: [{ type: "text", text: "done summary" }] } },
    { seq: 7, t: 7000, type: "result", result: "ok", duration_ms: 6000 },
  ];
  const steps = buildReplaySteps(frames);
  assert.deepEqual(steps.map((s) => s.role), [
    "architect", "researchers", "engineers", "validators", "security", "synthesizers", "validators",
  ]);
  for (const s of steps) {
    assert.equal(s.laneId, s.role);
    assert.ok(ROLE_LANES.includes(s.role));
    assert.ok(typeof s.phase === "string" && s.phase.length > 0);
  }
  const lanes = summarizeRoleLanes(steps);
  const byRole = Object.fromEntries(lanes.map((l) => [l.role, l]));
  assert.equal(byRole.validators.steps, 2);
  assert.equal(byRole.engineers.firstSeq, 3);
  assert.equal(byRole.researchers.lastSeq, 2);
});

test("roleForStep: tool-name mapping + explicit frame role wins", () => {
  assert.equal(roleForStep({ kind: "tool", title: "mcp__winkit-browser__navigate" }).role, "engineers");
  assert.equal(roleForStep({ kind: "tool", title: "Grep" }).role, "researchers");
  assert.equal(roleForStep({ kind: "tool", title: "Write" }).role, "engineers");
  assert.equal(roleForStep({ kind: "event", title: "checkpoint:created" }).role, "critics");
  assert.equal(roleForStep({ kind: "assistant", title: "Assistant", role: "economists" }).role, "economists");
  assert.equal(roleForStep({ kind: "assistant", title: "Assistant", role: "bogus-role" }).role, "synthesizers");
});
