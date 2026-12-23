import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { tmp } from "./helpers.mjs";

const daemon = await import("../public/winkit.mjs");
const {
  normalizeScheduleInput,
  nextRunAt,
  normalizeSchedulerStore,
  enqueueScheduleRun,
  claimNextQueueItem,
  finishQueueItem,
  releaseQueueItem,
  pruneSchedulerQueue,
  createRunSchedule,
  updateRunSchedule,
  deleteRunSchedule,
  schedulerSnapshot,
  enqueueManualRun,
  runScheduleNow,
  SCHEDULER_FILE,
  SCHEDULER_VM_RETRY_MS,
} = daemon;

const readStore = () => normalizeSchedulerStore(JSON.parse(fs.readFileSync(SCHEDULER_FILE, "utf8")));

test("normalizeScheduleInput validates, trims and normalizes timing", () => {
  const every = normalizeScheduleInput({ prompt: "  summarize inbox ", everyMinutes: "15", profileId: "p-1", model: "m-1" });
  assert.equal(every.prompt, "summarize inbox");
  assert.equal(every.everyMinutes, 15);
  assert.equal(every.dailyAt, null);
  assert.equal(every.profileId, "p-1");
  assert.equal(every.enabled, true);

  const daily = normalizeScheduleInput({ prompt: "standup", dailyAt: "9:05", enabled: false });
  assert.equal(daily.dailyAt, "09:05");
  assert.equal(daily.everyMinutes, null);
  assert.equal(daily.enabled, false);

  assert.throws(() => normalizeScheduleInput({ prompt: "", everyMinutes: 5 }), /prompt is required/);
  assert.throws(() => normalizeScheduleInput({ prompt: "x" }), /everyMinutes, dailyAt, cron or runAt is required/);
  assert.throws(() => normalizeScheduleInput({ prompt: "x", everyMinutes: 5, dailyAt: "09:00" }), /exactly one of everyMinutes, dailyAt, cron, runAt/);
  assert.throws(() => normalizeScheduleInput({ prompt: "x", everyMinutes: 0 }), /everyMinutes must be/);
  assert.throws(() => normalizeScheduleInput({ prompt: "x", everyMinutes: 5, profileId: "../evil" }), /invalid profile id/);
  assert.throws(() => normalizeScheduleInput({ prompt: "x", dailyAt: "25:00" }), /HH:MM/);
  assert.throws(() => normalizeScheduleInput({ prompt: "x".repeat(20_001), everyMinutes: 1 }), /too long/);
});

test("nextRunAt computes interval and local daily due times", () => {
  const base = new Date(2026, 0, 15, 10, 30, 0, 0).getTime();
  assert.equal(nextRunAt({ everyMinutes: 15 }, base), base + 15 * 60_000);

  const sameDay = new Date(nextRunAt({ dailyAt: "12:00" }, base));
  assert.equal(sameDay.getDate(), 15);
  assert.equal(sameDay.getHours(), 12);

  const nextDay = new Date(nextRunAt({ dailyAt: "09:00" }, base));
  assert.equal(nextDay.getDate(), 16);
  assert.equal(nextDay.getHours(), 9);

  assert.equal(nextRunAt({}, base), null);
});

test("normalizeSchedulerStore drops corrupt entries and recovers orphaned runs", () => {
  const now = Date.now();
  const store = normalizeSchedulerStore(
    {
      schedules: [
        { id: "s-abcdef12", workspaceId: "default", prompt: "ok", everyMinutes: 10, enabled: true },
        { id: "bad", workspaceId: "default", prompt: "no id shape", everyMinutes: 10 },
        { id: "s-deadbeef", workspaceId: "../evil", prompt: "no workspace", everyMinutes: 10 },
        { id: "s-cafebabe", workspaceId: "default", prompt: "   ", everyMinutes: 10 },
      ],
      queue: [
        { id: "q-111111", workspaceId: "default", prompt: "hi", status: "running", pid: 999_999 },
        { id: "q-222222", workspaceId: "default", prompt: "hi", status: "running", pid: process.pid },
        { id: "q-333333", workspaceId: "default", prompt: "hi", status: "queued" },
        { id: "q-444444", workspaceId: "default", prompt: "hi", status: "weird" },
      ],
    },
    now,
    process.pid,
  );
  assert.equal(store.schedules.length, 1);
  assert.equal(store.queue.length, 4);
  const orphan = store.queue.find((q) => q.id === "q-111111");
  // Crash resume: interrupted jobs requeue instead of erroring (attempts < 3).
  assert.equal(orphan.status, "queued");
  assert.match(orphan.error, /resumed after daemon restart/);
  assert.equal(store.queue.find((q) => q.id === "q-222222").status, "running");
  assert.equal(store.queue.find((q) => q.id === "q-444444").status, "cancelled");
});

