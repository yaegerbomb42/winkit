import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  writeCheckpoint, listCheckpoints, resumeCandidate, nextCheckpointSeq, validateCheckpoint,
} from "../daemon/runs/checkpoints.mjs";

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "winkit-ckpt-"));
const cp = (over = {}) => ({
  version: 1, runId: "run-a", parentRunId: null, checkpointSeq: 1,
  journalSeq: 42, journalHead: "abc123", status: "active",
  takenAt: 1_700_000_000_000, budget: { budgetMs: 3_600_000, spentMs: 600_000 },
  state: { step: "research", notes: ["x"] }, ...over,
});

test("checkpoint survives restart: write, fresh read, resume candidate", () => {
  const d = dir();
  writeCheckpoint(d, cp());
  writeCheckpoint(d, cp({ checkpointSeq: 2, journalSeq: 99, state: { step: "build" } }));
  const r = resumeCandidate(d, "run-a");
  assert.equal(r.reason, "ok");
  assert.equal(r.checkpoint.checkpointSeq, 2);
  assert.equal(r.checkpoint.journalSeq, 99);
  assert.deepEqual(r.checkpoint.budget, { budgetMs: 3_600_000, spentMs: 600_000 });
  assert.equal(nextCheckpointSeq(d, "run-a"), 3);
});

test("corrupt newest checkpoint falls back to previous valid one", () => {
  const d = dir();
  writeCheckpoint(d, cp());
  fs.writeFileSync(path.join(d, "run-a.checkpoint-2.json"), "{ torn write");
  const r = resumeCandidate(d, "run-a");
  assert.equal(r.reason, "recovered-after-corrupt");
  assert.equal(r.checkpoint.checkpointSeq, 1);
  assert.equal(r.corrupt.length, 1);
});

test("terminal checkpoint never resumes; missing run has no candidate", () => {
  const d = dir();
  writeCheckpoint(d, cp({ status: "terminal" }));
  assert.deepEqual(resumeCandidate(d, "run-a"), { checkpoint: null, reason: "terminal", corrupt: [] });
  assert.equal(resumeCandidate(d, "run-missing").reason, "no-checkpoint");
  assert.equal(resumeCandidate(d, "../escape").reason, "no-checkpoint");
});

test("chain link: parent run recorded, self-parent rejected", () => {
  const d = dir();
  writeCheckpoint(d, cp({ runId: "run-b", parentRunId: "run-a" }));
  assert.equal(resumeCandidate(d, "run-b").checkpoint.parentRunId, "run-a");
  assert.match(validateCheckpoint(cp({ parentRunId: "run-a" })), /own parent/);
  assert.throws(() => writeCheckpoint(d, cp({ checkpointSeq: 0 })), /invalid checkpoint/);
  assert.throws(() => writeCheckpoint(d, cp({ state: { blob: "x".repeat(70_000) } })), /exceeds/);
});

test("paused checkpoint is resumable; other runs' files ignored", () => {
  const d = dir();
  writeCheckpoint(d, cp({ status: "paused" }));
  writeCheckpoint(d, cp({ runId: "run-other", checkpointSeq: 9 }));
  const { checkpoints } = listCheckpoints(d, "run-a");
  assert.equal(checkpoints.length, 1);
  assert.equal(resumeCandidate(d, "run-a").checkpoint.status, "paused");
});
