// Apps (local daemon) runner-mode pump + schedule.history +
// interrupted-boot reconciliation parity (queued after #861).
// Delta on clean main: apps pumpWorkspaceQueue single-find +
// unconditional VM-inspect gate — a queued job/watcher-fired run
// defers with retryAt forever when the container is down, with no
// claim candidates (a waiting VM job starves later work), no
// daemon-wide admission gate, no pausedAll check, and no per-run
// tier/caps/compute.mode/trigger/isolation forwarding into startRun;
// claimNextQueueItem has no ready filter / bootId / attemptId;
// normalizeSchedulerStore drops schedule kind/mode/isolation/
// repeatSafe/history and queue phase/attemptId/reconciliationRequired
// and maps interrupted running items pid-only to error (no
// reconcileInterrupted, no journal check, no repeatSafe requeue, a
// reused PID looks like the same boot); finishQueueItem writes no
// schedule.history and accepts invalid terminal states;
// releaseQueueItem requeues forever (no attempt cap);
// pruneSchedulerQueue never prunes receipts; normalizeRunRequest
// drops kind/mode/isolation/repeatSafe/source so API-created jobs
// cannot carry runner mode at all. Server has the full impl; the
// scheduler/queue-store modules are already byte-identical in both
// trees. Port: pump/claim/finish/release/prune/normalize/read-write/
// enqueue shapes byte-identical from server into apps.
// ADAPTATIONS (documented in apps code comments too):
//  (a) RETIRED 2026-12-23 lane/startrun-runner-apps-1615: apps
//      startRun gained the runner executor, so the pump no longer
//      inspect-gates runner candidates — pumpWorkspaceQueue is now
//      byte-identical to server (see startrun-runner-apps-mirror).
//  (b) apps finishQueueItem's terminal schedule-sync (cancel sets
//      stopped/cancelled without touching the schedule) is kept
//      and mirrored INTO server so finishQueueItem is byte-
//      identical in both trees; cancelQueuedRun transition() and
//      schedulerTick/startScheduler logCatch likewise synced both
//      ways (apps catchgate).
//  (c) imports expanded only from modules already byte-identical
//      in both trees (daemon/runs/scheduler.mjs,
//      daemon/runs/queue-store.mjs) — no new module copies.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-runner-pump-apps-home-"));
process.env.WINKIT_DISABLE_SCHEDULER = "1";
const daemon = await import("../../../apps/winkit/public/winkit.mjs");
const { AdmissionGate } = await import("../../../apps/winkit/daemon/runs/scheduler.mjs");

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.join(here, "..");
const appsRoot = path.join(here, "..", "..", "..", "apps", "winkit");
const readApps = () => fs.readFileSync(path.join(appsRoot, "public/winkit.mjs"), "utf8");
const readServer = () => fs.readFileSync(path.join(serverRoot, "public/winkit.mjs"), "utf8");

function sliceBetween(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  assert.notEqual(start, -1, `start marker present: ${startMarker.slice(0, 60)}`);
  const end = text.indexOf(endMarker, start);
  assert.notEqual(end, -1, `end marker present: ${endMarker.slice(0, 60)}`);
  return text.slice(start, end);
}

test("apps scheduler store/pump layer byte-identical to server", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const apps = readApps();
  const server = readServer();
  const blocks = [
    ["normalizeRunRequest", "function normalizeRunRequest", "/* ── cron"],
    ["normalizeSchedulerStore+ journal status", "export function normalizeSchedulerStore", "/* ───────────────────────── business metrics"],
    ["read/write/update store", "function readSchedulerStore", "export function schedulerSnapshot"],
    ["enqueueScheduleRun", "export function enqueueScheduleRun", "export function queueUsageToday"],
    ["claimNext+finish+sideEffects+release+prune", "export function claimNextQueueItem", "/* ───────────────────────── proactive layer"],
    ["enqueueManualRun", "export function enqueueManualRun", "export function pauseQueuedRun"],
    ["cancelQueuedRun", "export function cancelQueuedRun", "export function resumeQueuedRun"],
    ["schedulerTick", "export function schedulerTick", "/** Boots the background tick"],
  ];
  for (const [label, start, end] of blocks) {
    const block = sliceBetween(server, start, end);
    assert.ok(apps.includes(block), `apps ${label} byte-identical to server`);
    assert.ok(!/catch \{\}/.test(block), `${label} carries no noop catch (apps catchgate)`);
    assert.ok(!/\.catch\(\(\) => \{\}\)/.test(block), `${label} carries no noop promise catch (apps catchgate)`);
  }
  // Pump: byte-identical (inspect-all adaptation retired, see header).
  const pump = sliceBetween(server, "/**\n * Starts one due run", "export function schedulerTick");
  assert.ok(apps.includes(pump), "apps pumpWorkspaceQueue byte-identical to server");
  assert.ok(apps.includes("export const DAEMON_BOOT_ID"), "apps exports DAEMON_BOOT_ID");
  assert.match(String(daemon.DAEMON_BOOT_ID), /^boot-[0-9a-f]{16}$/);
});

