import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { pathToFileURL, fileURLToPath } from "node:url";
import {
  ResourceLedger,
  providerQuotaKey,
  providerQuotaSpecs,
} from "../daemon/core/resource-ledger.mjs";

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "winkit-resource-ledger-"));
}

async function configured({ now = () => 1_000_000, rpm = 10, rpd = 100, tpm = 10_000,
  safetyFraction = 0, snapshotEvery = 250, dir = tempDir(), ...options } = {}) {
  const ledger = new ResourceLedger({ dir, now, snapshotEvery, ...options });
  await ledger.configureProvider("test-provider", {
    rpm, rpd, tpm, now: now(), safetyFraction,
  });
  return { ledger, dir };
}

const key = (metric) => providerQuotaKey("test-provider", metric);
const vector = ({ rpm = 1, rpd = 1, tpm = 100 } = {}) => [
  ...(rpm == null ? [] : [{ key: key("rpm"), amount: rpm }]),
  ...(rpd == null ? [] : [{ key: key("rpd"), amount: rpd }]),
  ...(tpm == null ? [] : [{ key: key("tpm"), amount: tpm }]),
];

test("provider quota specs represent sliding RPM/TPM and explicit fixed RPD reset", () => {
  const now = 1_000_000;
  const specs = providerQuotaSpecs("Groq", {
    rpm: 30, rpd: 1000, tpm: 60_000,
    dailyResetAtMs: now + 86_400_000,
    now,
    safetyFraction: 0.05,
  });
  assert.deepEqual(specs.map(s => s.metric), ["rpm", "rpd", "tpm"]);
  assert.equal(specs[0].providerId, "groq");
  assert.equal(specs[0].windowType, "sliding");
  assert.equal(specs[1].windowType, "fixed");
  assert.equal(specs[1].anchorAtMs, now);
  assert.equal(specs[1].resetAtMs, now + 86_400_000);
  assert.equal(key("rpm"), "provider:test-provider:rpm");
});

test("provider safety reserves stay in whole quota units and identifiers normalize", async (t) => {
  const dir = tempDir();
  const ledger = new ResourceLedger({ dir, now: () => 1_000_000 });
  t.after(() => ledger.close());
  await ledger.configureProvider(" Groq ", {
    rpm: 30, rpd: 100, tpm: 10_000, safetyFraction: 0.05, now: 1_000_000,
  });
  const rpm = ledger.availability(providerQuotaKey("groq", "rpm"));
  const rpd = ledger.availability(providerQuotaKey("groq", "rpd"));
  const tpm = ledger.availability(providerQuotaKey("groq", "tpm"));
  assert.equal(rpm.safetyReserve, 1, "fractional request reserve is rounded down to whole requests");
  assert.equal(rpm.available, 29);
  assert.equal(rpd.available, 95);
  assert.equal(tpm.available, 9_500);
});

test("multi-dimensional reserve is all-or-nothing and settlement uses actual usage", async (t) => {
  const { ledger } = await configured({ rpm: 2, rpd: 2, tpm: 1000 });
  t.after(() => ledger.close());

  const first = await ledger.reserveAtomic({
    runId: "run-1", idempotencyKey: "call-1", resources: vector({ rpm: 1, rpd: 1, tpm: 800 }),
  });
  assert.equal(first.accepted, true);
  assert.equal(first.dispatchEligible, true);

  const blocked = await ledger.reserveAtomic({
    runId: "run-1", idempotencyKey: "call-2", resources: vector({ rpm: 1, rpd: 1, tpm: 300 }),
  });
  assert.equal(blocked.accepted, false);
  assert.ok(blocked.blockers.some(x => x.key === key("tpm")));
  assert.equal(ledger.availability(key("rpm")).held, 1, "failed bundle did not partially reserve RPM");
  assert.equal(ledger.availability(key("rpd")).held, 1, "failed bundle did not partially reserve RPD");
  assert.equal(ledger.availability(key("tpm")).held, 800);

  const dispatched = await ledger.markDispatched(first.reservationId);
  assert.equal(dispatched.ok, true);
  assert.equal(dispatched.status, "DISPATCHED");

  const duplicateDispatch = await ledger.markDispatched(first.reservationId);
  assert.equal(duplicateDispatch.ok, false, "a retry must never be told to send a second request");
  assert.equal(duplicateDispatch.duplicate, true);

  const settled = await ledger.settle({
    reservationId: first.reservationId,
    actuals: [
      { key: key("rpm"), amount: 1 },
      { key: key("rpd"), amount: 1 },
      { key: key("tpm"), amount: 640 },
    ],
    evidenceId: "provider-usage-receipt-1",
  });
  assert.equal(settled.settled, true);
  assert.equal(settled.reservation.status, "SETTLED");
  assert.equal(settled.reservation.overrun, false);
  assert.equal(settled.reservation.evidenceId, "provider-usage-receipt-1");
  assert.equal(ledger.availability(key("tpm")).used, 640);
  assert.equal(ledger.availability(key("tpm")).held, 0);
});

