// Step 79 — load and chaos testing core: deterministic seeded
// discrete-event simulation of a bounded run queue, a 19k/100k/1M
// scale model, and a chaos fault schedule with honest outcomes.
//
// Gap this closes (measured on origin/main c5bbf451): no load/chaos
// harness existed — only server/winkit/tests/atomic-files-chaos.test.mjs
// and archived soak docs (apps/winkit/docs/sprint-archive/17-soak.md,
// 133-soakwatch.md). There was no scale math, no backpressure model,
// no fault schedule, and no invariant-checked report to gate on.
//
// Design: pure in-memory simulation on a virtual clock. A seeded PRNG
// (mulberry32) is the only randomness; the core never calls
// Math.random or Date.now, so same seed + same scenario => identical
// report (hash included), which is what makes chaos cases CI-stable.
// Arrivals face a bounded queue: excess is counted as honest 429
// rejections, never silently dropped. Chaos faults map to named
// states — provider_down / disk_full / network_partition fail
// non-external runs (bounded retries) and mark external-step runs
// UNCERTAIN; uncertain runs are never auto-re-acted or retried.
// daemon_restart requeues in-flight non-external work exactly once
// (stale completions are token-invalidated) and marks in-flight
// external steps UNCERTAIN. clock_skew degrades (flagged, counted)
// without corrupting virtual-clock latencies. Every report carries
// an invariant check: accepted = completed + failed + uncertain +
// stillQueued, totalRuns = accepted + rejected429 + notArrived,
// zero duplicate completions, zero uncertain retries — violations
// are listed, never hidden. Scenario keys are allowlisted, so no
// task text / PII can enter a scenario or a report.
//
// Honest limits: this is a model, not a real load generator — no
// network, no process spawning, no real provider/disk/clock faults,
// and service/arrival distributions are uniform-jitter simplifications,
// not measured production traces. Wiring into CI/nightly, real soak
// against a staging daemon, and game days are follow-up slices.
// Scale-model outputs are only as good as the assumptions, which are
// therefore echoed verbatim in every result.

import { createHash } from "node:crypto";

export const LOAD_CHAOS_LIMITS = Object.freeze({
  maxRuns: 200000,
  maxWorkers: 1024,
  maxQueueCapacity: 200000,
  maxFaults: 64,
  maxRetries: 5,
  maxDurationMs: 7 * 24 * 3600 * 1000,
  maxArrivalIntervalMs: 3600 * 1000,
  maxServiceMs: 3600 * 1000,
  maxUsers: 10000000,
  maxAuditEntries: 10000,
  maxIdsInReport: 10000,
});

export const SCALE_PRESETS = Object.freeze({ "19k": 19000, "100k": 100000, "1M": 1000000 });
export const FAULT_KINDS = Object.freeze(
  ["provider_down", "disk_full", "clock_skew", "network_partition", "daemon_restart"]);

export class LoadChaosError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "LoadChaosError";
    this.code = code;
    Object.assign(this, extra);
  }
}

const hash = (s) => createHash("sha256").update(s).digest("hex");
const fail = (code, msg, extra) => { throw new LoadChaosError(code, msg, extra); };

function rejectUnknown(obj, allowed) {
  // Never echo the offending key: it is caller-controlled, unbounded,
  // and may be secret-shaped. Name the allowlist (constants) instead.
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) fail("unknown_key", `unknown key; allowed: ${allowed.join(", ")}`);
  }
}
function isObj(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }

/** Deterministic PRNG (mulberry32). Same seed => same stream. */
export function createPrng(seed) {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    fail("invalid_seed", "seed must be an integer in [0, 2^32)");
  }
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- scale model