test("enqueueScheduleRun dedupes active items and claimNextQueueItem is FIFO", () => {
  const now = 1_000_000;
  const schedule = { id: "s-abcdef12", workspaceId: "default", prompt: "p", everyMinutes: 10, nextRunAt: now };
  const store = { schedules: [schedule], queue: [] };
  const first = enqueueScheduleRun(store, schedule, now);
  assert.ok(first);
  assert.equal(schedule.nextRunAt, now + 10 * 60_000);
  // A queued item for the same schedule blocks a duplicate, but the due time still advances.
  assert.equal(enqueueScheduleRun(store, schedule, now + 1), null);
  assert.equal(schedule.nextRunAt, now + 1 + 10 * 60_000);

  const claimed = claimNextQueueItem(store, "default", now + 2);
  assert.equal(claimed.id, first.id);
  assert.equal(claimed.status, "running");
  assert.equal(claimed.pid, process.pid);
  assert.equal(claimNextQueueItem(store, "default", now + 3), null);

  finishQueueItem(store, first.id, { status: "done", runId: "run-1" }, now + 4);
  assert.equal(store.queue[0].status, "done");
  assert.equal(schedule.lastRunId, "run-1");
  assert.equal(schedule.lastStatus, "done");
});

test("releaseQueueItem requeues with a retry gate", () => {
  const now = 5_000;
  const store = { schedules: [], queue: [{ id: "q-abcdef12", workspaceId: "default", status: "running", attempts: 1 }] };
  releaseQueueItem(store, "q-abcdef12", { error: "vm is not running" }, now);
  assert.equal(store.queue[0].status, "queued");
  assert.equal(store.queue[0].retryAt, now + SCHEDULER_VM_RETRY_MS);
  assert.equal(claimNextQueueItem(store, "default", now + 1), null);
  assert.ok(claimNextQueueItem(store, "default", now + SCHEDULER_VM_RETRY_MS + 1));
});

test("pruneSchedulerQueue keeps the retention window", () => {
  const now = 10_000_000;
  const store = {
    schedules: [],
    queue: [
      { id: "q-1", status: "done", finishedAt: now - 25 * 60 * 60 * 1000 },
      { id: "q-2", status: "done", finishedAt: now - 60_000 },
      { id: "q-3", status: "queued" },
    ],
  };
  assert.equal(pruneSchedulerQueue(store, now), true);
  assert.deepEqual(store.queue.map((q) => q.id), ["q-2", "q-3"]);
});

test("schedule CRUD persists to the scheduler store", () => {
  const created = createRunSchedule("default", { prompt: "nightly sweep", everyMinutes: 60 });
  assert.match(created.id, /^s-[a-z0-9]+$/);
  assert.ok(created.nextRunAt > Date.now());

  const persisted = schedulerSnapshot(readStore(), "default");
  assert.ok(persisted.schedules.some((s) => s.id === created.id));

  const updated = updateRunSchedule("default", created.id, { enabled: false });
  assert.equal(updated.enabled, false);
  assert.equal(updated.nextRunAt, null);
  assert.equal(schedulerSnapshot(readStore(), "default").schedules.find((s) => s.id === created.id).nextRunAt, null);

  const manual = enqueueManualRun("default", { prompt: "do it now", profileId: "p1" });
  assert.equal(manual.status, "queued");
  assert.equal(manual.profileId, "p1");

  // Run now works even for a disabled schedule and does not shift its due time.
  const before = updateRunSchedule("default", created.id, { enabled: true }).nextRunAt;
  const nowRun = runScheduleNow("default", created.id);
  assert.equal(nowRun.enqueued, true);
  assert.equal(readStore().schedules.find((s) => s.id === created.id).nextRunAt, before);

  const removed = deleteRunSchedule("default", created.id);
  assert.equal(removed.id, created.id);
  assert.equal(readStore().schedules.some((s) => s.id === created.id), false);
  assert.throws(() => deleteRunSchedule("default", created.id), /schedule not found/);
});