test("idempotency is serialized, payload-bound, and never re-dispatches", async (t) => {
  const { ledger } = await configured({ rpm: 5, rpd: 10, tpm: 1000 });
  t.after(() => ledger.close());
  const request = {
    runId: "run-idem", idempotencyKey: "same-step-key",
    resources: vector({ rpm: 1, rpd: 1, tpm: 100 }),
  };
  const [a, b] = await Promise.all([
    ledger.reserveAtomic(request),
    ledger.reserveAtomic(request),
  ]);
  assert.equal(a.reservationId, b.reservationId);
  assert.equal(Number(a.duplicate) + Number(b.duplicate), 1);
  assert.equal(ledger.getOutstanding().length, 1);
  await assert.rejects(() => ledger.reserveAtomic({
    ...request,
    resources: vector({ rpm: 1, rpd: 1, tpm: 101 }),
  }), /IDEMPOTENCY_CONFLICT/);

  const dispatch = await ledger.markDispatched(a.reservationId);
  assert.equal(dispatch.ok, true);
  const replay = await ledger.reserveAtomic(request);
  assert.equal(replay.accepted, false);
  assert.equal(replay.dispatchEligible, false);
  assert.equal(replay.reservation.status, "DISPATCHED");
  assert.equal((await ledger.markDispatched(a.reservationId)).ok, false);
});

test("concurrent distinct requests cannot oversubscribe a shared quota", async (t) => {
  const { ledger } = await configured({ rpm: 7, rpd: 100, tpm: 100_000 });
  t.after(() => ledger.close());
  const results = await Promise.all(Array.from({ length: 40 }, (_, i) =>
    ledger.reserveAtomic({
      runId: `run-${i}`,
      idempotencyKey: `unique-${i}`,
      resources: [{ key: key("rpm"), amount: 1 }],
    })
  ));
  assert.equal(results.filter(x => x.accepted).length, 7);
  assert.equal(ledger.availability(key("rpm")).held, 7);
  assert.equal(ledger.availability(key("rpm")).available, 0);
});

test("sliding minute quota expires independently from fixed daily quota", async (t) => {
  let now = 10_000_000;
  const dir = tempDir();
  const ledger = new ResourceLedger({ dir, now: () => now });
  await ledger.configureProvider("test-provider", {
    rpm: 2, rpd: 5, tpm: 1000,
    dailyResetAtMs: now + 86_400_000,
    now,
    safetyFraction: 0,
  });
  t.after(() => ledger.close());
  const reservation = await ledger.reserveAtomic({
    runId: "window-run", idempotencyKey: "window-call", resources: vector(),
  });
  await ledger.markDispatched(reservation.reservationId);
  await ledger.settle({ reservationId: reservation.reservationId });

  now += 60_001;
  assert.equal(ledger.availability(key("rpm")).used, 0);
  assert.equal(ledger.availability(key("rpd")).used, 1);

  now += 86_400_000 - 60_001;
  assert.equal(ledger.availability(key("rpd")).used, 0);
});