const ASSUMPTION_DEFAULTS = Object.freeze({
  dauFraction: 0.2,          // share of registered users active per day
  runsPerDauPerDay: 3,
  eventsPerRun: 40,          // journal/trajectory events per run
  bytesPerEvent: 512,        // stored bytes per event (post-redaction)
  egressBytesPerRun: 200000, // trajectory/SSE + API bytes served per run
  retentionDays: 90,
  peakFactor: 4,             // peak-second rate vs daily average
});
const ASSUMPTION_RANGES = {
  dauFraction: [0, 1], runsPerDauPerDay: [0, 100], eventsPerRun: [1, 10000],
  bytesPerEvent: [1, 1000000], egressBytesPerRun: [0, 100000000],
  retentionDays: [1, 3650], peakFactor: [1, 100],
};

function resolveScaleUsers(input) {
  let users = input.registeredUsers;
  if (input.preset !== undefined) {
    if (typeof input.preset !== "string" || !Object.hasOwn(SCALE_PRESETS, input.preset)) {
      fail("invalid_preset", `preset must be one of: ${Object.keys(SCALE_PRESETS).join(", ")}`);
    }
    if (users !== undefined && users !== SCALE_PRESETS[input.preset]) {
      fail("invalid_users", "preset and registeredUsers disagree");
    }
    users = SCALE_PRESETS[input.preset];
  }
  if (typeof users !== "number" || Number.isNaN(users)) fail("invalid_users", "registeredUsers must be a number");
  if (!Number.isInteger(users) || users < 1 || users > LOAD_CHAOS_LIMITS.maxUsers) {
    fail("users_out_of_bounds", `registeredUsers must be an integer in [1, ${LOAD_CHAOS_LIMITS.maxUsers}]`);
  }
  return users;
}

function resolveAssumptions(input) {
  const assumptions = { ...ASSUMPTION_DEFAULTS };
  if (input.assumptions === undefined) return assumptions;
  if (!isObj(input.assumptions)) fail("invalid_assumption", "assumptions must be an object");
  rejectUnknown(input.assumptions, Object.keys(ASSUMPTION_DEFAULTS));
  for (const [k, v] of Object.entries(input.assumptions)) {
    const [lo, hi] = ASSUMPTION_RANGES[k];
    // lo is exclusive only for the zero-floored fractions/rates.
    const belowLo = lo === 0 && k !== "egressBytesPerRun" ? v <= 0 : v < lo;
    const integerOnly = ["eventsPerRun", "bytesPerEvent", "egressBytesPerRun", "retentionDays"].includes(k);
    if (typeof v !== "number" || !Number.isFinite(v) || v > hi || belowLo
        || (integerOnly && !Number.isInteger(v))) {
      fail("invalid_assumption", `${k} must be in (${lo}, ${hi}]`, { key: k });
    }
    assumptions[k] = v;
  }
  return assumptions;
}

/**
 * Pure scale model: registered users -> runs/day, events/day,
 * storage/egress estimates. Assumptions are explicit inputs with
 * defaults, echoed in the output; overflow is refused, never Infinity.
 */
export function scaleModel(input = {}) {
  if (!isObj(input)) fail("invalid_users", "scaleModel input must be an object");
  rejectUnknown(input, ["preset", "registeredUsers", "assumptions"]);
  const users = resolveScaleUsers(input);
  const assumptions = resolveAssumptions(input);
  const exactRunsPerDay = users * assumptions.dauFraction * assumptions.runsPerDauPerDay;
  // Provisioning floor: positive expected activity never rounds to a
  // zero-activity model (overstatement bounded below 1 run/day).
  const runsPerDay = Math.max(1, Math.round(exactRunsPerDay));
  const eventsPerDay = runsPerDay * assumptions.eventsPerRun;
  const storageBytesRetained = eventsPerDay * assumptions.bytesPerEvent * assumptions.retentionDays;
  const egressBytesPerDay = runsPerDay * assumptions.egressBytesPerRun;
  const peakRunsPerSec = (exactRunsPerDay / 86400) * assumptions.peakFactor;
  const estimates = [runsPerDay, eventsPerDay, storageBytesRetained, egressBytesPerDay, peakRunsPerSec];
  for (const v of estimates) {
    if (!Number.isFinite(v) || v > Number.MAX_SAFE_INTEGER) fail("scale_overflow", "scale estimate overflowed safe range");
  }
  return {
    registeredUsers: users,
    preset: input.preset ?? null,
    runsPerDay, eventsPerDay, storageBytesRetained, egressBytesPerDay,
    // 6dp display rounding, but a positive peak never displays as 0.
    peakRunsPerSec: Math.round(peakRunsPerSec * 1e6) / 1e6 || peakRunsPerSec,
    assumptions,
  };
}

