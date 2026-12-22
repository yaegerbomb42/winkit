import test from "node:test";
import assert from "node:assert/strict";

import {
  TEMPLATES, TEMPLATE_CATEGORIES, extractVariables, validateTemplate,
  validateCatalog, getTemplate, searchTemplates, filterTemplates,
  renderTemplate, MissingVariablesError,
} from "../daemon/runs/templates.mjs";
import {
  validateSchedule, normalizeSchedule, nextRun, occurrencesBetween,
  createRecurringTask, evaluateTask, applyDecision, recordRunStart,
  recordRunFinish, pauseTask, resumeTask, dueTasks, createStore, addTask,
  upsertTask, removeTask, getTask, listTasks, serializeStore,
  deserializeStore, createScheduler,
} from "../daemon/runs/recurring.mjs";
import {
  notifyTypeForStatus, buildNotificationEvent, browserNotificationPayload,
  webhookPayload, signWebhookPayload, verifyWebhookSignature, emailDraft,
  createDedupeStore, isQuietHours, nextAllowedTime, retrySchedule,
  nextRetryDelay, planDelivery, fnv1aHex,
} from "../daemon/runs/notify.mjs";

/* ---------------- templates ---------------- */

test("catalog: the eight sprint templates, all valid, unique ids", () => {
  assert.equal(TEMPLATES.length, 8);
  assert.deepEqual(TEMPLATES.map((t) => t.id), [
    "research-report", "monitoring-watch", "overnight-coding", "content-pipeline",
    "daily-brief", "competitor-watch", "inbox-calendar-digest", "data-cleanup",
  ]);
  const check = validateCatalog();
  assert.deepEqual(check, { ok: true, errors: [] });
  for (const t of TEMPLATES) {
    assert.ok(TEMPLATE_CATEGORIES.includes(t.category), t.id);
    assert.ok(t.defaultBudgetMs > 0, t.id);
    assert.ok(t.providerHints.preferred.length > 0, t.id);
    assert.ok(t.expectedOutput.length > 10, t.id);
  }
});

test("extractVariables: order, dedupe, spacing", () => {
  assert.deepEqual(extractVariables("a {{x}} b {{ y }} c {{x}}"), ["x", "y"]);
  assert.deepEqual(extractVariables("no vars"), []);
  assert.deepEqual(extractVariables(null), []);
});

test("validateTemplate catches undeclared, unused, duplicate, bad fields", () => {
  const base = getTemplate("daily-brief");
  const undeclared = { ...base, prompt: base.prompt + " {{nope}}" };
  assert.ok(validateTemplate(undeclared).errors.some((e) => e.includes("undeclared variable: nope")));
  const unused = { ...base, variables: [...base.variables, { name: "ghost", label: "Ghost" }] };
  assert.ok(validateTemplate(unused).errors.some((e) => e.includes("not used in prompt: ghost")));
  const dup = { ...base, variables: [...base.variables, base.variables[0]] };
  assert.ok(validateTemplate(dup).errors.some((e) => e.includes("duplicate variable")));
  assert.equal(validateTemplate({ ...base, id: "Bad Id" }).ok, false);
  assert.equal(validateTemplate({ ...base, category: "misc" }).ok, false);
  assert.equal(validateTemplate({ ...base, defaultPreset: "3d" }).ok, false);
  assert.equal(validateTemplate({ ...base, defaultBudgetMs: -1 }).ok, false);
  assert.equal(validateTemplate(null).ok, false);
  const reqDefault = { ...base, variables: base.variables.map((v) => v.name === "topics" ? { ...v, default: "x" } : v) };
  assert.ok(validateTemplate(reqDefault).errors.some((e) => e.includes("required but has a default")));
});

test("validateCatalog catches duplicate ids", () => {
  const t = getTemplate("daily-brief");
  assert.ok(validateCatalog([t, t]).errors.some((e) => e.includes("duplicate template id")));
});

