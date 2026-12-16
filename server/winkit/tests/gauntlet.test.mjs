import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  GAUNTLET_TASKS,
  runGauntlet,
  aggregateRun,
  computeDelta,
  latestBaseline,
  listSavedRuns,
  freshTmpDir,
  GAUNTLET_DIR,
  DEFAULT_GAUNTLET_HOME,
} from "../src/lib/gauntlet.ts";

const HOME = path.join(os.tmpdir(), "winkit-gauntlet-test-home");
fs.rmSync(HOME, { recursive: true, force: true });

const ctx = () => ({ mode: "fast", home: HOME, tmpDir: freshTmpDir("gauntlet-test-"), deps: {} });

/* ───────────── the 10 task verifiers ───────────── */

test("gauntlet: all 10 tasks are defined", () => {
  assert.equal(GAUNTLET_TASKS.length, 10);
  const ids = new Set(GAUNTLET_TASKS.map((t) => t.id));
  assert.equal(ids.size, 10, "ids are unique");
  for (const t of GAUNTLET_TASKS) {
    assert.ok(typeof t.name === "string" && t.name.length > 0, t.id + " has a name");
    assert.ok(typeof t.run === "function", t.id + " has a run");
  }
});

test("gauntlet: every task passes its deterministic verifier", async () => {
  const c = ctx();
  for (const task of GAUNTLET_TASKS) {
    const r = await task.run(c);
    assert.equal(r.completed, true, `${task.id} completed`);
    assert.equal(r.score, 1, `${task.id} score=1 (failing: ${JSON.stringify(r.checks.filter((x) => !x.passed).map((x) => x.name))})`);
    assert.ok(r.checks.length >= 3, `${task.id} has meaningful checks`);
  }
});

/* ───────────── metric aggregation ───────────── */

function fakeTask(id, over = {}) {
  return { id, name: id, passed: true, completed: true, score: 1, ms: 100, checks: [], metrics: {}, detail: "", transcript: [], ...over };
}

test("gauntlet: aggregateRun computes hard metrics and composite score", () => {
  const tasks = GAUNTLET_TASKS.map((t, i) =>
    fakeTask(t.id, {
      passed: i < 8,
      score: i < 8 ? 1 : 0.5,
      metrics: i === 0 ? { coldBootMs: 500 } : i === 6 ? { contextTokenOverhead: 0.6 } : i === 3 ? { rollbackIntegrityRate: 0.9 } : {},
    }),
  );
  const run = aggregateRun(tasks, "fast");
  assert.equal(run.metrics.coldBootMs, 500);
  assert.ok(run.metrics.avgTurnaroundMs >= 100, "avg turnaround from ms values");
  assert.ok(run.metrics.completionRate === 1, "all completed");
  assert.equal(run.metrics.contextTokenOverhead, 0.6);
  assert.equal(run.metrics.rollbackIntegrityRate, 0.9);
  assert.ok(run.metrics.errorRecoveryRate > 0, "recovery tasks contribute");
  assert.ok(run.gauntletScore >= 70 && run.gauntletScore <= 100, "score in range");
});

test("gauntlet: a crashed task scores 0 and lowers completion rate", () => {
  const tasks = GAUNTLET_TASKS.map((t, i) =>
    fakeTask(t.id, {
      completed: i !== 5,
      score: i === 5 ? 0 : 1,
      ms: 50,
      metrics: i === 0 ? { coldBootMs: 100 } : i === 6 ? { contextTokenOverhead: 0.5 } : i === 3 ? { rollbackIntegrityRate: 1 } : {},
    }),
  );
  const run = aggregateRun(tasks, "fast");
  assert.ok(run.metrics.completionRate < 1);
  assert.ok(run.gauntletScore < 100, "crash drags the composite down");
});

/* ───────────── baseline delta math ───────────── */

const mkRun = (score, metrics) => ({ runId: "r", startedAt: "", mode: "fast", tasks: [], metrics, gauntletScore: score });

