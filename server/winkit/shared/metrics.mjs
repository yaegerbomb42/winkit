// Winkit business metrics — privacy-respecting funnel/cohort aggregation.
//
// Design rules (CEO metrics lane, 2026-12-19):
// - Allowlisted fields only. Anything not named here is dropped, never stored:
//   no task text, no prompts, no API keys, no emails, no IPs, no user agents.
// - Identity is a client-generated anonymous id (random, rotatable). The
//   daemon never derives it from an account, token, or address.
// - Aggregation is pure and deterministic so the dashboard, JSON export, and
//   tests all read the same numbers. Empty input yields honest zeros with
//   `empty: true` — never placeholder/fake figures.
// - North star: second_task (a user who came back and ran a second task).
// - Retention/deletion (Step 89): events live at most METRICS_RETENTION_DAYS
//   (the same window ingestion accepts); every store touch (append, summary,
//   erasure — even with collection flags off or all-rejected traffic)
//   physically drops expired/poisoned/reserved rows, and a holder of an anon
//   id can erase every event for that id. An explicit consent opt-out signal
//   (per-event or batch-level; boolean, numeric, or string forms; DNT) is
//   rejected, never stored. The legacy shared fallback id "anon-ephemeral"
//   is reserved: ingestion rejects it and stored rows under it are purged,
//   so storage-blocked browsers never share one publicly erasable bucket.

export const METRIC_EVENT_TYPES = [
  "visit",
  "connect",
  "first_run",
  "second_task",
  "first_task_qualified",
  "second_task_qualified",
  "run_finished",
  "waitlist",
  "paid",
  "landing_vote",
  "feedback",
  "client_error",
];

export const FUNNEL_STAGES = ["visit", "connect", "first_run", "second_task", "retained_7d", "waitlist", "paid"];

export const RUN_OUTCOMES = ["success", "uncertain", "error", "stopped"];

/** Event types accepted on the PUBLIC anonymous ingestion route. Funnel-only:
 * run outcomes/feedback/paid stay on the authenticated route so anonymous
 * traffic cannot spoof success rates or revenue. */
export const PUBLIC_METRIC_EVENT_TYPES = ["visit", "connect", "first_run", "second_task", "first_task_qualified", "second_task_qualified", "landing_vote", "waitlist", "client_error"];
/** Client-error categories: counts only. Message/stack/URL/task text are
 * never accepted fields, so they can never be stored. */
export const CLIENT_ERROR_CATEGORIES = ["script_error", "unhandled_rejection", "resource_error"];

const ANON_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
// UTM values: short slugs only. Anything with spaces, slashes, @, or length
// beyond a campaign slug is treated as poisoned/PII and dropped.
const UTM_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Defined retention: no metric event is kept or counted beyond this age.
 * Matches the ingestion acceptance window so nothing accepted can outlive it. */
export const METRICS_RETENTION_DAYS = 400;
const MAX_DURATION_MS = 7 * DAY_MS;
/** Shared fallback id older clients emitted when storage was blocked. It is
 * not a person: never accepted, never counted, purged from stored rows. */
export const RESERVED_ANON_IDS = ["anon-ephemeral"];
/** Public (anonymous) ingestion only accepts near-realtime events, so a
 * backdated first_run/second_task pair cannot fabricate ST7/cohorts.
 * Authenticated ingestion keeps the full retention window for backfill. */
export const PUBLIC_METRIC_MAX_AGE_DAYS = 7;

const OPT_OUT_STRINGS = new Set(["false", "no", "off", "0"]);
const OPT_IN_STRINGS = new Set(["true", "yes", "on", "1"]);
function signalValue(v) {
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (OPT_OUT_STRINGS.has(s)) return false;
    if (OPT_IN_STRINGS.has(s)) return true;
    return undefined;
  }
  if (v === true || v === 1) return true;
  if (v === false || v === 0) return false;
  return undefined;
}
/** Explicit opt-out in any common encoding: consent off, optOut on, or DNT. */
export function hasOptOutSignal(input) {
  if (!input || typeof input !== "object") return false;
  return signalValue(input.consent) === false
    || signalValue(input.optOut) === true
    || signalValue(input.doNotTrack) === true
    || input.doNotTrack === "1";
}
/** Batch input is an array or {events:[...]}; batch-level opt-out applies
 * to every event in the batch. Returns null for non-batch input. */
function unwrapBatch(input) {
  if (Array.isArray(input)) return { list: input, batchOptOut: false };
  if (input && typeof input === "object" && Array.isArray(input.events)) {
    return { list: input.events, batchOptOut: hasOptOutSignal(input) };
  }
  return null;
}