test("apps normalize: interrupted-boot reconciliation + history/attrs preserved", () => {
  const now = Date.now();
  const store = daemon.normalizeSchedulerStore({
    schedules: [{
      id: "s-abcdef12", workspaceId: "default", prompt: "hi", everyMinutes: 30,
      kind: "swarm-lane", mode: "runner", repeatSafe: true, dedupeKey: "dk-1",
      isolation: { kind: "worktree", cwd: "/workspace/lane-a", label: "a" },
      history: [{ queueId: "q-old00001", runId: "run-old", status: "done", trigger: "schedule", tokensUsed: 5, costUsd: 0.1, finishedAt: 123 }],
    }],
    queue: [
      { id: "q-boot0001", workspaceId: "default", prompt: "hi", status: "running", pid: process.pid, bootId: "boot-old", attempts: 1, repeatSafe: true },
      { id: "q-boot0002", workspaceId: "default", prompt: "hi", status: "running", pid: 999999, bootId: "boot-old", attempts: 1, repeatSafe: false },
      { id: "q-boot0003", workspaceId: "default", prompt: "hi", status: "running", pid: 999999, bootId: "boot-old", attempts: 1, repeatSafe: false, runId: "run-done" },
      { id: "q-boot0004", workspaceId: "default", prompt: "hi", status: "running", pid: process.pid, bootId: daemon.DAEMON_BOOT_ID, attempts: 1, phase: "reserved", attemptId: "a-abcdef123456", source: "channel:telegram" },
    ],
  }, now, process.pid, { journalStatus: (id) => (id === "run-done" ? "done" : null) });
  const byId = Object.fromEntries(store.queue.map((q) => [q.id, q]));
  assert.equal(byId["q-boot0001"].status, "queued", "repeat-safe auto-retry, reused PID is not this boot");
  assert.equal(byId["q-boot0002"].status, "paused", "uncertain effects pause");
  assert.equal(byId["q-boot0002"].reconciliationRequired, true);
  assert.equal(byId["q-boot0003"].status, "done", "journal already terminal");
  assert.ok(byId["q-boot0003"].finishedAt, "journal-terminal gets finishedAt so it can prune");
  assert.equal(byId["q-boot0004"].status, "running", "this boot untouched");
  assert.equal(byId["q-boot0004"].phase, "reserved");
  assert.equal(byId["q-boot0004"].attemptId, "a-abcdef123456");
  assert.equal(byId["q-boot0004"].source, "channel:telegram");
  const sched = store.schedules[0];
  assert.equal(sched.kind, "swarm-lane");
  assert.equal(sched.mode, "runner");
  assert.equal(sched.repeatSafe, true);
  assert.deepEqual(sched.isolation, { kind: "worktree", cwd: "/workspace/lane-a", label: "a" });
  assert.equal(sched.history.length, 1);
  assert.equal(sched.history[0].trajectory, "/runs/run-old/stream");
});

test("apps claimNext: ready filter, bootId + attemptId stamped", () => {
  const store = daemon.normalizeSchedulerStore({ queue: [
    { id: "q-vm000001", workspaceId: "default", prompt: "vm", status: "queued", mode: "vm", priority: 9, enqueuedAt: 1000 },
    { id: "q-run00001", workspaceId: "default", prompt: "runner", status: "queued", mode: "runner", priority: 1, enqueuedAt: 2000 },
  ] }, 3000);
  const claimed = daemon.claimNextQueueItem(store, "default", 3000, 4242, null, { ready: (q) => q.mode === "runner" });
  assert.equal(claimed.id, "q-run00001", "waiting VM job does not starve runner work");
  assert.equal(claimed.bootId, daemon.DAEMON_BOOT_ID);
  assert.ok(claimed.attemptId, "attemptId stamped");
  assert.equal(store.queue.find((q) => q.id === "q-vm000001").status, "queued");
});

test("apps finish: schedule.history appended, invalid state throws, terminal sync", () => {
  const store = daemon.normalizeSchedulerStore({
    schedules: [{ id: "s-abcdef12", workspaceId: "default", prompt: "hi", everyMinutes: 30, history: [] }],
    queue: [
      { id: "q-fin00001", workspaceId: "default", scheduleId: "s-abcdef12", prompt: "hi", status: "running", trigger: "schedule", pid: process.pid, bootId: daemon.DAEMON_BOOT_ID },
      { id: "q-fin00002", workspaceId: "default", scheduleId: "s-abcdef12", prompt: "hi", status: "cancelled", runId: "run-cancelled", finishedAt: 2000 },
    ],
  }, 3000);
  assert.throws(() => daemon.finishQueueItem(store, "q-fin00001", { status: "bogus" }, 3000), /invalid terminal/);
  daemon.finishQueueItem(store, "q-fin00001", { status: "done", runId: "run-1", tokensUsed: 42 }, 4000);
  const sched = store.schedules[0];
  assert.equal(sched.lastStatus, "done");
  assert.equal(sched.history.length, 1);
  assert.deepEqual(
    { queueId: sched.history[0].queueId, runId: sched.history[0].runId, status: sched.history[0].status, tokensUsed: sched.history[0].tokensUsed, trajectory: sched.history[0].trajectory },
    { queueId: "q-fin00001", runId: "run-1", status: "done", tokensUsed: 42, trajectory: "/runs/run-1/stream" },
  );
  // Cancelled item finishing late syncs the schedule watermark, no history dup.
  daemon.finishQueueItem(store, "q-fin00002", { status: "done", runId: "run-cancelled" }, 5000);
  assert.equal(store.queue.find((q) => q.id === "q-fin00002").status, "cancelled", "terminal is absorbing");
  assert.equal(sched.history.length, 1, "no duplicate history entry");
});