// ---------------------------------------------------------------- simulation

const SCENARIO_KEYS = ["seed", "totalRuns", "arrivalIntervalMs", "arrivalJitterMs",
  "serviceMs", "serviceJitterMs", "workers", "queueCapacity",
  "externalStepFraction", "maxRetries", "maxDurationMs", "faults"];

function numField(s, key, def, lo, hi, code, integer = false) {
  const v = s[key] === undefined ? def : s[key]; // null is invalid, not "use default"
  if (typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi || (integer && !Number.isInteger(v))) {
    fail(code, `${key} must be ${integer ? "an integer " : ""}in [${lo}, ${hi}]`, { key });
  }
  return v;
}

function normalizeScenario(s) {
  if (!isObj(s)) fail("invalid_scenario", "scenario must be an object");
  rejectUnknown(s, SCENARIO_KEYS);
  const out = {
    seed: numField(s, "seed", 1, 0, 0xffffffff, "invalid_seed", true),
    totalRuns: numField(s, "totalRuns", 100, 1, LOAD_CHAOS_LIMITS.maxRuns, "invalid_total_runs", true),
    arrivalIntervalMs: numField(s, "arrivalIntervalMs", 10, 0, LOAD_CHAOS_LIMITS.maxArrivalIntervalMs, "invalid_arrival"),
    arrivalJitterMs: numField(s, "arrivalJitterMs", 0, 0, LOAD_CHAOS_LIMITS.maxArrivalIntervalMs, "invalid_arrival"),
    serviceMs: numField(s, "serviceMs", 50, 1, LOAD_CHAOS_LIMITS.maxServiceMs, "invalid_service"),
    serviceJitterMs: numField(s, "serviceJitterMs", 0, 0, LOAD_CHAOS_LIMITS.maxServiceMs, "invalid_service"),
    workers: numField(s, "workers", 4, 1, LOAD_CHAOS_LIMITS.maxWorkers, "invalid_workers", true),
    queueCapacity: numField(s, "queueCapacity", 100, 0, LOAD_CHAOS_LIMITS.maxQueueCapacity, "invalid_queue_capacity", true),
    externalStepFraction: numField(s, "externalStepFraction", 0, 0, 1, "invalid_external_fraction"),
    maxRetries: numField(s, "maxRetries", 1, 0, LOAD_CHAOS_LIMITS.maxRetries, "invalid_max_retries", true),
    maxDurationMs: numField(s, "maxDurationMs", LOAD_CHAOS_LIMITS.maxDurationMs, 1, LOAD_CHAOS_LIMITS.maxDurationMs, "invalid_max_duration"),
    faults: [],
  };
  if (s.faults !== undefined) {
    if (!Array.isArray(s.faults) || s.faults.length > LOAD_CHAOS_LIMITS.maxFaults) {
      fail("invalid_fault", `faults must be an array of at most ${LOAD_CHAOS_LIMITS.maxFaults}`);
    }
    for (const f of s.faults) {
      if (!isObj(f)) fail("invalid_fault", "each fault must be an object");
      rejectUnknown(f, ["kind", "atMs", "durationMs", "magnitudeMs"]);
      if (!FAULT_KINDS.includes(f.kind)) {
        fail("invalid_fault_kind", `fault kind must be one of: ${FAULT_KINDS.join(", ")}`);
      }
      const atMs = f.atMs, durationMs = f.durationMs;
      const magnitudeMs = f.magnitudeMs === undefined ? 0 : f.magnitudeMs;
      if (![atMs, durationMs, magnitudeMs].every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0)
          || atMs > LOAD_CHAOS_LIMITS.maxDurationMs || durationMs > LOAD_CHAOS_LIMITS.maxDurationMs
          || magnitudeMs > LOAD_CHAOS_LIMITS.maxDurationMs) {
        fail("invalid_fault", "fault atMs/durationMs/magnitudeMs must be finite, >= 0, within bounds");
      }
      out.faults.push({ kind: f.kind, atMs, durationMs, magnitudeMs });
    }
  }
  return out;
}