function cleanUtm(value) {
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  return UTM_RE.test(v) ? v : null;
}

function cleanMs(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.min(Math.round(n), MAX_DURATION_MS);
}

/**
 * Sanitize one inbound event to the allowlist, or return null to reject it.
 * Unknown/extra fields are stripped (not stored); structurally poisoned
 * events (bad type, bad anon id, non-object, absurd timestamps) are rejected.
 * `now` bounds timestamps: events >5min in the future or >400d old reject.
 */
export function sanitizeMetricEvent(input, now = Date.now()) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  if (!METRIC_EVENT_TYPES.includes(input.type)) return null;
  // Explicit opt-out is honored at the door: never stored, never counted.
  // Absent consent = legacy client; the operator opt-in flags still gate.
  if (hasOptOutSignal(input)) return null;
  if (typeof input.anonId !== "string" || !ANON_ID_RE.test(input.anonId)) return null;
  if (RESERVED_ANON_IDS.includes(input.anonId)) return null;
  const ts = Number(input.ts ?? now);
  if (!Number.isFinite(ts) || ts > now + 5 * 60 * 1000 || ts < now - METRICS_RETENTION_DAYS * DAY_MS) return null;
  const event = { type: input.type, anonId: input.anonId, ts: Math.round(ts) };
  const source = cleanUtm(input.utmSource);
  const medium = cleanUtm(input.utmMedium);
  const campaign = cleanUtm(input.utmCampaign);
  if (source) event.utmSource = source;
  if (medium) event.utmMedium = medium;
  if (campaign) event.utmCampaign = campaign;
  const experiment = cleanUtm(input.experiment);
  const variant = cleanUtm(input.variant);
  if (experiment) event.experiment = experiment;
  if (variant) event.variant = variant;
  if (input.type === "landing_vote" && (!experiment || !variant)) return null;
  if (input.type === "feedback") {
    const rating = Math.round(Number(input.rating));
    if (!Number.isFinite(rating) || rating < 1 || rating > 5) return null;
    event.rating = rating;
    const category = cleanUtm(input.category);
    if (category) event.category = category;
    // Free-text feedback is NEVER a metric: it only travels via the
    // consent-gated /feedback endpoint, never into funnel aggregation.
  }
  if (input.type === "client_error") {
    if (!CLIENT_ERROR_CATEGORIES.includes(input.category)) return null;
    event.category = input.category;
  }
  if (input.type === "run_finished") {
    if (!RUN_OUTCOMES.includes(input.outcome)) return null;
    event.outcome = input.outcome;
    const durationMs = cleanMs(input.durationMs);
    const ttfoMs = cleanMs(input.timeToFirstOutputMs);
    if (durationMs !== null) event.durationMs = durationMs;
    if (ttfoMs !== null) event.timeToFirstOutputMs = ttfoMs;
  }
  return event;
}

/** Sanitize a batch; returns { accepted, rejected } with counts for honesty. */
export function sanitizeMetricBatch(input, now = Date.now(), maxBatch = 100) {
  const batch = unwrapBatch(input);
  if (!batch) return { accepted: [], rejected: 0 };
  if (batch.batchOptOut) return { accepted: [], rejected: batch.list.length };
  const list = batch.list.slice(0, maxBatch);
  const accepted = [];
  let rejected = Math.max(0, batch.list.length - maxBatch);
  for (const raw of list) {
    const event = sanitizeMetricEvent(raw, now);
    if (event) accepted.push(event);
    else rejected += 1;
  }
  return { accepted, rejected };
}

/** Public batch: funnel types only, small cap. Non-public types are rejected
 * (counted), never silently downgraded. */
export function sanitizePublicMetricBatch(input, now = Date.now(), maxBatch = 10) {
  const batch = unwrapBatch(input);
  if (!batch) return { accepted: [], rejected: 0 };
  if (batch.batchOptOut) return { accepted: [], rejected: batch.list.length };
  const list = batch.list.slice(0, maxBatch);
  let rejected = Math.max(0, batch.list.length - maxBatch);
  const accepted = [];
  for (const raw of list) {
    if (!raw || !PUBLIC_METRIC_EVENT_TYPES.includes(raw.type)) { rejected += 1; continue; }
    const event = sanitizeMetricEvent(raw, now);
    // Near-realtime only: backdated public events would let anonymous
    // traffic fabricate cohort/ST7 history in one request.
    if (event && event.ts >= now - PUBLIC_METRIC_MAX_AGE_DAYS * DAY_MS) accepted.push(event);
    else rejected += 1;
  }
  return { accepted, rejected };
}

