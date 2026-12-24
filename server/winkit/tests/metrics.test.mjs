import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.mjs";
import { aggregateMetrics, deleteMetricEventsForAnon, METRICS_RETENTION_DAYS, pruneMetricEvents, PUBLIC_METRIC_EVENT_TYPES, sanitizeMetricBatch, sanitizeMetricEvent, sanitizePublicMetricBatch } from "../shared/metrics.mjs";
import { notifyFlags, planNotification, validateNotifyEmail, validatePushSubscription } from "../shared/notify-hooks.mjs";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-19T12:00:00Z");
const ev = (type, anonId, ts, extra = {}) => ({ type, anonId, ts, ...extra });

test("sanitize: allowlist only — task text, keys, PII, unknown fields stripped", () => {
  const clean = sanitizeMetricEvent(
    {
      type: "visit",
      anonId: "anon-12345678",
      ts: NOW,
      utmSource: "HackerNews",
      prompt: "my secret task text",
      apiKey: "sk-live-123",
      email: "user@example.com",
      ip: "203.0.113.7",
      userAgent: "Mozilla/5.0",
      nested: { evil: true },
    },
    NOW,
  );
  assert.deepEqual(clean, { type: "visit", anonId: "anon-12345678", ts: NOW, utmSource: "hackernews" });
});

test("sanitize: poisoned inputs rejected", () => {
  const bad = [
    null,
    "visit",
    [ev("visit", "anon-12345678", NOW)],
    ev("drop_table", "anon-12345678", NOW),
    ev("visit", "x", NOW), // anon id too short
    ev("visit", "user@example.com", NOW), // PII-shaped id
    ev("visit", "anon-12345678", NOW + DAY), // future
    ev("visit", "anon-12345678", NOW - 401 * DAY), // too old
    ev("visit", "anon-12345678", "not-a-number"),
    ev("run_finished", "anon-12345678", NOW, { outcome: "great" }),
    ev("run_finished", "anon-12345678", NOW), // missing outcome
  ];
  for (const input of bad) assert.equal(sanitizeMetricEvent(input, NOW), null, JSON.stringify(input));
  // Poisoned UTM is dropped, event survives without it.
  const utm = sanitizeMetricEvent(ev("visit", "anon-12345678", NOW, { utmSource: "a b/c@d", utmCampaign: "x".repeat(200) }), NOW);
  assert.deepEqual(utm, { type: "visit", anonId: "anon-12345678", ts: NOW });
  // Durations clamped, negatives dropped.
  const run = sanitizeMetricEvent(
    ev("run_finished", "anon-12345678", NOW, { outcome: "success", durationMs: 10 ** 15, timeToFirstOutputMs: -5 }),
    NOW,
  );
  assert.equal(run.durationMs, 7 * DAY);
  assert.equal("timeToFirstOutputMs" in run, false);
});

test("batch: caps size and counts rejections honestly", () => {
  const many = Array.from({ length: 150 }, (_, i) => ev("visit", "anon-" + String(i).padStart(8, "0"), NOW));
  const { accepted, rejected } = sanitizeMetricBatch(many, NOW);
  assert.equal(accepted.length, 100);
  assert.equal(rejected, 50);
  assert.deepEqual(sanitizeMetricBatch("nope", NOW), { accepted: [], rejected: 0 });
});

test("aggregate: empty input is honest zeros, never fake numbers", () => {
  const s = aggregateMetrics([], NOW);
  assert.equal(s.empty, true);
  assert.equal(s.eventCount, 0);
  assert.equal(s.northStar.users, 0);
  assert.equal(s.northStar.rateFromVisit, null);
  assert.ok(s.funnel.every((r) => r.users === 0 && r.conversionFromVisit === null));
  assert.deepEqual(s.channels, []);
  assert.deepEqual(s.cohorts, []);
  assert.equal(s.runs.medianTimeToFirstOutputMs, null);
});

