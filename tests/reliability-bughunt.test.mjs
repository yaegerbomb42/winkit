import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RunJournal, journalFor } from "../daemon/runs/journal.mjs";
import { reconcileInterrupted } from "../daemon/runs/scheduler.mjs";
import { PersistentRunEngine } from "../daemon/runs/persistent.mjs";
import {
  normalizePersistentCheckpoint,
  normalizePersistentSpec,
  persistentCheckpointEvent,
  reducePersistentEvents,
} from "../shared/persistent-mode.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "winkit-rel-"));

// --- 1. Journal poison: one failed append must not void the whole journal ---

test("journal: oversized frame drops to a chained tombstone, replay keeps prefix+tail", () => {
  const dir = tmp();
  const j = new RunJournal("run-poison", { dir, maxBytes: 4096 });
  j.append({ type: "a" });
  const dropped = j.append({ type: "big", text: "x".repeat(8000) }); // frame too large
  assert.equal(dropped.seq, 2, "append still returns the frame");
  assert.equal(j.recordingDegraded, true);
  j.append({ type: "c" });
  j.finish("completed");

  const recovered = journalFor("run-poison", dir);
  const seen = [];
  recovered.replay(0, (f) => seen.push(f), () => {});
  const frames = seen.filter((f) => f.seq > 0);
  assert.deepEqual(frames.map((f) => f.seq), [1, 2, 3, 4], "no seq hole, no voided journal"); // + run:finished
  assert.equal(frames[1].event, "journal-gap", "dropped frame is an explicit chained tombstone");
  assert.equal(frames[2].type, "c");
  assert.ok(seen.some((f) => f.event === "journal-gap"), "gap is explicit in replay");
  assert.throws(() => recovered.exportVerified(), /integrity/, "export still fails on the gap");
  assert.throws(() => j.exportVerified(), /integrity/);
});

