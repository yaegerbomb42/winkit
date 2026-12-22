// Step 78 — Observability platform core (design-only, honestly unwired).
//
// Gap this closes: grep observability/errorBudget/alerting/burnRate = 0 on
// main. telemetry-journal.mjs stores per-user events and shared/metrics.mjs
// aggregates the funnel, but nothing turned run telemetry into bounded
// aggregates, SLO error budgets, burn-rate alerts, or a redacted support
// diagnostics bundle — the pieces that make "is it healthy, and how much
// budget is left" answerable without collecting task text or PII.
//
// Pure in-memory library core: no route, no persistence, no network. Wiring
// (daemon record() call sites, operator diagnostics route, dashboard) is a
// follow-up slice. Caller contract: `actor` for diagnostics()/snapshot()/
// restore() MUST come from an authenticated operator session (step 74),
// never from request body; snapshot/restore are operator-only (snapshots
// carry series labels + dedupe ids). Collection is opt-in: a disabled
// collector retains nothing and says so.
//
// Privacy by construction: series names and label keys/values are allowlist
// slugs only (no emails, no free text, no secrets — values the step-61
// redactor would touch are rejected, not stored); actor ids are hashed in
// audit/bundle; there is no field that can carry task text.
//
// Honesty rules: insufficient data is UNCERTAIN, never fake green; future
// timestamps beyond skew are clock anomalies (rejected + counted); stale
// events are dropped + counted; cardinality overflow drops new series and
// counts them; p95 is a fixed-histogram estimate labeled p95Approx.
import { createHash } from "node:crypto";
import { redactString, redactValue } from "../../shared/redact.mjs";

export const OBS_LIMITS = Object.freeze({
  maxSeries: 512,
  maxLabelsPerSeries: 6,
  maxMinuteBuckets: 360,        // 6h at 1m resolution
  maxHourBuckets: 720,          // 30d at 1h resolution
  maxEventIds: 20000,           // dedupe window (FIFO eviction)
  maxAuditEntries: 1000,
  maxRulesPerEval: 64,
  minSamplesForBudget: 100,     // below this a budget/alert is UNCERTAIN
  maxWindowMs: 30 * 24 * 3600000,
  retentionMs: 30 * 24 * 3600000,
  futureSkewMs: 5 * 60000,
  maxValueMs: 7 * 24 * 3600000,
});

// Fixed latency histogram edges (ms); p95 reads the bucket the 95th
// percentile lands in — bounded memory, honest approximation.
export const LATENCY_EDGES_MS = Object.freeze([10, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000, 60000]);
const LABEL_KEYS = new Set(["component", "outcome", "provider_class", "route_class", "tier", "region"]);
const OUTCOMES = new Set(["success", "error", "uncertain", "stopped"]);
const SERIES_RE = /^[a-z][a-z0-9_.-]{0,63}$/;
const LABEL_VALUE_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MINUTE = 60000, HOUR = 3600000;

export class ObsError extends Error {
  constructor(code, message) { super(message || code); this.code = code; }
}
const fail = (code, msg) => { throw new ObsError(code, msg); };
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const isInt = (n) => Number.isSafeInteger(n);

function validSeries(s) {
  if (typeof s !== "string" || !SERIES_RE.test(s)) fail("invalid_series");
  return s;
}
function validLabels(labels) {
  if (labels === undefined) return {};
  if (!labels || typeof labels !== "object" || Array.isArray(labels)) fail("invalid_label");
  const keys = Object.keys(labels);
  if (keys.length > OBS_LIMITS.maxLabelsPerSeries) fail("invalid_label");
  const out = {};
  for (const k of keys.sort()) {
    if (!LABEL_KEYS.has(k)) fail("invalid_label", `label key not allowlisted: ${k}`);
    const v = labels[k];
    if (typeof v !== "string" || !LABEL_VALUE_RE.test(v) || redactString(v) !== v) fail("invalid_label");
    out[k] = v;
  }
  return out;
}
function validWindow(w) {
  if (!isInt(w) || w <= 0 || w > OBS_LIMITS.maxWindowMs) fail("invalid_window");
  return w;
}
function validSlo(bps) {
  if (!isInt(bps) || bps < 9000 || bps > 9999) fail("invalid_slo"); // 90.00%..99.99%
  return bps;
}
const emptyBucket = (start) => ({ start, count: 0, errors: 0, uncertain: 0, valueCount: 0, valueSumMs: 0, hist: new Array(LATENCY_EDGES_MS.length + 1).fill(0) });
function histIndex(ms) {
  for (let i = 0; i < LATENCY_EDGES_MS.length; i++) if (ms <= LATENCY_EDGES_MS[i]) return i;
  return LATENCY_EDGES_MS.length;
}