// Binary min-heap keyed by (time, seq) — deterministic tie-breaking.
class EventHeap {
  #a = [];
  get size() { return this.#a.length; }
  push(ev) {
    const a = this.#a; a.push(ev);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].time < a[i].time || (a[p].time === a[i].time && a[p].seq < a[i].seq)) break;
      [a[p], a[i]] = [a[i], a[p]]; i = p;
    }
  }
  pop() {
    const a = this.#a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        for (const c of [l, r]) {
          if (c < a.length && (a[c].time < a[m].time || (a[c].time === a[m].time && a[c].seq < a[m].seq))) m = c;
        }
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]]; i = m;
      }
    }
    return top;
  }
}

const FAILING_FAULTS = ["disk_full", "network_partition", "provider_down"]; // priority order

// Discrete-event simulation state. One method per event kind keeps each
// handler small; PRNG draw order and event seq order match the original
// inline loop exactly (arrivals pre-sampled in id order, then restart
// events, service jitter drawn at start time).
class ScenarioSimulation {
  constructor(sc) {
    this.sc = sc;
    this.prng = createPrng(sc.seed);
    this.heap = new EventHeap();
    this.seq = 0;
    this.queue = [];
    this.qHead = 0;
    this.inService = new Map();
    this.busy = 0;
    this.downCount = 0;
    this.arrived = 0;
    this.maxQueueDepth = 0;
    this.virtualEndMs = 0;
    this.counts = { accepted: 0, rejected429: 0, completed: 0, failed: 0, uncertain: 0,
      retries: 0, uncertainRetried: 0, resumedAfterRestart: 0, degraded: 0 };
    this.completionIds = [];
    this.uncertainIds = [];
    this.latencies = [];
    this.faultOutcomes = Object.fromEntries(FAULT_KINDS.map((k) =>
      [k, { failed: 0, uncertain: 0, retried: 0, degraded: 0 }]));
    this.#seedEvents();
  }

  #push(ev) { this.heap.push({ seq: this.seq++, ...ev }); }

