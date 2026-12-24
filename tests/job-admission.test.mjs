import test from "node:test";
import assert from "node:assert/strict";
import {
  AdmissionGate, budgetDayKey, canTransition, claimQueueItemById,
  normalizeUsageLedger, pendingCount, pruneQueue, queueCandidates,
  reconcileInterrupted, recordUsage, usageForDay,
} from "../daemon/runs/scheduler.mjs";

const daemon = await import("../public/winkit.mjs");
const {
  normalizeScheduleInput, normalizeSchedulerStore, enqueueScheduleRun,
  claimNextQueueItem, finishQueueItem, pruneSchedulerQueue, queueUsageToday,
  enqueueManualRun, pauseQueuedRun, cancelQueuedRun, resumeQueuedRun,
  setQueuePausedAll, pumpWorkspaceQueue, DAEMON_BOOT_ID,
} = daemon;

const job = (id, over = {}) => ({
  id, workspaceId: "default", scheduleId: null, trigger: "manual", kind: "run", priority: 0,
  prompt: "hi", profileId: null, model: "", runtimePlan: null, status: "queued", runId: null,
  pid: null, attempts: 0, retryAt: null, error: null, enqueuedAt: 1000, startedAt: null, finishedAt: null,
  tokensUsed: 0, costUsd: 0, ...over,
});
const storeOf = (queue, over = {}) => ({ version: 1, schedules: [], queue, pausedAll: false, usage: {}, activity: {}, ...over });

test("round-trip: schedule attrs survive create→serialize→reload→enqueue", () => {
  const input = {
    prompt: "lane work", everyMinutes: 30, kind: "swarm-lane", priority: 7, mode: "runner",
    profileId: "p-1", model: "m-1", repeatSafe: true, dedupeKey: "dk-1",
    isolation: { kind: "worktree", cwd: "/workspace/lane-a", label: "a" },
    runtimePlan: { tier: "grunt" },
  };
  const norm = normalizeScheduleInput(input);
  const raw = { schedules: [{ id: "s-abcdef12", workspaceId: "default", ...norm, enabled: true }], queue: [] };
  const store = normalizeSchedulerStore(JSON.parse(JSON.stringify(raw)), 5000);
  const sched = store.schedules[0];
  assert.equal(sched.kind, "swarm-lane");
  assert.equal(sched.priority, 7);
  assert.equal(sched.mode, "runner");
  assert.equal(sched.profileId, "p-1");
  assert.equal(sched.model, "m-1");
  assert.equal(sched.repeatSafe, true);
  assert.deepEqual(sched.isolation, { kind: "worktree", cwd: "/workspace/lane-a", label: "a" });
  assert.ok(sched.runtimePlan);
  const item = enqueueScheduleRun(store, sched, 6000);
  assert.equal(item.kind, "swarm-lane");
  assert.equal(item.mode, "runner");
  assert.equal(item.repeatSafe, true);
  assert.deepEqual(item.isolation, sched.isolation);
  // Idempotent sanitization: reloading the reloaded store changes nothing material.
  const again = normalizeSchedulerStore(JSON.parse(JSON.stringify(store)), 7000);
  assert.equal(again.schedules[0].isolation.cwd, "/workspace/lane-a");
  assert.equal(again.queue[0].mode, "runner");
});

test("candidates: priority/FIFO/ID order; VM candidate does not starve runner", () => {
  const store = storeOf([
    job("q-vm000001", { priority: 9, mode: "vm", enqueuedAt: 1000 }),
    job("q-run00001", { priority: 1, mode: "runner", enqueuedAt: 2000 }),
    job("q-run00002", { priority: 1, mode: "runner", enqueuedAt: 2000 }),
  ]);
  assert.deepEqual(queueCandidates(store, "default", 3000).map((q) => q.id),
    ["q-vm000001", "q-run00001", "q-run00002"]);
  const ready = (q) => q.mode === "runner";
  assert.equal(queueCandidates(store, "default", 3000, { ready })[0].id, "q-run00001");
  const claimed = claimNextQueueItem(store, "default", 3000, 4242, null, { ready });
  assert.equal(claimed.id, "q-run00001");
  assert.equal(claimed.bootId, DAEMON_BOOT_ID);
  assert.ok(claimed.attemptId);
  assert.equal(store.queue.find((q) => q.id === "q-vm000001").status, "queued");
});

