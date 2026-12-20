import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { nextRun, validateSchedule, createRecurringTask, createStore, addTask } from "../daemon/runs/recurring.mjs";
import { isQuietHours, nextAllowedTime, buildNotificationEvent } from "../daemon/runs/notify.mjs";
import { createRecurringPump, loadRecurringStoreFile, saveRecurringStoreFile } from "../daemon/runs/recurring-pump.mjs";
import { sendNotification, notifySenderConfig, notifySenderEnabled, createDedupeStore } from "../daemon/runs/notify-sender.mjs";

/* ---- DST (IANA timeZone) ---- */

test("DST spring-forward: daily 09:00 America/Chicago shifts 15:00Z -> 14:00Z", () => {
  const s = { kind: "daily", time: "09:00", timeZone: "America/Chicago" };
  assert.equal(new Date(nextRun(s, Date.UTC(2026, 2, 7, 12))).toISOString(), "2026-03-07T15:00:00.000Z");
  assert.equal(new Date(nextRun(s, Date.UTC(2026, 2, 8, 12))).toISOString(), "2026-03-08T14:00:00.000Z");
});

test("DST gap: 02:30 on spring-forward day is skipped, never shifted", () => {
  const s = { kind: "daily", time: "02:30", timeZone: "America/Chicago" };
  assert.equal(new Date(nextRun(s, Date.UTC(2026, 2, 8, 0))).toISOString(), "2026-03-09T07:30:00.000Z");
});

test("DST fall-back: ambiguous 01:30 fires once at first occurrence", () => {
  const s = { kind: "daily", time: "01:30", timeZone: "America/Chicago" };
  assert.equal(new Date(nextRun(s, Date.UTC(2026, 10, 1, 0))).toISOString(), "2026-11-01T06:30:00.000Z");
  assert.equal(new Date(nextRun(s, Date.UTC(2026, 10, 1, 8))).toISOString(), "2026-11-02T07:30:00.000Z");
});

test("weekly with timeZone + invalid zone rejected", () => {
  const s = { kind: "weekly", time: "09:00", daysOfWeek: [1], timeZone: "Europe/Berlin" };
  const t = nextRun(s, Date.UTC(2026, 0, 5, 0)); // Monday
  assert.equal(new Date(t).toISOString(), "2026-01-05T08:00:00.000Z");
  assert.equal(validateSchedule({ kind: "daily", time: "09:00", timeZone: "Not/AZone" }).ok, false);
});

test("quiet hours follow DST via timeZone", () => {
  const q = { start: "22:00", end: "07:00", timeZone: "America/Chicago" };
  // 2026-03-08 12:00Z = 07:00 CDT: quiet just ended.
  assert.equal(isQuietHours(Date.UTC(2026, 2, 8, 11, 59), q), true);
  assert.equal(isQuietHours(Date.UTC(2026, 2, 8, 12, 0), q), false);
  assert.equal(new Date(nextAllowedTime(Date.UTC(2026, 2, 8, 6), q)).toISOString(), "2026-03-08T12:00:00.000Z");
});

/* ---- pump ---- */

function pumpFixture({ enqueueImpl, statuses }) {
  const store = createStore();
  addTask(store, createRecurringTask({
    id: "daily-brief", title: "Daily brief", prompt: "brief me",
    schedule: { kind: "daily", time: "09:00", timeZone: "America/Chicago" },
    createdAt: Date.UTC(2026, 0, 5, 0), workspaceId: "default",
  }));
  const saved = [];
  const notified = [];
  const pump = createRecurringPump({
    load: () => store,
    save: (s) => saved.push(JSON.parse(JSON.stringify(s))),
    enqueue: enqueueImpl,
    pollRun: async () => statuses.shift() ?? "running",
    notify: async (e) => { notified.push(e); },
  });
  return { store, pump, saved, notified };
}