test("aggregate: funnel, north star, channels, outcomes, ttfo median", () => {
  const t0 = NOW - 10 * DAY;
  const events = [
    ev("visit", "anon-aaaaaaaa", t0, { utmSource: "hn" }),
    ev("connect", "anon-aaaaaaaa", t0 + 1000),
    ev("first_run", "anon-aaaaaaaa", t0 + 2000),
    ev("second_task", "anon-aaaaaaaa", t0 + 8 * DAY),
    ev("run_finished", "anon-aaaaaaaa", t0 + 3000, { outcome: "success", timeToFirstOutputMs: 2000 }),
    ev("run_finished", "anon-aaaaaaaa", t0 + 8 * DAY, { outcome: "uncertain", timeToFirstOutputMs: 4000 }),
    ev("visit", "anon-bbbbbbbb", t0, { utmSource: "hn" }),
    ev("connect", "anon-bbbbbbbb", t0 + 1000),
    ev("visit", "anon-cccccccc", t0, { utmSource: "reddit" }),
    ev("waitlist", "anon-cccccccc", t0 + 1000),
  ];
  const s = aggregateMetrics(events, NOW);
  const stage = Object.fromEntries(s.funnel.map((r) => [r.stage, r]));
  assert.equal(stage.visit.users, 3);
  assert.equal(stage.connect.users, 2);
  assert.equal(stage.first_run.users, 1);
  assert.equal(stage.second_task.users, 1);
  assert.equal(stage.retained_7d.users, 1);
  assert.equal(stage.waitlist.users, 1);
  assert.equal(stage.paid.users, 0);
  assert.equal(s.northStar.rateFromFirstRun, 1);
  assert.equal(s.channels[0].source, "hn");
  assert.equal(s.channels[0].visit, 2);
  assert.equal(s.channels[0].secondTaskRate, 0.5);
  assert.equal(s.runs.total, 2);
  assert.equal(s.runs.successRate, 0.5);
  assert.equal(s.runs.uncertainRate, 0.5);
  assert.equal(s.runs.medianTimeToFirstOutputMs, 3000);
});

test("aggregate: cohort D1/D7/D30 with unelapsed windows as null", () => {
  const cohortDay = Date.parse("2026-11-01T00:00:00Z");
  const events = [
    ev("visit", "anon-aaaaaaaa", cohortDay + 3600e3),
    ev("visit", "anon-aaaaaaaa", cohortDay + 1 * DAY + 3600e3), // D1
    ev("visit", "anon-aaaaaaaa", cohortDay + 7 * DAY + 3600e3), // D7
    ev("visit", "anon-bbbbbbbb", cohortDay + 3600e3), // never returns
    ev("visit", "anon-cccccccc", NOW - 3600e3), // young cohort
  ];
  const s = aggregateMetrics(events, NOW);
  const old = s.cohorts.find((c) => c.day === "2026-11-01");
  assert.equal(old.size, 2);
  assert.equal(old.d1, 1);
  assert.equal(old.d1Rate, 0.5);
  assert.equal(old.d7Rate, 0.5);
  assert.equal(old.d30, 0); // window elapsed (Dec 1), nobody returned
  const young = s.cohorts.at(-1);
  assert.equal(young.d1, null);
  assert.equal(young.d30Rate, null);
});

test("daemon store: append/summary round-trip, corrupt file fails closed", async () => {
  const daemon = await import("../public/winkit.mjs");
  const dir = tmp("winkit-metrics-");
  const file = path.join(dir, "metrics.json");
  // Disabled by default: summary says so, with honest empty aggregate.
  const off = daemon.metricsSummary({ file, now: NOW, env: {} });
  assert.equal(off.enabled, false);
  assert.equal(off.empty, true);
  const res = daemon.appendMetricEvents(
    [ev("visit", "anon-aaaaaaaa", NOW, { utmSource: "hn", prompt: "strip me" }), { type: "bogus" }],
    { file, now: NOW },
  );
  assert.deepEqual(res, { accepted: 1, rejected: 1 });
  const on = daemon.metricsSummary({ file, now: NOW, env: { WINKIT_METRICS: "1" } });
  assert.equal(on.enabled, true);
  assert.equal(on.eventCount, 1);
  assert.equal(fs.readFileSync(file, "utf8").includes("strip me"), false);
  // Corrupt store: fail closed, never silently overwritten.
  fs.writeFileSync(file, "{not json");
  assert.throws(() => daemon.readMetricsStore(file), /fail-closed/);
  assert.throws(() => daemon.appendMetricEvents([ev("visit", "anon-aaaaaaaa", NOW)], { file, now: NOW }), /fail-closed/);
  assert.equal(fs.readFileSync(file, "utf8"), "{not json");
});

