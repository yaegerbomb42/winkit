// Runner queue restart survival: real on-disk scheduler.json state in a tmp
// WINKIT_HOME, read by a brand-new daemon module instance (fresh DAEMON_BOOT_ID)
// exactly as after a process restart. No network, no spawned agents.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { daemon } from "./helpers.mjs";

const RUN_CFG = { enabled: true, maxConcurrentJobs: 3, dailyTokenCap: 0, dailySpendCapUsd: 0, budgetTimezone: null };
const fakeGate = () => ({ acquire: () => true, release: () => true });

let instanceSeq = 0;
/** A fresh module instance over the same WINKIT_HOME = a restarted daemon (new boot id, fresh runtime state). */
const fresh = () => import(`../public/winkit.mjs?restart-instance=${++instanceSeq}`);

const readDisk = () => JSON.parse(fs.readFileSync(daemon.SCHEDULER_FILE, "utf8"));
const writeDisk = (raw) => {
  fs.mkdirSync(path.dirname(daemon.SCHEDULER_FILE), { recursive: true });
  fs.writeFileSync(daemon.SCHEDULER_FILE, JSON.stringify(raw, null, 2));
};

let runSeq = 0;
/**
 * Claims and runs at most one due job through the real pump/read path, with an
 * injected start that records the prompt and finishes a completed journal.
 * Blocks the pump's auto-follow-up so the test controls claim order one call at a time.
 */
async function pumpOnce(mod, w, gate, prompts) {
  w.run = null;
  const runId = "run-restart-" + (++runSeq);
  const result = await mod.pumpWorkspaceQueue(w, {
    gate,
    config: RUN_CFG,
    start: async (ws, req, res, body, opts) => {
      prompts.push({ prompt: body.prompt, runId });
      opts.onReserved(runId);
      const j = new daemon.RunJournal(runId, { dir: daemon.RUNS_DIR });
      daemon.runJournals.set(runId, j);
      j.append({ type: "result" });
      j.finish("completed");
    },
  });
  w.run = { blockFollowUp: true };
  await new Promise((r) => setImmediate(r));
  return { result, runId };
}

const workspace = (id) => ({ id, name: "winkit-vm-" + id, run: null });

const metaJournal = (runId, finishStatus = null) => {
  fs.mkdirSync(daemon.RUNS_DIR, { recursive: true });
  const j = new daemon.RunJournal(runId, { dir: daemon.RUNS_DIR });
  j.append({ type: "x" });
  if (finishStatus) j.finish(finishStatus);
};

test("restart: queued jobs survive on disk and resume in priority/FIFO order on a new instance", async () => {
  const A = await fresh();
  const B = await fresh();
  assert.notEqual(A.DAEMON_BOOT_ID, B.DAEMON_BOOT_ID, "new instance gets a new boot id");
  const ws = "restart-order";
  const l1 = A.enqueueManualRun(ws, { prompt: "low-1", priority: 0, mode: "runner", repeatSafe: true }, 1000);
  const high = A.enqueueManualRun(ws, { prompt: "high", priority: 5, mode: "runner", repeatSafe: true }, 1001);
  const mid = A.enqueueManualRun(ws, { prompt: "mid", priority: 2, mode: "runner", repeatSafe: true }, 1002);
  const l2 = A.enqueueManualRun(ws, { prompt: "low-2", priority: 0, mode: "runner", repeatSafe: true }, 1003);

  const before = readDisk().queue.filter((q) => q.workspaceId === ws);
  assert.deepEqual(before.map((q) => q.id).sort(), [l1.id, high.id, mid.id, l2.id].sort());
  assert.ok(before.every((q) => q.status === "queued"), "all pending jobs persisted before restart");

  // New instance reads the same scheduler.json and drains the queue.
  const w = workspace(ws);
  const prompts = [];
  for (let i = 0; i < 6; i++) {
    const { result } = await pumpOnce(B, w, fakeGate(), prompts);
    if (result === null) break;
    assert.equal(result, "done");
  }
  assert.deepEqual(prompts.map((p) => p.prompt), ["high", "mid", "low-1", "low-2"]);

  const after = readDisk().queue.filter((q) => q.workspaceId === ws);
  assert.equal(after.length, 4, "no jobs lost or duplicated");
  assert.equal(new Set(after.map((q) => q.id)).size, 4);
  assert.ok(after.every((q) => q.status === "done" && q.runId && q.error === null && q.attempts === 1));

  // Another restart does not re-run completed jobs.
  const C = await fresh();
  const again = [];
  const res = await pumpOnce(C, workspace(ws), fakeGate(), again);
  assert.equal(res.result, null);
  assert.deepEqual(again, []);
});