  #seedEvents() {
    const { sc, prng } = this;
    // Pre-sample arrivals in fixed order so the stream is seed-stable.
    const runs = [];
    let t = 0;
    for (let i = 0; i < sc.totalRuns; i++) {
      if (i > 0) t += Math.max(0, sc.arrivalIntervalMs + (prng() * 2 - 1) * sc.arrivalJitterMs);
      runs.push({ id: i, arrivalMs: t, external: prng() < sc.externalStepFraction,
        state: "pending", attempts: 0, token: 0 });
    }
    for (const run of runs) this.#push({ time: run.arrivalMs, type: "arrival", run });
    for (const f of sc.faults) {
      if (f.kind === "daemon_restart") this.#push({ time: f.atMs, type: "restart", fault: f });
    }
  }

  #faultActive(kind, now) {
    return this.sc.faults.some((f) => f.kind === kind && now >= f.atMs && now < f.atMs + f.durationMs);
  }

  #queueDepth() { return this.queue.length - this.qHead; }

  #noteQueueDepth() { this.maxQueueDepth = Math.max(this.maxQueueDepth, this.#queueDepth()); }

  #tryStart(now) {
    // downCount counts overlapping daemon_restarts: nothing starts until
    // every restart has ended. The guard sits outside the loop because
    // loop progress is busy/queueDepth, which #startNext advances.
    if (this.downCount > 0) return;
    while (this.busy < this.sc.workers && this.#queueDepth() > 0) this.#startNext(now);
  }

  #startNext(now) {
    const run = this.queue[this.qHead++];
    if (this.qHead > 4096 && this.qHead * 2 > this.queue.length) {
      this.queue.splice(0, this.qHead);
      this.qHead = 0;
    }
    run.state = "inservice"; run.attempts++; run.token++;
    this.inService.set(run.id, run); this.busy++;
    const service = Math.max(1, this.sc.serviceMs + (this.prng() * 2 - 1) * this.sc.serviceJitterMs);
    this.#push({ time: now + service, type: "completion", run, token: run.token });
  }

  #onArrival(ev) {
    this.arrived++;
    const run = ev.run;
    const canStartNow = this.downCount === 0 && this.busy < this.sc.workers && this.#queueDepth() === 0;
    if (!canStartNow && this.#queueDepth() >= this.sc.queueCapacity) {
      run.state = "rejected"; this.counts.rejected429++; // honest 429, counted, never silent
      return;
    }
    this.counts.accepted++; run.state = "queued"; this.queue.push(run);
    this.#noteQueueDepth();
    this.#tryStart(ev.time);
  }

  #onCompletion(ev) {
    const run = ev.run;
    if (run.state !== "inservice" || run.token !== ev.token) return; // stale after restart
    this.inService.delete(run.id); this.busy--;
    this.#settleCompletion(run, ev.time);
    this.#tryStart(ev.time);
  }

  #settleCompletion(run, now) {
    const fault = FAILING_FAULTS.find((k) => this.#faultActive(k, now));
    if (fault && run.external) return this.#markUncertain(run, fault);
    if (fault && run.attempts <= this.sc.maxRetries) return this.#requeueForRetry(run, fault);
    if (fault) return this.#markFailed(run, fault);
    return this.#markCompleted(run, now);
  }

  #markUncertain(run, faultKind) {
    // External step may or may not have acted: UNCERTAIN, never re-acted/retried.
    run.state = "uncertain"; this.counts.uncertain++; this.uncertainIds.push(run.id);
    this.faultOutcomes[faultKind].uncertain++;
  }

  #requeueForRetry(run, fault) {
    run.state = "queued"; this.counts.retries++; this.faultOutcomes[fault].retried++;
    this.queue.push(run); this.#noteQueueDepth();
  }

  #markFailed(run, fault) {
    run.state = "failed"; this.counts.failed++; this.faultOutcomes[fault].failed++;
  }

  #markCompleted(run, now) {
    run.state = "completed"; this.counts.completed++; this.completionIds.push(run.id);
    this.latencies.push(Math.max(0, now - run.arrivalMs));
    if (this.#faultActive("clock_skew", now)) {
      this.counts.degraded++; this.faultOutcomes.clock_skew.degraded++;
    }
  }

  #onRestart(ev) {
    this.downCount++;
    const requeue = [];
    for (const run of this.inService.values()) {
      run.token++; // invalidate the pending completion event
      if (run.external) {
        this.#markUncertain(run, "daemon_restart");
      } else {
        run.state = "queued"; requeue.push(run); this.counts.resumedAfterRestart++;
      }
    }
    this.inService.clear(); this.busy = 0;
    if (requeue.length) this.queue.splice(this.qHead, 0, ...requeue);
    this.#noteQueueDepth();
    this.#push({ time: ev.time + ev.fault.durationMs, type: "restartEnd" });
  }

  #onRestartEnd(ev) {
    this.downCount = Math.max(0, this.downCount - 1);
    this.#tryStart(ev.time);
  }

  #dispatch(ev) {
    if (ev.type === "arrival") this.#onArrival(ev);
    else if (ev.type === "completion") this.#onCompletion(ev);
    else if (ev.type === "restart") this.#onRestart(ev);
    else if (ev.type === "restartEnd") this.#onRestartEnd(ev);
  }

  run() {
    while (this.heap.size) {
      const ev = this.heap.pop();
      if (ev.time > this.sc.maxDurationMs) break;
      this.virtualEndMs = Math.max(this.virtualEndMs, ev.time);
      this.#dispatch(ev);
    }
    return this;
  }

  #percentile(p) {
    if (!this.latencies.length) return null;
    const idx = Math.min(this.latencies.length - 1, Math.ceil((p / 100) * this.latencies.length) - 1);
    return Math.round(this.latencies[idx] * 1000) / 1000;
  }

  report(scenarioHash) {
    const { sc, counts: c } = this;
    const stillQueued = this.#queueDepth() + this.inService.size;
    const notArrived = sc.totalRuns - this.arrived;
    this.latencies.sort((a, b) => a - b);
    const duplicateCompletions = this.completionIds.length - new Set(this.completionIds).size;
    const includeIds = sc.totalRuns <= LOAD_CHAOS_LIMITS.maxIdsInReport;
    const report = {
      seed: sc.seed, scenarioHash, totalRuns: sc.totalRuns,
      accepted: c.accepted, rejected429: c.rejected429, notArrived,
      completed: c.completed, failed: c.failed, uncertain: c.uncertain, stillQueued,
      retries: c.retries, uncertainRetried: c.uncertainRetried,
      resumedAfterRestart: c.resumedAfterRestart, degraded: c.degraded,
      duplicateCompletions, maxQueueDepth: this.maxQueueDepth,
      errorRate: c.accepted ? c.failed / c.accepted : 0,
      uncertainRate: c.accepted ? c.uncertain / c.accepted : 0,
      latencyMs: { p50: this.#percentile(50), p95: this.#percentile(95), p99: this.#percentile(99),
        exact: true, samples: this.latencies.length },
      faultOutcomes: this.faultOutcomes,
      virtualDurationMs: Math.round(this.virtualEndMs * 1000) / 1000,
      completionIds: includeIds ? this.completionIds : null,
      uncertainIds: includeIds ? this.uncertainIds : null,
      completionDigest: hash(this.completionIds.join(",")),
    };
    report.invariants = checkInvariants(report);
    report.reportHash = hash(JSON.stringify({ ...report, invariants: undefined }));
    return report;
  }
}