test("notify hooks: flags off by default, plan sends nothing, payload has no task text", () => {
  assert.deepEqual(notifyFlags({}), { push: false, email: false });
  const prefs = {
    pushSubscription: { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "k", auth: "a" } },
    email: "User@Example.com",
  };
  const off = planNotification({ outcome: "finished", runPath: "/runs/1" }, prefs, notifyFlags({}));
  assert.deepEqual(off.deliveries, []);
  assert.deepEqual(off.skipped, ["push-flag-off", "email-flag-off"]);
  const on = planNotification({ outcome: "ended", runPath: "/runs/1" }, prefs, { push: true, email: true });
  assert.equal(on.deliveries.length, 2);
  assert.match(on.deliveries[0].payload.title, /ended/); // UNCERTAIN never says finished
  assert.equal(JSON.stringify(on).includes("task text"), false);
  // Poisoned targets dropped.
  assert.equal(validatePushSubscription({ endpoint: "https://evil.example.com/x", keys: { p256dh: "k", auth: "a" } }), null);
  assert.equal(validatePushSubscription({ endpoint: "http://fcm.googleapis.com/x", keys: { p256dh: "k", auth: "a" } }), null);
  assert.equal(validateNotifyEmail("not-an-email"), null);
  assert.equal(validateNotifyEmail("a@b.co"), "a@b.co");
  const badPath = planNotification({ outcome: "finished", runPath: "https://evil.example.com" }, prefs, { push: true, email: false });
  assert.equal(badPath.deliveries[0].payload.url, "/");
});

test("experiments: sticky assignment is deterministic and spreads variants", async () => {
  const { EXPERIMENT_REGISTRY, assignVariant, evaluateExperiment } = await import("../shared/experiments.mjs");
  const exp = EXPERIMENT_REGISTRY[0];
  assert.equal(exp.id, "landing-abc");
  assert.deepEqual(exp.variants.map((v) => v.id), ["deadline", "free-local", "brain"]);
  assert.ok(exp.killCriteria.minFirstRunsPerVariant >= 100);
  const first = assignVariant(exp, "anon-aaaaaaaa");
  for (let i = 0; i < 5; i++) assert.equal(assignVariant(exp, "anon-aaaaaaaa"), first);
  const seen = new Set(Array.from({ length: 300 }, (_, i) => assignVariant(exp, "anon-" + i)));
  assert.equal(seen.size, 3);
  // Insufficient data is never a winner or a kill.
  const young = evaluateExperiment(exp, { deadline: { visit: 10, first_run: 5, second_task: 5, votes: 3 } });
  assert.equal(young.state, "insufficient-data");
  assert.equal(young.winner, null);
  // Kill criteria + winner margin at/above minimum sample.
  const mature = evaluateExperiment(exp, {
    deadline: { visit: 500, first_run: 200, second_task: 60, votes: 90 },
    "free-local": { visit: 500, first_run: 200, second_task: 20, votes: 40 },
    brain: { visit: 500, first_run: 200, second_task: 10, votes: 20 },
  });
  assert.equal(mature.variants.find((v) => v.id === "brain").verdict, "kill"); // 5% < 10%
  assert.equal(mature.winner, "deadline"); // 30% vs 10%, margin >= 5pts
});

test("aggregate: variant attribution, votes, feedback ratings (no text)", () => {
  const t0 = NOW - DAY;
  const events = [
    ev("visit", "anon-aaaaaaaa", t0, { experiment: "landing-abc", variant: "deadline" }),
    ev("first_run", "anon-aaaaaaaa", t0 + 1000),
    ev("second_task", "anon-aaaaaaaa", t0 + 2000),
    ev("landing_vote", "anon-aaaaaaaa", t0 + 500, { experiment: "landing-abc", variant: "brain" }),
    ev("feedback", "anon-aaaaaaaa", t0 + 3000, { rating: 5, category: "speed" }),
    ev("feedback", "anon-bbbbbbbb", t0 + 3000, { rating: 3, category: "speed" }),
  ];
  const s = aggregateMetrics(events, NOW);
  assert.equal(s.experiments["landing-abc"].deadline.visit, 1);
  assert.equal(s.experiments["landing-abc"].deadline.second_task, 1);
  assert.equal(s.experiments["landing-abc"].brain.votes, 1);
  assert.equal(s.feedback.count, 2);
  assert.equal(s.feedback.averageRating, 4);
  assert.equal(s.feedback.categories.speed, 2);
  // Feedback text / vote without variant never enters metrics.
  assert.equal(sanitizeMetricEvent(ev("feedback", "anon-aaaaaaaa", NOW, { rating: 5, text: "hi" }), NOW).text, undefined);
  assert.equal(sanitizeMetricEvent(ev("landing_vote", "anon-aaaaaaaa", NOW, {}), NOW), null);
  assert.equal(sanitizeMetricEvent(ev("feedback", "anon-aaaaaaaa", NOW, { rating: 9 }), NOW), null);
});

