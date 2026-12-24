// Lane B REPLAY/CHECKPOINT regression suite: journal append, checkpoint
// snapshot, crash resume (idempotent, no re-execute), replay reconstruct,
// UNCERTAIN reconcile, hash chain. Each test names the failure it pins.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.mjs";
import { RunJournal, journalFor } from "../daemon/runs/journal.mjs";
import { writeCheckpoint, resumeCandidate, nextCheckpointSeq } from "../daemon/runs/checkpoints.mjs";
import { deriveResumeState, resumePlan } from "../daemon/runs/continuity.mjs";

const cp = (over = {}) => ({
  version: 1, runId: "run-a", parentRunId: null, checkpointSeq: 1,
  journalSeq: 2, journalHead: "a".repeat(64), status: "paused",
  takenAt: 1_700_000_000_000, budget: null, state: { step: "build" }, ...over,
});

test("UNCERTAIN reconcile: tool_use without tool_result is not 'completed'", () => {
  const dir = tmp("winkit-replay-");
  const j = new RunJournal("run-uncertain", { dir, meta: { workspaceId: "default", prompt: "ship it" } });
  j.append({ type: "assistant", message: { content: [
    { type: "tool_use", id: "tu1", name: "Read" },
    { type: "tool_use", id: "tu2", name: "Edit" },
  ] } });
  j.append({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tu1", content: "ok" }] } });
  j.pause({});
  // Crash + restart: state derives from disk alone.
  const recovered = journalFor("run-uncertain", dir);
  const state = deriveResumeState(recovered.meta, recovered.readDisk(0));
  assert.deepEqual(state.completedTools, ["Read"], "only the resolved tool completed");
  assert.deepEqual(state.uncertainTools, [{ id: "tu2", name: "Edit", seq: 1 }]);
  assert.equal(state.reconciliationRequired, true);
  const plan = resumePlan(state);
  assert.equal(plan.action, "redispatch-continuation");
  assert.match(plan.continuationPrompt, /UNCERTAIN/);
  assert.match(plan.continuationPrompt, /Edit/);
  assert.match(plan.continuationPrompt, /reconcile/i);
  assert.doesNotMatch(plan.continuationPrompt, /already completed \(do not repeat their side effects\): Read, Edit/);
});

test("replay reconstruct is idempotent: duplicated/reordered frames derive identical state", () => {
  const dir = tmp("winkit-replay-");
  const j = new RunJournal("run-dupe", { dir, meta: { workspaceId: "default", prompt: "p" } });
  j.append({ type: "assistant", message: { content: [{ type: "tool_use", id: "tu1", name: "Bash" }] } });
  j.append({ type: "tool_result", toolUseId: "tu1", content: "done" });
  j.pause({});
  const frames = j.readDisk(0);
  const once = deriveResumeState(j.meta, frames);
  const twice = deriveResumeState(j.meta, [...frames, ...frames].reverse());
  assert.deepEqual(twice, once);
  assert.deepEqual(once.completedTools, ["Bash"]);
  assert.deepEqual(once.uncertainTools, []);
  assert.equal(once.reconciliationRequired, false);
});

test("crash after result frame: recorded result is never redispatched as new work", () => {
  const dir = tmp("winkit-replay-");
  const j = new RunJournal("run-result", { dir, meta: { workspaceId: "default", prompt: "p" } });
  j.append({ type: "assistant", message: { content: [{ type: "tool_use", id: "tu1", name: "Write" }] } });
  j.append({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tu1", content: "ok" }] } });
  j.append({ type: "result", result: "all done", usage: { input_tokens: 1, output_tokens: 1 } });
  j.pause({}); // machine slept before finish() persisted terminal meta
  const state = deriveResumeState(j.meta, j.readDisk(0));
  assert.equal(state.resultRecorded, true);
  assert.deepEqual(state.uncertainTools, [], "result resolves prior tool calls");
  const plan = resumePlan(state);
  assert.equal(plan.action, "none", "re-dispatch would re-execute a finished task");
  assert.match(plan.reason, /result/);
  // A later turn after the result clears the terminal evidence (multi-turn).
  const j2 = new RunJournal("run-multiturn", { dir, meta: { workspaceId: "default", prompt: "p" } });
  j2.append({ type: "result", result: "turn one" });
  j2.append({ type: "assistant", message: { content: [{ type: "text", text: "turn two" }] } });
  j2.pause({});
  const state2 = deriveResumeState(j2.meta, j2.readDisk(0));
  assert.equal(state2.resultRecorded, false);
  assert.equal(resumePlan(state2).action, "redispatch-continuation");
});

test("journal-gap frames surface as reconciliation-required, not silent resume", () => {
  const frames = [
    { type: "assistant", seq: 1, message: { content: [{ type: "text", text: "hi" }] } },
    { type: "winkit", event: "journal-gap", seq: 2, gaps: [{ from: 2, to: 2 }], corrupt: 0, truncatedTail: false, invalidAt: null, recordingDegraded: true },
  ];
  const state = deriveResumeState({ runId: "run-gap", status: "paused", prompt: "p" }, frames);
  assert.equal(state.reconciliationRequired, true);
  assert.deepEqual(state.journalGaps, [{ from: 2, to: 2 }]);
  assert.match(resumePlan(state).continuationPrompt, /UNCERTAIN|gap/i);
});

test("checkpoint snapshot binds journal seq+head and survives crash recovery", () => {
  const dir = tmp("winkit-replay-");
  const j = new RunJournal("run-snap", { dir, meta: { workspaceId: "default", prompt: "p" } });
  j.append({ type: "assistant", message: { content: [{ type: "text", text: "a" }] } });
  j.append({ type: "assistant", message: { content: [{ type: "text", text: "b" }] } });
  const head = j.readDisk(0).at(-1).journalHash;
  writeCheckpoint(dir, cp({ runId: "run-snap", journalSeq: j.seq, journalHead: head }));
  j.pause({});
  const recovered = journalFor("run-snap", dir);
  const { checkpoint, reason } = resumeCandidate(dir, "run-snap");
  assert.equal(reason, "ok");
  assert.equal(checkpoint.journalSeq, 2);
  assert.equal(checkpoint.journalHead, recovered.readDisk(0)[1].journalHash);
  assert.equal(recovered.meta.status, "paused");
});

test("checkpoint write is idempotent for identical content, refuses conflicting overwrite", () => {
  const dir = tmp("winkit-replay-");
  writeCheckpoint(dir, cp());
  writeCheckpoint(dir, cp()); // exact retry after a crash: no-op success
  assert.throws(
    () => writeCheckpoint(dir, cp({ state: { step: "different" }, journalSeq: 99 })),
    /already exists|conflict/i,
    "same seq, different snapshot must never silently replace the resume point",
  );
  assert.equal(resumeCandidate(dir, "run-a").checkpoint.state.step, "build");
  assert.equal(resumeCandidate(dir, "run-a").checkpoint.journalSeq, 2);
});

test("corrupt newest checkpoint: next seq skips it instead of overwriting the evidence", () => {
  const dir = tmp("winkit-replay-");
  writeCheckpoint(dir, cp());
  fs.writeFileSync(path.join(dir, "run-a.checkpoint-2.json"), "{ torn");
  assert.equal(nextCheckpointSeq(dir, "run-a"), 3, "monotonic across corrupt files");
  assert.throws(() => writeCheckpoint(dir, cp({ checkpointSeq: 2, state: { step: "retry" } })), /already exists|conflict/i);
  writeCheckpoint(dir, cp({ checkpointSeq: 3, state: { step: "recovered" } }));
  const r = resumeCandidate(dir, "run-a");
  assert.equal(r.checkpoint.checkpointSeq, 3);
  assert.equal(r.corrupt.length, 1, "corrupt file still named, not erased");
});

test("replay cursor ahead of journal head: explicit gap, then live frames still flow", () => {
  const dir = tmp("winkit-replay-");
  const j = new RunJournal("run-ahead", { dir });
  j.append({ n: 1 }); j.append({ n: 2 });
  const seen = [];
  const unsub = j.replay(99, (f) => seen.push(f), () => {});
  assert.equal(seen.length, 1);
  assert.equal(seen[0].event, "journal-gap");
  assert.equal(seen[0].cursorAhead, true);
  assert.deepEqual(seen[0].gaps, [{ from: 3, to: 99 }]);
  j.append({ n: 3 });
  assert.deepEqual(seen.map((f) => f.seq), [99, 3], "live frame after reset is delivered, not swallowed by the stale cursor");
  unsub();
});

test("resume is durable-first: failed append leaves the run paused, never phantom-running", () => {
  const dir = tmp("winkit-replay-");
  const j = new RunJournal("run-resume-fail", { dir });
  j.append({ n: 1 });
  assert.equal(j.pause({}), true);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.writeFileSync(dir, "not a dir");
  assert.equal(j.resume({}), false, "resume frame could not be journaled");
  assert.equal(j.meta.status, "paused", "meta must not claim running without a durable run:resumed frame");
});

test("hash chain: compacted prefix with a non-hash anchor is invalid, not trusted", () => {
  const dir = tmp("winkit-replay-");
  const unsigned = { type: "x", seq: 5, t: 5, journalPrev: "not-a-hash" };
  const journalHash = crypto.createHash("sha256")
    .update(JSON.stringify(["winkit-journal-v1", "run-forge", unsigned])).digest("hex");
  fs.writeFileSync(path.join(dir, "run-forge.ndjson"), JSON.stringify({ ...unsigned, journalHash }) + "\n");
  const j = journalFor("run-forge", dir);
  const d = j.readDiskDetailed(0);
  assert.equal(d.invalidAt, 5);
  assert.deepEqual(d.frames, []);
});

test("paused crash recovery: meta head syncs to disk so verified export holds", () => {
  const dir = tmp("winkit-replay-");
  const j = new RunJournal("run-paused-head", { dir });
  j.append({ n: 1 });
  j.pause({});
  j.append({ n: 2 }); // appends while paused advance head beyond persisted meta
  const recovered = journalFor("run-paused-head", dir);
  assert.equal(recovered.meta.status, "paused");
  assert.equal(recovered.meta.head, recovered.readDisk(0).at(-1).journalHash);
  assert.equal(recovered.exportVerified().lastSeq, 3);
});

// Meta-persist irreversibility (CEO1 2026-12-22): a transient meta write
// failure at finish/pause must not permanently strand the on-disk status at
// "running" — crash recovery reads that as interrupted and can re-act a
// completed/paused run. Block meta writes by replacing the meta file with a
// directory (rename onto a directory fails for any uid).
const blockMeta = (j) => { fs.rmSync(j.metaFile, { force: true }); fs.mkdirSync(j.metaFile); };
const unblockMeta = (j) => fs.rmdirSync(j.metaFile);

test("finish meta-persist failure is retryable; first terminal status wins", () => {
  const dir = tmp("winkit-replay-");
  const j = new RunJournal("run-finish-retry", { dir, meta: { prompt: "p" } });
  j.append({ n: 1 });
  blockMeta(j);
  assert.equal(j.finish("completed"), false, "unpersisted terminal meta is surfaced, not claimed");
  assert.equal(j.meta.status, "completed");
  unblockMeta(j);
  assert.equal(j.finish("error"), true, "retry persists instead of early-returning on terminal status");
  const disk = JSON.parse(fs.readFileSync(j.metaFile, "utf8"));
  assert.equal(disk.status, "completed", "first terminal status is absorbing; retry only persists it");
  assert.equal(journalFor("run-finish-retry", dir).meta.status, "completed", "recovery never resurrects it as interrupted");
  assert.equal(j.finish("completed"), false, "already-persisted terminal finish stays a no-op");
});

test("pause meta-persist failure: durable run:paused frame recovers as paused, retry persists", () => {
  const dir = tmp("winkit-replay-");
  const j = new RunJournal("run-pause-retry", { dir, meta: { prompt: "p" } });
  j.append({ n: 1 });
  const runningMeta = fs.readFileSync(j.metaFile, "utf8");
  blockMeta(j);
  assert.equal(j.pause({ reason: "machine-heartbeat-lost" }), true, "frame is durable, so the pause itself happened");
  // Crash before any meta retry: disk meta still says running, frame says paused.
  unblockMeta(j);
  fs.writeFileSync(j.metaFile, runningMeta);
  const recovered = journalFor("run-pause-retry", dir);
  assert.equal(recovered.meta.status, "paused", "recovery derives paused from the durable frame, not stale running meta");
  assert.equal(recovered.meta.pauseReason, "machine-heartbeat-lost");
  // Live retry persists the paused meta.
  blockMeta(j);
  assert.equal(j.pause({}), false, "paused-but-unpersisted retry reports the persist failure");
  unblockMeta(j);
  assert.equal(j.pause({}), true, "paused-but-unpersisted retry persists once writes recover");
  assert.equal(JSON.parse(fs.readFileSync(j.metaFile, "utf8")).status, "paused");
});

test("resume meta-persist failure: durable run:resumed frame recovers as error, not resumable-paused", () => {
  const dir = tmp("winkit-replay-");
  const j = new RunJournal("run-resume-retry", { dir, meta: { prompt: "p" } });
  j.append({ n: 1 });
  assert.equal(j.pause({}), true);
  const pausedMeta = fs.readFileSync(j.metaFile, "utf8");
  blockMeta(j);
  assert.equal(j.resume({}), true, "frame is durable, so the resume itself happened");
  unblockMeta(j);
  fs.writeFileSync(j.metaFile, pausedMeta);
  const recovered = journalFor("run-resume-retry", dir);
  assert.equal(recovered.meta.status, "error", "a resumed-then-crashed run is not offered as cleanly paused");
  blockMeta(j);
  assert.equal(j.resume({}), false, "running-but-unpersisted retry reports the persist failure");
  unblockMeta(j);
  assert.equal(j.resume({}), true, "running-but-unpersisted retry persists once writes recover");
  assert.equal(JSON.parse(fs.readFileSync(j.metaFile, "utf8")).status, "running");
});

// Finish-frame durability (CEO1 2026-12-22 08:31): pause/resume journal a
// durable lifecycle frame, finish did not — terminal state lived only in
// meta. Meta-persist failure at finish + daemon restart before any retry
// left disk meta "running": journalFor resurrected it as error and
// pruneRunJournals marked interrupted:true, which the scheduler reads as
// crash-cut and re-queues repeat-safe jobs — re-acting a completed/stopped
// run. The run:finished frame must be the durable anchor.
test("finish meta-persist failure + crash: durable run:finished frame recovers terminal, prune never marks interrupted", async () => {
  const { pruneRunJournals, loadRunMeta } = await import("../daemon/runs/journal.mjs");
  const dir = tmp("winkit-replay-");
  const j = new RunJournal("run-finish-crash", { dir, meta: { prompt: "p", pid: 424242 } });
  j.append({ type: "assistant", message: { content: [{ type: "tool_use", id: "tu1", name: "Edit" }] } });
  const runningMeta = fs.readFileSync(j.metaFile, "utf8");
  blockMeta(j);
  assert.equal(j.finish("completed", { exitCode: 0 }), false, "unpersisted terminal meta is surfaced");
  // Crash before any meta retry: disk meta still says running.
  unblockMeta(j);
  fs.writeFileSync(j.metaFile, runningMeta);
  const recovered = journalFor("run-finish-crash", dir);
  assert.equal(recovered.meta.status, "completed", "recovery derives terminal status from the durable frame, not stale running meta");
  assert.equal(recovered.meta.exitCode, 0);
  assert.ok(recovered.meta.endedAt, "endedAt derived from the finish frame");
  // Boot prune with a dead pid must finalize from the frame, never flag
  // interrupted (the scheduler re-queues interrupted repeat-safe jobs).
  pruneRunJournals({ dir, alive: () => false });
  const meta = loadRunMeta("run-finish-crash", dir);
  assert.equal(meta.status, "completed");
  assert.notEqual(meta.interrupted, true, "a finished run is not crash-cut");
});

test("stopped finish without result frame + crash: not resumable, exactly one run:finished frame", () => {
  const dir = tmp("winkit-replay-");
  const j = new RunJournal("run-stop-crash", { dir, meta: { prompt: "ship it", workspaceId: "default" } });
  j.append({ n: 1 });
  const runningMeta = fs.readFileSync(j.metaFile, "utf8");
  blockMeta(j);
  assert.equal(j.finish("stopped"), false);
  unblockMeta(j);
  assert.equal(j.finish("stopped"), true, "retry persists meta");
  fs.writeFileSync(j.metaFile, runningMeta); // crash view: meta never landed
  const recovered = journalFor("run-stop-crash", dir);
  assert.equal(recovered.meta.status, "stopped", "user-stopped run never resurrects as interrupted/error");
  const frames = recovered.readDisk(0);
  assert.equal(frames.filter((f) => f.event === "run:finished").length, 1, "retry appends no second finish frame");
  const state = deriveResumeState({ runId: "run-stop-crash", status: "running", prompt: "ship it" }, frames);
  assert.equal(resumePlan(state).action, "none", "stale running meta + finish frame must not redispatch");
  assert.equal(state.status, "stopped");
});

// Prune tail verification: pruneRunJournals finalized running/paused meta
// from the raw tail run:finished frame with no runId/seq/hash-chain check,
// unlike recovery which binds the tail to the verified chain head. A
// corrupt, cross-run, or agent-appended fake finish line could terminalize
// a resumable paused run and start retention deletion.
test("prune ignores unverified finished tails: unchained, bad-hash, and cross-run", async () => {
  const { pruneRunJournals, loadRunMeta } = await import("../daemon/runs/journal.mjs");
  const dir = tmp("winkit-replay-");
  const mkPaused = (id) => {
    const j = new RunJournal(id, { dir, meta: { prompt: "p" } });
    j.append({ type: "assistant", message: { content: [{ type: "text", text: "work" }] } });
    j.pause({});
    return j;
  };
  // Unchained fake finish appended after the pause.
  const a = mkPaused("run-fake-unchained");
  fs.appendFileSync(a.file, JSON.stringify({ type: "winkit", event: "run:finished",
    runId: a.runId, status: "completed", seq: 99, t: Date.now() }) + "\n");
  // Chained-looking fake finish whose hash does not verify.
  const b = mkPaused("run-fake-badhash");
  fs.appendFileSync(b.file, JSON.stringify({ type: "winkit", event: "run:finished",
    runId: b.runId, status: "completed", seq: 3, t: Date.now(),
    journalPrev: "a".repeat(64), journalHash: "b".repeat(64) }) + "\n");
  // Genuine chained finish frame copied from another run.
  const donor = new RunJournal("run-donor", { dir, meta: { prompt: "p" } });
  donor.append({ n: 1 });
  donor.finish("completed", { exitCode: 0 });
  const donorTail = fs.readFileSync(donor.file, "utf8").trim().split("\n").at(-1);
  const c = mkPaused("run-fake-crossrun");
  fs.appendFileSync(c.file, donorTail + "\n");

  pruneRunJournals({ dir, alive: () => false });
  for (const id of ["run-fake-unchained", "run-fake-badhash", "run-fake-crossrun"]) {
    assert.equal(loadRunMeta(id, dir).status, "paused", id + " stays resumable");
    assert.ok(fs.existsSync(path.join(dir, id + ".ndjson")), id + " journal kept");
  }
});