test("renderTemplate fills vars and defaults, reports unused", () => {
  const r = renderTemplate("research-report", { topic: "fusion", question: "when?", extra: 1 });
  assert.match(r.prompt, /Research fusion and write a report that answers: when\?/);
  assert.match(r.prompt, /Audience: a smart non-specialist/);
  assert.match(r.prompt, /under 1200 words/);
  assert.deepEqual(r.unused, ["extra"]);
  assert.equal(r.defaultPreset, "1h");
  assert.equal(r.defaultBudgetMs, 3600_000);
  assert.ok(!r.prompt.includes("{{"));
});

test("renderTemplate missing required vars throws with the full list", () => {
  assert.throws(
    () => renderTemplate("research-report", { topic: "  " }),
    (err) => err instanceof MissingVariablesError
      && err.code === "MISSING_VARIABLES"
      && assert.deepEqual(err.missing, ["topic", "question"]) === undefined,
  );
  assert.throws(() => renderTemplate("no-such", {}), /unknown template/);
});

test("renderTemplate accepts a template object and trims values", () => {
  const r = renderTemplate(getTemplate("daily-brief"), { topics: "  weather  " });
  assert.match(r.prompt, /Cover: weather\./);
});

test("every catalog template renders with only its required vars", () => {
  for (const t of TEMPLATES) {
    const vars = Object.fromEntries(t.variables.filter((v) => v.required).map((v) => [v.name, `VALUE-${v.name}`]));
    const r = renderTemplate(t, vars);
    assert.ok(!r.prompt.includes("{{"), t.id);
    for (const v of t.variables.filter((v) => v.required)) assert.ok(r.prompt.includes(`VALUE-${v.name}`), t.id);
  }
});

test("search and filter", () => {
  assert.deepEqual(searchTemplates("competitor").map((t) => t.id), ["competitor-watch"]);
  assert.ok(searchTemplates("watch recurring").length >= 2);
  assert.equal(searchTemplates("").length, 8);
  assert.equal(searchTemplates("zzz-no-match").length, 0);
  assert.deepEqual(
    filterTemplates({ category: "monitoring" }).map((t) => t.id),
    ["monitoring-watch", "competitor-watch"],
  );
  assert.ok(filterTemplates({ tag: "recurring" }).every((t) => t.tags.includes("recurring")));
  assert.ok(filterTemplates({ maxBudgetMs: 10 * 60_000 }).every((t) => t.defaultBudgetMs <= 600_000));
  assert.deepEqual(
    filterTemplates({ category: "briefing", query: "calendar" }).map((t) => t.id),
    ["inbox-calendar-digest"],
  );
});

/* ---------------- recurring: nextRun ---------------- */

const H = 3600_000, D = 24 * H;
// 2026-12-21 is a Monday. 12:00 UTC.
const MON_NOON = Date.UTC(2026, 11, 21, 12, 0);

test("daily nextRun in UTC, strictly after by default", () => {
  const spec = { kind: "daily", time: "09:00", tzOffsetMinutes: 0 };
  assert.equal(nextRun(spec, MON_NOON), Date.UTC(2026, 11, 22, 9, 0));
  assert.equal(nextRun(spec, Date.UTC(2026, 11, 21, 8, 0)), Date.UTC(2026, 11, 21, 9, 0));
  const exact = Date.UTC(2026, 11, 21, 9, 0);
  assert.equal(nextRun(spec, exact), Date.UTC(2026, 11, 22, 9, 0));
  assert.equal(nextRun(spec, exact, { inclusive: true }), exact);
});

test("daily nextRun honours tz offset (CST -360, Berlin +60)", () => {
  // 09:00 at UTC-6 == 15:00 UTC
  assert.equal(
    nextRun({ kind: "daily", time: "09:00", tzOffsetMinutes: -360 }, MON_NOON),
    Date.UTC(2026, 11, 21, 15, 0),
  );
  // 09:00 at UTC+1 == 08:00 UTC, already past at noon UTC -> tomorrow
  assert.equal(
    nextRun({ kind: "daily", time: "09:00", tzOffsetMinutes: 60 }, MON_NOON),
    Date.UTC(2026, 11, 22, 8, 0),
  );
  // Offset crossing the date line: 01:00 at UTC+14 == 11:00 UTC previous day
  assert.equal(
    nextRun({ kind: "daily", time: "01:00", tzOffsetMinutes: 840 }, MON_NOON),
    Date.UTC(2026, 11, 22, 11, 0),
  );
});

