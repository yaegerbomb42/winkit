/* Step 78 observability platform core.
   Failing-first: server/winkit/daemon/platform/observability.mjs did not
   exist before this lane (grep observability/errorBudget/alerting/burnRate
   = 0 on main; telemetry-journal stores per-user events and shared/metrics
   aggregates the funnel, but nothing aggregates bounded run telemetry into
   error budgets, burn-rate alerts, or a redacted support bundle).
   Run: node --test tests/observability.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { Observability, ObsError, OBS_LIMITS } from "../server/winkit/daemon/platform/observability.mjs";

const code = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof ObsError, String(e)); return e.code; } assert.fail("expected throw"); };
function obs(over = {}) {
  let t = 1700000000000;
  const o = new Observability({ now: () => t, ...over });
  return { o, advance: (ms) => { t += ms; }, now: () => t };
}
const rec = (o, over = {}) => o.record({ series: "run.finished", labels: { component: "daemon", outcome: "success" }, ...over });
const HOUR = 3600000;

test("limits frozen; series/label allowlist rejects PII, secrets, prototype keys", () => {
  assert.ok(Object.isFrozen(OBS_LIMITS));
  const { o } = obs();
  for (const series of ["", "Run Finished", "../evil", "a".repeat(65), 3, null, "__proto__"])
    assert.equal(code(() => rec(o, { series })), "invalid_series", String(series));
  assert.equal(code(() => rec(o, { labels: { email: "a@b.com" } })), "invalid_label");
  assert.equal(code(() => rec(o, { labels: { component: "user@example.com" } })), "invalid_label");
  assert.equal(code(() => rec(o, { labels: { component: "sk-proj-abcdefghijklmnopqrstuvwxyz0123456789" } })), "invalid_label");
  assert.equal(code(() => rec(o, { labels: { constructor: "x" } })), "invalid_label");
  assert.equal(code(() => rec(o, { labels: { component: "has space" } })), "invalid_label");
  assert.equal(code(() => rec(o, { valueMs: -1 })), "invalid_value");
  assert.equal(code(() => rec(o, { valueMs: NaN })), "invalid_value");
  assert.equal(code(() => rec(o, { outcome: "maybe" })), "invalid_outcome");
  assert.equal(o.stats().series, 0); // nothing retained from rejects
});

test("opt-in: disabled collector retains nothing and says so", () => {
  const { o } = obs({ enabled: false });
  assert.deepEqual(rec(o), { recorded: false, reason: "opt_out" });
  assert.equal(o.stats().series, 0);
  o.setEnabled(true);
  assert.equal(rec(o).recorded, true);
  o.setEnabled(false);
  assert.equal(rec(o).recorded, false);
  assert.equal(o.query({ series: "run.finished", windowMs: HOUR }).total, 1); // prior data kept, not silently wiped
});

test("cardinality cap: new series beyond cap dropped + counted, existing still record", () => {
  const { o } = obs({ maxSeries: 3 });
  for (const c of ["a", "b", "c"]) assert.equal(rec(o, { labels: { component: c } }).recorded, true);
  assert.deepEqual(rec(o, { labels: { component: "d" } }), { recorded: false, reason: "cardinality_cap" });
  assert.equal(rec(o, { labels: { component: "a" } }).recorded, true);
  const s = o.stats();
  assert.equal(s.series, 3); assert.equal(s.droppedSeries, 1);
});

test("eventId dedupe: exactly-once within bounded id window", () => {
  const { o } = obs();
  assert.equal(rec(o, { eventId: "evt-1" }).recorded, true);
  assert.deepEqual(rec(o, { eventId: "evt-1" }), { recorded: false, reason: "duplicate" });
  assert.equal(rec(o, { eventId: "evt-2" }).recorded, true);
  assert.equal(o.query({ series: "run.finished", windowMs: HOUR }).total, 2);
  assert.equal(code(() => rec(o, { eventId: "x".repeat(200) })), "invalid_event_id");
});

test("query aggregates count/errors/latency histogram; window excludes old buckets", () => {
  const { o, advance } = obs();
  for (let i = 0; i < 90; i++) rec(o, { valueMs: 100 });
  for (let i = 0; i < 10; i++) rec(o, { labels: { component: "daemon", outcome: "error" }, valueMs: 5000 });
  const q = o.query({ series: "run.finished", windowMs: HOUR });
  assert.equal(q.total, 100); assert.equal(q.errors, 10); assert.equal(q.errorRate, 0.1);
  assert.ok(q.p95Ms >= 100 && q.p95Ms <= 10000, String(q.p95Ms)); // histogram estimate, bounded
  assert.equal(q.p95Approx, true);
  advance(2 * HOUR);
  assert.equal(o.query({ series: "run.finished", windowMs: HOUR }).total, 0);
  assert.equal(o.query({ series: "run.finished", windowMs: 24 * HOUR }).total, 100); // hour buckets retain
  assert.equal(code(() => o.query({ series: "run.finished", windowMs: -1 })), "invalid_window");
  assert.equal(code(() => o.query({ series: "run.finished", windowMs: 365 * 24 * HOUR })), "invalid_window");
});

test("error budget: insufficient data is UNCERTAIN, never fake green", () => {
  const { o } = obs();
  const empty = o.errorBudget({ series: "run.finished", sloBps: 9990, windowMs: 24 * HOUR });
  assert.equal(empty.state, "uncertain"); assert.equal(empty.reason, "insufficient_data");
  for (let i = 0; i < 10; i++) rec(o);
  assert.equal(o.errorBudget({ series: "run.finished", sloBps: 9990, windowMs: 24 * HOUR }).state, "uncertain");
  assert.equal(code(() => o.errorBudget({ series: "run.finished", sloBps: 10000, windowMs: HOUR })), "invalid_slo");
  assert.equal(code(() => o.errorBudget({ series: "run.finished", sloBps: 99.5, windowMs: HOUR })), "invalid_slo");
});

test("error budget math: burn rate + remaining are deterministic", () => {
  const { o } = obs();
  // 10000 events, 10 errors = 0.1% error rate; SLO 99.9% allows 0.1% -> burn 1, budget exactly spent
  for (let i = 0; i < 9990; i++) rec(o, { eventId: `s-${i}` });
  for (let i = 0; i < 10; i++) rec(o, { labels: { component: "daemon", outcome: "error" }, eventId: `e-${i}` });
  const b = o.errorBudget({ series: "run.finished", sloBps: 9990, windowMs: 24 * HOUR });
  assert.equal(b.total, 10000); assert.equal(b.errors, 10);
  assert.ok(Math.abs(b.burnRate - 1) < 1e-9, String(b.burnRate));
  assert.ok(Math.abs(b.budgetRemainingRatio - 0) < 1e-9, String(b.budgetRemainingRatio));
  assert.equal(b.state, "exhausted");
  const loose = o.errorBudget({ series: "run.finished", sloBps: 9900, windowMs: 24 * HOUR });
  assert.ok(Math.abs(loose.burnRate - 0.1) < 1e-9);
  assert.equal(loose.state, "ok");
});

test("burn-rate alerts: fast burn fires, slow burn warns, thin data uncertain", () => {
  const { o, advance } = obs();
  const rule = { id: "run-slo", series: "run.finished", sloBps: 9900, fastWindowMs: HOUR, slowWindowMs: 6 * HOUR, fastBurn: 4, slowBurn: 1 };
  assert.equal(o.evaluateAlerts([rule])[0].state, "uncertain"); // no data != ok
  for (let i = 0; i < 500; i++) rec(o, { eventId: `a-${i}` });
  assert.equal(o.evaluateAlerts([rule])[0].state, "ok");
  advance(2 * HOUR); // fresh hour: 50% errors -> burn 50x on 1% budget
  for (let i = 0; i < 100; i++) rec(o, { eventId: `b-${i}` });
  for (let i = 0; i < 100; i++) rec(o, { labels: { component: "daemon", outcome: "error" }, eventId: `c-${i}` });
  const a = o.evaluateAlerts([rule])[0];
  assert.equal(a.state, "firing"); assert.ok(a.fastBurnRate > 4);
  assert.equal(code(() => o.evaluateAlerts([{ ...rule, fastBurn: 0 }])), "invalid_rule");
  assert.equal(code(() => o.evaluateAlerts([{ ...rule, id: "x".repeat(200) }])), "invalid_rule");
  assert.equal(code(() => o.evaluateAlerts("nope")), "invalid_rule");
});

test("clock anomaly: future events rejected+counted, stale events counted not bucketed", () => {
  const { o, now } = obs();
  assert.deepEqual(rec(o, { at: now() + 10 * 60000 }), { recorded: false, reason: "clock_anomaly" });
  assert.deepEqual(rec(o, { at: now() - 40 * 24 * HOUR }), { recorded: false, reason: "stale" });
  assert.equal(rec(o, { at: now() - 60000 }).recorded, true); // small lateness ok
  const s = o.stats();
  assert.equal(s.clockAnomalies, 1); assert.equal(s.staleDropped, 1);
  assert.equal(code(() => rec(o, { at: NaN })), "invalid_timestamp");
});

test("diagnostics bundle: redacted, bounded, no label values beyond slugs, truncation honest", () => {
  const { o } = obs({ maxSeries: 2 });
  rec(o); rec(o, { labels: { component: "api", outcome: "error" } });
  rec(o, { labels: { component: "dropped" } });
  const bundle = o.diagnostics({ actor: "operator-1", sloBps: 9900 });
  const text = JSON.stringify(bundle);
  assert.ok(!text.includes("operator-1"), "actor hashed, not raw");
  assert.equal(bundle.series.length, 1); // one series name…
  assert.equal(bundle.series[0].labelVariants.length, 2); // …two label variants
  assert.equal(bundle.seriesCount, 2);
  assert.equal(bundle.droppedSeries, 1);
  assert.ok(bundle.generatedAt > 0 && bundle.version === 1);
  assert.ok(bundle.auditTip && /^[0-9a-f]{64}$/.test(bundle.auditTip));
  assert.equal(code(() => o.diagnostics({ actor: "" })), "invalid_actor");
  assert.equal(code(() => o.diagnostics({})), "invalid_actor");
});

test("snapshot/restore: integrity, deep-copy, atomic validation, audit chained", () => {
  const { o, advance } = obs();
  for (let i = 0; i < 200; i++) rec(o, { eventId: `s-${i}`, valueMs: 50 });
  const snap = o.snapshot();
  snap.series[0].minuteBuckets[0].count = 999999; // mutating snapshot must not affect live state
  assert.equal(o.query({ series: "run.finished", windowMs: HOUR }).total, 200);
  const snap2 = o.snapshot();
  const { o: o2 } = obs();
  o2.restore(snap2);
  assert.equal(o2.query({ series: "run.finished", windowMs: HOUR }).total, 200);
  assert.equal(rec(o2, { eventId: "s-0" }).reason, "duplicate"); // dedupe survives restore
  const tampered = o.snapshot();
  tampered.series[0].labels.component = "evil";
  assert.equal(code(() => o2.restore(tampered)), "snapshot_integrity");
  assert.equal(o2.query({ series: "run.finished", windowMs: HOUR }).total, 200); // atomic: unchanged
  assert.equal(code(() => o2.restore(null)), "invalid_snapshot");
  assert.equal(code(() => o2.restore({ version: 99 })), "invalid_snapshot");
  advance(HOUR);
  assert.ok(o.audit().length >= 1);
  assert.ok(o.audit().every((e) => /^[0-9a-f]{64}$/.test(e.hash)));
});

test("retention: buckets older than retention pruned, series count bounded", () => {
  const { o, advance } = obs();
  rec(o);
  advance(31 * 24 * HOUR);
  rec(o); // triggers prune
  assert.equal(o.query({ series: "run.finished", windowMs: 30 * 24 * HOUR }).total, 1);
  const snap = o.snapshot();
  assert.ok(snap.series[0].hourBuckets.length <= OBS_LIMITS.maxHourBuckets);
  assert.ok(snap.series[0].minuteBuckets.length <= OBS_LIMITS.maxMinuteBuckets);
});
