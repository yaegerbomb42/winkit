import test from "node:test";
import assert from "node:assert/strict";

// Queued follow-ups: while a run is live the composer used to dead-end
// (submit returned, only Stop showed). Competitor parity (Claude Code /
// Devin / Cursor queue-while-running, clean-room): type the next prompt,
// queue it visibly, it auto-sends when the run finishes. Text persists
// per workspace; attachments are File objects and stay in-memory only,
// labelled honestly — a restored queue never claims attachments survived.
const q = await import("../src/lib/composerQueue.ts");

const item = (id, text, extra = {}) => ({ id, text, queuedAt: 1000, attachmentNames: [], ...extra });

test("enqueue: appends in order, trims, rejects empty and duplicates of the tail", () => {
  let r = q.enqueuePrompt([], item("a", "  fix the tests  "));
  assert.equal(r.accepted, true);
  assert.equal(r.queue[0].text, "fix the tests");
  r = q.enqueuePrompt(r.queue, item("b", "   "));
  assert.equal(r.accepted, false);
  assert.equal(r.queue.length, 1);
  r = q.enqueuePrompt(r.queue, item("c", "fix the tests"));
  assert.equal(r.accepted, false, "same prompt twice in a row is a double-tap, not intent");
  assert.match(r.reason, /already queued/i);
  r = q.enqueuePrompt(r.queue, item("d", "then ship it"));
  assert.deepEqual(r.queue.map((x) => x.id), ["a", "d"]);
});

test("enqueue: cap is honest — full queue refuses with a reason, never drops silently", () => {
  let queue = [];
  for (let i = 0; i < q.QUEUE_MAX; i++) queue = q.enqueuePrompt(queue, item(`i${i}`, `prompt ${i}`)).queue;
  const r = q.enqueuePrompt(queue, item("over", "one too many"));
  assert.equal(r.accepted, false);
  assert.equal(r.queue.length, q.QUEUE_MAX);
  assert.match(r.reason, /full/i);
});

test("dequeue/remove/edit: FIFO head, removal by id, unknown id is a no-op", () => {
  const queue = [item("a", "one"), item("b", "two"), item("c", "three")];
  const { next, rest } = q.dequeuePrompt(queue);
  assert.equal(next.id, "a");
  assert.deepEqual(rest.map((x) => x.id), ["b", "c"]);
  assert.deepEqual(q.dequeuePrompt([]), { next: null, rest: [] });
  assert.deepEqual(q.removeQueued(queue, "b").map((x) => x.id), ["a", "c"]);
  assert.deepEqual(q.removeQueued(queue, "nope").map((x) => x.id), ["a", "b", "c"]);
});

test("auto-send only on the running -> idle edge with something queued", () => {
  const queue = [item("a", "one")];
  assert.equal(q.shouldAutoSend(true, false, queue), true);
  assert.equal(q.shouldAutoSend(false, false, queue), false, "already idle: restored queue waits for the user");
  assert.equal(q.shouldAutoSend(true, true, queue), false);
  assert.equal(q.shouldAutoSend(false, true, queue), false);
  assert.equal(q.shouldAutoSend(true, false, []), false);
});

test("persistence: text + attachment names round-trip per workspace; corrupt restores empty", () => {
  const store = new Map();
  const storage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
    removeItem: (k) => store.delete(k),
  };
  const queue = [item("a", "one", { attachmentNames: ["spec.md"] }), item("b", "two")];
  q.saveQueue(storage, "ws1", queue);
  assert.deepEqual(q.loadQueue(storage, "ws1"), queue);
  assert.deepEqual(q.loadQueue(storage, "other"), []);
  q.saveQueue(storage, "ws1", []);
  assert.deepEqual(q.loadQueue(storage, "ws1"), [], "empty queue clears storage");
  store.set(q.queueKey("ws1"), "{not json");
  assert.deepEqual(q.loadQueue(storage, "ws1"), []);
  store.set(q.queueKey("ws1"), JSON.stringify([{ id: 7, text: "" }, { text: "no id" }, item("ok", "kept")]));
  assert.deepEqual(q.loadQueue(storage, "ws1").map((x) => x.id), ["ok"]);
});

test("labels: position + honest attachment note, never claims files persisted", () => {
  const queue = [item("a", "one", { attachmentNames: ["spec.md", "shot.png"] }), item("b", "two")];
  assert.match(q.queueChipLabel(queue[0], 0, 2), /next/i);
  assert.match(q.queueChipLabel(queue[1], 1, 2), /2/);
  assert.match(q.queueSummary(queue, true), /2 queued/);
  assert.match(q.queueSummary(queue, true), /sends when this run finishes/i);
  assert.match(q.queueSummary(queue, false), /send/i);
  assert.equal(q.queueSummary([], true), "");
});