test("weekly nextRun picks the next listed weekday", () => {
  // Mondays and Fridays 09:00 UTC; from Monday noon -> Friday 2026-12-25
  const spec = { kind: "weekly", time: "09:00", daysOfWeek: [5, 1], tzOffsetMinutes: 0 };
  assert.equal(nextRun(spec, MON_NOON), Date.UTC(2026, 11, 25, 9, 0));
  // From Friday 10:00 -> Monday 2026-12-28
  assert.equal(nextRun(spec, Date.UTC(2026, 11, 25, 10, 0)), Date.UTC(2026, 11, 28, 9, 0));
  // Sunday-only from Monday noon -> 2026-12-27
  assert.equal(
    nextRun({ kind: "weekly", time: "09:00", daysOfWeek: [0] }, MON_NOON),
    Date.UTC(2026, 11, 27, 9, 0),
  );
});

test("interval nextRun from anchor", () => {
  const spec = { kind: "interval", intervalMs: 6 * H, anchorMs: MON_NOON };
  assert.equal(nextRun(spec, MON_NOON - H), MON_NOON);
  assert.equal(nextRun(spec, MON_NOON), MON_NOON + 6 * H);
  assert.equal(nextRun(spec, MON_NOON, { inclusive: true }), MON_NOON);
  assert.equal(nextRun(spec, MON_NOON + 13 * H), MON_NOON + 18 * H);
});

test("occurrencesBetween counts a week of dailies", () => {
  const spec = { kind: "daily", time: "09:00", tzOffsetMinutes: 0 };
  const occ = occurrencesBetween(spec, MON_NOON, MON_NOON + 7 * D);
  assert.equal(occ.length, 7);
  assert.equal(occ[0], Date.UTC(2026, 11, 22, 9, 0));
});

test("validateSchedule / normalizeSchedule", () => {
  assert.equal(validateSchedule({ kind: "daily", time: "25:00" }).ok, false);
  assert.equal(validateSchedule({ kind: "weekly", time: "09:00", daysOfWeek: [] }).ok, false);
  assert.equal(validateSchedule({ kind: "weekly", time: "09:00", daysOfWeek: [7] }).ok, false);
  assert.equal(validateSchedule({ kind: "interval", intervalMs: 1000 }).ok, false);
  assert.equal(validateSchedule({ kind: "daily", time: "09:00", tzOffsetMinutes: 900 }).ok, false);
  assert.equal(validateSchedule({ kind: "cron" }).ok, false);
  assert.deepEqual(
    normalizeSchedule({ kind: "weekly", time: "09:00", daysOfWeek: [5, 1, 5] }),
    { kind: "weekly", time: "09:00", tzOffsetMinutes: 0, daysOfWeek: [1, 5] },
  );
  assert.throws(() => nextRun({ kind: "daily", time: "9am" }, MON_NOON), /invalid schedule/);
});

/* ---------------- recurring: task lifecycle ---------------- */

function dailyTask(overrides = {}) {
  return createRecurringTask({
    id: "brief", title: "Daily brief", prompt: "brief me",
    schedule: { kind: "daily", time: "09:00", tzOffsetMinutes: 0 },
    createdAt: MON_NOON, ...overrides,
  });
}

test("createRecurringTask computes first run and validates input", () => {
  const t = dailyTask();
  assert.equal(t.nextRunAt, Date.UTC(2026, 11, 22, 9, 0));
  assert.equal(t.status, "active");
  assert.throws(() => dailyTask({ missedPolicy: "run-all" }), /missedPolicy/);
  assert.throws(() => createRecurringTask({ id: "x", title: "t", prompt: "p", schedule: { kind: "daily", time: "09:00" } }), /createdAt/);
  assert.throws(() => dailyTask({ maxRuns: 0 }), /maxRuns/);
});

