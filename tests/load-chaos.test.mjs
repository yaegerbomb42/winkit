/* Step 79 load/chaos harness core: deterministic seeded discrete-event
   simulation + 19k/100k/1M scale model + chaos fault schedule.
   Failing-first: server/winkit/daemon/platform/load-chaos.mjs did not
   exist before this lane (only atomic-files-chaos test + archived soak
   docs on main; no load model, no chaos schedule, no invariant report).
   Run: node --test tests/load-chaos.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import {
  LOAD_CHAOS_LIMITS, SCALE_PRESETS, FAULT_KINDS, LoadChaosError,
  createPrng, scaleModel, runScenario, checkInvariants, LoadChaosHarness,
} from "../server/winkit/daemon/platform/load-chaos.mjs";

const code = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof LoadChaosError, String(e)); return e.code; } assert.fail("expected throw"); };
const base = (over = {}) => ({ seed: 42, totalRuns: 100, arrivalIntervalMs: 10, arrivalJitterMs: 5,
  serviceMs: 50, serviceJitterMs: 20, workers: 4, queueCapacity: 100, ...over });

test("limits/presets/fault kinds frozen; prng deterministic and seed-sensitive", () => {
  assert.ok(Object.isFrozen(LOAD_CHAOS_LIMITS));
  assert.deepEqual({ ...SCALE_PRESETS }, { "19k": 19000, "100k": 100000, "1M": 1000000 });
  assert.deepEqual([...FAULT_KINDS].sort(),
    ["clock_skew", "daemon_restart", "disk_full", "network_partition", "provider_down"]);
  const a = createPrng(7), b = createPrng(7), c = createPrng(8);
  const sa = [a(), a(), a()], sb = [b(), b(), b()], sc = [c(), c(), c()];
  assert.deepEqual(sa, sb); assert.notDeepEqual(sa, sc);
  for (const v of sa) assert.ok(v >= 0 && v < 1);
  assert.equal(code(() => createPrng(-1)), "invalid_seed");
  assert.equal(code(() => createPrng(NaN)), "invalid_seed");
});

test("scale model: presets monotonic, assumptions echoed, finite outputs", () => {
  const models = ["19k", "100k", "1M"].map((preset) => scaleModel({ preset }));
  for (let i = 1; i < models.length; i++) {
    assert.ok(models[i].runsPerDay > models[i - 1].runsPerDay);
    assert.ok(models[i].eventsPerDay > models[i - 1].eventsPerDay);
    assert.ok(models[i].storageBytesRetained > models[i - 1].storageBytesRetained);
  }
  const m = models[0];
  assert.equal(m.registeredUsers, 19000);
  assert.ok(m.assumptions.dauFraction > 0 && m.assumptions.eventsPerRun > 0);
  assert.ok(m.peakRunsPerSec > 0 && m.egressBytesPerDay > 0);
  for (const v of Object.values(m)) if (typeof v === "number") assert.ok(Number.isFinite(v));
  const custom = scaleModel({ registeredUsers: 5000, assumptions: { dauFraction: 0.5, runsPerDauPerDay: 2 } });
  assert.equal(custom.runsPerDay, 5000);
  assert.equal(custom.assumptions.dauFraction, 0.5);
});

test("scale model: overflow/garbage rejected with named errors, never Infinity", () => {
  assert.equal(code(() => scaleModel({ registeredUsers: 1e308 })), "users_out_of_bounds");
  assert.equal(code(() => scaleModel({ registeredUsers: NaN })), "invalid_users");
  assert.equal(code(() => scaleModel({ registeredUsers: -5 })), "users_out_of_bounds");
  assert.equal(code(() => scaleModel({ preset: "10M" })), "invalid_preset");
  assert.equal(code(() => scaleModel({ registeredUsers: 100, assumptions: { dauFraction: 2 } })), "invalid_assumption");
  assert.equal(code(() => scaleModel({ registeredUsers: 100, taskText: "hi" })), "unknown_key");
  assert.equal(code(() => scaleModel({})), "invalid_users");
});

test("determinism: same seed identical report, different seed differs", () => {
  const r1 = runScenario(base()), r2 = runScenario(base()), r3 = runScenario(base({ seed: 43 }));
  assert.deepEqual(r1, r2);
  assert.notEqual(r1.reportHash, r3.reportHash);
  assert.equal(r1.completed, 100); assert.equal(r1.rejected429, 0);
  assert.ok(r1.latencyMs.p50 <= r1.latencyMs.p95 && r1.latencyMs.p95 <= r1.latencyMs.p99);
  assert.equal(r1.invariants.ok, true);
});

test("backpressure: excess arrivals are counted 429s, never silently dropped", () => {
  const r = runScenario(base({ totalRuns: 50, arrivalIntervalMs: 1, arrivalJitterMs: 0,
    serviceMs: 100, serviceJitterMs: 0, workers: 1, queueCapacity: 2 }));
  assert.ok(r.rejected429 > 0);
  assert.ok(r.maxQueueDepth <= 2);
  assert.equal(r.accepted + r.rejected429 + r.notArrived, 50);
  assert.equal(r.accepted, r.completed + r.failed + r.uncertain + r.stillQueued);
  assert.equal(r.invariants.ok, true);
});

test("provider_down: non-external fails honestly, external is UNCERTAIN and never retried", () => {
  const fault = [{ kind: "provider_down", atMs: 0, durationMs: 100000 }];
  const plain = runScenario(base({ externalStepFraction: 0, maxRetries: 0, faults: fault }));
  assert.equal(plain.completed, 0); assert.ok(plain.failed > 0);
  assert.ok(plain.faultOutcomes.provider_down.failed > 0);
  const ext = runScenario(base({ externalStepFraction: 1, maxRetries: 3, faults: fault }));
  assert.equal(ext.completed, 0); assert.ok(ext.uncertain > 0);
  assert.equal(ext.retries, 0); assert.equal(ext.uncertainRetried, 0);
  assert.ok(ext.uncertainRate > 0);
  assert.equal(ext.invariants.ok, true);
});

test("disk_full and network_partition map to named failed/UNCERTAIN states", () => {
  const disk = runScenario(base({ externalStepFraction: 0, maxRetries: 0,
    faults: [{ kind: "disk_full", atMs: 0, durationMs: 100000 }] }));
  assert.equal(disk.completed, 0); assert.ok(disk.faultOutcomes.disk_full.failed > 0);
  const part = runScenario(base({ externalStepFraction: 1, maxRetries: 2,
    faults: [{ kind: "network_partition", atMs: 0, durationMs: 100000 }] }));
  assert.ok(part.uncertain > 0); assert.equal(part.uncertainRetried, 0);
  assert.ok(part.faultOutcomes.network_partition.uncertain > 0);
});

test("clock_skew degrades but does not corrupt latencies or lose runs", () => {
  const r = runScenario(base({ faults: [{ kind: "clock_skew", atMs: 0, durationMs: 100000, magnitudeMs: 5000 }] }));
  assert.equal(r.completed, 100);
  assert.ok(r.degraded > 0);
  assert.ok(r.latencyMs.p50 >= 0 && r.latencyMs.p99 >= r.latencyMs.p50);
  assert.equal(r.invariants.ok, true);
});

test("daemon_restart resumes queued/in-flight non-external work exactly once", () => {
  const r = runScenario(base({ totalRuns: 20, arrivalIntervalMs: 10, arrivalJitterMs: 0,
    serviceMs: 100, serviceJitterMs: 0, workers: 2, externalStepFraction: 0,
    faults: [{ kind: "daemon_restart", atMs: 25, durationMs: 50 }] }));
  assert.equal(r.completed, 20);
  assert.ok(r.resumedAfterRestart > 0);
  assert.equal(new Set(r.completionIds).size, r.completionIds.length);
  assert.equal(r.duplicateCompletions, 0);
  assert.equal(r.invariants.ok, true);
});

test("daemon_restart: in-flight external steps become UNCERTAIN, never re-acted", () => {
  const r = runScenario(base({ totalRuns: 20, arrivalIntervalMs: 10, arrivalJitterMs: 0,
    serviceMs: 100, serviceJitterMs: 0, workers: 2, externalStepFraction: 1, maxRetries: 3,
    faults: [{ kind: "daemon_restart", atMs: 25, durationMs: 50 }] }));
  assert.ok(r.uncertain > 0);
  assert.equal(r.uncertainRetried, 0);
  for (const id of r.uncertainIds) assert.ok(!r.completionIds.includes(id));
  assert.equal(new Set(r.completionIds).size, r.completionIds.length);
  assert.equal(r.invariants.ok, true);
});

test("overlapping daemon_restarts: work stays down until every restart ends", () => {
  // Restart A ends at 110, restart B (started while already down) ends at
  // 220. downCount is a count, not a boolean: the first run must not start
  // at 110, only at 220, completing at 320. A boolean flag cleared by the
  // first restartEnd would complete 2 runs by the 400 cutoff instead of 1.
  const r = runScenario(base({ totalRuns: 3, arrivalIntervalMs: 0, arrivalJitterMs: 0,
    serviceMs: 100, serviceJitterMs: 0, workers: 1, queueCapacity: 10,
    externalStepFraction: 0, maxDurationMs: 400, faults: [
      { kind: "daemon_restart", atMs: 10, durationMs: 100 },
      { kind: "daemon_restart", atMs: 20, durationMs: 200 },
    ] }));
  assert.equal(r.completed, 1);
  assert.equal(r.virtualDurationMs, 320);
  assert.equal(r.resumedAfterRestart, 1);
  assert.equal(r.stillQueued, 2);
  assert.equal(r.duplicateCompletions, 0);
  assert.equal(r.invariants.ok, true);
});

test("mixed chaos: invariant accounting holds, violations listed not hidden", () => {
  const r = runScenario(base({ totalRuns: 500, externalStepFraction: 0.4, maxRetries: 1, faults: [
    { kind: "provider_down", atMs: 200, durationMs: 300 },
    { kind: "disk_full", atMs: 800, durationMs: 200 },
    { kind: "clock_skew", atMs: 100, durationMs: 500, magnitudeMs: 2000 },
    { kind: "daemon_restart", atMs: 600, durationMs: 100 },
    { kind: "network_partition", atMs: 1200, durationMs: 300 },
  ] }));
  assert.equal(r.accepted, r.completed + r.failed + r.uncertain + r.stillQueued);
  assert.equal(r.invariants.ok, true);
  assert.deepEqual(r.invariants.violations, []);
  assert.ok(r.errorRate >= 0 && r.errorRate <= 1);
  const broken = checkInvariants({ ...r, completed: r.completed + 1 });
  assert.equal(broken.ok, false); assert.ok(broken.violations.length > 0);
});

test("maxDuration cutoff: unfinished work is stillQueued, unarrived counted", () => {
  const r = runScenario(base({ totalRuns: 50, serviceMs: 10000, serviceJitterMs: 0, maxDurationMs: 100 }));
  assert.ok(r.stillQueued > 0);
  assert.equal(r.accepted, r.completed + r.failed + r.uncertain + r.stillQueued);
  assert.equal(r.accepted + r.rejected429 + r.notArrived, 50);
  assert.equal(r.invariants.ok, true);
});

test("scenario validation: bounds, allowlist (no PII/task text), fault shape", () => {
  assert.equal(code(() => runScenario(base({ taskText: "secret" }))), "unknown_key");
  assert.equal(code(() => runScenario(base({ totalRuns: -1 }))), "invalid_total_runs");
  assert.equal(code(() => runScenario(base({ totalRuns: NaN }))), "invalid_total_runs");
  assert.equal(code(() => runScenario(base({ totalRuns: LOAD_CHAOS_LIMITS.maxRuns + 1 }))), "invalid_total_runs");
  assert.equal(code(() => runScenario(base({ workers: 0 }))), "invalid_workers");
  assert.equal(code(() => runScenario(base({ externalStepFraction: 1.5 }))), "invalid_external_fraction");
  assert.equal(code(() => runScenario(base({ faults: [{ kind: "meteor", atMs: 0, durationMs: 1 }] }))), "invalid_fault_kind");
  assert.equal(code(() => runScenario(base({ faults: [{ kind: "provider_down", atMs: -1, durationMs: 1 }] }))), "invalid_fault");
  assert.equal(code(() => runScenario(null)), "invalid_scenario");
});

test("harness audit: hash-chained scenario runs, verifiable, copies isolated", () => {
  const h = new LoadChaosHarness();
  const r1 = h.run(base()); h.run(base({ seed: 9 }));
  const audit = h.audit();
  assert.equal(audit.length, 2);
  assert.equal(audit[0].reportHash, r1.reportHash);
  assert.equal(audit[1].prev, audit[0].hash);
  assert.equal(h.verifyAudit(), true);
  audit[0].reportHash = "tampered";
  assert.equal(h.verifyAudit(), true); // returned copies, internal chain intact
});

test("audit522: error messages never echo unbounded/secret-shaped input verbatim", () => {
  const secret = "sk-" + "A".repeat(5000);
  const grab = (fn) => { try { fn(); } catch (e) { return e; } assert.fail("expected throw"); };
  for (const e of [
    grab(() => runScenario({ [secret]: 1 })),
    grab(() => scaleModel({ preset: secret })),
    grab(() => runScenario({ faults: [{ kind: secret, atMs: 0, durationMs: 1 }] })),
    grab(() => scaleModel({ preset: "19k", assumptions: { [secret]: 1 } })),
  ]) {
    assert.ok(!e.message.includes(secret), e.message.slice(0, 60));
    assert.ok(e.message.length < 200, `message ${e.message.length} chars`);
    assert.ok(!String(e.key ?? "").includes(secret));
  }
});

test("audit522: checkInvariants rejects forged fractional/inconsistent reports", () => {
  const r = runScenario(base({ totalRuns: 10 }));
  assert.equal(checkInvariants(r).ok, true);
  const forged = [
    { ...r, totalRuns: 10.5, accepted: 10.5, completed: 10.5 },
    { ...r, errorRate: 0.9 },
    { ...r, uncertainRate: 0.5 },
    { ...r, completionIds: r.completionIds.slice(0, 2) },
    { ...r, completionIds: r.completionIds.map((id) => id + 100) },
    { ...r, uncertainIds: ["x", "x", -1] },
    { ...r, completed: 9, uncertain: 1, uncertainRate: 0.1, uncertainIds: [r.completionIds[0]] },
    { ...r, completionIds: null, uncertainIds: null },
    { ...r, completionIds: Array.from({ length: LOAD_CHAOS_LIMITS.maxIdsInReport + 1 }, (_, i) => i) },
  ];
  for (const f of forged) assert.equal(checkInvariants(f).ok, false, JSON.stringify(f).slice(0, 120));
});

test("audit522: preset must be a string; null fields do not silently default", () => {
  assert.equal(code(() => scaleModel({ preset: ["19k"] })), "invalid_preset");
  assert.equal(code(() => scaleModel({ preset: { toString: () => "19k" } })), "invalid_preset");
  assert.equal(code(() => scaleModel({ preset: null })), "invalid_preset");
  assert.equal(code(() => runScenario({ seed: null })), "invalid_seed");
  assert.equal(code(() => runScenario({ workers: null })), "invalid_workers");
  assert.equal(code(() => runScenario({ faults: [{ kind: "clock_skew", atMs: 0, durationMs: 1, magnitudeMs: null }] })), "invalid_fault");
});

test("audit522: count-like assumptions are integers; tiny scale never rounds to zero activity", () => {
  for (const k of ["eventsPerRun", "bytesPerEvent", "egressBytesPerRun", "retentionDays"]) {
    assert.equal(code(() => scaleModel({ preset: "19k", assumptions: { [k]: 1.5 } })), "invalid_assumption", k);
  }
  const tiny = scaleModel({ registeredUsers: 1, assumptions: { dauFraction: 0.001, runsPerDauPerDay: 0.001 } });
  assert.ok(tiny.runsPerDay >= 1 && tiny.eventsPerDay > 0 && tiny.peakRunsPerSec > 0);
  const m = scaleModel({ preset: "19k" });
  for (const k of ["runsPerDay", "eventsPerDay", "storageBytesRetained", "egressBytesPerDay"]) {
    assert.ok(Number.isInteger(m[k]), k);
  }
});
