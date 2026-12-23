import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Salvage from duplicate lane/advance-due-mirror-1052 (#808) after #807
// shipped advanceDueSchedule + paused-duplicate parity first: two unique
// remainders. (1) apps createRunSchedule sets nextRunAt on a disabled
// schedule; server creates it null, so a disabled schedule in apps
// carries a due time it must never fire at (normalize on read nulls it,
// but the create response / in-memory store lie until then).
// (2) queue-full past one-off must not be consumed by
// advanceDueSchedule — it stays enabled+due and fires when room frees
// (server comment: "leaks nothing when the queue is full"); #807's
// suite does not cover the full-queue path.
process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-advance-due-home-"));
const daemon = await import("../../../apps/winkit/public/winkit.mjs");
const { advanceDueSchedule, createRunSchedule } = daemon;

const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);

test("apps createRunSchedule: disabled schedule is created with nextRunAt null", () => {
  const created = createRunSchedule("default", { prompt: "later", everyMinutes: 60, enabled: false }, NOW);
  assert.equal(created.enabled, false);
  assert.equal(created.nextRunAt, null, "disabled schedule carries no due time (server parity)");
  const enabled = createRunSchedule("default", { prompt: "soon", everyMinutes: 60 }, NOW);
  assert.equal(enabled.nextRunAt, NOW + 60 * 60_000, "enabled schedule still arms");
});

test("apps advanceDueSchedule: queue-full past one-off is not consumed, fires when room frees", () => {
  const store = { version: 1, schedules: [], queue: [], updatedAt: NOW };
  for (let i = 0; i < 50; i++) {
    store.queue.push({ id: "q-" + String(i).padStart(6, "0"), workspaceId: "default", scheduleId: null, status: "queued" });
  }
  const once = {
    id: "s-aaaaaa", workspaceId: "default", prompt: "one-off work",
    profileId: null, model: "", runtimePlan: null, priority: 0, deadlineAt: null,
    everyMinutes: null, dailyAt: null, cron: null, runAt: NOW - 60_000, timeZone: null,
    enabled: true, createdAt: NOW, updatedAt: NOW, nextRunAt: null,
    lastRunAt: null, lastRunId: null, lastStatus: null,
  };
  store.schedules.push(once);
  advanceDueSchedule(store, once, NOW);
  assert.equal(store.queue.length, 50, "full queue enqueues nothing");
  assert.equal(once.enabled, true, "full queue must not consume the one-off");
  assert.equal(once.nextRunAt, null, "still due for the next tick");
  store.queue.length = 0;
  assert.equal(advanceDueSchedule(store, once, NOW), true);
  assert.equal(store.queue.length, 1);
  assert.equal(once.enabled, false);
});
