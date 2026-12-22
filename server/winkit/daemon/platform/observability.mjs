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
// restore() is REQUIRED and MUST come from an authenticated operator
// session (step 74), never from request body; snapshot/restore are
// operator-only (snapshots carry series labels + dedupe ids). Snapshot
// integrity is an unkeyed hash: it detects corruption, NOT forgery —
// restore() input must already be trusted operator material, and restore
// fully re-validates every field before touching live state regardless.
// Collection is opt-in: a disabled collector retains nothing and says so.
//
// Privacy by construction: series names and label keys/values are allowlist
// slugs only (no emails, no free text, no secrets — values the step-61
// redactor would touch are rejected, not stored); actor ids are hashed in
// audit/bundle; there is no field that can carry task text. A slug is not
// automatically non-sensitive (a high-entropy id is a valid slug), so
// callers must pass low-cardinality classes, never per-user/per-run ids,
// as label values; the series cap bounds the damage if they do.
//
// Honesty rules: insufficient data is UNCERTAIN, never fake green; future
// timestamps beyond skew are clock anomalies (rejected + counted); stale
// events are dropped + counted; cardinality overflow drops new series and
// counts them (expired series are swept first, so a junk-label spray does
// not consume the cap forever); an event whose hour bucket would be
// evicted on insert is dropped + counted, never reported recorded; p95 is
// a fixed-histogram estimate labeled p95Approx, and null when the 95th
// percentile lands in the overflow bucket (beyond the histogram) rather
// than a fabricated max. Query windows include whole buckets that overlap
// the window, so a window can over-count by up to one bucket at its edge.
// evaluateAlerts is stateless: no cooldown/hysteresis — the caller owns
// notification dedupe so threshold flapping cannot storm from here.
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
const HEX32_RE = /^[0-9a-f]{32}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const MINUTE = 60000, HOUR = 3600000;
const MAX_BUCKET_COUNT = 1e12; // restore sanity cap; keeps totals finite
const COUNTER_KEYS = ["recorded", "duplicates", "droppedSeries", "clockAnomalies", "staleDropped", "optOutDropped", "evictedDropped"];
const emptyCounters = () => Object.fromEntries(COUNTER_KEYS.map((k) => [k, 0]));
const pickCounters = (c) => Object.fromEntries(COUNTER_KEYS.map((k) => [k, c[k] || 0]));

export class ObsError extends Error {
  constructor(code, message) { super(message || code); this.code = code; }
}
const fail = (code, msg) => { throw new ObsError(code, msg); };
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const isInt = (n) => Number.isSafeInteger(n);
const byLocale = (a, b) => a.localeCompare(b);
// Secret-shaped strings are rejected wherever an identifier is stored or
// echoed (series, event id, rule id), same rule labels already had.
const cleanId = (s) => typeof s === "string" && ID_RE.test(s) && redactString(s) === s;