export class Observability {
  constructor({ now = Date.now, enabled = true, maxSeries = OBS_LIMITS.maxSeries } = {}) {
    if (!isInt(maxSeries) || maxSeries < 1 || maxSeries > OBS_LIMITS.maxSeries) fail("invalid_config");
    this.now = now;
    this.enabled = enabled === true;
    this.maxSeries = maxSeries;
    this.series = new Map(); // key -> {name, labels, minuteBuckets:[], hourBuckets:[]}
    this.eventIds = new Map(); // id -> true, insertion-ordered for FIFO eviction
    this.counters = { recorded: 0, duplicates: 0, droppedSeries: 0, clockAnomalies: 0, staleDropped: 0, optOutDropped: 0 };
    this.auditLog = [];
    this.auditTip = "0".repeat(64);
  }

  setEnabled(on) { this.enabled = on === true; return this.enabled; }

  #audit(kind, actorHash, detail) {
    const entry = { at: this.now(), kind, actor: actorHash || null, detail: detail || null, prev: this.auditTip };
    entry.hash = sha256(JSON.stringify(entry));
    this.auditTip = entry.hash;
    this.auditLog.push(entry);
    if (this.auditLog.length > OBS_LIMITS.maxAuditEntries) this.auditLog.splice(0, this.auditLog.length - OBS_LIMITS.maxAuditEntries);
    return entry;
  }
  audit() { return structuredClone(this.auditLog); }
  stats() {
    return { enabled: this.enabled, series: this.series.size, eventIds: this.eventIds.size, ...this.counters };
  }

  #prune(s, nowMs) {
    const mCut = nowMs - OBS_LIMITS.maxMinuteBuckets * MINUTE;
    const hCut = nowMs - OBS_LIMITS.retentionMs;
    while (s.minuteBuckets.length && s.minuteBuckets[0].start < mCut) s.minuteBuckets.shift();
    while (s.hourBuckets.length && s.hourBuckets[0].start < hCut) s.hourBuckets.shift();
  }
  #bucket(list, start, cap) {
    let b = list.length && list[list.length - 1].start === start ? list[list.length - 1]
      : list.find((x) => x.start === start);
    if (!b) {
      b = emptyBucket(start);
      let i = list.length;
      while (i > 0 && list[i - 1].start > start) i--;
      list.splice(i, 0, b);
      while (list.length > cap) list.shift();
    }
    return b;
  }

  record({ series, labels, outcome, valueMs, eventId, at } = {}) {
    const name = validSeries(series);
    const cleanLabels = validLabels(labels);
    if (outcome !== undefined && !OUTCOMES.has(outcome)) fail("invalid_outcome");
    if (valueMs !== undefined && (!Number.isFinite(valueMs) || valueMs < 0 || valueMs > OBS_LIMITS.maxValueMs)) fail("invalid_value");
    if (eventId !== undefined && (typeof eventId !== "string" || !ID_RE.test(eventId))) fail("invalid_event_id");
    if (at !== undefined && !Number.isFinite(at)) fail("invalid_timestamp");
    if (!this.enabled) { this.counters.optOutDropped++; return { recorded: false, reason: "opt_out" }; }
    const nowMs = this.now();
    const ts = at === undefined ? nowMs : at;
    if (ts > nowMs + OBS_LIMITS.futureSkewMs) { this.counters.clockAnomalies++; return { recorded: false, reason: "clock_anomaly" }; }
    if (ts < nowMs - OBS_LIMITS.retentionMs) { this.counters.staleDropped++; return { recorded: false, reason: "stale" }; }
    if (eventId !== undefined) {
      if (this.eventIds.has(eventId)) { this.counters.duplicates++; return { recorded: false, reason: "duplicate" }; }
    }
    const key = name + "|" + Object.entries(cleanLabels).map(([k, v]) => `${k}=${v}`).join(",");
    let s = this.series.get(key);
    if (!s) {
      if (this.series.size >= this.maxSeries) { this.counters.droppedSeries++; return { recorded: false, reason: "cardinality_cap" }; }
      s = { name, labels: cleanLabels, minuteBuckets: [], hourBuckets: [] };
      this.series.set(key, s);
    }
    if (eventId !== undefined) {
      this.eventIds.set(eventId, true);
      while (this.eventIds.size > OBS_LIMITS.maxEventIds) this.eventIds.delete(this.eventIds.keys().next().value);
    }
    const effectiveOutcome = outcome || cleanLabels.outcome || "success";
    for (const [list, size, cap] of [[s.minuteBuckets, MINUTE, OBS_LIMITS.maxMinuteBuckets], [s.hourBuckets, HOUR, OBS_LIMITS.maxHourBuckets]]) {
      const b = this.#bucket(list, Math.floor(ts / size) * size, cap);
      b.count++;
      if (effectiveOutcome === "error") b.errors++;
      if (effectiveOutcome === "uncertain") b.uncertain++;
      if (valueMs !== undefined) { b.valueCount++; b.valueSumMs += valueMs; b.hist[histIndex(valueMs)]++; }
    }
    this.#prune(s, nowMs);
    this.counters.recorded++;
    return { recorded: true };
  }

  // Aggregate all label variants of a series name over a window. Windows
  // <= 6h read minute buckets; longer windows read hour buckets.
  query({ series, windowMs } = {}) {
    const name = validSeries(series);
    validWindow(windowMs);
    const nowMs = this.now();
    const useMinute = windowMs <= OBS_LIMITS.maxMinuteBuckets * MINUTE;
    const size = useMinute ? MINUTE : HOUR;
    const from = nowMs - windowMs;
    let total = 0, errors = 0, uncertain = 0, valueCount = 0, valueSumMs = 0;
    const hist = new Array(LATENCY_EDGES_MS.length + 1).fill(0);
    for (const s of this.series.values()) {
      if (s.name !== name) continue;
      for (const b of useMinute ? s.minuteBuckets : s.hourBuckets) {
        if (b.start + size <= from || b.start > nowMs) continue;
        total += b.count; errors += b.errors; uncertain += b.uncertain;
        valueCount += b.valueCount; valueSumMs += b.valueSumMs;
        for (let i = 0; i < hist.length; i++) hist[i] += b.hist[i];
      }
    }
    let p95Ms = null;
    if (valueCount > 0) {
      const target = Math.ceil(0.95 * valueCount);
      let seen = 0;
      for (let i = 0; i < hist.length; i++) {
        seen += hist[i];
        if (seen >= target) { p95Ms = i < LATENCY_EDGES_MS.length ? LATENCY_EDGES_MS[i] : OBS_LIMITS.maxValueMs; break; }
      }
    }
    return {
      series: name, windowMs, resolution: useMinute ? "minute" : "hour",
      total, errors, uncertain,
      errorRate: total ? errors / total : null,
      uncertainRate: total ? uncertain / total : null,
      meanMs: valueCount ? valueSumMs / valueCount : null,
      p95Ms, p95Approx: true,
    };
  }

  errorBudget({ series, sloBps, windowMs } = {}) {
    validSlo(sloBps);
    const q = this.query({ series, windowMs });
    const allowedRate = (10000 - sloBps) / 10000;
    if (q.total < OBS_LIMITS.minSamplesForBudget) {
      return { series: q.series, sloBps, windowMs, state: "uncertain", reason: "insufficient_data",
        total: q.total, errors: q.errors, minSamples: OBS_LIMITS.minSamplesForBudget,
        errorRate: q.errorRate, burnRate: null, budgetRemainingRatio: null };
    }
    const burnRate = q.errorRate / allowedRate;
    const budgetRemainingRatio = 1 - burnRate;
    const state = budgetRemainingRatio <= 0 ? "exhausted" : burnRate > 1 ? "burning" : "ok";
    return { series: q.series, sloBps, windowMs, state, reason: null,
      total: q.total, errors: q.errors, errorRate: q.errorRate,
      allowedErrorRate: allowedRate, burnRate, budgetRemainingRatio };
  }

  // Multi-window burn-rate alerts (Google SRE shape): firing needs the fast
  // window burning hard AND the slow window confirming; slow-only is a
  // warning. Thin data in either window is UNCERTAIN, never ok.
  evaluateAlerts(rules) {
    if (!Array.isArray(rules) || rules.length > OBS_LIMITS.maxRulesPerEval) fail("invalid_rule");
    return rules.map((r) => {
      if (!r || typeof r !== "object" || typeof r.id !== "string" || !ID_RE.test(r.id)) fail("invalid_rule");
      validSeries(r.series); validSlo(r.sloBps);
      validWindow(r.fastWindowMs); validWindow(r.slowWindowMs);
      if (!Number.isFinite(r.fastBurn) || r.fastBurn <= 0 || !Number.isFinite(r.slowBurn) || r.slowBurn <= 0
        || r.fastWindowMs >= r.slowWindowMs) fail("invalid_rule");
      const fast = this.errorBudget({ series: r.series, sloBps: r.sloBps, windowMs: r.fastWindowMs });
      const slow = this.errorBudget({ series: r.series, sloBps: r.sloBps, windowMs: r.slowWindowMs });
      let state;
      if (fast.state === "uncertain" || slow.state === "uncertain") state = "uncertain";
      else if (fast.burnRate >= r.fastBurn && slow.burnRate >= r.slowBurn) state = "firing";
      else if (slow.burnRate >= r.slowBurn) state = "warning";
      else state = "ok";
      return { id: r.id, series: r.series, state, fastBurnRate: fast.burnRate, slowBurnRate: slow.burnRate,
        fastTotal: fast.total, slowTotal: slow.total };
    });
  }

  // Redacted support bundle: aggregate-only, actor hashed, every string
  // passed through the step-61 redactor as defense in depth.
  diagnostics({ actor, sloBps = 9900, windowMs = 24 * HOUR } = {}) {
    if (typeof actor !== "string" || !ID_RE.test(actor)) fail("invalid_actor");
    validSlo(sloBps); validWindow(windowMs);
    const names = [...new Set([...this.series.values()].map((s) => s.name))].sort();
    const series = names.map((name) => ({
      ...this.query({ series: name, windowMs }),
      budget: this.errorBudget({ series: name, sloBps, windowMs }),
      labelVariants: [...this.series.values()].filter((s) => s.name === name).map((s) => s.labels),
    }));
    const entry = this.#audit("diagnostics_export", sha256(actor).slice(0, 32), `series=${names.length}`);
    return redactValue({
      version: 1, generatedAt: this.now(), enabled: this.enabled,
      actorHash: sha256(actor).slice(0, 32),
      series, ...this.counters, seriesCount: this.series.size,
      auditTip: entry.hash,
    });
  }

  snapshot() {
    const body = {
      version: 1, enabled: this.enabled, maxSeries: this.maxSeries,
      series: [...this.series.values()].map((s) => structuredClone(s)),
      eventIds: [...this.eventIds.keys()],
      counters: { ...this.counters },
      auditLog: structuredClone(this.auditLog), auditTip: this.auditTip,
    };
    this.#audit("snapshot", null, `series=${body.series.length}`);
    return { ...structuredClone(body), integrity: sha256(JSON.stringify(body)) };
  }

  restore(snap) {
    if (!snap || typeof snap !== "object" || snap.version !== 1
      || !Array.isArray(snap.series) || !Array.isArray(snap.eventIds)
      || typeof snap.integrity !== "string") fail("invalid_snapshot");
    const { integrity, ...body } = snap;
    if (sha256(JSON.stringify(body)) !== integrity) fail("snapshot_integrity");
    // Validate fully before touching live state (atomic restore).
    if (body.series.length > OBS_LIMITS.maxSeries || body.eventIds.length > OBS_LIMITS.maxEventIds) fail("invalid_snapshot");
    const series = new Map();
    for (const s of body.series) {
      validSeries(s?.name); const labels = validLabels(s.labels);
      if (!Array.isArray(s.minuteBuckets) || !Array.isArray(s.hourBuckets)
        || s.minuteBuckets.length > OBS_LIMITS.maxMinuteBuckets
        || s.hourBuckets.length > OBS_LIMITS.maxHourBuckets) fail("invalid_snapshot");
      for (const b of [...s.minuteBuckets, ...s.hourBuckets]) {
        if (!b || !isInt(b.start) || !isInt(b.count) || b.count < 0 || !isInt(b.errors) || b.errors < 0
          || b.errors > b.count || !Array.isArray(b.hist) || b.hist.length !== LATENCY_EDGES_MS.length + 1
          || b.hist.some((n) => !isInt(n) || n < 0)) fail("invalid_snapshot");
      }
      const key = s.name + "|" + Object.entries(labels).map(([k, v]) => `${k}=${v}`).join(",");
      if (series.has(key)) fail("invalid_snapshot");
      series.set(key, structuredClone({ name: s.name, labels, minuteBuckets: s.minuteBuckets, hourBuckets: s.hourBuckets }));
    }
    for (const id of body.eventIds) if (typeof id !== "string" || !ID_RE.test(id)) fail("invalid_snapshot");
    if (!body.counters || Object.values(body.counters).some((n) => !isInt(n) || n < 0)) fail("invalid_snapshot");
    this.enabled = body.enabled === true;
    this.maxSeries = isInt(body.maxSeries) && body.maxSeries >= 1 && body.maxSeries <= OBS_LIMITS.maxSeries ? body.maxSeries : OBS_LIMITS.maxSeries;
    this.series = series;
    this.eventIds = new Map(body.eventIds.map((id) => [id, true]));
    this.counters = { recorded: 0, duplicates: 0, droppedSeries: 0, clockAnomalies: 0, staleDropped: 0, optOutDropped: 0, ...body.counters };
    this.auditLog = Array.isArray(body.auditLog) ? structuredClone(body.auditLog).slice(-OBS_LIMITS.maxAuditEntries) : [];
    this.auditTip = typeof body.auditTip === "string" ? body.auditTip : "0".repeat(64);
    this.#audit("restore", null, `series=${series.size}`);
    return { restored: true, series: series.size };
  }
}