test("external startup usage is seeded once and long-running TPM holds do not age out", async (t) => {
  let now = 2_000_000;
  const { ledger } = await configured({ rpm: 5, rpd: 20, tpm: 1000, now: () => now });
  t.after(() => ledger.close());

  const seed = await ledger.seedExternalUsage({
    key: key("tpm"), amount: 300, seedId: "startup-provider-snapshot-1",
    source: "provider-header", observedAtMs: now,
  });
  assert.equal(seed.seeded, true);
  assert.equal((await ledger.seedExternalUsage({
    key: key("tpm"), amount: 300, seedId: "startup-provider-snapshot-1",
  })).duplicate, true);
  assert.equal(ledger.availability(key("tpm")).externalUsed, 300);
  await assert.rejects(() => ledger.seedExternalUsage({
    key: key("tpm"), amount: 100, seedId: "second-snapshot-would-double-count",
  }), /MUST_PRECEDE_LOCAL_USAGE/);

  const reservation = await ledger.reserveAtomic({
    runId: "long-generation", idempotencyKey: "slow-call",
    resources: [{ key: key("tpm"), amount: 600 }],
  });
  await ledger.markDispatched(reservation.reservationId);
  now += 60_001;
  assert.equal(ledger.availability(key("tpm")).held, 600,
    "in-flight TPM reserve remains in the current window after one minute");
  await ledger.settle({
    reservationId: reservation.reservationId,
    actuals: [{ key: key("tpm"), amount: 450 }],
  });
  assert.equal(ledger.availability(key("tpm")).used, 450);
  assert.equal(ledger.availability(key("tpm")).held, 0);
  now += 60_001;
  assert.equal(ledger.availability(key("tpm")).used, 0);
});

test("provider overrun is accounted at actual amount instead of clipped to reservation", async (t) => {
  const { ledger } = await configured({ rpm: 2, rpd: 5, tpm: 1000 });
  t.after(() => ledger.close());
  const reservation = await ledger.reserveAtomic({
    runId: "overrun", idempotencyKey: "provider-used-more",
    resources: vector({ rpm: 1, rpd: 1, tpm: 100 }),
  });
  await ledger.markDispatched(reservation.reservationId);
  const settled = await ledger.settle({
    reservationId: reservation.reservationId,
    actuals: [
      { key: key("rpm"), amount: 1 },
      { key: key("rpd"), amount: 1 },
      { key: key("tpm"), amount: 250 },
    ],
  });
  assert.equal(settled.reservation.overrun, true);
  assert.equal(ledger.availability(key("tpm")).used, 250);
  const blocked = await ledger.reserveAtomic({
    runId: "overrun-next", idempotencyKey: "must-respect-overrun",
    resources: [{ key: key("tpm"), amount: 751 }],
  });
  assert.equal(blocked.accepted, false);
});

test("uncertain dispatch retains quota until evidence-backed reconciliation", async (t) => {
  const { ledger } = await configured({ rpm: 1, rpd: 5, tpm: 1000 });
  t.after(() => ledger.close());
  const reservation = await ledger.reserveAtomic({
    runId: "uncertain-run", idempotencyKey: "uncertain-call", resources: vector(),
  });
  await ledger.markDispatched(reservation.reservationId);
  await assert.rejects(() => ledger.release(reservation.reservationId), /REQUIRES_EVIDENCE/);
  await ledger.markUncertain(reservation.reservationId, "network-reset-after-send");

  const blocked = await ledger.reserveAtomic({
    runId: "other-run", idempotencyKey: "must-wait", resources: [{ key: key("rpm"), amount: 1 }],
  });
  assert.equal(blocked.accepted, false);
  assert.equal(ledger.availability(key("rpm")).held, 1);

  const reconciled = await ledger.reconcile(reservation.reservationId, {
    outcome: "NOT_EXECUTED", evidenceId: "provider-request-status-404",
  });
  assert.equal(reconciled.released, true);
  assert.equal(ledger.availability(key("rpm")).held, 0);
  assert.equal(ledger.availability(key("rpm")).available, 1);
});