test("conditional claim: cancelled/paused after readiness check is not claimed", () => {
  const store = storeOf([job("q-race0001", {})]);
  const [cand] = queueCandidates(store, "default", 3000);
  store.queue[0].status = "cancelled"; // cancel lands during async inspect
  assert.equal(claimQueueItemById(store, cand.id, 3001, { pid: 1, bootId: "b" }), null);
  store.queue[0].status = "paused";
  assert.equal(claimQueueItemById(store, cand.id, 3001, {}), null);
  store.pausedAll = true;
  store.queue[0].status = "queued";
  assert.equal(claimQueueItemById(store, cand.id, 3001, {}), null);
});

test("paused dedupe + paused cancel + transitions", async () => {
  const item = enqueueManualRun("default", { prompt: "admission dedupe", dedupeKey: "adm-dk-1", mode: "runner" });
  const dupe = enqueueManualRun("default", { prompt: "admission dedupe", dedupeKey: "adm-dk-1", mode: "runner" });
  assert.equal(dupe.id, item.id);
  pauseQueuedRun("default", item.id);
  const dupePaused = enqueueManualRun("default", { prompt: "x", dedupeKey: "adm-dk-1" });
  assert.equal(dupePaused.id, item.id); // paused still dedupes
  const w = { id: "default", name: "winkit-vm-default" };
  assert.equal(cancelQueuedRun(w, item.id).status, "cancelled"); // paused → cancelled
  assert.throws(() => resumeQueuedRun("default", item.id), /only paused/);
  assert.equal(canTransition("queued", "paused"), true);
  assert.equal(canTransition("paused", "cancelled"), true);
  assert.equal(canTransition("cancelled", "running"), false);
  assert.equal(canTransition("done", "queued"), false);
});

test("global gate: caps 1 and 3 across workspaces, sync acquire, idempotent release", () => {
  const g1 = new AdmissionGate(1);
  assert.equal(g1.acquire("q-1", "ws-a"), true);
  assert.equal(g1.acquire("q-2", "ws-b"), false);
  assert.equal(g1.acquire("q-1", "ws-a"), true); // same token re-acquire
  g1.release("q-1"); g1.release("q-1");
  assert.equal(g1.acquire("q-2", "ws-b"), true);
  const g3 = new AdmissionGate(3);
  for (const [t, ws] of [["a", "w1"], ["b", "w2"], ["c", "w3"]]) assert.equal(g3.acquire(t, ws), true);
  assert.equal(g3.acquire("d", "w1"), false);
  assert.equal(g3.size, 3);
});

test("late completion cannot overwrite cancellation; usage recorded once", () => {
  const store = storeOf([job("q-late0001", { status: "cancelled", finishedAt: 2000 })]);
  const out = finishQueueItem(store, "q-late0001", { status: "done", tokensUsed: 500, costUsd: 1 }, 3000);
  assert.equal(out.status, "cancelled");
  assert.equal(usageForDay(store, "default", 3000).jobs, 0);
  const store2 = storeOf([job("q-fin00001", { status: "running" })]);
  finishQueueItem(store2, "q-fin00001", { status: "done", tokensUsed: 100, cacheTokens: 40, costUsd: null, costKnown: false }, 3000);
  finishQueueItem(store2, "q-fin00001", { status: "done", tokensUsed: 100 }, 3001);
  const usage = usageForDay(store2, "default", 3000);
  assert.equal(usage.jobs, 1);
  assert.equal(usage.tokens, 100);
  assert.equal(usage.cacheTokens, 40);
  assert.equal(usage.unknownCostJobs, 1); // unknown ≠ zero
  assert.equal(usage.costUsd, 0);
});