test("pump: due task enqueues, records start, finishes + notifies", async () => {
  const due = Date.UTC(2026, 0, 5, 15, 1); // 09:01 CST
  const { store, pump, saved, notified } = pumpFixture({
    enqueueImpl: async () => "q-1", statuses: ["completed"],
  });
  const s1 = await pump.tick(due);
  assert.deepEqual(s1.started.map((x) => x.taskId), ["daily-brief"]);
  assert.equal(store.tasks[0].runningRunId, "q-1");
  assert.equal(store.tasks[0].runCount, 1);
  const s2 = await pump.tick(due + 60_000);
  assert.deepEqual(s2.finished, ["daily-brief"]);
  assert.equal(store.tasks[0].runningRunId, null);
  assert.equal(notified.length, 1);
  assert.equal(notified[0].type, "done");
  assert.ok(saved.length >= 2);
});

test("pump: enqueue refusal does not consume the occurrence", async () => {
  const due = Date.UTC(2026, 0, 5, 15, 1);
  let calls = 0;
  const { store, pump } = pumpFixture({
    enqueueImpl: async () => (++calls === 1 ? null : "q-2"), statuses: [],
  });
  const s1 = await pump.tick(due);
  assert.deepEqual(s1.refused, ["daily-brief"]);
  assert.equal(store.tasks[0].runCount, 0);
  const s2 = await pump.tick(due + 60_000);
  assert.equal(s2.started.length, 1);
});

test("pump: uncertain finish notifies as uncertain, never done", async () => {
  const due = Date.UTC(2026, 0, 5, 15, 1);
  const { pump, notified } = pumpFixture({ enqueueImpl: async () => "q-3", statuses: ["uncertain"] });
  await pump.tick(due);
  await pump.tick(due + 60_000);
  assert.equal(notified[0].type, "uncertain");
});

test("store file round-trip + corrupt fails closed", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-recurring-"));
  const file = path.join(dir, "recurring.json");
  const store = createStore();
  addTask(store, createRecurringTask({
    id: "t1", title: "T", prompt: "p",
    schedule: { kind: "interval", intervalMs: 3600_000 }, createdAt: 1000,
  }));
  saveRecurringStoreFile(file, store);
  assert.equal(loadRecurringStoreFile(file).tasks[0].id, "t1");
  fs.writeFileSync(file, "{nope");
  assert.throws(() => loadRecurringStoreFile(file));
  fs.rmSync(dir, { recursive: true, force: true });
});

/* ---- sender ---- */

const event = () => buildNotificationEvent({ runId: "r1", status: "completed", taskTitle: "Brief", endedAt: 1000 });

test("sender: unconfigured is a no-op, never sends", async () => {
  let called = 0;
  const out = await sendNotification(event(), {
    config: notifySenderConfig({}), fetchImpl: async () => { called++; return { status: 200 }; },
  });
  assert.equal(called, 0);
  assert.deepEqual(out.skipped, ["notify-not-configured"]);
  assert.equal(notifySenderEnabled(notifySenderConfig({})), false);
});

test("sender: webhook signed, retries 5xx, stops on 4xx", async () => {
  const config = notifySenderConfig({
    WINKIT_NOTIFY_WEBHOOK_URL: "https://example.com/hook",
    WINKIT_NOTIFY_WEBHOOK_SECRET: "test-secret",
  });
  const seen = [];
  let n = 0;
  const out = await sendNotification(event(), {
    config, nowMs: 1_700_000_000_000, sleep: async () => {},
    fetchImpl: async (url, opts) => { seen.push(opts); return { status: ++n === 1 ? 503 : 200 }; },
  });
  assert.equal(out.delivered.webhook.ok, true);
  assert.equal(out.delivered.webhook.attempts, 2);
  assert.match(seen[0].headers["x-winkit-signature"], /^sha256=[0-9a-f]{64}$/);

  const out2 = await sendNotification(event(), {
    config, sleep: async () => {}, fetchImpl: async () => ({ status: 400 }),
  });
  assert.equal(out2.delivered.webhook.ok, false);
  assert.equal(out2.delivered.webhook.attempts, 1);
});

test("sender: email via provider endpoint with bearer token", async () => {
  const config = notifySenderConfig({
    WINKIT_NOTIFY_EMAIL_TO: "james@example.com",
    WINKIT_NOTIFY_EMAIL_ENDPOINT: "https://mail.example.com/send",
    WINKIT_NOTIFY_EMAIL_TOKEN: "tok",
  });
  let body = null; let auth = null;
  const out = await sendNotification(event(), {
    config, sleep: async () => {},
    fetchImpl: async (url, opts) => { body = JSON.parse(opts.body); auth = opts.headers.authorization; return { status: 202 }; },
  });
  assert.equal(out.delivered.email.ok, true);
  assert.equal(body.to, "james@example.com");
  assert.equal(auth, "Bearer tok");
});