test("gauntlet: computeDelta math", () => {
  const before = mkRun(90, { coldBootMs: 500, avgTurnaroundMs: 100, completionRate: 0.9, contextTokenOverhead: 0.6, rollbackIntegrityRate: 0.9, errorRecoveryRate: 0.8 });
  const after = mkRun(95, { coldBootMs: 400, avgTurnaroundMs: 90, completionRate: 1, contextTokenOverhead: 0.5, rollbackIntegrityRate: 1, errorRecoveryRate: 0.9 });
  const d = computeDelta(before, after);
  assert.equal(d.scoreBefore, 90);
  assert.equal(d.scoreAfter, 95);
  assert.ok(d.scoreDeltaPct > 0, "score improved");
  const cold = d.metrics.find((m) => m.name === "coldBootMs");
  assert.equal(cold.deltaPct, -20, "500->400 is -20%");
  const rate = d.metrics.find((m) => m.name === "completionRate");
  assert.ok(rate.deltaPct > 0, "completion improved");
  // zero->zero stays 0, and undefined divider is null-safe
  const zero = computeDelta(mkRun(50, { ...before.metrics, coldBootMs: 0 }), mkRun(50, { ...after.metrics, coldBootMs: 0 }));
  assert.equal(zero.metrics.find((m) => m.name === "coldBootMs").deltaPct, 0);
});

test("gauntlet: computeDelta reports identity as zero delta", () => {
  const run = mkRun(88, { coldBootMs: 300, avgTurnaroundMs: 95, completionRate: 0.95, contextTokenOverhead: 0.55, rollbackIntegrityRate: 0.95, errorRecoveryRate: 0.85 });
  const d = computeDelta(run, run);
  assert.equal(d.scoreDeltaPct, 0);
  for (const m of d.metrics) assert.equal(m.deltaPct, 0);
});

/* ───────────── persistence & baseline round-trip ───────────── */

test("gauntlet: run persists timestamped JSON and becomes baseline", async () => {
  const h = path.join(os.tmpdir(), "gauntlet-persist-" + Date.now() + "-" + Math.floor(Math.random() * 1e6));
  const run = await runGauntlet({ mode: "fast", home: h, tmpDir: freshTmpDir("gauntlet-persist-"), deps: {} });
  const saved = listSavedRuns(h);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].runId, run.runId);
  const bl = latestBaseline(h);
  assert.equal(bl.runId, run.runId);
  const file = path.join(GAUNTLET_DIR(h), run.runId + ".json");
  assert.ok(fs.existsSync(file), "scoreboard file written");
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(parsed.gauntletScore, run.gauntletScore);
  assert.equal(parsed.tasks.length, 10);
  // second run became newer baseline; delta between the two is computable
  const run2 = await runGauntlet({ mode: "fast", home: h, tmpDir: freshTmpDir("gauntlet-persist-"), deps: {} });
  assert.ok(run2.runId !== run.runId);
  assert.equal(latestBaseline(h).runId, run2.runId);
  const d = computeDelta(run, run2);
  assert.ok(typeof d.scoreAfter === "number");
  fs.rmSync(h, { recursive: true, force: true });
});

test("gauntlet: DEFAULT_GAUNTLET_HOME points at ~/.winkit", () => {
  assert.equal(DEFAULT_GAUNTLET_HOME(), path.join(os.homedir(), ".winkit"));
});

/* ───────────── zero stray VM/process leaks ───────────── */

function childPids() {
  const handles = typeof process._getActiveHandles === "function" ? process._getActiveHandles() : [];
  return new Set(handles.filter((h) => h && typeof h.pid === "number").map((h) => h.pid));
}

test("gauntlet: no stray child processes left after a full run", async () => {
  const before = childPids();
  const run = await runGauntlet(ctx());
  assert.equal(run.tasks.length, 10);
  await new Promise((r) => setTimeout(r, 250));
  const after = childPids();
  const leaked = [...after].filter((p) => !before.has(p));
  assert.deepEqual(leaked, [], "full gauntlet run leaves zero stray processes");
});