test("crash: boot identity beats reused PID; journal reconcile; uncertain pauses", () => {
  const now = Date.now();
  const store = normalizeSchedulerStore({ queue: [
    // Same PID as this process but a different boot: interrupted, not running.
    { id: "q-boot0001", workspaceId: "default", prompt: "hi", status: "running", pid: process.pid, bootId: "boot-old", attempts: 1, repeatSafe: true },
    { id: "q-boot0002", workspaceId: "default", prompt: "hi", status: "running", pid: 999999, bootId: "boot-old", attempts: 1, repeatSafe: false },
    { id: "q-boot0003", workspaceId: "default", prompt: "hi", status: "running", pid: 999999, bootId: "boot-old", attempts: 1, repeatSafe: false, runId: "run-done" },
    { id: "q-boot0004", workspaceId: "default", prompt: "hi", status: "running", pid: process.pid, bootId: DAEMON_BOOT_ID, attempts: 1 },
  ] }, now, process.pid, { journalStatus: (id) => (id === "run-done" ? "done" : null) });
  const byId = Object.fromEntries(store.queue.map((q) => [q.id, q]));
  assert.equal(byId["q-boot0001"].status, "queued"); // repeat-safe auto-retry
  assert.equal(byId["q-boot0002"].status, "paused"); // uncertain effects
  assert.equal(byId["q-boot0002"].reconciliationRequired, true);
  assert.equal(byId["q-boot0003"].status, "done"); // journal already terminal
  assert.equal(byId["q-boot0004"].status, "running"); // this boot
  assert.equal(reconcileInterrupted({ attempts: 3, repeatSafe: true }).status, "error");
});

test("pause-all persists and blocks claims, not running jobs", () => {
  const store = normalizeSchedulerStore({ pausedAll: true, queue: [
    { id: "q-pa000001", workspaceId: "default", prompt: "hi", status: "queued" },
    { id: "q-pa000002", workspaceId: "default", prompt: "hi", status: "running", pid: process.pid, bootId: DAEMON_BOOT_ID },
  ] }, Date.now(), process.pid);
  assert.equal(store.pausedAll, true);
  assert.equal(claimNextQueueItem(store, "default", Date.now()), null);
  assert.equal(store.queue.find((q) => q.id === "q-pa000002").status, "running");
  setQueuePausedAll(true);
  const reloaded = normalizeSchedulerStore(JSON.parse(JSON.stringify({ pausedAll: true, queue: [] })));
  assert.equal(reloaded.pausedAll, true);
  setQueuePausedAll(false);
});

test("accounting: timezone day keys, ledger survives pruning, bounded history", () => {
  // 2026-12-15T04:30Z is still Dec 14 in Chicago, Dec 15 in UTC.
  const t = Date.UTC(2026, 11, 15, 4, 30);
  assert.equal(budgetDayKey(t, "UTC"), "2026-12-15");
  assert.equal(budgetDayKey(t, "America/Chicago"), "2026-12-14");
  const store = storeOf([job("q-old00001", { status: "done", finishedAt: t - 3 * 86400_000, tokensUsed: 10 })]);
  recordUsage(store, "default", t, { tokens: 700, cacheTokens: 100, costUsd: 2, timeZone: "America/Chicago" });
  pruneSchedulerQueue(store, t, 1000); // prunes the old finished item
  assert.equal(store.queue.length, 0);
  const usage = queueUsageToday(store, "default", t, { timeZone: "America/Chicago" });
  assert.equal(usage.tokens, 700); // ledger independent of queue pruning
  assert.equal(usage.cacheTokens, 100);
  // Day rollover: next Chicago day starts empty.
  assert.equal(queueUsageToday(store, "default", t + 86400_000, { timeZone: "America/Chicago" }).tokens, 0);
  // Bounded terminal history by count.
  const many = storeOf(Array.from({ length: 20 }, (_, i) =>
    job(`q-t${String(i).padStart(7, "0")}`, { status: "done", finishedAt: 1000 + i })));
  pruneQueue(many, 5000, 1e12, { maxTerminal: 5 });
  assert.equal(many.queue.length, 5);
  assert.equal(pendingCount(many), 0);
  assert.deepEqual(normalizeUsageLedger({ default: { "2026-12-14": { tokens: 5 } }, bad: 1 }).default["2026-12-14"].tokens, 5);
});

