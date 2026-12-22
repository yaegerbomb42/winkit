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
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) fail("unknown_key", `unknown key: ${k}`, { key: k });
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

/**
 * Pure scale model: registered users -> runs/day, events/day,
 * storage/egress estimates. Assumptions are explicit inputs with
 * defaults, echoed in the output; overflow is refused, never Infinity.
 */
export function scaleModel(input = {}) {
  if (!isObj(input)) fail("invalid_users", "scaleModel input must be an object");
  rejectUnknown(input, ["preset", "registeredUsers", "assumptions"]);
  let users = input.registeredUsers;
  if (input.preset !== undefined) {
    if (!Object.hasOwn(SCALE_PRESETS, input.preset)) fail("invalid_preset", `unknown preset: ${input.preset}`);
    if (users !== undefined && users !== SCALE_PRESETS[input.preset]) {
      fail("invalid_users", "preset and registeredUsers disagree");
    }
    users = SCALE_PRESETS[input.preset];
  }
  if (typeof users !== "number" || Number.isNaN(users)) fail("invalid_users", "registeredUsers must be a number");
  if (!Number.isInteger(users) || users < 1 || users > LOAD_CHAOS_LIMITS.maxUsers) {
    fail("users_out_of_bounds", `registeredUsers must be an integer in [1, ${LOAD_CHAOS_LIMITS.maxUsers}]`);
  }
  const assumptions = { ...ASSUMPTION_DEFAULTS };
  if (input.assumptions !== undefined) {
    if (!isObj(input.assumptions)) fail("invalid_assumption", "assumptions must be an object");
    rejectUnknown(input.assumptions, Object.keys(ASSUMPTION_DEFAULTS));
    for (const [k, v] of Object.entries(input.assumptions)) {
      const [lo, hi] = ASSUMPTION_RANGES[k];
      // lo is exclusive only for the zero-floored fractions/rates.
      const belowLo = lo === 0 && k !== "egressBytesPerRun" ? v <= 0 : v < lo;
      if (typeof v !== "number" || !Number.isFinite(v) || v > hi || belowLo) {
        fail("invalid_assumption", `${k} must be in (${lo}, ${hi}]`, { key: k });
      }
      assumptions[k] = v;
    }
  }
  const runsPerDay = Math.round(users * assumptions.dauFraction * assumptions.runsPerDauPerDay);
  const eventsPerDay = runsPerDay * assumptions.eventsPerRun;
  const storageBytesRetained = eventsPerDay * assumptions.bytesPerEvent * assumptions.retentionDays;
  const egressBytesPerDay = runsPerDay * assumptions.egressBytesPerRun;
  const peakRunsPerSec = (runsPerDay / 86400) * assumptions.peakFactor;
  for (const v of [runsPerDay, eventsPerDay, storageBytesRetained, egressBytesPerDay, peakRunsPerSec]) {
    if (!Number.isFinite(v) || v > Number.MAX_SAFE_INTEGER) fail("scale_overflow", "scale estimate overflowed safe range");
  }
  return {
    registeredUsers: users,
    preset: input.preset ?? null,
    runsPerDay, eventsPerDay, storageBytesRetained, egressBytesPerDay,
    peakRunsPerSec: Math.round(peakRunsPerSec * 1000) / 1000,
    assumptions,
  };
}

// ---------------------------------------------------------------- simulation

const SCENARIO_KEYS = ["seed", "totalRuns", "arrivalIntervalMs", "arrivalJitterMs",
  "serviceMs", "serviceJitterMs", "workers", "queueCapacity",
  "externalStepFraction", "maxRetries", "maxDurationMs", "faults"];