test("journal: failed append does not advance seq/head; next append reuses the slot", () => {
  const dir = tmp();
  const j = new RunJournal("run-retry", { dir });
  const first = j.append({ type: "a" });
  const headBefore = j.meta.head;
  const savedLine = fs.readFileSync(j.file, "utf8");
  // Disk vanishes: append (and any tombstone) fails.
  fs.rmSync(dir, { recursive: true, force: true });
  fs.writeFileSync(dir, "not a dir");
  const live = [];
  j.listeners.add((f) => f && live.push(f));
  const dropped = j.append({ type: "b" });
  assert.equal(dropped.seq, 2);
  assert.equal(j.seq, 1, "seq not advanced by a failed append");
  assert.equal(j.meta.head, headBefore, "head not advanced by a failed append");
  assert.equal(j.recordingDegraded, true);
  assert.ok(live.some((f) => f.event === "journal-gap"), "live listeners see an explicit gap, not the lost frame");
  assert.ok(!live.some((f) => f.type === "b"), "non-durable frame is not delivered as recorded");
  // Disk returns with the durable prefix intact.
  fs.rmSync(dir, { force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(j.file, savedLine);
  const next = j.append({ type: "c" });
  assert.equal(next.seq, 2, "next durable frame reuses the failed slot");
  assert.equal(next.journalPrev, first.journalHash, "chain links to the last durable frame");
  j.finish("completed");
  const recovered = journalFor("run-retry", dir);
  const seen = [];
  recovered.replay(0, (f) => seen.push(f), () => {});
  assert.deepEqual(seen.filter((f) => f.type === "a" || f.type === "c").map((f) => f.seq), [1, 2]);
  assert.ok(seen.some((f) => f.event === "journal-gap"), "degraded recording surfaces as a gap on replay");
  assert.throws(() => recovered.exportVerified(), /integrity/, "export still fails after a dropped frame");
});

test("journal: tampered middle returns verified prefix + explicit gap, export fails", () => {
  const dir = tmp();
  const j = new RunJournal("run-tamper", { dir });
  j.append({ type: "action", i: 0 });
  j.append({ type: "action", i: 1 });
  j.append({ type: "action", i: 2 });
  j.finish("completed");
  const lines = fs.readFileSync(j.file, "utf8").trim().split("\n");
  lines[1] = lines[1].replace("action", "edited");
  fs.writeFileSync(j.file, lines.join("\n") + "\n");

  const recovered = journalFor("run-tamper", dir);
  const disk = recovered.readDiskDetailed(0);
  assert.deepEqual(disk.frames.map((f) => f.seq), [1], "verified prefix survives");
  assert.equal(disk.invalidAt, 2);
  assert.ok(disk.gaps.some((g) => g.from <= 2 && g.to >= 3), "unverified range is an explicit gap");
  const seen = [];
  recovered.replay(0, (f) => seen.push(f), () => {});
  assert.equal(seen[0].event, "journal-gap");
  assert.deepEqual(seen.slice(1).map((f) => f.seq), [1]);
  assert.throws(() => recovered.exportVerified(), /integrity/);
});

// --- 2. Crash-after-claim must respect the attempts cap ---

test("scheduler: claimed-but-unreserved item at attempts cap errors instead of requeueing forever", () => {
  assert.equal(
    reconcileInterrupted({ phase: "claimed", runId: null, attempts: 3, repeatSafe: true }).status,
    "error",
  );
  assert.equal(
    reconcileInterrupted({ phase: "claimed", runId: null, attempts: 5 }).status,
    "error",
  );
  // Below the cap the pre-reservation requeue still applies.
  assert.equal(
    reconcileInterrupted({ phase: "claimed", runId: null, attempts: 2, repeatSafe: false }).status,
    "queued",
  );
  // Claimed-but-unreserved keyed job still requeues below the cap (the
  // reservation never happened; the idempotency key dedups redelivery)…
  assert.equal(
    reconcileInterrupted({ phase: "claimed", runId: null, attempts: 2, keyed: true }).status,
    "queued",
  );
  // …but a keyed job that got past claim pauses for reconciliation, cap or not.
  const keyed = reconcileInterrupted({ phase: "reserved", runId: "run-1", attempts: 3, keyed: true });
  assert.equal(keyed.status, "paused");
  assert.equal(keyed.reconciliationRequired, true);
});

// --- 3. Persistent failure caps survive restart ---

const spec = () => {
  const n = normalizePersistentSpec({ objective: "ship", budget: { durationMs: 4 * 60 * 60_000 } });
  assert.equal(n.ok, true, JSON.stringify(n.errors));
  return n.spec;
};
const noTimers = { setIntervalFn: () => 0, clearIntervalFn: () => {} };

test("persistent: normalize clamps failure counters", () => {
  const cp = normalizePersistentCheckpoint({
    persistentId: "p1", state: "running", budget: { durationMs: 600_000 },
    consecutiveFailures: 2.9, sleepRetries: -5,
  });
  assert.equal(cp.consecutiveFailures, 2);
  assert.equal(cp.sleepRetries, 0);
  const poisoned = normalizePersistentCheckpoint({
    persistentId: "p1", state: "running", budget: { durationMs: 600_000 },
    consecutiveFailures: Infinity, sleepRetries: Number.NaN,
  });
  assert.equal(poisoned.consecutiveFailures, 0, "non-finite cannot poison the counter");
  assert.equal(poisoned.sleepRetries, 0);
  const huge = normalizePersistentCheckpoint({
    persistentId: "p1", state: "running", budget: { durationMs: 600_000 },
    consecutiveFailures: 1e15, sleepRetries: 1e15,
  });
  assert.ok(huge.consecutiveFailures <= 1_000_000 && huge.sleepRetries <= 1_000_000, "counters bounded");
  assert.deepEqual(JSON.parse(JSON.stringify(cp)).consecutiveFailures, 2, "JSON round-trip stable");
});

test("persistent: counters persist in snapshot/checkpoint and restore into a new engine", () => {
  const engine = new PersistentRunEngine({
    persistentId: "p-restore", spec: spec(), ...noTimers,
    executeChain: async () => ({ status: "completed", text: "PERSISTENT_STATUS: DONE" }),
  });
  engine.consecutiveFailures = 2;
  engine.sleepRetries = 7;
  const snap = engine.snapshot();
  assert.equal(snap.consecutiveFailures, 2);
  assert.equal(snap.sleepRetries, 7);
  const restored = reducePersistentEvents([
    { type: "winkit", event: "persistent.checkpoint", checkpoint: snap },
  ]);
  assert.equal(restored.consecutiveFailures, 2, "checkpoint reduce keeps the counter");
  assert.equal(restored.sleepRetries, 7);
  const resumed = new PersistentRunEngine({
    persistentId: "p-restore", spec: spec(), restored, ...noTimers,
    executeChain: async () => ({ status: "completed", text: "PERSISTENT_STATUS: DONE" }),
  });
  assert.equal(resumed.consecutiveFailures, 2, "restart does not reset the failure cap");
  assert.equal(resumed.sleepRetries, 7, "restart does not reset the sleep cap");
  // Checkpoint event builder round-trips them too.
  const evt = persistentCheckpointEvent(snap);
  assert.equal(evt.checkpoint.consecutiveFailures, 2);
  assert.equal(evt.checkpoint.sleepRetries, 7);
});

test("persistent: restored consecutiveFailures=2 with cap 3 finishes after one more failure", async () => {
  let calls = 0;
  const restored = normalizePersistentCheckpoint({
    persistentId: "p-cap", state: "running", budget: spec().budget, objective: "ship",
    consecutiveFailures: 2, chainIndex: 2, usage: { chains: 2 },
  });
  const engine = new PersistentRunEngine({
    persistentId: "p-cap", spec: spec(), restored, maxConsecutiveFailures: 3, ...noTimers,
    executeChain: async () => {
      calls++;
      if (calls > 5) return { status: "completed", text: "PERSISTENT_STATUS: DONE" };
      return { status: "error", text: "boom" };
    },
  });
  const final = await engine.start();
  assert.equal(calls, 1, "one more failure hits the restored cap");
  assert.equal(engine.state, "error");
  assert.equal(final.consecutiveFailures, 3);
});

test("persistent: restored sleepRetries at cap finishes on the next heartbeat loss", async () => {
  let calls = 0;
  const restored = normalizePersistentCheckpoint({
    persistentId: "p-sleep", state: "running", budget: spec().budget, objective: "ship",
    sleepRetries: 2, chainIndex: 1, usage: { chains: 1 },
  });
  const engine = new PersistentRunEngine({
    persistentId: "p-sleep", spec: spec(), restored, maxSleepRetries: 2,
    sleep: async () => {}, ...noTimers,
    executeChain: async () => {
      calls++;
      if (calls > 5) return { status: "completed", text: "PERSISTENT_STATUS: DONE" };
      throw Object.assign(new Error("heartbeat lost"), { kind: "heartbeat-lost" });
    },
  });
  await engine.start();
  assert.equal(calls, 1, "one more heartbeat loss exceeds the restored cap");
  assert.equal(engine.state, "error");
  assert.equal(engine.snapshot().sleepRetries, 3);
});