test("evaluate: not due, due within grace, missed-skip, catchup-once", () => {
  const t = dailyTask();
  assert.equal(evaluateTask(t, MON_NOON).action, "none");

  const dueAt = t.nextRunAt;
  const onTime = evaluateTask(t, dueAt + 60_000);
  assert.equal(onTime.action, "run");
  assert.equal(onTime.reason, "due");
  assert.equal(onTime.scheduledFor, dueAt);

  // 3 days late, default policy skip: advance past now, count the misses
  const late = dueAt + 3 * D + H;
  const skipped = evaluateTask(t, late);
  assert.equal(skipped.action, "skip");
  assert.equal(skipped.reason, "missed-skip");
  assert.equal(skipped.missedCount, 4);
  assert.ok(skipped.nextRunAt > late);
  applyDecision(t, skipped);
  assert.equal(t.nextRunAt, skipped.nextRunAt);
  assert.equal(evaluateTask(t, late).action, "none");

  // Same lateness with catchup-once: one run, for the most recent miss
  const c = dailyTask({ missedPolicy: "catchup-once" });
  const caught = evaluateTask(c, late);
  assert.equal(caught.action, "run");
  assert.equal(caught.reason, "catchup-once");
  assert.equal(caught.scheduledFor, dueAt + 3 * D);
  assert.equal(caught.missedCount, 4);
  assert.ok(caught.nextRunAt > late);
});

test("evaluate: overlap skips while previous run is running", () => {
  const t = dailyTask();
  recordRunStart(t, { nowMs: t.nextRunAt, runId: "r1", scheduledFor: t.nextRunAt });
  assert.equal(t.runCount, 1);
  assert.equal(t.nextRunAt, Date.UTC(2026, 11, 23, 9, 0));
  // Next occurrence arrives while r1 still running
  const d = evaluateTask(t, t.nextRunAt + 1000);
  assert.equal(d.action, "skip");
  assert.equal(d.reason, "overlap");
  assert.throws(() => recordRunStart(t, { nowMs: t.nextRunAt, runId: "r2" }), /already has a running run/);
  recordRunFinish(t, { nowMs: t.nextRunAt + H });
  assert.equal(t.runningRunId, null);
});

test("maxRuns and endAt complete the task", () => {
  const t = dailyTask({ maxRuns: 2 });
  for (let i = 0; i < 2; i++) {
    const at = t.nextRunAt;
    recordRunStart(t, { nowMs: at, runId: `r${i}`, scheduledFor: at });
    recordRunFinish(t, { nowMs: at + H });
  }
  assert.equal(t.status, "completed");
  assert.equal(t.nextRunAt, null);
  assert.equal(evaluateTask(t, MON_NOON + 30 * D).action, "complete");

  const e = dailyTask({ endAt: Date.UTC(2026, 11, 23, 0, 0) });
  recordRunStart(e, { nowMs: e.nextRunAt, runId: "r", scheduledFor: e.nextRunAt });
  assert.equal(e.nextRunAt, null); // next daily would be past endAt
  recordRunFinish(e, { nowMs: e.lastRunAt + H });
  assert.equal(e.status, "completed");

  // endAt before the first run: born completed
  assert.equal(dailyTask({ endAt: MON_NOON }).status, "completed");
});

test("pause/resume: paused never fires, resume does not catch up", () => {
  const t = dailyTask();
  pauseTask(t);
  assert.equal(evaluateTask(t, t.nextRunAt + 10 * D).reason, "paused");
  const resumeAt = t.nextRunAt + 10 * D; // 2027-01-01 09:00 UTC
  resumeTask(t, resumeAt);
  assert.equal(t.status, "active");
  assert.equal(t.nextRunAt, resumeAt + D);
  assert.equal(evaluateTask(t, resumeAt).action, "none");
});