/**
 * Physically clean a stored event list: re-sanitize every row through the
 * ingestion allowlist (dropping expired, poisoned/PII-shaped, and reserved
 * shared-bucket rows) and collapse exact replays. Callers rewrite the store
 * with `kept` on every touch so bad rows do not merely hide from summaries
 * while persisting on disk.
 */
export function cleanStoredMetricEvents(events, now = Date.now()) {
  const raw = Array.isArray(events) ? events : [];
  const kept = [];
  const seen = new Set();
  let dropped = 0;
  let duplicates = 0;
  for (const e of raw) {
    if (!e || typeof e !== "object" || !Number.isFinite(e.ts)) { dropped += 1; continue; }
    const event = sanitizeMetricEvent(e, now);
    if (!event) { dropped += 1; continue; }
    const key = JSON.stringify(event);
    if (seen.has(key)) { duplicates += 1; continue; }
    seen.add(key);
    kept.push(event);
  }
  return { kept, dropped, duplicates };
}

/**
 * Retention prune over stored events: keeps only events inside the retention
 * window (boundary inclusive) with a finite timestamp. Everything else —
 * expired, future-dated beyond clock skew, malformed — is counted in
 * `expired` so callers can report the drop honestly instead of hiding it.
 */
export function pruneMetricEvents(events, now = Date.now(), retentionDays = METRICS_RETENTION_DAYS) {
  if (!Array.isArray(events)) return { kept: [], expired: 0 };
  const days = Number.isFinite(retentionDays) && retentionDays > 0 ? retentionDays : METRICS_RETENTION_DAYS;
  const cutoff = now - days * DAY_MS;
  const kept = [];
  let expired = 0;
  for (const e of events) {
    if (e && Number.isFinite(e.ts) && e.ts >= cutoff && e.ts <= now + 5 * 60 * 1000) kept.push(e);
    else expired += 1;
  }
  return { kept, expired };
}

/**
 * Erasure by anon id: removes every event for exactly that id. Exact match
 * only (bounded, no control characters), so this can never become a
 * wildcard wipe — but a legacy poisoned row stored under a PII-shaped id
 * stays erasable by whoever presents that exact id, instead of being
 * retained forever because ingestion would reject its shape today.
 */
export function deleteMetricEventsForAnon(events, anonId) {
  if (!Array.isArray(events)) return { kept: [], deleted: 0 };
  if (typeof anonId !== "string" || anonId.length < 1 || anonId.length > 128 || /[\u0000-\u001f\u007f]/.test(anonId)) {
    return { kept: events, deleted: 0 };
  }
  const kept = events.filter((e) => !e || e.anonId !== anonId);
  return { kept, deleted: events.length - kept.length };
}

const dayKey = (ts) => new Date(ts).toISOString().slice(0, 10);
const median = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
};
const rate = (num, den) => (den > 0 ? Math.round((num / den) * 10000) / 10000 : null);

/**
 * Aggregate sanitized events into the business view:
 * funnel (unique anon ids per stage + conversion from visit), per-channel
 * (utm_source) funnel, cohort retention D1/D7/D30, run outcomes, and median
 * time-to-first-output. retained_7d = anon id with any event >=7d after its
 * first visit. Cohorts are keyed by first-visit UTC day; a cohort member is
 * D<N>-retained with any event in [day+N, day+N+1). Cohorts too young for a
 * window report null for it, never 0.
 */