test("daemon feedback: text requires consent, keys redacted, corrupt fails closed", async () => {
  const daemon = await import("../public/winkit.mjs");
  const dir = tmp("winkit-feedback-");
  const file = path.join(dir, "feedback.json");
  assert.throws(() => daemon.appendFeedback({ rating: 5, text: "no consent" }, { file, now: NOW }), /consent/);
  const out = daemon.appendFeedback({ rating: 4, category: "Speed", consent: true, text: "great, key sk-1234567890abcdef" }, { file, now: NOW });
  assert.deepEqual(out, { stored: true, withText: true });
  assert.equal(fs.readFileSync(file, "utf8").includes("sk-1234567890"), false);
  const summary = daemon.feedbackSummary({ file });
  assert.equal(summary.count, 1);
  assert.equal(summary.averageRating, 4);
  fs.writeFileSync(file, "junk");
  assert.throws(() => daemon.appendFeedback({ rating: 5 }, { file, now: NOW }), /fail-closed/);
});

test("public ingestion: funnel-only types, small batch, spoofed outcomes rejected", async () => {
  const { sanitizePublicMetricBatch, PUBLIC_METRIC_EVENT_TYPES } = await import("../shared/metrics.mjs");
  assert.deepEqual(PUBLIC_METRIC_EVENT_TYPES, ["visit", "connect", "first_run", "second_task", "first_task_qualified", "second_task_qualified", "landing_vote", "waitlist", "client_error"]);
  const batch = sanitizePublicMetricBatch([
    ev("visit", "anon-aaaaaaaa", NOW, { utmSource: "hn", prompt: "strip" }),
    ev("run_finished", "anon-aaaaaaaa", NOW, { outcome: "success" }), // spoofable: auth-only
    ev("paid", "anon-aaaaaaaa", NOW),
    ev("feedback", "anon-aaaaaaaa", NOW, { rating: 5 }),
    ...Array.from({ length: 10 }, (_, i) => ev("visit", "anon-" + String(i).padStart(8, "0"), NOW)),
  ], NOW);
  assert.equal(batch.accepted.length, 7); // cap slices input to 10 first
  assert.equal(batch.rejected, 7); // 3 non-public in slice + 4 over cap
  assert.equal(JSON.stringify(batch.accepted).includes("strip"), false);

  const daemon = await import("../public/winkit.mjs");
  assert.equal(daemon.metricsPublicEnabled({}), false);
  assert.equal(daemon.metricsPublicEnabled({ WINKIT_METRICS_PUBLIC: "1" }), false); // needs metrics too
  assert.equal(daemon.metricsPublicEnabled({ WINKIT_METRICS: "1", WINKIT_METRICS_PUBLIC: "1" }), true);
  const dir = tmp("winkit-metrics-public-");
  const file = path.join(dir, "metrics.json");
  const out = daemon.appendPublicMetricEvents(
    [ev("visit", "anon-aaaaaaaa", NOW), ev("paid", "anon-aaaaaaaa", NOW)],
    { file, now: NOW },
  );
  assert.deepEqual(out, { accepted: 1, rejected: 1 });
  const summary = daemon.metricsSummary({ file, now: NOW, env: { WINKIT_METRICS: "1" } });
  assert.equal(summary.funnel.find((r) => r.stage === "visit").users, 1);
  assert.equal(summary.funnel.find((r) => r.stage === "paid").users, 0);
});