test("startup releases undispatched holds and converts dispatched holds to UNCERTAIN", async () => {
  const dir = tempDir();
  const fixedNow = () => 1_000_000;
  const { ledger } = await configured({ dir, now: fixedNow, rpm: 4, rpd: 10, tpm: 1000, snapshotEvery: 2 });
  const safe = await ledger.reserveAtomic({
    runId: "recovery", idempotencyKey: "safe-reservation", resources: [{ key: key("rpm"), amount: 1 }],
  });
  const possiblySent = await ledger.reserveAtomic({
    runId: "recovery", idempotencyKey: "possibly-sent", resources: [{ key: key("rpm"), amount: 1 }],
  });
  await ledger.markDispatched(possiblySent.reservationId);
  await ledger.close();

  const recovered = new ResourceLedger({ dir, now: fixedNow, snapshotEvery: 2 });
  assert.equal(recovered.getReservation(safe.reservationId).status, "RELEASED");
  assert.equal(recovered.getReservation(possiblySent.reservationId).status, "UNCERTAIN");
  assert.equal(recovered.availability(key("rpm")).held, 1);
  assert.equal((await recovered.markDispatched(possiblySent.reservationId)).ok, false);
  await recovered.settle({ reservationId: possiblySent.reservationId, evidenceId: "reconciled-receipt" });
  assert.equal(recovered.availability(key("rpm")).used, 1);
  await recovered.close();
});

test("expired pre-dispatch holds release; dispatched timeout becomes UNCERTAIN", async (t) => {
  let now = 1_000_000;
  const { ledger } = await configured({
    now: () => now, rpm: 3, rpd: 10, tpm: 1000,
    reservationTtlMs: 100, uncertainAfterMs: 100,
  });
  t.after(() => ledger.close());
  const a = await ledger.reserveAtomic({
    runId: "expiry", idempotencyKey: "undispatched", resources: [{ key: key("rpm"), amount: 1 }],
  });
  const b = await ledger.reserveAtomic({
    runId: "expiry", idempotencyKey: "dispatched", resources: [{ key: key("rpm"), amount: 1 }],
  });
  await ledger.markDispatched(b.reservationId);
  now += 100;
  const result = await ledger.sweepExpired();
  assert.deepEqual(result.released, [a.reservationId]);
  assert.deepEqual(result.uncertain, [b.reservationId]);
  assert.equal(ledger.getReservation(b.reservationId).status, "UNCERTAIN");
  assert.equal(ledger.availability(key("rpm")).held, 1);
});

test("snapshot and WAL survive restart; snapshot corruption fails closed", async () => {
  const dir = tempDir();
  let ledger = new ResourceLedger({ dir, snapshotEvery: 2 });
  await ledger.configureQuota({
    key: "custom:requests", metric: "custom", capacity: 10,
    windowMs: 60_000, safetyFraction: 0,
  });
  const r = await ledger.reserveAtomic({
    runId: "snap", idempotencyKey: "snap-1", resources: [{ key: "custom:requests", amount: 2 }],
  });
  await ledger.markDispatched(r.reservationId);
  await ledger.settle({ reservationId: r.reservationId, actuals: [{ key: "custom:requests", amount: 1 }] });
  await ledger.close();

  ledger = new ResourceLedger({ dir, snapshotEvery: 2 });
  assert.equal(ledger.availability("custom:requests").used, 1);
  await ledger.close();

  const snapshotFile = path.join(dir, "resource-ledger.snapshot.json");
  const snapshot = JSON.parse(fs.readFileSync(snapshotFile, "utf8"));
  snapshot.state.reservations[0][1].metadata.corrupt = true;
  fs.writeFileSync(snapshotFile, JSON.stringify(snapshot));
  assert.throws(() => new ResourceLedger({ dir }), /SNAPSHOT_INVALID/);
});

