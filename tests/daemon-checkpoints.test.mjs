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

// ── Step 59 checkpoint correctness audit ──
// Resume must never trust a checkpoint whose filename seq disagrees with its
// content, whose journal position regresses, or that resurrects a terminal
// run; planted symlinks/oversized files are corrupt evidence, not resume
// points; concurrent same-seq writers get exactly one winner.

test("step59: filename/content seq mismatch is corrupt, never the resume point", () => {
  const d = dir();
  writeCheckpoint(d, cp());
  fs.writeFileSync(path.join(d, "run-a.checkpoint-2.json"),
    JSON.stringify(cp({ checkpointSeq: 99, journalSeq: 9999, state: { step: "planted" } })));
  const r = resumeCandidate(d, "run-a");
  assert.equal(r.checkpoint.checkpointSeq, 1);
  assert.equal(r.corrupt.length, 1);
});

test("step59: journalSeq regression is corrupt on read and refused on write", () => {
  const d = dir();
  writeCheckpoint(d, cp({ checkpointSeq: 1, journalSeq: 99, state: { step: "done-work" } }));
  assert.throws(() => writeCheckpoint(d, cp({ checkpointSeq: 2, journalSeq: 10, state: { step: "stale" } })), /regress|monotonic/i);
  // Even if a regressing file lands on disk out-of-band, resume falls back.
  fs.writeFileSync(path.join(d, "run-a.checkpoint-2.json"),
    JSON.stringify(cp({ checkpointSeq: 2, journalSeq: 10, state: { step: "stale" } })));
  const r = resumeCandidate(d, "run-a");
  assert.equal(r.checkpoint.journalSeq, 99);
  assert.equal(r.corrupt.length, 1);
});

test("step59: terminal is absorbing — later active neither writes nor resumes", () => {
  const d = dir();
  writeCheckpoint(d, cp({ checkpointSeq: 1, status: "terminal" }));
  writeCheckpoint(d, cp({ checkpointSeq: 1, status: "terminal" })); // identical retry still ok
  assert.throws(() => writeCheckpoint(d, cp({ checkpointSeq: 2, journalSeq: 50 })), /terminal/i);
  fs.writeFileSync(path.join(d, "run-a.checkpoint-2.json"),
    JSON.stringify(cp({ checkpointSeq: 2, journalSeq: 50, state: { step: "zombie" } })));
  const r = resumeCandidate(d, "run-a");
  assert.equal(r.checkpoint, null);
  assert.equal(r.reason, "terminal");
  assert.equal(r.corrupt.length, 1);
});

test("step59: validate bounds budget/head/seqs/takenAt", () => {
  assert.match(validateCheckpoint(cp({ budget: { blob: "x".repeat(70_000) } })) ?? "", /budget/);
  const circ = {}; circ.self = circ;
  assert.match(validateCheckpoint(cp({ budget: circ })) ?? "", /budget/);
  assert.match(validateCheckpoint(cp({ journalHead: "a".repeat(257) })) ?? "", /journalHead/);
  assert.match(validateCheckpoint(cp({ checkpointSeq: 2 ** 60 })) ?? "", /checkpointSeq/);
  assert.match(validateCheckpoint(cp({ journalSeq: 2 ** 60 })) ?? "", /journalSeq/);
  assert.match(validateCheckpoint(cp({ takenAt: -1 })) ?? "", /takenAt/);
  assert.equal(validateCheckpoint(cp()), null);
});

test("step59: symlinked checkpoint file is corrupt; write onto planted symlink refuses", () => {
  const d = dir();
  writeCheckpoint(d, cp());
  const outside = path.join(dir(), "outside.json");
  fs.writeFileSync(outside, JSON.stringify(cp({ checkpointSeq: 2, journalSeq: 50, state: { step: "outside" } })));
  fs.symlinkSync(outside, path.join(d, "run-a.checkpoint-2.json"));
  const r = resumeCandidate(d, "run-a");
  assert.equal(r.checkpoint.checkpointSeq, 1);
  assert.equal(r.corrupt.length, 1);
  assert.throws(() => writeCheckpoint(d, cp({ checkpointSeq: 2, journalSeq: 50 })), /already exists|conflict/i);
  assert.equal(JSON.parse(fs.readFileSync(outside, "utf8")).state.step, "outside");
});

test("step59: oversized checkpoint file is corrupt evidence, not parsed as valid", () => {
  const d = dir();
  writeCheckpoint(d, cp());
  fs.writeFileSync(path.join(d, "run-a.checkpoint-2.json"),
    JSON.stringify(cp({ checkpointSeq: 2, journalSeq: 50, budget: { blob: "x".repeat(400_000) } })));
  const r = resumeCandidate(d, "run-a");
  assert.equal(r.checkpoint.checkpointSeq, 1);
  assert.equal(r.corrupt.length, 1);
});

test("step59: concurrent same-seq writers — exactly one wins, no silent overwrite", async () => {
  const { execFile } = await import("node:child_process");
  const { pathToFileURL } = await import("node:url");
  const d = dir();
  const mod = pathToFileURL(path.join(path.dirname(new URL(import.meta.url).pathname), "..", "daemon", "runs", "checkpoints.mjs")).href;
  const script = (ch) => `import { writeCheckpoint } from ${JSON.stringify(mod)};` +
    `try { writeCheckpoint(${JSON.stringify(d)}, { version: 1, runId: "run-a", parentRunId: null, checkpointSeq: 1,` +
    ` journalSeq: 1, journalHead: "a", status: "active", takenAt: 1, budget: null, state: { blob: "${ch}".repeat(60000) } });` +
    ` console.log("OK"); } catch { console.log("ERR"); }`;
  const run = (ch) => new Promise((resolve) => {
    execFile(process.execPath, ["--input-type=module", "-e", script(ch)], (err, stdout) => resolve(String(stdout).trim()));
  });
  const results = await Promise.all([run("x"), run("y")]);
  assert.deepEqual(results.sort(), ["ERR", "OK"]);
});