test("store helpers + JSON round-trip with revalidation", () => {
  const store = createStore([dailyTask()]);
  assert.throws(() => addTask(store, dailyTask()), /duplicate/);
  upsertTask(store, { ...dailyTask(), title: "Renamed" });
  assert.equal(getTask(store, "brief").title, "Renamed");
  assert.equal(listTasks(store, { status: "active" }).length, 1);
  const restored = deserializeStore(serializeStore(store));
  assert.deepEqual(restored.tasks[0].schedule, store.tasks[0].schedule);
  assert.equal(removeTask(store, "brief"), true);
  assert.equal(removeTask(store, "brief"), false);
  assert.throws(() => deserializeStore(JSON.stringify({ tasks: [{ ...dailyTask(), schedule: { kind: "daily", time: "99:99" } }] })), /invalid schedule/);
  assert.throws(() => deserializeStore("{}"), /tasks/);
});

test("dueTasks + injectable-clock scheduler", () => {
  let now = MON_NOON;
  const sched = createScheduler({ now: () => now });
  const t = dailyTask();
  assert.equal(sched.due([t]).length, 0);
  now = t.nextRunAt + 1000;
  const due = sched.due([t]);
  assert.equal(due.length, 1);
  assert.equal(due[0].decision.action, "run");
  assert.throws(() => createScheduler({}), /now/);
});

/* ---------------- notify ---------------- */

test("status mapping incl. uncertain, unknown statuses do not notify", () => {
  assert.equal(notifyTypeForStatus("done"), "done");
  assert.equal(notifyTypeForStatus("time-up"), "done");
  assert.equal(notifyTypeForStatus("failed"), "failed");
  assert.equal(notifyTypeForStatus("error"), "failed");
  assert.equal(notifyTypeForStatus("uncertain"), "uncertain");
  assert.equal(notifyTypeForStatus("interrupted"), "uncertain");
  assert.equal(notifyTypeForStatus("running"), null);
  assert.equal(notifyTypeForStatus(null), null);
});

test("buildNotificationEvent: truncation, idempotency key stability", () => {
  const a = buildNotificationEvent({ runId: "run-1", status: "done", taskTitle: "Brief", summary: "x".repeat(500), endedAt: MON_NOON });
  const b = buildNotificationEvent({ runId: "run-1", status: "completed", taskTitle: "Other" });
  assert.equal(a.type, "done");
  assert.equal(a.summary.length, 280);
  assert.equal(a.idempotencyKey, b.idempotencyKey); // same run+type dedupes
  const c = buildNotificationEvent({ runId: "run-1", status: "failed" });
  assert.notEqual(a.idempotencyKey, c.idempotencyKey);
  assert.throws(() => buildNotificationEvent({ runId: "r", status: "running" }), /cannot build/);
  assert.throws(() => buildNotificationEvent({ status: "done" }), /runId/);
  assert.equal(fnv1aHex("winkit"), fnv1aHex("winkit"));
  assert.notEqual(fnv1aHex("winkit"), fnv1aHex("winkiu"));
});

test("browser payload: tag dedupes, uncertain requires interaction + honest body", () => {
  const done = browserNotificationPayload(buildNotificationEvent({ runId: "r1", status: "done", taskTitle: "Brief" }));
  assert.equal(done.title, "Winkit run done");
  assert.equal(done.options.requireInteraction, false);
  assert.ok(done.options.tag.startsWith("winkit-done-"));
  const unc = browserNotificationPayload(buildNotificationEvent({ runId: "r2", status: "uncertain", taskTitle: "Deploy" }));
  assert.equal(unc.options.requireInteraction, true);
  assert.match(unc.options.body, /does not know whether it finished/);
});