test("restart: running-at-crash jobs reconcile honestly (journal wins, repeat-safe requeues, uncertain pauses, 3 attempts errors)", async () => {
  const A = await fresh();
  const B = await fresh();
  const ws = "restart-crash";
  metaJournal("run-restart-jdone", "completed");
  metaJournal("run-restart-jerr", "error");
  metaJournal("run-restart-jrunning", null); // process died mid-run: meta still says running

  const base = { workspaceId: ws, kind: "run", mode: "runner", enqueuedAt: 100 };
  const rows = [
    { ...base, id: "q-jdone00001", prompt: "journal completed", status: "running", pid: 999999, bootId: A.DAEMON_BOOT_ID, runId: "run-restart-jdone", attempts: 1, priority: 10, repeatSafe: true },
    { ...base, id: "q-unsure001", prompt: "uncertain paused", status: "running", pid: 999999, bootId: A.DAEMON_BOOT_ID, runId: "run-restart-jrunning", attempts: 1, priority: 9, repeatSafe: false },
    { ...base, id: "q-giveup001", prompt: "attempts exhausted", status: "running", pid: 999999, bootId: A.DAEMON_BOOT_ID, runId: null, attempts: 3, priority: 8, repeatSafe: true },
    { ...base, id: "q-jerr00001", prompt: "journal error", status: "running", pid: 999999, bootId: A.DAEMON_BOOT_ID, runId: "run-restart-jerr", attempts: 1, priority: 7, repeatSafe: false },
    // Same PID as the new process but a different boot: must still reconcile.
    { ...base, id: "q-samepid01", prompt: "same pid different boot", status: "running", pid: process.pid, bootId: A.DAEMON_BOOT_ID, runId: null, attempts: 1, priority: 6, repeatSafe: true },
    { ...base, id: "q-requeue01", prompt: "requeued safe", status: "running", pid: 999999, bootId: A.DAEMON_BOOT_ID, runId: null, attempts: 1, priority: 5, repeatSafe: true },
    { ...base, id: "q-doneold01", prompt: "already done", status: "done", runId: "run-restart-olddone", finishedAt: 500, attempts: 1, priority: 4, repeatSafe: true },
    { ...base, id: "q-peer00001", prompt: "queued peer", status: "queued", attempts: 0, priority: 1, repeatSafe: true },
  ];
  writeDisk({ version: 1, schedules: [], queue: rows, pausedAll: false });

  const journalStatus = (runId) => {
    const m = A.loadRunMeta(runId, A.RUNS_DIR);
    return m && m.status !== "running" ? (m.status === "completed" ? "done" : m.status) : null;
  };
  const view = B.normalizeSchedulerStore(readDisk(), Date.now(), process.pid, { bootId: B.DAEMON_BOOT_ID, journalStatus });
  const byId = Object.fromEntries(view.queue.map((q) => [q.id, q]));
  assert.equal(byId["q-jdone00001"].status, "done", "terminal journal status wins");
  assert.equal(byId["q-jerr00001"].status, "error");
  assert.equal(byId["q-unsure001"].status, "paused");
  assert.equal(byId["q-unsure001"].reconciliationRequired, true);
  assert.match(byId["q-unsure001"].error, /interrupted by daemon restart.*review/);
  assert.equal(byId["q-giveup001"].status, "error");
  assert.match(byId["q-giveup001"].error, /interrupted by daemon restart/);
  assert.equal(byId["q-samepid01"].status, "queued");
  assert.match(byId["q-samepid01"].error, /resumed after daemon restart/);
  assert.equal(byId["q-requeue01"].status, "queued");
  assert.equal(byId["q-doneold01"].status, "done");
  assert.equal(byId["q-peer00001"].status, "queued");

  // Real restart path: pump B drains only claimable jobs, in priority order.
  const w = workspace(ws);
  const prompts = [];
  for (let i = 0; i < 10; i++) {
    const { result } = await pumpOnce(B, w, fakeGate(), prompts);
    if (result === null) break;
    assert.equal(result, "done");
  }
  assert.deepEqual(prompts.map((p) => p.prompt), ["same pid different boot", "requeued safe", "queued peer"]);

  let disk = readDisk().queue.filter((q) => q.workspaceId === ws);
  assert.equal(disk.length, rows.length, "reconciliation neither drops nor duplicates jobs");
  const diskById = Object.fromEntries(disk.map((q) => [q.id, q]));
  assert.equal(diskById["q-jdone00001"].status, "done");
  assert.equal(diskById["q-jdone00001"].runId, "run-restart-jdone", "completed journal job is not re-executed");
  assert.equal(diskById["q-jerr00001"].status, "error");
  assert.equal(diskById["q-giveup001"].status, "error");
  assert.equal(diskById["q-unsure001"].status, "paused");
  assert.equal(diskById["q-unsure001"].reconciliationRequired, true);
  assert.equal(diskById["q-samepid01"].status, "done");
  assert.equal(diskById["q-samepid01"].attempts, 2);
  assert.equal(diskById["q-samepid01"].error, null, "successful retry clears the restart note");
  assert.equal(diskById["q-requeue01"].status, "done");
  assert.equal(diskById["q-requeue01"].attempts, 2);
  assert.equal(diskById["q-requeue01"].error, null);
  assert.notEqual(diskById["q-requeue01"].runId, "run-restart-jdone");

  // Uncertain job stayed paused until explicitly resumed, then runs once.
  assert.equal(diskById["q-unsure001"].runId, "run-restart-jrunning");
  const resumed = B.resumeQueuedRun(ws, "q-unsure001");
  assert.equal(resumed.status, "queued");
  assert.equal(resumed.reconciliationRequired, false);
  prompts.length = 0;
  const { result } = await pumpOnce(B, w, fakeGate(), prompts);
  assert.equal(result, "done");
  assert.deepEqual(prompts.map((p) => p.prompt), ["uncertain paused"]);
  disk = readDisk().queue.filter((q) => q.workspaceId === ws);
  const unsure = disk.find((q) => q.id === "q-unsure001");
  assert.equal(unsure.status, "done");
  assert.equal(unsure.attempts, 2);
  assert.equal(unsure.error, null);
  assert.notEqual(unsure.runId, "run-restart-jrunning");
});