export function aggregateMetrics(events, now = Date.now()) {
  // Defense in depth: stored events are re-sanitized through the same
  // allowlist as ingestion, so a poisoned/legacy store (PII-shaped ids,
  // email utm slugs, free-text categories, events past retention) can never
  // surface in a summary. Exact replays (same id/type/ts/fields) collapse to
  // one so a retried batch cannot inflate run/feedback counts. Both drops
  // are counted in the output, never silent.
  const { kept: clean, dropped: droppedEvents, duplicates: duplicatesDropped } =
    cleanStoredMetricEvents(events, now);
  const byAnon = new Map();
  for (const e of clean) {
    if (!byAnon.has(e.anonId)) byAnon.set(e.anonId, []);
    byAnon.get(e.anonId).push(e);
  }
  const stageUsers = Object.fromEntries(FUNNEL_STAGES.map((s) => [s, new Set()]));
  const channels = new Map();
  const cohorts = new Map();
  const outcomes = Object.fromEntries(RUN_OUTCOMES.map((o) => [o, 0]));
  // Null-prototype maps: experiment/variant/category are caller-supplied
  // slugs, and "constructor" is a legal one. On a plain object it resolves
  // to the inherited Object constructor, so the bucket was never created
  // (variant) / was written onto the global Object (experiment) / counted
  // as string concatenation (category) — one stored public landing_vote
  // crashed every later summary. Stored events stay readable after this.
  const variantStats = Object.create(null); // experiment -> variant -> {stage: Set, votes: Set}
  const feedbackRatings = [];
  const feedbackCategories = Object.create(null);
  const variantBucket = (exp, variant) => {
    variantStats[exp] ??= Object.create(null);
    variantStats[exp][variant] ??= { stages: Object.fromEntries(FUNNEL_STAGES.map((st) => [st, new Set()])), votes: new Set() };
    return variantStats[exp][variant];
  };
  const ttfo = [];
  let runCount = 0;
  // Client errors (consent-gated, category-only from the landing page):
  // counted here or they are stored but invisible — landing breakage must
  // be measurable against visits. Categories are the ingestion allowlist,
  // zero-filled so consumers never guess at missing keys.
  const clientErrorCategories = Object.fromEntries(CLIENT_ERROR_CATEGORIES.map((c) => [c, 0]));
  const clientErrorUsers = new Set();
  let clientErrorTotal = 0;
  // ST7 (docs/distribution/metrics-st7.md): second distinct task within 7d
  // of first_run, over first_run users with a full 7d observation window.
  // Immature users are excluded from the denominator (never counted as
  // failures); rate is null until someone is eligible. Note: the
  // second_task event itself does not prove success/distinctness, so the
  // client also forwards second_task_qualified (2nd qualified task within
  // 7d, consent-gated) and qualifiedRate is the quotable ST7; the legacy
  // rate stays for continuity. The qualified rate anchors on
  // first_task_qualified (first qualified COMPLETION, the ST7 definition's
  // first successful task), not first_run (first run START, which may
  // fail): anchoring on first_run dropped qualified pairs whose first
  // success landed late, and users with no forwarded first_run never
  // entered the denominator. Legacy events without the anchor fall back
  // to first_run so pre-anchor history still counts.
  let st7Eligible = 0, st7Second = 0, st7Qualified = 0, st7Immature = 0;
  let st7QualifiedEligible = 0, st7QualifiedImmature = 0;

  for (const [anonId, list] of byAnon) {
    list.sort((a, b) => a.ts - b.ts);
    const types = new Set(list.map((e) => e.type));
    for (const stage of ["visit", "connect", "first_run", "second_task", "waitlist", "paid"]) {
      if (types.has(stage)) stageUsers[stage].add(anonId);
    }
    const firstRun = list.find((e) => e.type === "first_run");
    if (firstRun) {
      if (firstRun.ts <= now - 7 * DAY_MS) {
        st7Eligible += 1;
        if (list.some((e) => e.type === "second_task" && e.ts > firstRun.ts && e.ts <= firstRun.ts + 7 * DAY_MS)) st7Second += 1;
      } else st7Immature += 1;
    }
    const qualifiedAnchor = list.find((e) => e.type === "first_task_qualified") || firstRun;
    if (qualifiedAnchor) {
      if (qualifiedAnchor.ts <= now - 7 * DAY_MS) {
        st7QualifiedEligible += 1;
        if (list.some((e) => e.type === "second_task_qualified" && e.ts > qualifiedAnchor.ts && e.ts <= qualifiedAnchor.ts + 7 * DAY_MS)) st7Qualified += 1;
      } else st7QualifiedImmature += 1;
    }
    const firstVisit = list.find((e) => e.type === "visit");
    if (firstVisit && list.some((e) => e.ts >= firstVisit.ts + 7 * DAY_MS)) stageUsers.retained_7d.add(anonId);

    // Channel = utm_source of the first visit (first-touch attribution).
    const channel = firstVisit?.utmSource || list.find((e) => e.utmSource)?.utmSource || "(direct)";
    if (!channels.has(channel)) channels.set(channel, Object.fromEntries(FUNNEL_STAGES.map((s) => [s, new Set()])));
    const ch = channels.get(channel);
    for (const stage of FUNNEL_STAGES) if (stageUsers[stage].has(anonId)) ch[stage].add(anonId);

    if (firstVisit) {
      const key = dayKey(firstVisit.ts);
      if (!cohorts.has(key)) cohorts.set(key, { day: key, start: Date.parse(key + "T00:00:00Z"), members: [] });
      cohorts.get(key).members.push(list);
    }
    // Experiment attribution: variant of the first tagged event wins (sticky).
    const tagged = list.find((e) => e.experiment && e.variant);
    if (tagged) {
      const bucket = variantBucket(tagged.experiment, tagged.variant);
      for (const stage of FUNNEL_STAGES) if (stageUsers[stage].has(anonId)) bucket.stages[stage].add(anonId);
    }
    for (const e of list) {
      if (e.type === "landing_vote" && e.experiment && e.variant) variantBucket(e.experiment, e.variant).votes.add(anonId);
      if (e.type === "feedback" && Number.isFinite(e.rating)) {
        feedbackRatings.push(e.rating);
        if (e.category) feedbackCategories[e.category] = (feedbackCategories[e.category] || 0) + 1;
      }
      if (e.type === "client_error") {
        clientErrorTotal += 1;
        clientErrorUsers.add(anonId);
        if (Object.hasOwn(clientErrorCategories, e.category)) clientErrorCategories[e.category] += 1;
      }
      if (e.type !== "run_finished") continue;
      runCount += 1;
      if (RUN_OUTCOMES.includes(e.outcome)) outcomes[e.outcome] += 1;
      if (Number.isFinite(e.timeToFirstOutputMs)) ttfo.push(e.timeToFirstOutputMs);
    }
  }

  const funnel = FUNNEL_STAGES.map((stage) => ({
    stage,
    users: stageUsers[stage].size,
    conversionFromVisit: rate(stageUsers[stage].size, stageUsers.visit.size),
  }));
  const channelRows = [...channels.entries()]
    .map(([source, stages]) => ({
      source,
      ...Object.fromEntries(FUNNEL_STAGES.map((s) => [s, stages[s].size])),
      secondTaskRate: rate(stages.second_task.size, stages.visit.size),
    }))
    .sort((a, b) => b.visit - a.visit || a.source.localeCompare(b.source));
  const cohortRows = [...cohorts.values()]
    .sort((a, b) => a.start - b.start)
    .map((cohort) => {
      const row = { day: cohort.day, size: cohort.members.length };
      for (const n of [1, 7, 30]) {
        const windowStart = cohort.start + n * DAY_MS;
        if (now < windowStart + DAY_MS) {
          row["d" + n] = null; // window not fully elapsed yet — unknown, not zero
          row["d" + n + "Rate"] = null;
          continue;
        }
        const retained = cohort.members.filter((list) =>
          list.some((e) => e.ts >= windowStart && e.ts < windowStart + DAY_MS),
        ).length;
        row["d" + n] = retained;
        row["d" + n + "Rate"] = rate(retained, cohort.members.length);
      }
      return row;
    });

  return {
    generatedAt: now,
    empty: clean.length === 0,
    eventCount: clean.length,
    retentionDays: METRICS_RETENTION_DAYS,
    droppedEvents,
    duplicatesDropped,
    uniqueUsers: byAnon.size,
    northStar: {
      metric: "second_task",
      users: stageUsers.second_task.size,
      rateFromFirstRun: rate(stageUsers.second_task.size, stageUsers.first_run.size),
      rateFromVisit: rate(stageUsers.second_task.size, stageUsers.visit.size),
    },
    st7: {
      eligibleFirstTaskUsers: st7Eligible,
      secondTask7dUsers: st7Second,
      qualifiedEligibleFirstTaskUsers: st7QualifiedEligible,
      qualifiedSecondTask7dUsers: st7Qualified,
      immatureFirstTaskUsers: st7Immature,
      qualifiedImmatureFirstTaskUsers: st7QualifiedImmature,
      rate: rate(st7Second, st7Eligible),
      qualifiedRate: rate(st7Qualified, st7QualifiedEligible),
    },
    funnel,
    channels: channelRows,
    cohorts: cohortRows,
    experiments: Object.fromEntries(
      Object.entries(variantStats).map(([exp, variants]) => [
        exp,
        Object.fromEntries(
          Object.entries(variants).map(([variant, bucket]) => [
            variant,
            { ...Object.fromEntries(FUNNEL_STAGES.map((st) => [st, bucket.stages[st].size])), votes: bucket.votes.size },
          ]),
        ),
      ]),
    ),
    feedback: {
      count: feedbackRatings.length,
      averageRating: feedbackRatings.length
        ? Math.round((feedbackRatings.reduce((a, b) => a + b, 0) / feedbackRatings.length) * 100) / 100
        : null,
      categories: { ...feedbackCategories },
    },
    clientErrors: {
      total: clientErrorTotal,
      users: clientErrorUsers.size,
      categories: clientErrorCategories,
      rateFromVisit: rate(clientErrorUsers.size, stageUsers.visit.size),
    },
    runs: {
      total: runCount,
      outcomes,
      successRate: rate(outcomes.success, runCount),
      uncertainRate: rate(outcomes.uncertain, runCount),
      medianTimeToFirstOutputMs: median(ttfo),
    },
  };
}