test("webhook payload + HMAC sign/verify round-trip, tamper fails", async () => {
  const event = buildNotificationEvent({ runId: "r1", status: "failed", taskTitle: "Brief", summary: "boom", endedAt: MON_NOON });
  const { body, headers } = webhookPayload(event, { timestampMs: MON_NOON });
  assert.equal(headers["x-winkit-event"], "run.failed");
  assert.equal(headers["x-winkit-idempotency-key"], event.idempotencyKey);
  assert.equal(JSON.parse(body).event, "run.failed");

  const secret = "test-secret-not-a-real-one";
  const sig = await signWebhookPayload(body, secret, { timestampMs: MON_NOON });
  assert.match(sig, /^sha256=[0-9a-f]{64}$/);
  assert.equal(await verifyWebhookSignature(body, secret, sig, { timestampMs: MON_NOON }), true);
  assert.equal(await verifyWebhookSignature(body + " ", secret, sig, { timestampMs: MON_NOON }), false);
  assert.equal(await verifyWebhookSignature(body, "wrong-secret", sig, { timestampMs: MON_NOON }), false);
  assert.equal(await verifyWebhookSignature(body, secret, "sha256=xyz"), false);
  // Timestamp is part of the signed string: replaying at another time fails.
  assert.equal(await verifyWebhookSignature(body, secret, sig, { timestampMs: MON_NOON + 60_000 }), false);
  await assert.rejects(() => signWebhookPayload(body, ""), /secret is required/);
});

test("email draft carries subject, uncertainty warning, ids", () => {
  const draft = emailDraft(
    buildNotificationEvent({ runId: "r9", status: "uncertain", taskTitle: "Nightly job", endedAt: MON_NOON, url: "https://winkit.live/#r9" }),
    { to: "me@example.com" },
  );
  assert.equal(draft.to, "me@example.com");
  assert.match(draft.subject, /\[Winkit\] uncertain: Nightly job/);
  assert.match(draft.text, /UNCERTAIN/);
  assert.match(draft.text, /Run id: r9/);
});

test("dedupe store: first passes, repeats blocked, window expiry", () => {
  const store = createDedupeStore({ windowMs: H });
  const event = buildNotificationEvent({ runId: "r1", status: "done" });
  assert.equal(store.checkAndMark(event, MON_NOON), true);
  assert.equal(store.checkAndMark(event, MON_NOON + 1000), false);
  assert.equal(store.checkAndMark(event, MON_NOON + H + 1), true);
  const other = buildNotificationEvent({ runId: "r2", status: "done" });
  assert.equal(store.checkAndMark(other, MON_NOON), true);
  assert.equal(store.size, 2);
});

test("quiet hours: wrapping window, offsets, next allowed time", () => {
  const q = { start: "22:00", end: "07:00", tzOffsetMinutes: 0 };
  assert.equal(isQuietHours(Date.UTC(2026, 11, 21, 23, 0), q), true);
  assert.equal(isQuietHours(Date.UTC(2026, 11, 21, 6, 59), q), true);
  assert.equal(isQuietHours(Date.UTC(2026, 11, 21, 7, 0), q), false);
  assert.equal(isQuietHours(Date.UTC(2026, 11, 21, 12, 0), q), false);
  assert.equal(nextAllowedTime(Date.UTC(2026, 11, 21, 23, 30), q), Date.UTC(2026, 11, 22, 7, 0));
  assert.equal(nextAllowedTime(Date.UTC(2026, 11, 21, 3, 0), q), Date.UTC(2026, 11, 21, 7, 0));
  assert.equal(nextAllowedTime(Date.UTC(2026, 11, 21, 12, 0), q), Date.UTC(2026, 11, 21, 12, 0));
  // Same instant, UTC-6: 23:00 UTC is 17:00 local -> not quiet
  assert.equal(isQuietHours(Date.UTC(2026, 11, 21, 23, 0), { ...q, tzOffsetMinutes: -360 }), false);
  // Non-wrapping window
  const lunch = { start: "12:00", end: "13:00", tzOffsetMinutes: 0 };
  assert.equal(isQuietHours(Date.UTC(2026, 11, 21, 12, 30), lunch), true);
  assert.equal(isQuietHours(Date.UTC(2026, 11, 21, 13, 0), lunch), false);
  assert.equal(isQuietHours(MON_NOON, null), false);
});