test("aggregate: 'constructor' experiment/variant/category slugs cannot crash or vanish", async () => {
  const { sanitizePublicMetricBatch } = await import("../shared/metrics.mjs");
  // cleanUtm lowercases slugs, so "constructor" is the one slug that collides
  // with an inherited Object.prototype member. It is a legal public
  // landing_vote (unauthenticated route), so one stored event must not
  // permanently poison every later metrics summary.
  const batch = sanitizePublicMetricBatch([
    ev("landing_vote", "anon-aaaaaaaa", NOW, { experiment: "hero", variant: "constructor" }),
    ev("landing_vote", "anon-bbbbbbbb", NOW, { experiment: "constructor", variant: "hunt43variant" }),
  ], NOW);
  assert.equal(batch.accepted.length, 2);
  const feedback = sanitizeMetricEvent(
    ev("feedback", "anon-aaaaaaaa", NOW, { rating: 5, category: "constructor" }), NOW,
  );
  const s = aggregateMetrics([...batch.accepted, feedback], NOW);
  assert.equal(s.experiments.hero.constructor.votes, 1);
  assert.equal(s.experiments.constructor.hunt43variant.votes, 1);
  assert.equal(s.feedback.categories.constructor, 1);
  // Aggregation must not write buckets onto the global Object constructor.
  assert.equal(Object.prototype.hasOwnProperty.call(Object, "hunt43variant"), false);
});

test("aggregate: ST7 mature denominator, 7d window, immature excluded", () => {
  const t0 = NOW - 20 * DAY;
  const events = [
    // a: second at +8d -> eligible, not ST7 (northStar still counts it)
    ev("first_run", "anon-aaaaaaaa", t0), ev("second_task", "anon-aaaaaaaa", t0 + 8 * DAY),
    // b: second at exactly +7d -> eligible + ST7, and qualified at +7d
    ev("first_run", "anon-bbbbbbbb", t0), ev("second_task", "anon-bbbbbbbb", t0 + 7 * DAY),
    ev("second_task_qualified", "anon-bbbbbbbb", t0 + 7 * DAY),
    // a: qualified at +8d is outside the window -> not qualified ST7
    ev("second_task_qualified", "anon-aaaaaaaa", t0 + 8 * DAY),
    // c: eligible, no second
    ev("first_run", "anon-cccccccc", t0),
    // d: immature (first 2d ago) even with second -> excluded, not failure
    ev("first_run", "anon-dddddddd", NOW - 2 * DAY), ev("second_task", "anon-dddddddd", NOW - DAY),
    // e: second before first_run does not count
    ev("second_task", "anon-eeeeeeee", t0 - DAY), ev("first_run", "anon-eeeeeeee", t0),
  ];
  const s = aggregateMetrics(events, NOW);
  assert.deepEqual(s.st7, { eligibleFirstTaskUsers: 4, secondTask7dUsers: 1, qualifiedEligibleFirstTaskUsers: 4, qualifiedSecondTask7dUsers: 1, immatureFirstTaskUsers: 1, qualifiedImmatureFirstTaskUsers: 1, rate: 0.25, qualifiedRate: 0.25 });
  assert.equal(s.northStar.users, 4); // legacy any-time count unchanged
  const young = aggregateMetrics([ev("first_run", "anon-aaaaaaaa", NOW - DAY)], NOW);
  assert.equal(young.st7.rate, null); // unknown, never 0%
  assert.equal(aggregateMetrics([], NOW).st7.rate, null);
  assert.equal(aggregateMetrics([], NOW).st7.qualifiedRate, null); // unknown, never 0%
});