/** Run one deterministic load/chaos scenario; returns the invariant-checked report. */
export function runScenario(input = {}) {
  const sc = normalizeScenario(input);
  const scenarioHash = hash(JSON.stringify(sc));
  return new ScenarioSimulation(sc).run().report(scenarioHash);
}

const REPORT_COUNT_FIELDS = ["totalRuns", "accepted", "rejected429", "notArrived",
  "completed", "failed", "uncertain", "stillQueued", "duplicateCompletions", "uncertainRetried"];

function invalidCountFieldViolations(report) {
  // Counts are integers within the simulation cap; fractional or
  // over-cap counts are forged, however well they balance.
  return REPORT_COUNT_FIELDS
    .filter((f) => !Number.isInteger(report[f]) || report[f] < 0
      || report[f] > LOAD_CHAOS_LIMITS.maxRuns)
    .map((f) => `invalid_field:${f}`);
}

function accountingViolations(report) {
  const violations = [];
  if (report.accepted !== report.completed + report.failed + report.uncertain + report.stillQueued) {
    violations.push("accepted_accounting");
  }
  if (report.totalRuns !== report.accepted + report.rejected429 + report.notArrived) {
    violations.push("total_accounting");
  }
  if (report.duplicateCompletions !== 0) violations.push("duplicate_completions");
  if (report.uncertainRetried !== 0) violations.push("uncertain_retried");
  return violations;
}