function numField(s, key, def, lo, hi, code, integer = false) {
  const v = s[key] ?? def;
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
      if (!FAULT_KINDS.includes(f.kind)) fail("invalid_fault_kind", `unknown fault kind: ${f.kind}`);
      const atMs = f.atMs, durationMs = f.durationMs, magnitudeMs = f.magnitudeMs ?? 0;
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

/** Run one deterministic load/chaos scenario; returns the invariant-checked report. */
export function runScenario(input = {}) {
  const sc = normalizeScenario(input);
  const prng = createPrng(sc.seed);
  const scenarioHash = hash(JSON.stringify(sc));

  // Pre-sample arrivals in fixed order so the stream is seed-stable.
  const runs = [];
  let t = 0;
  for (let i = 0; i < sc.totalRuns; i++) {
    if (i > 0) t += Math.max(0, sc.arrivalIntervalMs + (prng() * 2 - 1) * sc.arrivalJitterMs);
    runs.push({ id: i, arrivalMs: t, external: prng() < sc.externalStepFraction,
      state: "pending", attempts: 0, token: 0 });
  }

  const heap = new EventHeap();
  let seq = 0;
  for (const run of runs) heap.push({ time: run.arrivalMs, seq: seq++, type: "arrival", run });
  for (const f of sc.faults) {
    if (f.kind === "daemon_restart") heap.push({ time: f.atMs, seq: seq++, type: "restart", fault: f });
  }
  const faultActive = (kind, now) =>
    sc.faults.some((f) => f.kind === kind && now >= f.atMs && now < f.atMs + f.durationMs);

  const queue = []; let qHead = 0;
  const inService = new Map();
  let busy = 0, downCount = 0, arrived = 0, maxQueueDepth = 0, virtualEndMs = 0;
  const c = { accepted: 0, rejected429: 0, completed: 0, failed: 0, uncertain: 0,
    retries: 0, uncertainRetried: 0, resumedAfterRestart: 0, degraded: 0 };
  const completionIds = [], uncertainIds = [], latencies = [];
  const faultOutcomes = Object.fromEntries(FAULT_KINDS.map((k) =>
    [k, { failed: 0, uncertain: 0, retried: 0, degraded: 0 }]));
  const queueDepth = () => queue.length - qHead;

  function tryStart(now) {
    while (downCount === 0 && busy < sc.workers && queueDepth() > 0) {
      const run = queue[qHead++];
      if (qHead > 4096 && qHead * 2 > queue.length) { queue.splice(0, qHead); qHead = 0; }
      run.state = "inservice"; run.attempts++; run.token++;
      inService.set(run.id, run); busy++;
      const service = Math.max(1, sc.serviceMs + (prng() * 2 - 1) * sc.serviceJitterMs);
      heap.push({ time: now + service, seq: seq++, type: "completion", run, token: run.token });
    }
  }

  while (heap.size) {
    const ev = heap.pop();
    if (ev.time > sc.maxDurationMs) break;
    virtualEndMs = Math.max(virtualEndMs, ev.time);
    const now = ev.time;
    if (ev.type === "arrival") {
      arrived++;
      const run = ev.run;
      const canStartNow = downCount === 0 && busy < sc.workers && queueDepth() === 0;
      if (canStartNow || queueDepth() < sc.queueCapacity) {
        c.accepted++; run.state = "queued"; queue.push(run);
        maxQueueDepth = Math.max(maxQueueDepth, queueDepth());
        tryStart(now);
      } else {
        run.state = "rejected"; c.rejected429++; // honest 429, counted, never silent
      }
    } else if (ev.type === "completion") {
      const run = ev.run;
      if (run.state !== "inservice" || run.token !== ev.token) continue; // stale after restart
      inService.delete(run.id); busy--;
      const fault = FAILING_FAULTS.find((k) => faultActive(k, now));
      if (fault && run.external) {
        // External step may or may not have acted: UNCERTAIN, never re-acted/retried.
        run.state = "uncertain"; c.uncertain++; uncertainIds.push(run.id);
        faultOutcomes[fault].uncertain++;
      } else if (fault && run.attempts <= sc.maxRetries) {
        run.state = "queued"; c.retries++; faultOutcomes[fault].retried++;
        queue.push(run); maxQueueDepth = Math.max(maxQueueDepth, queueDepth());
      } else if (fault) {
        run.state = "failed"; c.failed++; faultOutcomes[fault].failed++;
      } else {
        run.state = "completed"; c.completed++; completionIds.push(run.id);
        latencies.push(Math.max(0, now - run.arrivalMs));
        if (faultActive("clock_skew", now)) { c.degraded++; faultOutcomes.clock_skew.degraded++; }
      }
      tryStart(now);
    } else if (ev.type === "restart") {
      downCount++;
      const requeue = [];
      for (const run of inService.values()) {
        run.token++; // invalidate the pending completion event
        if (run.external) {
          run.state = "uncertain"; c.uncertain++; uncertainIds.push(run.id);
          faultOutcomes.daemon_restart.uncertain++;
        } else {
          run.state = "queued"; requeue.push(run); c.resumedAfterRestart++;
        }
      }
      inService.clear(); busy = 0;
      if (requeue.length) { queue.splice(qHead, 0, ...requeue); }
      maxQueueDepth = Math.max(maxQueueDepth, queueDepth());
      heap.push({ time: now + ev.fault.durationMs, seq: seq++, type: "restartEnd" });
    } else if (ev.type === "restartEnd") {
      downCount = Math.max(0, downCount - 1);
      tryStart(now);
    }
  }

  const stillQueued = queueDepth() + inService.size;
  const notArrived = sc.totalRuns - arrived;
  latencies.sort((a, b) => a - b);
  const pct = (p) => latencies.length
    ? Math.round(latencies[Math.min(latencies.length - 1, Math.ceil((p / 100) * latencies.length) - 1)] * 1000) / 1000
    : null;
  const duplicateCompletions = completionIds.length - new Set(completionIds).size;
  const includeIds = sc.totalRuns <= LOAD_CHAOS_LIMITS.maxIdsInReport;

  const report = {
    seed: sc.seed, scenarioHash, totalRuns: sc.totalRuns,
    accepted: c.accepted, rejected429: c.rejected429, notArrived,
    completed: c.completed, failed: c.failed, uncertain: c.uncertain, stillQueued,
    retries: c.retries, uncertainRetried: c.uncertainRetried,
    resumedAfterRestart: c.resumedAfterRestart, degraded: c.degraded,
    duplicateCompletions, maxQueueDepth,
    errorRate: c.accepted ? c.failed / c.accepted : 0,
    uncertainRate: c.accepted ? c.uncertain / c.accepted : 0,
    latencyMs: { p50: pct(50), p95: pct(95), p99: pct(99), exact: true, samples: latencies.length },
    faultOutcomes, virtualDurationMs: Math.round(virtualEndMs * 1000) / 1000,
    completionIds: includeIds ? completionIds : null,
    uncertainIds: includeIds ? uncertainIds : null,
    completionDigest: hash(completionIds.join(",")),
  };
  report.invariants = checkInvariants(report);
  report.reportHash = hash(JSON.stringify({ ...report, invariants: undefined }));
  return report;
}

/** Recompute the accounting invariants over a report; violations are named. */
export function checkInvariants(report) {
  const violations = [];
  if (!isObj(report)) return { ok: false, violations: ["report_not_object"] };
  const fields = ["totalRuns", "accepted", "rejected429", "notArrived",
    "completed", "failed", "uncertain", "stillQueued", "duplicateCompletions", "uncertainRetried"];
  for (const f of fields) {
    if (typeof report[f] !== "number" || !Number.isFinite(report[f]) || report[f] < 0) {
      violations.push(`invalid_field:${f}`);
    }
  }
  if (!violations.length) {
    if (report.accepted !== report.completed + report.failed + report.uncertain + report.stillQueued) {
      violations.push("accepted_accounting");
    }
    if (report.totalRuns !== report.accepted + report.rejected429 + report.notArrived) {
      violations.push("total_accounting");
    }
    if (report.duplicateCompletions !== 0) violations.push("duplicate_completions");
    if (report.uncertainRetried !== 0) violations.push("uncertain_retried");
  }
  if (Array.isArray(report.completionIds)
      && new Set(report.completionIds).size !== report.completionIds.length) {
    violations.push("duplicate_completion_ids");
  }
  for (const f of ["errorRate", "uncertainRate"]) {
    if (typeof report[f] !== "number" || !(report[f] >= 0 && report[f] <= 1)) violations.push(`invalid_rate:${f}`);
  }
  return { ok: violations.length === 0, violations };
}

/** Stateful wrapper: hash-chained audit of scenario runs (metadata only). */
export class LoadChaosHarness {
  #audit = [];
  #anchor = "genesis";
  #seq = 0;

  run(scenario) {
    const report = runScenario(scenario);
    const prev = this.#audit.length ? this.#audit[this.#audit.length - 1].hash : this.#anchor;
    const entry = { seq: ++this.#seq, seed: report.seed, scenarioHash: report.scenarioHash,
      reportHash: report.reportHash, accepted: report.accepted, completed: report.completed,
      failed: report.failed, uncertain: report.uncertain, rejected429: report.rejected429,
      invariantsOk: report.invariants.ok, prev };
    entry.hash = hash(JSON.stringify(entry));
    this.#audit.push(entry);
    if (this.#audit.length > LOAD_CHAOS_LIMITS.maxAuditEntries) {
      const dropped = this.#audit.splice(0, this.#audit.length - LOAD_CHAOS_LIMITS.maxAuditEntries);
      this.#anchor = dropped[dropped.length - 1].hash;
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