test("sender: quiet hours defer, dedupe blocks repeats", async () => {
  const config = notifySenderConfig({ WINKIT_NOTIFY_WEBHOOK_URL: "https://example.com/hook" });
  const quiet = { start: "22:00", end: "07:00", timeZone: "America/Chicago" };
  const out = await sendNotification(event(), {
    config, quietHours: quiet, nowMs: Date.UTC(2026, 0, 5, 6), // 00:00 CST
    fetchImpl: async () => ({ status: 200 }),
  });
  assert.deepEqual(out.skipped, ["quiet-hours"]);
  assert.equal(new Date(out.deferredUntil).toISOString(), "2026-01-05T13:00:00.000Z");
});

test("sender: quiet-hours deferral does not consume dedupe — retry at deferredUntil delivers", async () => {
  const config = notifySenderConfig({ WINKIT_NOTIFY_WEBHOOK_URL: "https://example.com/hook" });
  const quiet = { start: "22:00", end: "07:00", timeZone: "America/Chicago" };
  const dedupe = createDedupeStore();
  let fetches = 0;
  const fetchImpl = async () => { fetches++; return { status: 200 }; };
  const deferred = await sendNotification(event(), {
    config, quietHours: quiet, dedupe, nowMs: Date.UTC(2026, 0, 5, 6), fetchImpl,
  });
  assert.deepEqual(deferred.skipped, ["quiet-hours"]);
  assert.equal(fetches, 0);
  const retry = await sendNotification(event(), {
    config, quietHours: quiet, dedupe, nowMs: deferred.deferredUntil, fetchImpl,
  });
  assert.equal(retry.delivered.webhook.ok, true);
  assert.equal(fetches, 1);
  const again = await sendNotification(event(), {
    config, quietHours: quiet, dedupe, nowMs: deferred.deferredUntil + 60_000, fetchImpl,
  });
  assert.deepEqual(again.skipped, ["duplicate"]);
  assert.equal(fetches, 1);
});

test("sender: all-retries-failed does not consume dedupe — later healthy retry delivers", async () => {
  const config = notifySenderConfig({ WINKIT_NOTIFY_WEBHOOK_URL: "https://example.com/hook" });
  const dedupe = createDedupeStore();
  const nowMs = 1_700_000_000_000;
  const failed = await sendNotification(event(), {
    config, dedupe, nowMs, sleep: async () => {}, fetchImpl: async () => ({ status: 503 }),
  });
  assert.equal(failed.delivered.webhook.ok, false);
  let fetches = 0;
  const retry = await sendNotification(event(), {
    config, dedupe, nowMs: nowMs + 600_000, sleep: async () => {},
    fetchImpl: async () => { fetches++; return { status: 200 }; },
  });
  assert.equal(retry.delivered.webhook.ok, true);
  assert.equal(fetches, 1);
});

test("sender: partial delivery retries only the failed channel", async () => {
  const config = notifySenderConfig({
    WINKIT_NOTIFY_WEBHOOK_URL: "https://example.com/hook",
    WINKIT_NOTIFY_EMAIL_TO: "james@example.com",
    WINKIT_NOTIFY_EMAIL_ENDPOINT: "https://mail.example.com/send",
  });
  const dedupe = createDedupeStore();
  const nowMs = 1_700_000_000_000;
  const counts = { hook: 0, mail: 0 };
  let mailStatus = 503;
  const fetchImpl = async (url) => {
    if (url.includes("mail.")) { counts.mail++; return { status: mailStatus }; }
    counts.hook++; return { status: 200 };
  };
  const first = await sendNotification(event(), { config, dedupe, nowMs, sleep: async () => {}, fetchImpl });
  assert.equal(first.delivered.webhook.ok, true);
  assert.equal(first.delivered.email.ok, false);
  mailStatus = 202;
  const retry = await sendNotification(event(), { config, dedupe, nowMs: nowMs + 600_000, sleep: async () => {}, fetchImpl });
  assert.equal(retry.delivered.email.ok, true);
  assert.equal(counts.hook, 1); // webhook not re-sent
});