test("retry backoff: exponential, capped, seeded jitter reproducible", () => {
  assert.deepEqual(retrySchedule({ attempts: 4, baseMs: 1000, maxMs: 5000 }), [1000, 2000, 4000, 5000]);
  const j1 = retrySchedule({ attempts: 5, baseMs: 30_000, jitterSeed: "winkit-done-abc" });
  const j2 = retrySchedule({ attempts: 5, baseMs: 30_000, jitterSeed: "winkit-done-abc" });
  assert.deepEqual(j1, j2);
  for (let i = 0; i < j1.length; i++) {
    const plain = 30_000 * 2 ** i;
    assert.ok(j1[i] >= plain * 0.7 && j1[i] <= plain * 1.3, `attempt ${i}: ${j1[i]}`);
  }
  assert.equal(nextRetryDelay(2, { baseMs: 1000 }), 4000);
  assert.deepEqual(retrySchedule({ attempts: 0 }), []);
});

test("planDelivery: ok, duplicate, quiet-hours deferral, urgent bypass", () => {
  const event = buildNotificationEvent({ runId: "r1", status: "done", taskTitle: "Brief" });
  const dedupe = createDedupeStore();
  const ok = planDelivery(event, { channels: ["browser", "webhook", "email"], dedupe, nowMs: MON_NOON, emailTo: "me@example.com" });
  assert.equal(ok.deliver, true);
  assert.ok(ok.payloads.browser && ok.payloads.webhook && ok.payloads.email);

  // Planning alone must not consume dedupe (deferral/failure retries rely
  // on it); the sender marks on success, after which repeats are duplicates.
  const replanned = planDelivery(event, { dedupe, nowMs: MON_NOON + 1000 });
  assert.equal(replanned.deliver, true);
  dedupe.mark(event, MON_NOON);
  const dup = planDelivery(event, { dedupe, nowMs: MON_NOON + 1000 });
  assert.equal(dup.deliver, false);
  assert.equal(dup.reason, "duplicate");

  const night = Date.UTC(2026, 11, 21, 23, 0);
  const quiet = { start: "22:00", end: "07:00", tzOffsetMinutes: 0 };
  const deferred = planDelivery(buildNotificationEvent({ runId: "r2", status: "done" }), { quietHours: quiet, nowMs: night });
  assert.equal(deferred.deliver, false);
  assert.equal(deferred.reason, "quiet-hours");
  assert.equal(deferred.deliverAt, Date.UTC(2026, 11, 22, 7, 0));
  assert.ok(deferred.payloads.browser); // payload kept for the deferred send

  const urgent = planDelivery(
    buildNotificationEvent({ runId: "r3", status: "failed" }),
    { quietHours: quiet, nowMs: night, urgentTypes: ["failed", "uncertain"] },
  );
  assert.equal(urgent.deliver, true);

  assert.throws(() => planDelivery(event, { channels: ["sms"], nowMs: MON_NOON }), /unknown notify channel/);
  assert.throws(() => planDelivery(event, {}), /nowMs is required/);
});

test("renderTemplate: Object.prototype-named variables are missing, not native code", () => {
  const t = {
    id: "proto-vars", title: "Proto vars", category: "ops", expectedOutput: "text",
    prompt: "Hi {{constructor}} and {{toString}}",
    variables: [
      { name: "constructor", label: "C", required: true },
      { name: "toString", label: "T", required: false },
    ],
  };
  assert.equal(validateTemplate(t).ok, true);
  // No values: the required variable is missing (previously the inherited
  // Object constructor was stringified into the prompt), optional is blank.
  assert.throws(
    () => renderTemplate(t, {}),
    (err) => err instanceof MissingVariablesError && err.missing.includes("constructor"),
  );
  const r = renderTemplate(t, { constructor: "B" });
  assert.equal(r.prompt, "Hi B and ");
  assert.equal(r.used.constructor, "B");
  assert.equal(r.used.toString, "");
});
