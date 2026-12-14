import test from "node:test";
import assert from "node:assert/strict";

const summary = await import("../src/lib/checkpointSummary.ts");
const server = await import("../src/lib/server/checkpoints.ts");

const PRE = "a".repeat(40);
const POST = "b".repeat(40);
const POST2 = "c".repeat(40);

const cpEvent = (over = {}) => ({
  type: "winkit",
  event: "checkpoint",
  turnId: "turn-1",
  preSha: PRE,
  postSha: POST,
  filesChanged: 3,
  insertions: 42,
  deletions: 11,
  ...over,
});

/** Fake QueryFn over in-memory sessions/events/checkpoint rows. */
function fakeQuery({ sessions = { "sess-1": "owner-1" }, events = [], rows = [] } = {}) {
  return async (sql, params = []) => {
    const s = String(sql).toLowerCase();
    if (s.includes("from sessions")) {
      return { rows: sessions[params[0]] === params[1] ? [{ id: params[0] }] : [] };
    }
    if (s.includes("from run_events")) return { rows: events };
    if (s.includes("from checkpoints")) return { rows };
    throw new Error("unexpected query: " + sql);
  };
}

const eventRow = (payload, over = {}) => ({
  run_id: "run-1",
  seq: 7,
  raw_payload: payload,
  created_at: "2026-12-12T00:00:00.000Z",
  ...over,
});

test("summarizeDiff counts added/modified/deleted and line totals", () => {
  const s = summary.summarizeDiff([
    { path: "a.ts", status: "A", insertions: 10, deletions: 0 },
    { path: "b.ts", status: "M", insertions: 3, deletions: 2 },
    { path: "c.ts", status: "M", insertions: 1, deletions: 5 },
    { path: "d.ts", status: "D", insertions: 0, deletions: 8 },
  ]);
  assert.deepEqual(s, { filesChanged: 4, added: 1, modified: 2, deleted: 1, insertions: 14, deletions: 15 });
  assert.deepEqual(summary.summarizeDiff([]), { filesChanged: 0, added: 0, modified: 0, deleted: 0, insertions: 0, deletions: 0 });
});

test("parseCheckpointEvent accepts daemon events and rejects everything else", () => {
  const cp = summary.parseCheckpointEvent(cpEvent(), { sessionId: "sess-1", runId: "run-1", seq: 7 });
  assert.equal(cp.id, POST);
  assert.equal(cp.preSha, PRE);
  assert.equal(cp.filesChanged, 3);
  assert.equal(summary.parseCheckpointEvent({ type: "winkit", event: "rollback" }, { sessionId: "s" }), null);
  assert.equal(summary.parseCheckpointEvent(cpEvent({ preSha: "not-a-sha", postSha: null }), { sessionId: "s" }), null);
  assert.equal(summary.parseCheckpointEvent(null, { sessionId: "s" }), null);
  // Negative/garbage stats clamp to zero instead of poisoning the UI.
  const clamped = summary.parseCheckpointEvent(cpEvent({ insertions: -5, deletions: "x" }), { sessionId: "s" });
  assert.equal(clamped.insertions, 0);
  assert.equal(clamped.deletions, 0);
});

test("mergeCheckpoints dedupes by postSha, event records win, oldest first", () => {
  const fromEvent = summary.parseCheckpointEvent(cpEvent(), { sessionId: "sess-1", createdAt: "2026-12-12T00:01:00.000Z" });
  const fromTable = summary.checkpointFromRow(
    { id: "cp_1", git_ref: POST, label: "turn 1", created_at: "2026-12-12T00:01:00.000Z" },
    "sess-1",
  );
  const later = summary.parseCheckpointEvent(cpEvent({ preSha: POST, postSha: POST2 }), {
    sessionId: "sess-1",
    createdAt: "2026-12-12T00:02:00.000Z",
  });
  const merged = summary.mergeCheckpoints([later, fromTable, fromEvent]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].source, "event");
  assert.equal(merged[0].preSha, PRE);
  assert.equal(merged[0].label, "turn 1");
  assert.equal(merged[1].postSha, POST2);
});

test("listCheckpoints merges persisted events and table rows for the owner", async () => {
  const q = fakeQuery({
    events: [eventRow(cpEvent()), eventRow({ type: "assistant" }, { seq: 8 })],
    rows: [{ id: "cp_9", run_id: "run-1", git_ref: POST2, label: "", created_at: "2026-12-12T00:03:00.000Z" }],
  });
  const list = await server.listCheckpoints(q, "owner-1", "sess-1");
  assert.equal(list.length, 2);
  assert.equal(list[0].postSha, POST);
  assert.equal(list[0].insertions, 42);
  assert.equal(list[1].postSha, POST2);
  const filtered = await server.listCheckpoints(q, "owner-1", "sess-1", "run-other");
  assert.deepEqual(filtered, []);
});

test("listCheckpoints refuses a session owned by someone else", async () => {
  const q = fakeQuery({ events: [eventRow(cpEvent())] });
  assert.equal(await server.listCheckpoints(q, "owner-2", "sess-1"), null);
  assert.equal(await server.listCheckpoints(q, "owner-1", "sess-missing"), null);
});

test("authorizeRollback requires ownership, existence, and explicit confirmation", async () => {
  const q = fakeQuery({ events: [eventRow(cpEvent())] });

  const foreign = await server.authorizeRollback(q, "owner-2", "sess-1", POST, { confirm: true });
  assert.equal(foreign.ok, false);
  assert.equal(foreign.status, 404);

  const unknown = await server.authorizeRollback(q, "owner-1", "sess-1", POST2, { confirm: true });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.status, 404);

  const unconfirmed = await server.authorizeRollback(q, "owner-1", "sess-1", POST, {});
  assert.equal(unconfirmed.ok, false);
  assert.equal(unconfirmed.status, 400);

  const truthyString = await server.authorizeRollback(q, "owner-1", "sess-1", POST, { confirm: "yes" });
  assert.equal(truthyString.ok, false, "confirmation must be literally true");
});

test("authorizeRollback returns the target sha from the checkpoint record", async () => {
  const q = fakeQuery({ events: [eventRow(cpEvent())] });
  const pre = await server.authorizeRollback(q, "owner-1", "sess-1", POST, { confirm: true });
  assert.equal(pre.ok, true);
  assert.equal(pre.target, "pre");
  assert.equal(pre.targetSha, PRE, "default rollback undoes the turn");

  const post = await server.authorizeRollback(q, "owner-1", "sess-1", POST, { confirm: true, target: "post" });
  assert.equal(post.targetSha, POST);

  // A caller-supplied sha is never honored: only pre/post selection exists.
  const injected = await server.authorizeRollback(q, "owner-1", "sess-1", POST, {
    confirm: true,
    target: "pre",
    targetSha: "d".repeat(40),
  });
  assert.equal(injected.targetSha, PRE);
});

test("authorizeRollback 409s when the checkpoint lacks the requested snapshot", async () => {
  // Table-only checkpoint: postSha known, preSha unknown.
  const q = fakeQuery({ rows: [{ id: "cp_9", git_ref: POST2, label: "", created_at: "2026-12-12T00:03:00.000Z" }] });
  const pre = await server.authorizeRollback(q, "owner-1", "sess-1", POST2, { confirm: true });
  assert.equal(pre.ok, false);
  assert.equal(pre.status, 409);
  const post = await server.authorizeRollback(q, "owner-1", "sess-1", POST2, { confirm: true, target: "post" });
  assert.equal(post.ok, true);
  assert.equal(post.targetSha, POST2);
});