test("pump: VM-not-ready defers exact candidate, runner job still runs; compute.mode body", async () => {
  const vmJob = enqueueManualRun("default", { prompt: "vm job", mode: "vm", priority: 9 });
  const runJob = enqueueManualRun("default", { prompt: "runner job", mode: "runner", priority: 1, repeatSafe: true });
  const gate = new AdmissionGate(1);
  let body = null;
  const w = { id: "default", name: "winkit-vm-default", run: null };
  const result = await pumpWorkspaceQueue(w, {
    gate,
    config: { enabled: true, maxConcurrentJobs: 1, dailyTokenCap: 0, dailySpendCapUsd: 0, budgetTimezone: null },
    inspect: async () => ({ exists: false, running: false }),
    start: async (ws, req, res, b, opts) => { body = b; opts.onReserved("run-test-1"); },
  });
  assert.equal(result, "error"); // no journal in test env → mapped error, but it ran
  assert.equal(body.compute.mode, "runner"); // not body.mode
  assert.equal(body.mode, undefined);
  assert.equal(gate.size, 0); // released on terminal path
  const { normalizeSchedulerStore: norm } = daemon;
  const fs = await import("node:fs");
  const store = norm(JSON.parse(fs.readFileSync(daemon.SCHEDULER_FILE, "utf8")));
  const vm = store.queue.find((q) => q.id === vmJob.id);
  assert.equal(vm.status, "queued");
  assert.ok(vm.retryAt > Date.now() - 1000); // deferred, not dropped
  const ran = store.queue.find((q) => q.id === runJob.id);
  assert.equal(ran.runId, "run-test-1");
  cancelQueuedRun(w, vmJob.id);
});

test("pump: quota-paused VM (running+paused) defers VM job, burns no attempt", async () => {
  const vmJob = enqueueManualRun("default", { prompt: "vm job quota", mode: "vm", priority: 9 });
  let started = 0;
  const w = { id: "default", name: "winkit-vm-default", run: null, quotaPaused: true, vm: "paused" };
  const result = await pumpWorkspaceQueue(w, {
    gate: new AdmissionGate(1),
    config: { enabled: false, maxConcurrentJobs: 1, dailyTokenCap: 0, dailySpendCapUsd: 0, budgetTimezone: null },
    // Docker reports a paused container as Running=true, Paused=true.
    inspect: async () => ({ exists: true, running: true, paused: true }),
    start: async (ws, req, res, b, opts) => { started++; opts.onReserved("run-quota-1"); },
  });
  assert.equal(result, null);
  assert.equal(started, 0, "paused VM must not claim/start queued work");
  const fs = await import("node:fs");
  const store = normalizeSchedulerStore(JSON.parse(fs.readFileSync(daemon.SCHEDULER_FILE, "utf8")));
  const vm = store.queue.find((q) => q.id === vmJob.id);
  assert.equal(vm.status, "queued", "job survives the quota state");
  assert.equal(vm.attempts, 0, "no attempt burned");
  assert.ok(vm.retryAt > Date.now() - 1000, "deferred with retryAt");
  cancelQueuedRun(w, vmJob.id);
});