test("complete WAL tampering fails closed; unterminated tail is safely discarded", async () => {
  const dir = tempDir();
  let ledger = new ResourceLedger({ dir, snapshotEvery: 100 });
  await ledger.configureQuota({
    key: "custom:q", metric: "custom", capacity: 4,
    windowMs: 60_000, safetyFraction: 0,
  });
  const reservation = await ledger.reserveAtomic({
    runId: "wal", idempotencyKey: "wal-1", resources: [{ key: "custom:q", amount: 1 }],
  });
  await ledger.markDispatched(reservation.reservationId);
  await ledger.settle({ reservationId: reservation.reservationId });
  await ledger.close();
  const wal = path.join(dir, "resource-ledger.ndjson");
  const valid = fs.readFileSync(wal, "utf8");
  fs.appendFileSync(wal, "{\"incomplete\":");
  ledger = new ResourceLedger({ dir, snapshotEvery: 100 });
  assert.equal(fs.readFileSync(wal, "utf8"), valid);
  await ledger.close();

  const changed = valid.replace('"RESERVE"', '"RESErVE"');
  fs.writeFileSync(wal, changed);
  assert.throws(() => new ResourceLedger({ dir, snapshotEvery: 100 }), /WAL_INTEGRITY/);
});

test("terminal history is compacted after retention while active uncertainty is preserved", async () => {
  let now = 5_000_000;
  const dir = tempDir();
  const ledger = new ResourceLedger({
    dir, now: () => now, terminalRetentionMs: 100,
  });
  await ledger.configureQuota({
    key: "custom:retention", metric: "custom", capacity: 10,
    windowMs: 60_000, safetyFraction: 0,
  });
  const finished = await ledger.reserveAtomic({
    runId: "retention", idempotencyKey: "old-completed-attempt",
    resources: [{ key: "custom:retention", amount: 1 }],
  });
  await ledger.markDispatched(finished.reservationId);
  await ledger.settle({ reservationId: finished.reservationId });

  const uncertain = await ledger.reserveAtomic({
    runId: "retention", idempotencyKey: "still-uncertain",
    resources: [{ key: "custom:retention", amount: 1 }],
  });
  await ledger.markDispatched(uncertain.reservationId);
  await ledger.markUncertain(uncertain.reservationId);

  now += 101;
  await ledger.compact();
  assert.equal(ledger.getReservation(finished.reservationId), null);
  assert.equal(ledger.getReservation(uncertain.reservationId).status, "UNCERTAIN");
  await ledger.close();

  const recovered = new ResourceLedger({ dir, now: () => now, terminalRetentionMs: 100 });
  assert.equal(recovered.getReservation(finished.reservationId), null);
  assert.equal(recovered.getReservation(uncertain.reservationId).status, "UNCERTAIN");
  const newAttempt = await recovered.reserveAtomic({
    runId: "retention", idempotencyKey: "old-completed-attempt",
    resources: [{ key: "custom:retention", amount: 1 }],
  });
  assert.equal(newAttempt.accepted, true, "old completed keys age out after the documented retention period");
  await recovered.close();
});

test("single-writer lock rejects a second instance and is released on close", async () => {
  const dir = tempDir();
  const first = new ResourceLedger({ dir });
  assert.throws(() => new ResourceLedger({ dir }), /ALREADY_LOCKED/);
  await first.close();
  const second = new ResourceLedger({ dir });
  await second.close();
});