test("restart: dedupe keys prevent duplicates across restart; terminal history stays terminal", async () => {
  const A = await fresh();
  const B = await fresh();
  const ws = "restart-dedupe";
  const j1 = A.enqueueManualRun(ws, { prompt: "dedupe queued", dedupeKey: "dk-queued", mode: "runner", priority: 1, repeatSafe: true }, 1000);
  const dupA = A.enqueueManualRun(ws, { prompt: "dedupe queued again", dedupeKey: "dk-queued", mode: "runner" }, 1001);
  assert.equal(dupA.id, j1.id);
  const j2 = A.enqueueManualRun(ws, { prompt: "dedupe running", dedupeKey: "dk-running", mode: "runner", priority: 3, repeatSafe: true }, 1002);

  // Simulate crash while j2 was running.
  const raw = readDisk();
  Object.assign(raw.queue.find((q) => q.id === j2.id), { status: "running", pid: 999999, bootId: A.DAEMON_BOOT_ID, attempts: 1, runId: null });
  writeDisk(raw);

  // The new daemon dedupes against the recovered store (queued job + requeued running job).
  assert.equal(B.enqueueManualRun(ws, { prompt: "dedupe queued via new daemon", dedupeKey: "dk-queued", mode: "runner" }).id, j1.id);
  assert.equal(B.enqueueManualRun(ws, { prompt: "dedupe running via new daemon", dedupeKey: "dk-running", mode: "runner" }).id, j2.id);
  let rows = readDisk().queue.filter((q) => q.workspaceId === ws);
  assert.equal(rows.length, 2, "dedupe held across the restart");
  assert.equal(rows.find((q) => q.id === j2.id).status, "queued", "repeat-safe job recovered to queued, then deduped");

  const w = workspace(ws);
  const prompts = [];
  for (let i = 0; i < 5; i++) {
    const { result } = await pumpOnce(B, w, fakeGate(), prompts);
    if (result === null) break;
  }
  assert.deepEqual(prompts.map((p) => p.prompt), ["dedupe running", "dedupe queued"]);
  rows = readDisk().queue.filter((q) => q.workspaceId === ws);
  assert.ok(rows.every((q) => q.status === "done" && q.error === null));

  // After completion the key is free again; the finished job itself is never re-run.
  const j3 = B.enqueueManualRun(ws, { prompt: "dedupe queued third", dedupeKey: "dk-queued", mode: "runner" }, 2000);
  assert.notEqual(j3.id, j1.id);
  rows = readDisk().queue.filter((q) => q.workspaceId === ws);
  assert.equal(rows.length, 3);
  assert.equal(rows.filter((q) => q.dedupeKey === "dk-queued" && ["queued", "running", "paused"].includes(q.status)).length, 1);
  prompts.length = 0;
  const { result } = await pumpOnce(B, w, fakeGate(), prompts);
  assert.equal(result, "done");
  assert.deepEqual(prompts.map((p) => p.prompt), ["dedupe queued third"]);
});

