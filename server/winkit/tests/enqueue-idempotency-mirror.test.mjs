import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Mirror audit 2026-12-23 (runtime/proof lane, differing-function triage at
// c2763cac: 529 common monolith functions, 104 differ): server
// enqueueManualRun wraps delivery in queue-store deliver() (Idempotency-Key
// receipts: same key+request returns the original queue row, same key with a
// different request is a 409, invalid key is a 400) and dedupes active
// dedupeKey items (queued/running/paused). The apps daemon ignored both:
// normalizeRunRequest dropped dedupeKey, enqueueManualRun never called
// deliver(), the POST /queue route never forwarded the idempotency-key
// header, and normalizeSchedulerStore dropped receipts/dedupeKey/keyed on
// every read — so a retried submit (double-click, client retry, channel
// redelivery) enqueued duplicate paid work, and any receipts written by the
// server daemon into the shared scheduler.json were erased on apps rewrite.
process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-enqueue-idem-home-"));
const daemon = await import("../../../apps/winkit/public/winkit.mjs");
const { enqueueManualRun, normalizeSchedulerStore, SCHEDULER_FILE } = daemon;

function reset(queue = []) {
  fs.mkdirSync(path.dirname(SCHEDULER_FILE), { recursive: true });
  fs.writeFileSync(SCHEDULER_FILE, JSON.stringify({
    version: 1, schedules: [], queue, updatedAt: 1000,
  }));
}
const persisted = () => JSON.parse(fs.readFileSync(SCHEDULER_FILE, "utf8"));

test("apps enqueueManualRun: active dedupeKey returns the existing item, no duplicate row", () => {
  reset();
  const first = enqueueManualRun("default", { prompt: "dedupe me", dedupeKey: "dk-1" }, 1000);
  const again = enqueueManualRun("default", { prompt: "dedupe me", dedupeKey: "dk-1" }, 2000);
  assert.equal(again.id, first.id, "duplicate dedupeKey must not enqueue twice");
  assert.equal(persisted().queue.length, 1);
  assert.equal(persisted().queue[0].dedupeKey, "dk-1", "dedupeKey survives normalize/reload");
});

test("apps enqueueManualRun: paused dedupeKey item also blocks a duplicate", () => {
  reset([{
    id: "q-paused1", workspaceId: "default", scheduleId: null, trigger: "manual",
    prompt: "paused work", profileId: null, model: "", priority: 0,
    dedupeKey: "dk-paused", status: "paused", runId: "run-paused", pid: null,
    attempts: 1, retryAt: null, error: null,
    enqueuedAt: 1000, startedAt: 1500, finishedAt: null,
  }]);
  const again = enqueueManualRun("default", { prompt: "paused work", dedupeKey: "dk-paused" }, 3000);
  assert.equal(again.id, "q-paused1");
  assert.equal(persisted().queue.length, 1);
});

test("apps enqueueManualRun: idempotency key returns original row; receipts survive reload", () => {
  reset();
  const first = enqueueManualRun("default", { prompt: "keyed work", idempotencyKey: "key-1" }, 1000);
  const retry = enqueueManualRun("default", { prompt: "keyed work", idempotencyKey: "key-1" }, 2000);
  assert.equal(retry.id, first.id, "retried submit with same key+request is not new work");
  const raw = persisted();
  assert.equal(raw.queue.length, 1);
  assert.equal(Object.keys(raw.receipts || {}).length, 1, "delivery receipt persisted with the row");
  const normalized = normalizeSchedulerStore(raw, 3000);
  assert.equal(Object.keys(normalized.receipts || {}).length, 1, "normalize must not erase receipts");
  assert.equal(normalized.queue[0].keyed, true, "keyed flag survives normalize/reload");
});

test("apps enqueueManualRun: same idempotency key with a different request is a 409", () => {
  reset();
  enqueueManualRun("default", { prompt: "original", idempotencyKey: "key-2" }, 1000);
  assert.throws(
    () => enqueueManualRun("default", { prompt: "different", idempotencyKey: "key-2" }, 2000),
    (e) => e && e.status === 409,
  );
  assert.equal(persisted().queue.length, 1, "conflicting retry enqueues nothing");
});

test("apps enqueueManualRun: invalid idempotency key is a 400, nothing enqueued", () => {
  reset();
  assert.throws(
    () => enqueueManualRun("default", { prompt: "bad key", idempotencyKey: "   " }, 1000),
    (e) => e && e.status === 400,
  );
  assert.equal(persisted().queue.length, 0);
});