test("aggregate: qualified ST7 anchors on first qualified completion, not first run start", () => {
  const t0 = NOW - 20 * DAY;
  const events = [
    // f: first run started t0 (failed), first qualified completion t0+6d,
    // second qualified t0+8d = within 7d of first qualified, outside 7d of
    // first_run. Client emits second_task_qualified; server must count it.
    ev("first_run", "anon-ffffffff", t0),
    ev("first_task_qualified", "anon-ffffffff", t0 + 6 * DAY),
    ev("second_task_qualified", "anon-ffffffff", t0 + 8 * DAY),
    // g: no forwarded first_run (consent enabled later); qualified pair
    // alone must enter denominator + numerator.
    ev("first_task_qualified", "anon-gggggggg", t0),
    ev("second_task_qualified", "anon-gggggggg", t0 + 3 * DAY),
    // h: first qualified 2d ago -> qualified-immature, excluded not failure.
    ev("first_task_qualified", "anon-hhhhhhhh", NOW - 2 * DAY),
    ev("second_task_qualified", "anon-hhhhhhhh", NOW - DAY),
    // i: second qualified >7d after first qualified -> eligible, no count.
    ev("first_task_qualified", "anon-iiiiiiii", t0),
    ev("second_task_qualified", "anon-iiiiiiii", t0 + 8 * DAY),
  ];
  const s = aggregateMetrics(events, NOW);
  assert.equal(s.st7.qualifiedEligibleFirstTaskUsers, 3);
  assert.equal(s.st7.qualifiedSecondTask7dUsers, 2);
  assert.equal(s.st7.qualifiedImmatureFirstTaskUsers, 1);
  assert.equal(s.st7.qualifiedRate, 0.6667);
  // Public ingestion accepts the new anchor event (consent-gated client).
  const pub = sanitizePublicMetricBatch([ev("first_task_qualified", "anon-ffffffff", NOW)], NOW);
  assert.equal(pub.accepted.length, 1);
  assert.ok(PUBLIC_METRIC_EVENT_TYPES.includes("first_task_qualified"));
});

test("privacy: consent opt-out signal is never stored", () => {
  assert.equal(sanitizeMetricEvent(ev("visit", "anon-aaaaaaaa", NOW, { consent: false }), NOW), null);
  assert.equal(sanitizeMetricEvent(ev("visit", "anon-aaaaaaaa", NOW, { optOut: true }), NOW), null);
  assert.ok(sanitizeMetricEvent(ev("visit", "anon-aaaaaaaa", NOW, { consent: true }), NOW));
  assert.ok(sanitizeMetricEvent(ev("visit", "anon-aaaaaaaa", NOW), NOW)); // legacy clients, operator flag gates
});

test("privacy: retention window prunes expired, keeps boundary", () => {
  assert.equal(METRICS_RETENTION_DAYS, 400);
  const events = [
    ev("visit", "anon-aaaaaaaa", NOW - 401 * DAY),
    ev("visit", "anon-bbbbbbbb", NOW - 400 * DAY),
    ev("visit", "anon-cccccccc", NOW),
    { type: "visit", anonId: "anon-dddddddd", ts: "junk" },
    null,
  ];
  const { kept, expired } = pruneMetricEvents(events, NOW);
  assert.deepEqual(kept.map((e) => e.anonId), ["anon-bbbbbbbb", "anon-cccccccc"]);
  assert.equal(expired, 3);
  assert.deepEqual(pruneMetricEvents("nope", NOW), { kept: [], expired: 0 });
});

test("privacy: aggregate re-sanitizes stored events and enforces retention", () => {
  const s = aggregateMetrics([
    ev("visit", "anon-aaaaaaaa", NOW - 1825 * DAY), // 5y old: expired, not counted
    ev("visit", "anon-bbbbbbbb", NOW, { utmSource: "jane.doe@example.com", prompt: "secret task" }),
    ev("feedback", "anon-bbbbbbbb", NOW, { rating: 5, category: "call me 555" }),
    ev("visit", "user@example.com", NOW), // PII-shaped id in a poisoned store
    ev("run_finished", "anon-bbbbbbbb", NOW, { outcome: "success" }),
    ev("run_finished", "anon-bbbbbbbb", NOW, { outcome: "success" }), // exact replay
    ev("run_finished", "anon-bbbbbbbb", NOW + 1000, { outcome: "success" }),
  ], NOW);
  assert.equal(s.eventCount, 4);
  assert.equal(s.uniqueUsers, 1);
  assert.equal(s.droppedEvents, 2);
  assert.equal(s.duplicatesDropped, 1);
  assert.deepEqual(s.channels.map((c) => c.source), ["(direct)"]); // poisoned utm never surfaces
  assert.deepEqual(s.feedback.categories, {});
  assert.equal(s.runs.total, 2); // replay does not inflate run counts
  assert.equal(s.retentionDays, 400);
});