function idListViolations(report, field, expectedCount) {
  const ids = report[field];
  if (ids === null) {
    // Genuine reports omit ids only above the report cap; null below
    // it hides duplicates/overlap and is a violation, not a pass.
    return report.totalRuns > LOAD_CHAOS_LIMITS.maxIdsInReport ? [] : [`missing_ids:${field}`];
  }
  // Length bound checked before any Set construction (DoS guard).
  if (!Array.isArray(ids) || ids.length > LOAD_CHAOS_LIMITS.maxIdsInReport) {
    return [`invalid_ids:${field}`];
  }
  const violations = [];
  if (ids.length !== expectedCount) violations.push(`id_count_mismatch:${field}`);
  if (ids.some((id) => !Number.isInteger(id) || id < 0 || id >= report.totalRuns)) {
    violations.push(`id_out_of_range:${field}`);
  }
  if (new Set(ids).size !== ids.length) violations.push(`duplicate_ids:${field}`);
  return violations;
}

function idViolations(report) {
  const violations = [
    ...idListViolations(report, "completionIds", report.completed),
    ...idListViolations(report, "uncertainIds", report.uncertain),
  ];
  const { completionIds, uncertainIds } = report;
  if (Array.isArray(completionIds) && Array.isArray(uncertainIds)
      && completionIds.length <= LOAD_CHAOS_LIMITS.maxIdsInReport
      && uncertainIds.length <= LOAD_CHAOS_LIMITS.maxIdsInReport) {
    const completed = new Set(completionIds);
    if (uncertainIds.some((id) => completed.has(id))) violations.push("id_overlap");
    const dup = completionIds.length - completed.size;
    if (report.duplicateCompletions !== dup) violations.push("duplicate_count_mismatch");
  }
  return violations;
}

function invalidRateViolations(report) {
  // Rates must recompute from the counts, not merely lie in [0, 1].
  const expected = {
    errorRate: report.accepted ? report.failed / report.accepted : 0,
    uncertainRate: report.accepted ? report.uncertain / report.accepted : 0,
  };
  return Object.keys(expected)
    .filter((f) => typeof report[f] !== "number" || !Number.isFinite(report[f])
      || Math.abs(report[f] - expected[f]) > 1e-12)
    .map((f) => `invalid_rate:${f}`);
}

/** Recompute the accounting invariants over a report; violations are named. */
export function checkInvariants(report) {
  if (!isObj(report)) return { ok: false, violations: ["report_not_object"] };
  const fieldViolations = invalidCountFieldViolations(report);
  const violations = [
    ...fieldViolations,
    ...(fieldViolations.length ? [] : [...accountingViolations(report),
      ...idViolations(report), ...invalidRateViolations(report)]),
  ];
  return { ok: violations.length === 0, violations };
}

/** Stateful wrapper: hash-chained audit of scenario runs (metadata only). */
export class LoadChaosHarness {
  #audit = [];
  #anchor = "genesis";
  #seq = 0;

  run(scenario) {
    const report = runScenario(scenario);
    const prev = this.#audit.at(-1)?.hash ?? this.#anchor;
    const entry = { seq: ++this.#seq, seed: report.seed, scenarioHash: report.scenarioHash,
      reportHash: report.reportHash, accepted: report.accepted, completed: report.completed,
      failed: report.failed, uncertain: report.uncertain, rejected429: report.rejected429,
      invariantsOk: report.invariants.ok, prev };
    entry.hash = hash(JSON.stringify(entry));
    this.#audit.push(entry);
    if (this.#audit.length > LOAD_CHAOS_LIMITS.maxAuditEntries) {
      const dropped = this.#audit.splice(0, this.#audit.length - LOAD_CHAOS_LIMITS.maxAuditEntries);
      this.#anchor = dropped.at(-1).hash;
    }
    return report;
  }

  audit() { return this.#audit.map((e) => ({ ...e })); }

  verifyAudit() {
    let prev = this.#anchor;
    for (const e of this.#audit) {
      if (e.prev !== prev) return false;
      const { hash: stored, ...rest } = e;
      if (hash(JSON.stringify({ ...rest, prev: e.prev })) !== stored) return false;
      prev = stored;
    }
    return true;
  }
}