function validSeries(s) {
  if (typeof s !== "string" || !SERIES_RE.test(s) || redactString(s) !== s) fail("invalid_series");
  return s;
}
function validLabels(labels) {
  if (labels === undefined) return {};
  if (!labels || typeof labels !== "object" || Array.isArray(labels)) fail("invalid_label");
  const keys = Object.keys(labels);
  if (keys.length > OBS_LIMITS.maxLabelsPerSeries) fail("invalid_label");
  const out = {};
  for (const k of keys.sort(byLocale)) {
    if (!LABEL_KEYS.has(k)) fail("invalid_label", `label key not allowlisted: ${k}`);
    const v = labels[k];
    if (typeof v !== "string" || !LABEL_VALUE_RE.test(v) || redactString(v) !== v) fail("invalid_label");
    if (k === "outcome" && !OUTCOMES.has(v)) fail("invalid_label");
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
function validActor(actor) {
  if (!cleanId(actor)) fail("invalid_actor");
  return sha256(actor).slice(0, 32);
}
const seriesKey = (name, labels) => name + "|" + Object.entries(labels).map(([k, v]) => `${k}=${v}`).join(",");
const emptyBucket = (start) => ({ start, count: 0, errors: 0, uncertain: 0, valueCount: 0, valueSumMs: 0, hist: new Array(LATENCY_EDGES_MS.length + 1).fill(0) });
function histIndex(ms) {
  for (let i = 0; i < LATENCY_EDGES_MS.length; i++) if (ms <= LATENCY_EDGES_MS[i]) return i;
  return LATENCY_EDGES_MS.length;
}
function p95FromHist(hist, valueCount) {
  if (valueCount <= 0) return null;
  const target = Math.ceil(0.95 * valueCount);
  let seen = 0;
  for (let i = 0; i < hist.length; i++) {
    seen += hist[i];
    // Overflow bucket: p95 is beyond the last edge — say null, not maxValueMs.
    if (seen >= target) return i < LATENCY_EDGES_MS.length ? LATENCY_EDGES_MS[i] : null;
  }
  return null;
}
const exactKeys = (obj, keys) => {
  const got = Object.keys(obj);
  return got.length === keys.length && keys.every((k) => Object.hasOwn(obj, k));
};

export class Observability {
  constructor({ now = Date.now, enabled = true, maxSeries = OBS_LIMITS.maxSeries } = {}) {
    if (typeof now !== "function") fail("invalid_config");
    if (!isInt(maxSeries) || maxSeries < 1 || maxSeries > OBS_LIMITS.maxSeries) fail("invalid_config");
    this.now = now;
    this.enabled = enabled === true;
    this.maxSeries = maxSeries;
    this.series = new Map(); // key -> {name, labels, minuteBuckets:[], hourBuckets:[]}
    this.eventIds = new Map(); // "series\neventId" -> true, insertion-ordered FIFO
    this.counters = emptyCounters();
    this.auditLog = [];
    this.auditTip = "0".repeat(64);
  }

  setEnabled(on) { this.enabled = on === true; return this.enabled; }

  #nowMs() {
    const t = this.now();
    if (!Number.isFinite(t)) fail("invalid_clock");
    return t;
  }
  #audit(kind, actorHash, detail) {
    const entry = { at: this.#nowMs(), kind, actor: actorHash || null, detail: detail || null, prev: this.auditTip };
    entry.hash = sha256(JSON.stringify(entry));
    this.auditTip = entry.hash;
    this.auditLog.push(entry);
    if (this.auditLog.length > OBS_LIMITS.maxAuditEntries) this.auditLog.splice(0, this.auditLog.length - OBS_LIMITS.maxAuditEntries);
    return entry;
  }
  audit() { return structuredClone(this.auditLog); }
  stats() {
    return { enabled: this.enabled, series: this.series.size, eventIds: this.eventIds.size, ...pickCounters(this.counters) };
  }

  #prune(s, nowMs) {
    const mCut = nowMs - OBS_LIMITS.maxMinuteBuckets * MINUTE;
    const hCut = nowMs - OBS_LIMITS.retentionMs;
    while (s.minuteBuckets.length && s.minuteBuckets[0].start < mCut) s.minuteBuckets.shift();
    while (s.hourBuckets.length && s.hourBuckets[0].start < hCut) s.hourBuckets.shift();
  }
  // Expired series (all buckets pruned) must not hold cap slots forever:
  // a junk-label spray would otherwise block legitimate series permanently.
  #sweepExpired(nowMs) {
    for (const [key, s] of this.series) {
      this.#prune(s, nowMs);
      if (!s.minuteBuckets.length && !s.hourBuckets.length) this.series.delete(key);
    }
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

  #validateRecord({ series, labels, outcome, valueMs, eventId, at }) {
    const name = validSeries(series);
    const cleanLabels = validLabels(labels);
    if (outcome !== undefined && !OUTCOMES.has(outcome)) fail("invalid_outcome");
    if (outcome !== undefined && cleanLabels.outcome !== undefined && outcome !== cleanLabels.outcome) fail("invalid_outcome");
    if (valueMs !== undefined && (!Number.isFinite(valueMs) || valueMs < 0 || valueMs > OBS_LIMITS.maxValueMs)) fail("invalid_value");
    if (eventId !== undefined && !cleanId(eventId)) fail("invalid_event_id");
    if (at !== undefined && !Number.isFinite(at)) fail("invalid_timestamp");
    return { name, cleanLabels, outcome, valueMs, eventId, at };
  }

  record(input = {}) {
    const { name, cleanLabels, outcome, valueMs, eventId, at } = this.#validateRecord(input || {});
    if (!this.enabled) { this.counters.optOutDropped++; return { recorded: false, reason: "opt_out" }; }
    const nowMs = this.#nowMs();
    const ts = at === undefined ? nowMs : at;
    if (ts > nowMs + OBS_LIMITS.futureSkewMs) { this.counters.clockAnomalies++; return { recorded: false, reason: "clock_anomaly" }; }
    if (ts < nowMs - OBS_LIMITS.retentionMs) { this.counters.staleDropped++; return { recorded: false, reason: "stale" }; }
    // Dedupe is scoped per series: pre-claiming an id on one series must
    // not suppress a legitimate event carrying the same id on another.
    const dedupeKey = eventId === undefined ? null : `${name}\n${eventId}`;
    if (dedupeKey !== null && this.eventIds.has(dedupeKey)) { this.counters.duplicates++; return { recorded: false, reason: "duplicate" }; }
    const key = seriesKey(name, cleanLabels);
    let s = this.series.get(key);
    if (!s) s = this.#createSeries(key, name, cleanLabels, nowMs);
    if (!s) { this.counters.droppedSeries++; return { recorded: false, reason: "cardinality_cap" }; }
    this.#prune(s, nowMs);
    // A full hour list would evict this event's own (oldest) bucket on
    // insert: the count would land in a detached bucket and vanish while
    // record() reported success. Drop + count it instead, before the
    // eventId is consumed. (Minute-bucket eviction for old events is by
    // design — the hour bucket still retains the count.)
    const hourStart = Math.floor(ts / HOUR) * HOUR;
    if (s.hourBuckets.length >= OBS_LIMITS.maxHourBuckets && hourStart < s.hourBuckets[0].start) {
      this.counters.evictedDropped++;
      return { recorded: false, reason: "bucket_evicted" };
    }
    if (dedupeKey !== null) {
      this.eventIds.set(dedupeKey, true);
      while (this.eventIds.size > OBS_LIMITS.maxEventIds) this.eventIds.delete(this.eventIds.keys().next().value);
    }
    this.#apply(s, ts, outcome || cleanLabels.outcome || "success", valueMs);
    this.#prune(s, nowMs);
    this.counters.recorded++;
    return { recorded: true };
  }
  #createSeries(key, name, labels, nowMs) {
    if (this.series.size >= this.maxSeries) this.#sweepExpired(nowMs);
    if (this.series.size >= this.maxSeries) return null;
    const s = { name, labels, minuteBuckets: [], hourBuckets: [] };
    this.series.set(key, s);
    return s;
  }
  #apply(s, ts, effectiveOutcome, valueMs) {
    for (const [list, size, cap] of [[s.minuteBuckets, MINUTE, OBS_LIMITS.maxMinuteBuckets], [s.hourBuckets, HOUR, OBS_LIMITS.maxHourBuckets]]) {
      const b = this.#bucket(list, Math.floor(ts / size) * size, cap);
      b.count++;
      if (effectiveOutcome === "error") b.errors++;
      if (effectiveOutcome === "uncertain") b.uncertain++;
      if (valueMs !== undefined) { b.valueCount++; b.valueSumMs += valueMs; b.hist[histIndex(valueMs)]++; }
    }
  }

  // Aggregate all label variants of a series name over a window. Windows
  // <= 6h read minute buckets; longer windows read hour buckets.
  query({ series, windowMs } = {}) {
    const name = validSeries(series);
    validWindow(windowMs);
    const nowMs = this.#nowMs();
    const useMinute = windowMs <= OBS_LIMITS.maxMinuteBuckets * MINUTE;
    const agg = this.#aggregate(name, useMinute, nowMs - windowMs, nowMs);
    return {
      series: name, windowMs, resolution: useMinute ? "minute" : "hour",
      total: agg.total, errors: agg.errors, uncertain: agg.uncertain,
      errorRate: agg.total ? agg.errors / agg.total : null,
      uncertainRate: agg.total ? agg.uncertain / agg.total : null,
      meanMs: agg.valueCount ? agg.valueSumMs / agg.valueCount : null,
      p95Ms: p95FromHist(agg.hist, agg.valueCount), p95Approx: true,
    };
  }
  #aggregate(name, useMinute, from, nowMs) {
    const size = useMinute ? MINUTE : HOUR;
    const agg = { total: 0, errors: 0, uncertain: 0, valueCount: 0, valueSumMs: 0, hist: new Array(LATENCY_EDGES_MS.length + 1).fill(0) };
    for (const s of this.series.values()) {
      if (s.name !== name) continue;
      for (const b of useMinute ? s.minuteBuckets : s.hourBuckets) {
        if (b.start + size <= from || b.start > nowMs) continue;
        agg.total += b.count; agg.errors += b.errors; agg.uncertain += b.uncertain;
        agg.valueCount += b.valueCount; agg.valueSumMs += b.valueSumMs;
        for (let i = 0; i < agg.hist.length; i++) agg.hist[i] += b.hist[i];
      }
    }
    return agg;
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
    // burnRate > 1 and budgetRemainingRatio < 0 are the same condition;
    // there is no third state between ok and exhausted in this definition.
    const state = budgetRemainingRatio <= 0 ? "exhausted" : "ok";
    return { series: q.series, sloBps, windowMs, state, reason: null,
      total: q.total, errors: q.errors, errorRate: q.errorRate,
      allowedErrorRate: allowedRate, burnRate, budgetRemainingRatio };
  }

  // Multi-window burn-rate alerts (Google SRE shape): firing needs the fast
  // window burning hard AND the slow window confirming; slow-only is a
  // warning. Thin data in either window is UNCERTAIN, never ok.
  evaluateAlerts(rules) {
    if (!Array.isArray(rules) || rules.length > OBS_LIMITS.maxRulesPerEval) fail("invalid_rule");
    const seen = new Set();
    return rules.map((r) => {
      this.#validateRule(r);
      if (seen.has(r.id)) fail("invalid_rule");
      seen.add(r.id);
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
  #validateRule(r) {
    if (!r || typeof r !== "object" || !cleanId(r.id)) fail("invalid_rule");
    validSeries(r.series); validSlo(r.sloBps);
    validWindow(r.fastWindowMs); validWindow(r.slowWindowMs);
    if (!Number.isFinite(r.fastBurn) || r.fastBurn <= 0 || !Number.isFinite(r.slowBurn) || r.slowBurn <= 0
      || r.fastWindowMs >= r.slowWindowMs) fail("invalid_rule");
  }

  // Redacted support bundle: aggregate-only, actor hashed, every string
  // passed through the step-61 redactor as defense in depth.
  diagnostics({ actor, sloBps = 9900, windowMs = 24 * HOUR } = {}) {
    const actorHash = validActor(actor);
    validSlo(sloBps); validWindow(windowMs);
    const names = [...new Set([...this.series.values()].map((s) => s.name))].sort(byLocale);
    const series = names.map((name) => ({
      ...this.query({ series: name, windowMs }),
      budget: this.errorBudget({ series: name, sloBps, windowMs }),
      labelVariants: [...this.series.values()].filter((s) => s.name === name).map((s) => ({ ...s.labels })),
    }));
    const entry = this.#audit("diagnostics_export", actorHash, `series=${names.length}`);
    return redactValue({
      version: 1, generatedAt: this.#nowMs(), enabled: this.enabled,
      actorHash, series, ...pickCounters(this.counters), seriesCount: this.series.size,
      auditTip: entry.hash,
    });
  }

  snapshot({ actor } = {}) {
    const actorHash = validActor(actor);
    const body = {
      version: 1, enabled: this.enabled, maxSeries: this.maxSeries,
      series: [...this.series.values()].map((s) => structuredClone(s)),
      eventIds: [...this.eventIds.keys()],
      counters: pickCounters(this.counters),
      auditLog: structuredClone(this.auditLog), auditTip: this.auditTip,
    };
    // Audited after the body is built, so a snapshot never contains its own
    // snapshot entry and body.auditTip matches its auditLog tail.
    this.#audit("snapshot", actorHash, `series=${body.series.length}`);
    return { ...structuredClone(body), integrity: sha256(JSON.stringify(body)) };
  }

  restore(snap, { actor } = {}) {
    const actorHash = validActor(actor);
    const nowMs = this.#nowMs();
    if (!snap || typeof snap !== "object" || snap.version !== 1
      || !Array.isArray(snap.series) || !Array.isArray(snap.eventIds)
      || typeof snap.integrity !== "string") fail("invalid_snapshot");
    const { integrity, ...body } = snap;
    if (sha256(JSON.stringify(body)) !== integrity) fail("snapshot_integrity");
    // Validate fully before touching live state (atomic restore). The
    // integrity hash is unkeyed, so every field is re-validated as if
    // attacker-crafted: shapes, bounds, consistency, audit chain.
    const prepared = validateSnapshotBody(body, nowMs);
    this.enabled = prepared.enabled;
    this.maxSeries = prepared.maxSeries;
    this.series = prepared.series;
    this.eventIds = prepared.eventIds;
    this.counters = prepared.counters;
    this.auditLog = prepared.auditLog;
    this.auditTip = prepared.auditTip;
    this.#audit("restore", actorHash, `series=${prepared.series.size}`);
    return { restored: true, series: prepared.series.size };
  }
}

// --- snapshot validation (all failures: invalid_snapshot) ---
const badSnap = () => fail("invalid_snapshot");

function validateSnapshotBody(body, nowMs) {
  if (!exactKeys(body, ["version", "enabled", "maxSeries", "series", "eventIds", "counters", "auditLog", "auditTip"])) badSnap();
  if (typeof body.enabled !== "boolean") badSnap();
  if (!isInt(body.maxSeries) || body.maxSeries < 1 || body.maxSeries > OBS_LIMITS.maxSeries) badSnap();
  if (body.series.length > body.maxSeries) badSnap();
  if (body.eventIds.length > OBS_LIMITS.maxEventIds) badSnap();
  if (!HEX64_RE.test(body.auditTip)) badSnap();
  return {
    enabled: body.enabled,
    maxSeries: body.maxSeries,
    series: validateSnapshotSeries(body.series, nowMs),
    eventIds: validateSnapshotEventIds(body.eventIds),
    counters: validateSnapshotCounters(body.counters),
    auditLog: validateSnapshotAudit(body.auditLog, body.auditTip),
    auditTip: body.auditTip,
  };
}
function validateSnapshotSeries(list, nowMs) {
  const series = new Map();
  for (const s of list) {
    if (!s || typeof s !== "object" || !exactKeys(s, ["name", "labels", "minuteBuckets", "hourBuckets"])) badSnap();
    let name, labels;
    try { name = validSeries(s.name); labels = validLabels(s.labels); } catch { badSnap(); }
    if (!s.labels || typeof s.labels !== "object") badSnap();
    const key = seriesKey(name, labels);
    if (series.has(key)) badSnap();
    series.set(key, {
      name, labels,
      minuteBuckets: validateBucketList(s.minuteBuckets, MINUTE, OBS_LIMITS.maxMinuteBuckets, nowMs),
      hourBuckets: validateBucketList(s.hourBuckets, HOUR, OBS_LIMITS.maxHourBuckets, nowMs),
    });
  }
  return series;
}
function validateBucketList(list, size, cap, nowMs) {
  if (!Array.isArray(list) || list.length > cap) badSnap();
  const out = [];
  let prevStart = -Infinity;
  for (const b of list) {
    const clean = validateBucket(b, size, nowMs);
    if (clean.start <= prevStart) badSnap(); // strictly increasing, no dupes
    prevStart = clean.start;
    out.push(clean);
  }
  return out;
}
function validateBucket(b, size, nowMs) {
  if (!b || typeof b !== "object"
    || !exactKeys(b, ["start", "count", "errors", "uncertain", "valueCount", "valueSumMs", "hist"])) badSnap();
  if (!isInt(b.start) || b.start % size !== 0) badSnap();
  if (b.start > nowMs + OBS_LIMITS.futureSkewMs + size) badSnap();
  validateBucketCounts(b);
  validateBucketHist(b);
  // Rebuilt field-by-field: no aliasing of caller objects, no extra props.
  return { start: b.start, count: b.count, errors: b.errors, uncertain: b.uncertain,
    valueCount: b.valueCount, valueSumMs: b.valueSumMs, hist: [...b.hist] };
}
function validateBucketCounts(b) {
  for (const k of ["count", "errors", "uncertain", "valueCount"]) {
    if (!isInt(b[k]) || b[k] < 0 || b[k] > MAX_BUCKET_COUNT) badSnap();
  }
  if (b.errors + b.uncertain > b.count) badSnap();
  if (b.valueCount > b.count) badSnap();
  if (!Number.isFinite(b.valueSumMs) || b.valueSumMs < 0) badSnap();
  if (b.valueSumMs > b.valueCount * OBS_LIMITS.maxValueMs) badSnap();
}
function validateBucketHist(b) {
  if (!Array.isArray(b.hist) || b.hist.length !== LATENCY_EDGES_MS.length + 1) badSnap();
  let sum = 0;
  for (const n of b.hist) {
    if (!isInt(n) || n < 0 || n > MAX_BUCKET_COUNT) badSnap();
    sum += n;
  }
  if (sum !== b.valueCount) badSnap();
}
function validateSnapshotEventIds(list) {
  const ids = new Map();
  for (const id of list) {
    if (typeof id !== "string" || ids.has(id)) badSnap();
    const parts = id.split("\n");
    // Current form "series\neventId"; bare ids are legacy unscoped entries.
    if (parts.length === 1 && !cleanId(parts[0])) badSnap();
    if (parts.length === 2 && (!SERIES_RE.test(parts[0]) || redactString(parts[0]) !== parts[0] || !cleanId(parts[1]))) badSnap();
    if (parts.length > 2) badSnap();
    ids.set(id, true);
  }
  return ids;
}
function validateSnapshotCounters(counters) {
  if (!counters || typeof counters !== "object" || Array.isArray(counters)) badSnap();
  const out = emptyCounters();
  for (const [k, v] of Object.entries(counters)) {
    if (!COUNTER_KEYS.includes(k)) badSnap(); // no diagnostics-key poisoning
    if (!isInt(v) || v < 0) badSnap();
    out[k] = v;
  }
  return out;
}
function validateSnapshotAudit(log, auditTip) {
  if (!Array.isArray(log) || log.length > OBS_LIMITS.maxAuditEntries) badSnap();
  const out = [];
  let prev = null;
  for (const e of log) {
    const clean = validateAuditEntry(e);
    if (prev !== null && clean.prev !== prev) badSnap();
    prev = clean.hash;
    out.push(clean);
  }
  if (out.length === 0 && auditTip !== "0".repeat(64)) badSnap();
  if (out.length > 0 && auditTip !== prev) badSnap();
  return out;
}
function validateAuditEntry(e) {
  if (!e || typeof e !== "object"
    || !exactKeys(e, ["at", "kind", "actor", "detail", "prev", "hash"])) badSnap();
  if (!Number.isFinite(e.at) || e.at < 0) badSnap();
  if (typeof e.kind !== "string" || !SERIES_RE.test(e.kind)) badSnap();
  if (e.actor !== null && !HEX32_RE.test(e.actor)) badSnap();
  if (e.detail !== null && (typeof e.detail !== "string" || e.detail.length > 128 || redactString(e.detail) !== e.detail)) badSnap();
  if (!HEX64_RE.test(e.prev) || !HEX64_RE.test(e.hash)) badSnap();
  const { hash, ...unsigned } = e;
  if (sha256(JSON.stringify(unsigned)) !== hash) badSnap();
  return { at: e.at, kind: e.kind, actor: e.actor, detail: e.detail, prev: e.prev, hash: e.hash };
}
