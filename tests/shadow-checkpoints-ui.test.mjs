import test from "node:test";
import assert from "node:assert/strict";

const model = await import("../src/lib/checkpointTimeline.ts");

const PRE = "a".repeat(40);
const POST = "b".repeat(40);
const cp = (over = {}) => ({
  id: POST,
  sessionId: "sess-1",
  runId: null,
  seq: 1,
  turnId: null,
  preSha: PRE,
  postSha: POST,
  filesChanged: 3,
  insertions: 42,
  deletions: 11,
  label: "",
  createdAt: null,
  source: "event",
  ...over,
});

test("restoreActions offers roll-back (pre) and restore-this-point (post)", () => {
  const actions = model.restoreActions(cp(), { index: 0, isLatest: false, running: false });
  assert.deepEqual(actions.map((a) => a.target), ["pre", "post"]);
  assert.equal(actions[0].sha, PRE);
  assert.equal(actions[1].sha, POST);
  assert.equal(actions[0].confirmLabel, "Confirm rollback to before turn 1");
  assert.equal(actions[1].confirmLabel, "Confirm restore to after turn 1");
  assert.equal(actions[0].disabledReason, null);
  assert.equal(actions[1].disabledReason, null);
});

test("restoreActions is honest about unavailable restores", () => {
  // Latest checkpoint: restoring to its post state is a no-op, say so.
  const latest = model.restoreActions(cp(), { index: 2, isLatest: true, running: false });
  assert.match(latest.find((a) => a.target === "post").disabledReason, /latest/);
  // While the agent runs, every restore is disabled with the reason named.
  const running = model.restoreActions(cp(), { index: 0, isLatest: false, running: true });
  assert.ok(running.every((a) => /running/.test(a.disabledReason)));
  // No file changes: nothing to roll back, but the point itself is restorable.
  const clean = model.restoreActions(cp({ filesChanged: 0 }), { index: 0, isLatest: false, running: false });
  assert.deepEqual(clean.map((a) => a.target), ["post"]);
  // Table rows carry only a post snapshot: no invented pre target.
  const table = model.restoreActions(cp({ preSha: null, source: "table" }), { index: 0, isLatest: false, running: false });
  assert.deepEqual(table.map((a) => a.target), ["post"]);
  // No snapshots at all: no actions, never a fake restore.
  assert.deepEqual(model.restoreActions(cp({ preSha: null, postSha: null }), { index: 0, isLatest: false, running: false }), []);
});

test("checkpointTotals sums real turns and names the latest", () => {
  const turns = [cp(), cp({ id: "c".repeat(40), postSha: "c".repeat(40), filesChanged: 0, insertions: 0, deletions: 0 })];
  assert.deepEqual(model.checkpointTotals(turns), {
    turns: 2,
    changedTurns: 1,
    filesChanged: 3,
    insertions: 42,
    deletions: 11,
    latestId: "c".repeat(40),
  });
  assert.deepEqual(model.checkpointTotals([]), {
    turns: 0,
    changedTurns: 0,
    filesChanged: 0,
    insertions: 0,
    deletions: 0,
    latestId: null,
  });
});

test("headline prefers the recorded label, age is relative or null", () => {
  assert.equal(model.checkpointHeadline(cp({ label: "before refactor" }), 4), "before refactor");
  assert.equal(model.checkpointHeadline(cp(), 4), "turn 5");
  const now = Date.parse("2026-12-23T23:40:00.000Z");
  assert.equal(model.checkpointAge(null, now), null);
  assert.equal(model.checkpointAge("not-a-date", now), null);
  assert.equal(model.checkpointAge("2026-12-23T23:39:30.000Z", now), "just now");
  assert.equal(model.checkpointAge("2026-12-23T23:35:00.000Z", now), "5m ago");
  assert.equal(model.checkpointAge("2026-12-23T21:40:00.000Z", now), "2h ago");
  assert.equal(model.checkpointAge("2026-12-20T23:40:00.000Z", now), "3d ago");
});

test("empty state explains shadow snapshots without faking any", () => {
  assert.match(model.CHECKPOINT_EMPTY_NOTE, /No checkpoints yet/);
  assert.match(model.CHECKPOINT_EMPTY_NOTE, /snapshot/);
});