test("scheduler HTTP API: auth, CRUD and queue cancel", async (t) => {
  const home = tmp("winkit-scheduler-http-");
  const port = 18_400 + Math.floor(Math.random() * 500);
  const base = `http://127.0.0.1:${port}`;
  let code = "";
  const child = spawn(process.execPath, ["public/winkit.mjs", "http://localhost:3000", "--no-open"], {
    env: { ...process.env, WINKIT_HOME: home, WINKIT_PORT: String(port), WINKIT_NO_AUTO_DOCKER: "1", WINKIT_DISABLE_SCHEDULER: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => child.kill("SIGTERM"));
  child.stdout.on("data", (d) => {
    const m = String(d).match(/pair=([A-Za-z0-9_-]+)/g);
    if (m) code = m[m.length - 1].slice(5);
  });

  for (let i = 0; i < 100 && !code; i++) {
    try {
      const r = await fetch(base + "/ping");
      if (r.ok && code) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(code, "daemon did not print a pairing code");

  const unauth = await fetch(base + "/scheduler");
  assert.equal(unauth.status, 401);

  const pair = await fetch(base + "/auth/pair", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3000" },
    body: JSON.stringify({ code }),
  });
  assert.equal(pair.status, 200);
  const { token } = await pair.json();
  const h = { authorization: `Bearer ${token}`, "content-type": "application/json", "x-winkit-workspace": "default" };

  const empty = await (await fetch(base + "/workspaces/default/scheduler", { headers: h })).json();
  assert.deepEqual(empty.schedules, []);
  assert.deepEqual(empty.queue, []);

  const bad = await fetch(base + "/workspaces/default/schedules", { method: "POST", headers: h, body: JSON.stringify({ prompt: "" }) });
  assert.equal(bad.status, 400);

  const createdRes = await fetch(base + "/workspaces/default/schedules", { method: "POST", headers: h, body: JSON.stringify({ prompt: "summarize the inbox", everyMinutes: 5 }) });
  assert.equal(createdRes.status, 201);
  const created = await createdRes.json();
  assert.match(created.id, /^s-/);
  assert.equal(created.enabled, true);

  const patched = await (await fetch(base + `/workspaces/default/schedules/${created.id}`, { method: "PATCH", headers: h, body: JSON.stringify({ enabled: false }) })).json();
  assert.equal(patched.enabled, false);

  const queuedRes = await fetch(base + "/workspaces/default/queue", { method: "POST", headers: h, body: JSON.stringify({ prompt: "manual run", profileId: "p1" }) });
  assert.equal(queuedRes.status, 201);
  const queued = await queuedRes.json();
  assert.equal(queued.status, "queued");

  const snapshot = await (await fetch(base + "/workspaces/default/scheduler", { headers: h })).json();
  assert.ok(snapshot.queue.some((q) => q.id === queued.id));

  const cancelled = await (await fetch(base + `/workspaces/default/queue/${queued.id}`, { method: "DELETE", headers: h })).json();
  assert.equal(cancelled.status, "cancelled");

  const deleted = await fetch(base + `/workspaces/default/schedules/${created.id}`, { method: "DELETE", headers: h });
  assert.equal(deleted.status, 200);
  const after = await (await fetch(base + "/workspaces/default/scheduler", { headers: h })).json();
  assert.equal(after.schedules.length, 0);

  // Another workspace id is a separate scope; a bound session would also be namespace-checked.
  const other = await (await fetch(base + "/workspaces/other/scheduler", { headers: h })).json();
  assert.deepEqual(other.schedules, []);
});