test("a SIGKILLed writer leaves recoverable state and its stale process lock is reclaimed", async (t) => {
  const dir = tempDir();
  const moduleUrl = pathToFileURL(path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../daemon/core/resource-ledger.mjs",
  )).href;
  const script = `import { ResourceLedger } from ${JSON.stringify(moduleUrl)};
` +
    `const ledger = new ResourceLedger({ dir: process.argv[1] });
` +
    `await ledger.configureQuota({ key: "custom:crash", metric: "custom", capacity: 2, windowMs: 60000 });
` +
    `console.log("LOCKED"); setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script, dir], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", chunk => { stdout += chunk; });
  const ready = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("child writer did not become ready")), 5000);
    child.stdout.on("data", () => {
      if (stdout.includes("LOCKED")) { clearTimeout(timeout); resolve(true); }
    });
    child.once("error", error => { clearTimeout(timeout); reject(error); });
  });
  assert.equal(ready, true);
  child.kill("SIGKILL");
  await once(child, "exit");
  const recovered = new ResourceLedger({ dir });
  assert.equal(recovered.availability("custom:crash").available, 2);
  await recovered.close();
});

test("invalid quota/resource values and unconfigured dimensions fail closed", async (t) => {
  const { ledger } = await configured({ rpm: 2, rpd: 5, tpm: 1000 });
  t.after(() => ledger.close());
  await assert.rejects(() => ledger.reserveAtomic({
    runId: "bad", idempotencyKey: "fractional-rpm",
    resources: [{ key: key("rpm"), amount: 0.5 }],
  }), /safe integer/);
  const missing = await ledger.reserveAtomic({
    runId: "bad", idempotencyKey: "missing-dimension",
    resources: [{ key: "provider:unknown:rpm", amount: 1 }],
  });
  assert.equal(missing.accepted, false);
  assert.equal(missing.blockers[0].reason, "UNKNOWN_QUOTA");
  await assert.rejects(() => ledger.configureQuota({
    key: "invalid", metric: "tpm", capacity: 100.5,
    windowMs: 60_000,
  }), /capacity/);
  await assert.rejects(() => ledger.reserveAtomic({
    runId: "bad", idempotencyKey: "sparse-metadata",
    resources: [{ key: key("rpm"), amount: 1 }],
    metadata: { missing: Array(1) },
  }), /plain JSON/);
  await assert.rejects(() => ledger.reserveAtomic({
    runId: "bad", idempotencyKey: "symbol-metadata",
    resources: [{ key: key("rpm"), amount: 1 }],
    metadata: { [Symbol("hidden")]: 1 },
  }), /plain JSON/);
});

function writeLockOwner(dir, owner) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "resource-ledger.lock"), JSON.stringify(owner));
}

function dockerContainerHostname() {
  // Ensure the fake container host differs from this process's hostname.
  return os.hostname() === "0123456789ab" ? "0123456789ac" : "0123456789ab";
}

test("a non-Docker remote lock owner is never reclaimed, even when Docker reclaim is allowed", () => {
  const dir = tempDir();
  writeLockOwner(dir, {
    pid: 1, hostname: "another-runner.example", nonce: "remote-nonce",
    processStartTicks: null, startedAtMs: 1,
  });
  assert.throws(
    () => new ResourceLedger({ dir, allowDockerHostReclaim: true }),
    /RESOURCE_LEDGER_LOCKED_REMOTE: owner host another-runner\.example/,
  );
});

test("a stale 12-hex PID-1 container lock is reclaimed when Docker reclaim is allowed", async () => {
  const dir = tempDir();
  writeLockOwner(dir, {
    pid: 1, hostname: dockerContainerHostname(), nonce: "dead-container-nonce",
    processStartTicks: null, startedAtMs: 1,
  });
  const ledger = new ResourceLedger({ dir, allowDockerHostReclaim: true });
  const owner = JSON.parse(fs.readFileSync(path.join(dir, "resource-ledger.lock"), "utf8"));
  assert.equal(owner.pid, process.pid);
  assert.notEqual(owner.nonce, "dead-container-nonce");
  await ledger.close();
  assert.equal(fs.existsSync(path.join(dir, "resource-ledger.lock")), false);
});

test("a 12-hex PID-1 container lock still blocks when Docker reclaim is disabled", () => {
  const dir = tempDir();
  writeLockOwner(dir, {
    pid: 1, hostname: dockerContainerHostname(), nonce: "dead-container-nonce",
    processStartTicks: null, startedAtMs: 1,
  });
  assert.throws(
    () => new ResourceLedger({ dir, allowDockerHostReclaim: false }),
    /RESOURCE_LEDGER_LOCKED_REMOTE/,
  );
});