test("apps release: attempt cap gives up honestly", () => {
  const store = daemon.normalizeSchedulerStore({ queue: [
    { id: "q-rel00001", workspaceId: "default", prompt: "hi", status: "running", attempts: 3, bootId: daemon.DAEMON_BOOT_ID, pid: process.pid },
    { id: "q-rel00002", workspaceId: "default", prompt: "hi", status: "running", attempts: 1, bootId: daemon.DAEMON_BOOT_ID, pid: process.pid },
  ] }, 3000);
  const gaveUp = daemon.releaseQueueItem(store, "q-rel00001", { error: "run could not start" }, 4000);
  assert.equal(gaveUp.status, "error");
  assert.match(gaveUp.error, /gave up after 3 attempts/);
  const requeued = daemon.releaseQueueItem(store, "q-rel00002", { error: "run could not start" }, 4000);
  assert.equal(requeued.status, "queued");
  assert.equal(requeued.bootId, null);
});

test("apps pump: VM job defers without burning attempts, runner job claims headless and forwards tier/caps", async () => {
  const vmJob = daemon.enqueueManualRun("default", { prompt: "vm job", mode: "vm", priority: 9 });
  const runJob = daemon.enqueueManualRun("default", {
    prompt: "runner job", mode: "runner", priority: 1, repeatSafe: true,
    tier: "standard", tokenCap: 123, spendCapUsd: 2,
    isolation: { kind: "worktree", cwd: "/workspace/lane-a", label: "a" },
  });
  assert.equal(runJob.mode, "runner", "API-created job carries runner mode");
  assert.equal(runJob.tier, "standard");
  const w = { id: "default", name: "winkit-vm-default", run: null };
  const config = { enabled: true, maxConcurrentJobs: 1, dailyTokenCap: 0, dailySpendCapUsd: 0, budgetTimezone: null };
  // pausedAll blocks the pump entirely.
  let started = 0;
  daemon.setQueuePausedAll(true);
  assert.equal(await daemon.pumpWorkspaceQueue(w, {
    gate: new AdmissionGate(1), config,
    inspect: async () => ({ exists: true, running: true }),
    start: async () => { started++; },
  }), null);
  assert.equal(started, 0, "pausedAll blocks claims");
  daemon.setQueuePausedAll(false);
  // Container down: the VM job defers without burning an attempt and
  // does not starve the runner job, which claims headless (startRun
  // runner executor, lane/startrun-runner-apps-1615) and forwards body.
  const gate = new AdmissionGate(1);
  let body = null;
  const result = await daemon.pumpWorkspaceQueue(w, {
    gate, config,
    inspect: async () => ({ exists: false, running: false }),
    start: async (ws, req, res, b, opts) => { body = b; opts.onReserved("run-test-1"); },
  });
  assert.equal(result, "error", "no journal in test env -> mapped error, but it ran");
  assert.equal(body.compute.mode, "runner");
  assert.equal(body.tier, "standard", "per-run tier forwarded");
  assert.deepEqual(body.caps, { tokenCap: 123, spendCapUsd: 2 }, "per-run caps forwarded");
  assert.equal(body.trigger, "manual");
  assert.deepEqual(body.isolation, { kind: "worktree", cwd: "/workspace/lane-a", label: "a" });
  assert.equal(gate.size, 0, "gate released on terminal path");
  let store = daemon.normalizeSchedulerStore(JSON.parse(fs.readFileSync(daemon.SCHEDULER_FILE, "utf8")));
  const vmQ = store.queue.find((x) => x.id === vmJob.id);
  assert.equal(vmQ.status, "queued", "VM job survives container-down");
  assert.equal(vmQ.attempts, 0, "VM job burns no attempt");
  assert.ok(vmQ.retryAt > Date.now() - 1000, "VM job deferred with retryAt");
  const ran = store.queue.find((x) => x.id === runJob.id);
  assert.equal(ran.runId, "run-test-1", "reservation bound to queue item");
  assert.equal(ran.attempts, 1);
  assert.equal(ran.bootId, null, "bootId cleared on finish");
});
