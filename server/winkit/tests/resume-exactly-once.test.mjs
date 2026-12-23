import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmp } from "./helpers.mjs";
import { RunJournal, journalFor } from "../daemon/runs/journal.mjs";
import { deriveResumeState, resumePlan, resumeFrames } from "../daemon/runs/continuity.mjs";

// Reliability hunt 2026-12-23: resume exactly-once after daemon restart.
// A recovered paused journal is a writer-less probe; finish() on it is a
// no-op, so the old resume path left meta "paused" forever and every
// subsequent resume re-acted the whole task.

test("recovered paused journal supersedes exactly once, durably", () => {
  const dir = tmp("winkit-resume-once-");
  const j = new RunJournal("run-paused", { dir, meta: { workspaceId: "default", prompt: "long task" } });
  j.append({ type: "assistant", message: { content: [{ type: "tool_use", id: "tu1", name: "Bash" }] } });
  j.pause({ reason: "machine-heartbeat-lost" });

  // Daemon restart: journalFor returns a writer-less probe.
  const probe = journalFor("run-paused", dir);
  assert.equal(probe.writer, false);
  assert.equal(probe.meta.status, "paused");

  assert.equal(probe.supersedeRecovered("run-continuation"), true);
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "run-paused.meta.json"), "utf8"));
  assert.equal(meta.status, "stopped");
  assert.equal(meta.supersededBy, "run-continuation");

  // Fresh recovery sees terminal, chain intact, second supersede refused.
  const again = journalFor("run-paused", dir);
  assert.equal(again.meta.status, "stopped");
  assert.equal(again.meta.supersededBy, "run-continuation");
  assert.equal(again.readDiskDetailed(0).invalidAt, null);
  assert.equal(probe.supersedeRecovered("run-other"), false);
  assert.equal(again.supersedeRecovered("run-other"), false);
  const state = deriveResumeState(again.meta, again.readDisk(0));
  assert.equal(resumePlan(state).action, "none");
});

test("supersede refuses a chain-broken journal and leaves it paused", () => {
  const dir = tmp("winkit-resume-once-");
  const j = new RunJournal("run-broken", { dir, meta: { workspaceId: "default", prompt: "x" } });
  j.append({ type: "assistant", message: { content: [{ type: "text", text: "hi" }] } });
  j.pause({ reason: "machine-heartbeat-lost" });
  // Tamper with a frame body: hash chain no longer verifies.
  const file = path.join(dir, "run-broken.ndjson");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace('"hi"', '"yo"'));
  const probe = journalFor("run-broken", dir);
  assert.equal(probe.supersedeRecovered("run-continuation"), false);
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "run-broken.meta.json"), "utf8"));
  assert.equal(meta.status, "paused");
});

test("resumePlan never redispatches beside a live original", () => {
  const base = {
    runId: "r1", status: "running", lastSeq: 3, prompt: "task",
    pendingApprovals: [], completedTools: [], uncertainTools: [], journalGaps: [],
    resultRecorded: false, reconciliationRequired: false, lastCheckpoint: null,
    pauseReason: null,
  };
  assert.deepEqual(resumePlan(base, { liveProc: true }).action, "none");
  assert.equal(resumePlan(base, { liveProc: true }).reason, "already-running");
  assert.equal(resumePlan({ ...base, status: "paused" }, { liveProc: true }).action, "resume-live");
});

test("resume derivation sees past 5000 frames: UNCERTAIN tool + scan gaps", () => {
  const frames = [];
  for (let seq = 1; seq <= 5001; seq++) frames.push({ type: "stream", seq });
  frames[4998] = { type: "assistant", seq: 4999, message: { content: [{ type: "tool_use", id: "tu-late", name: "Bash" }] } };
  const state = deriveResumeState(
    { runId: "r-big", workspaceId: "default", status: "paused", prompt: "big", lastSeq: 5001 },
    resumeFrames(frames),
    { gaps: [{ from: 1, to: 12 }] },
  );
  assert.deepEqual(state.uncertainTools.map((t) => t.name), ["Bash"]);
  assert.equal(state.reconciliationRequired, true);
  assert.ok(state.journalGaps.some((g) => g.from === 1 && g.to === 12));
  const plan = resumePlan(state);
  assert.equal(plan.action, "redispatch-continuation");
  assert.match(plan.continuationPrompt, /UNCERTAIN/);
});

test("resumeFrames keeps result-reset semantics, drops payload bulk", () => {
  const frames = [
    { type: "result", seq: 1, result: "done" },
    { type: "assistant", seq: 2, message: { content: [{ type: "text", text: "x".repeat(100000) }] } },
    { type: "stream", seq: 3, delta: "y".repeat(100000) },
  ];
  const slim = resumeFrames(frames);
  assert.ok(JSON.stringify(slim).length < 10000);
  const state = deriveResumeState({ runId: "r", status: "paused", prompt: "p" }, slim);
  assert.equal(state.resultRecorded, false); // assistant turn after result = new turn
});

test("daemon resume path has no blind >5000-frame derivation left", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const src = fs.readFileSync(path.join(here, "..", "public", "winkit.mjs"), "utf8");
  assert.ok(!src.includes("seq <= 5000 ? journal.readDisk(0) : []"),
    "resume/snapshot must not derive from zero frames past 5000 seq");
  assert.match(src, /supersedeRecovered/);
});
