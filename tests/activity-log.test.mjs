import test from "node:test";
import assert from "node:assert/strict";

const agent = await import("../src/lib/agent.ts");
const context = await import("../src/lib/contextEngine.ts");

/* ───────── assistant replies vs extended thinking ───────── */

test("assistant text maps to a reply entry, never a thought badge", () => {
  const reply = agent.assistantBlockEntry({ type: "text", text: "  Fixed the **login** bug in `auth.ts`.  " });
  assert.equal(reply.kind, "assistant");
  assert.notEqual(reply.tag, "thought");
  assert.equal(reply.text, "Fixed the **login** bug in `auth.ts`.");
  assert.equal(agent.assistantBlockEntry({ type: "text", text: "   " }), null);
});

test("extended thinking stays a separate thinking entry", () => {
  const think = agent.assistantBlockEntry({ type: "thinking", thinking: "weighing options" });
  assert.equal(think.kind, "thinking");
  assert.equal(think.tag, "thinking");
  assert.equal(agent.assistantBlockEntry({ type: "tool_use" }), null);
});

test("assistant replies keep their assistant role in compiled context", () => {
  const turns = context.turnsFromEntries([
    { id: 1, kind: "user", text: "do the thing" },
    { id: 2, kind: "assistant", tag: "assistant", text: "done" },
  ]);
  assert.deepEqual(turns.map((t) => t.role), ["user", "assistant"]);
});

/* ───────── zero-value system noise ───────── */

test("clean exits are silent; failures stay visible errors", () => {
  assert.equal(agent.lifecycleEntry({ type: "winkit", event: "exit", code: 0 }), null);
  const failed = agent.lifecycleEntry({ type: "winkit", event: "exit", code: 137 });
  assert.equal(failed.kind, "error");
  assert.match(failed.text, /137/);
  assert.equal(agent.lifecycleEntry({ type: "winkit", event: "exit", code: null }).kind, "error");
});

test("zero-file checkpoints are suppressed; real checkpoints keep diff/rollback metadata", () => {
  assert.equal(agent.checkpointEntry({ turnId: "t1", filesChanged: 0, insertions: 0, deletions: 0, preSha: "a", postSha: "b" }), null);
  const real = agent.checkpointEntry({ turnId: "t2", filesChanged: 2, insertions: 10, deletions: 3, preSha: "aaaa", postSha: "bbbb" });
  assert.equal(real.kind, "checkpoint");
  assert.equal(real.checkpoint.filesChanged, 2);
  assert.equal(real.checkpoint.preSha, "aaaa");
  assert.equal(real.checkpoint.postSha, "bbbb");
});

test("main stream hides zero-value rows but keeps errors and real checkpoints", () => {
  assert.equal(agent.isSilentEntry({ kind: "status", tag: "exit", text: "agent exited (code 0)" }), true);
  assert.equal(agent.isSilentEntry({ kind: "checkpoint", tag: "checkpoint", text: "No file changes", checkpoint: { filesChanged: 0 } }), true);
  assert.equal(agent.isSilentEntry({ kind: "checkpoint", tag: "checkpoint", text: "Turn checkpoint" }), true, "missing metadata is not a real checkpoint");
  assert.equal(agent.isSilentEntry({ kind: "error", tag: "exit", text: "agent exited with code 1" }), false);
  assert.equal(agent.isSilentEntry({ kind: "checkpoint", tag: "checkpoint", text: "Turn checkpoint", checkpoint: { filesChanged: 1 } }), false);
  assert.equal(agent.isSilentEntry({ kind: "assistant", tag: "assistant", text: "reply" }), false);
});