test("privacy: per-anon deletion removes only that id, validates id shape", () => {
  const events = [ev("visit", "anon-aaaaaaaa", NOW), ev("visit", "anon-bbbbbbbb", NOW), ev("paid", "anon-aaaaaaaa", NOW)];
  const out = deleteMetricEventsForAnon(events, "anon-aaaaaaaa");
  assert.equal(out.deleted, 2);
  assert.deepEqual(out.kept.map((e) => e.anonId), ["anon-bbbbbbbb"]);
  // Exact-match erasure: a legacy PII-shaped id is erasable, never a wildcard.
  assert.deepEqual(deleteMetricEventsForAnon(events, "user@example.com"), { kept: events, deleted: 0 });
  const poisoned = [...events, ev("visit", "user@example.com", NOW)];
  assert.equal(deleteMetricEventsForAnon(poisoned, "user@example.com").deleted, 1);
  assert.equal(deleteMetricEventsForAnon(poisoned, "").deleted, 0);
  assert.equal(deleteMetricEventsForAnon(poisoned, "x".repeat(129)).deleted, 0);
  assert.deepEqual(deleteMetricEventsForAnon("nope", "anon-aaaaaaaa"), { kept: [], deleted: 0 });
});

test("daemon store: append prunes expired, delete-by-anon erases", async () => {
  const daemon = await import("../public/winkit.mjs");
  const dir = tmp("metrics-privacy-");
  const file = path.join(dir, "metrics.json");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 1, events: [
    ev("visit", "anon-oldoldold", NOW - 500 * DAY),
    ev("visit", "anon-aaaaaaaa", NOW - DAY),
    ev("visit", "anon-bbbbbbbb", NOW - DAY),
  ] }));
  daemon.appendMetricEvents([ev("connect", "anon-aaaaaaaa", NOW)], { file, now: NOW });
  let stored = JSON.parse(fs.readFileSync(file, "utf8")).events;
  assert.equal(stored.some((e) => e.anonId === "anon-oldoldold"), false); // physically pruned
  assert.equal(stored.length, 3);
  assert.deepEqual(daemon.deleteMetricsForAnon("anon-aaaaaaaa", { file, now: NOW }), { deleted: 2 });
  stored = JSON.parse(fs.readFileSync(file, "utf8")).events;
  assert.deepEqual(stored.map((e) => e.anonId), ["anon-bbbbbbbb"]);
  assert.deepEqual(daemon.deleteMetricsForAnon("anon-aaaaaaaa", { file, now: NOW }), { deleted: 0 }); // idempotent
  assert.deepEqual(daemon.deleteMetricsForAnon("user@example.com", { file, now: NOW }), { deleted: 0 }); // exact-match, unknown id
  assert.throws(() => daemon.deleteMetricsForAnon("", { file, now: NOW }), /anonId/);
  assert.throws(() => daemon.deleteMetricsForAnon("anon-ephemeral", { file, now: NOW, publicOnly: true }), /anonId/); // shared bucket not publicly erasable
});

test("privacy: opt-out encodings + batch-level opt-out + reserved shared id rejected", () => {
  for (const extra of [{ consent: "false" }, { consent: 0 }, { optOut: "true" }, { optOut: 1 }, { doNotTrack: "1" }]) {
    assert.equal(sanitizeMetricEvent(ev("visit", "anon-aaaaaaaa", NOW, extra), NOW), null, JSON.stringify(extra));
  }
  assert.ok(sanitizeMetricEvent(ev("visit", "anon-aaaaaaaa", NOW, { consent: "true" }), NOW));
  const batch = sanitizeMetricBatch({ consent: false, events: [ev("visit", "anon-aaaaaaaa", NOW)] }, NOW);
  assert.deepEqual(batch, { accepted: [], rejected: 1 });
  const pub = sanitizePublicMetricBatch({ optOut: "yes", events: [ev("visit", "anon-aaaaaaaa", NOW)] }, NOW);
  assert.deepEqual(pub, { accepted: [], rejected: 1 });
  assert.equal(sanitizeMetricEvent(ev("visit", "anon-ephemeral", NOW), NOW), null);
});