test("restart: pause-all and deferred retryAt survive on disk and gate claiming after restart", async () => {
  const A = await fresh();
  const ws = "restart-pause";
  const jp = A.enqueueManualRun(ws, { prompt: "paused by switch", mode: "runner", priority: 2, repeatSafe: true }, 1000);
  A.setQueuePausedAll(true);
  const jr = A.enqueueManualRun(ws, { prompt: "deferred retryAt", mode: "runner", priority: 1, repeatSafe: true }, 1001);
  const jready = A.enqueueManualRun(ws, { prompt: "ready after restart", mode: "runner", priority: 0, repeatSafe: true }, 1002);
  const raw = readDisk();
  raw.queue.find((q) => q.id === jr.id).retryAt = Date.now() + 60_000;
  writeDisk(raw);

  const B = await fresh();
  assert.notEqual(B.DAEMON_BOOT_ID, A.DAEMON_BOOT_ID);
  assert.equal(readDisk().pausedAll, true, "kill switch persisted");
  const w = workspace(ws);
  const prompts = [];
  assert.equal((await pumpOnce(B, w, fakeGate(), prompts)).result, null);
  assert.deepEqual(prompts, [], "pause-all blocks claiming after restart");

  B.setQueuePausedAll(false);
  assert.equal(readDisk().pausedAll, false);
  for (let i = 0; i < 4; i++) {
    const { result } = await pumpOnce(B, w, fakeGate(), prompts);
    if (result === null) break;
  }
  assert.deepEqual(prompts.map((p) => p.prompt), ["paused by switch", "ready after restart"], "deferred job waits, ready jobs run");
  let rows = readDisk().queue.filter((q) => q.workspaceId === ws);
  assert.equal(rows.find((q) => q.id === jr.id).status, "queued");
  assert.ok(rows.find((q) => q.id === jr.id).retryAt > Date.now(), "retryAt survives restart");
  assert.equal(rows.find((q) => q.id === jp.id).status, "done");
  assert.equal(rows.find((q) => q.id === jready.id).status, "done");

  // Once the retry window has passed (simulated by moving the persisted retryAt into the past), it runs.
  const due = readDisk();
  due.queue.find((q) => q.id === jr.id).retryAt = Date.now() - 1000;
  writeDisk(due);
  prompts.length = 0;
  const { result } = await pumpOnce(B, w, fakeGate(), prompts);
  assert.equal(result, "done");
  assert.deepEqual(prompts.map((p) => p.prompt), ["deferred retryAt"]);
  rows = readDisk().queue.filter((q) => q.workspaceId === ws);
  assert.equal(rows.find((q) => q.id === jr.id).status, "done");
  assert.equal(rows.find((q) => q.id === jr.id).error, null);
});