test("privacy: public ingestion rejects backdated history fabrication", () => {
  const batch = sanitizePublicMetricBatch([
    ev("first_run", "anon-aaaaaaaa", NOW - 30 * DAY),
    ev("second_task", "anon-aaaaaaaa", NOW - 29 * DAY),
    ev("visit", "anon-aaaaaaaa", NOW - DAY),
  ], NOW);
  assert.deepEqual(batch.accepted.map((e) => e.type), ["visit"]);
  assert.equal(batch.rejected, 2);
  // Authenticated backfill keeps the retention window.
  assert.equal(sanitizeMetricBatch([ev("first_run", "anon-aaaaaaaa", NOW - 30 * DAY)], NOW).accepted.length, 1);
});

test("daemon store: cleaning on rejected traffic, summary-off prune, dedupe, public caps", async () => {
  const daemon = await import("../public/winkit.mjs");
  const dir = tmp("metrics-clean-");
  const file = path.join(dir, "metrics.json");
  fs.mkdirSync(dir, { recursive: true });
  const seed = () => fs.writeFileSync(file, JSON.stringify({ version: 1, events: [
    ev("visit", "anon-oldoldold", NOW - 500 * DAY), // expired
    ev("visit", "user@example.com", NOW), // poisoned PII id
    ev("visit", "anon-ephemeral", NOW), // reserved shared bucket
    ev("visit", "anon-aaaaaaaa", NOW - DAY),
    ev("visit", "anon-aaaaaaaa", NOW - DAY), // exact replay
  ] }));
  const stored = () => JSON.parse(fs.readFileSync(file, "utf8")).events;

  seed();
  // All-rejected (opt-out) traffic still physically cleans the store.
  assert.deepEqual(daemon.appendPublicMetricEvents({ consent: false, events: [ev("visit", "anon-bbbbbbbb", NOW)] }, { file, now: NOW }),
    { accepted: 0, rejected: 1 });
  assert.deepEqual(stored().map((e) => e.anonId), ["anon-aaaaaaaa"]);

  seed();
  // Summary with collection OFF still prunes on disk (no resurrection).
  const off = daemon.metricsSummary({ file, now: NOW, env: {} });
  assert.equal(off.enabled, false);
  assert.deepEqual(stored().map((e) => e.anonId), ["anon-aaaaaaaa"]);

  // Exact replay of a stored event is rejected, not double-stored.
  assert.deepEqual(daemon.appendMetricEvents([ev("visit", "anon-aaaaaaaa", NOW - DAY)], { file, now: NOW }),
    { accepted: 0, rejected: 1 });
  assert.equal(stored().length, 1);

  // Public per-anon cap: 50 stored events for one id, further public
  // events for that id are rejected (funnel legit volume is far below).
  const many = Array.from({ length: 50 }, (_, i) => ev("visit", "anon-floodflood", NOW - i * 1000));
  fs.writeFileSync(file, JSON.stringify({ version: 1, events: many }));
  assert.deepEqual(daemon.appendPublicMetricEvents([ev("connect", "anon-floodflood", NOW)], { file, now: NOW }),
    { accepted: 0, rejected: 1 });
  assert.equal(stored().length, 50);
});

test("aggregate: client_error counts/users/categories surfaced, poisoned category dropped", () => {
  const t0 = NOW - DAY;
  const s = aggregateMetrics([
    ev("visit", "anon-aaaaaaaa", t0),
    ev("visit", "anon-bbbbbbbb", t0),
    ev("client_error", "anon-aaaaaaaa", t0 + 1000, { category: "script_error" }),
    ev("client_error", "anon-aaaaaaaa", t0 + 2000, { category: "script_error" }),
    ev("client_error", "anon-bbbbbbbb", t0 + 3000, { category: "resource_error" }),
    ev("client_error", "anon-cccccccc", t0 + 4000, { category: "evil_category" }),
  ], NOW);
  assert.equal(s.clientErrors.total, 3);
  assert.equal(s.clientErrors.users, 2);
  assert.deepEqual(s.clientErrors.categories, { script_error: 2, unhandled_rejection: 0, resource_error: 1 });
  assert.equal(s.clientErrors.rateFromVisit, 1);
  const empty = aggregateMetrics([], NOW);
  assert.deepEqual(empty.clientErrors, {
    total: 0, users: 0,
    categories: { script_error: 0, unhandled_rejection: 0, resource_error: 0 },
    rateFromVisit: null,
  });
});
