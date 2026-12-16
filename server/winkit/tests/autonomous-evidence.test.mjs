import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const daemon = await import("../public/winkit.mjs");
const verifyGate = await import("../src/lib/verifyGate.ts");
const autonomous = await import("../src/lib/autonomous.ts");
const watchdog = await import("../src/lib/focusWatchdog.ts");

const SCOREBOARD = JSON.stringify({
  minImprovementPct: 1,
  metrics: [{ name: "score", command: "measure", extract: "score (\\d+)", direction: "higher", weight: 1, regressionTolerancePct: 0 }],
});

function tracker({ outputs = [], rollbackOk = true, verifyOk = true, checkpointOk = true } = {}) {
  const files = new Map([["scoreboard.json", SCOREBOARD]]);
  const journal = [];
  let i = 0;
  const t = new daemon.GradientTracker({
    config: { betCount: 2, cooldownMs: 0 },
    deps: {
      readFile: (n) => (files.has(n) ? files.get(n) : null),
      writeFile: (n, v) => files.set(n, String(v)),
      appendFile: (n, v) => files.set(n, (files.get(n) || "") + String(v)),
      runScoreboardCommand: async () => outputs[Math.min(i++, outputs.length - 1)] || { ok: true, output: "score 100" },
      checkpoint: async (label) => (checkpointOk ? "cp-" + label.replace(/\W+/g, "-") : null),
      rollback: async () => { if (!rollbackOk) throw new Error("rollback boom"); return { headSha: "head" }; },
      verifyRollback: async () => verifyOk,
      diffFiles: async () => [],
      journal: (e) => journal.push(e),
      now: () => Date.parse("2026-12-15T00:00:00Z"),
    },
  });
  t.load();
  return { t, files, journal };
}

test("phase binding: stale/stamped-mismatch/failed outputs rejected", () => {
  const stamp = daemon.phaseStamp("obj", 3, "critic", 1);
  const stale = JSON.stringify({ score: 99, _winkit: daemon.phaseStamp("obj", 2, "critic", 1) });
  assert.equal(daemon.selectPhaseJson({ fileRaw: stale, fileBefore: null, result: { status: "completed", text: "" }, stamp }), null);
  const fresh = JSON.stringify({ score: 50, _winkit: stamp });
  assert.equal(daemon.selectPhaseJson({ fileRaw: fresh, fileBefore: null, result: { status: "completed", text: "" }, stamp }).score, 50);
  // Failed execution never reuses a previous valid file.
  assert.equal(daemon.selectPhaseJson({ fileRaw: fresh, fileBefore: fresh, result: { status: "error", errorText: "boom" }, stamp: daemon.phaseStamp("obj", 4, "critic", 1) }), null);
  assert.notEqual(daemon.objectiveRevisionOf("a"), daemon.objectiveRevisionOf("b"));
});

test("metric failure: numeric diagnostics from failed command are null, not measured", async () => {
  const { t } = tracker({ outputs: [{ ok: false, output: "error after 42 retries score 999" }, { ok: true, output: "score 10" }] });
  const v1 = await t.measure(1, "pre");
  assert.equal(v1.score, null);
  assert.equal(t.baseline.score, undefined, "failed measurement never becomes baseline");
  const v2 = await t.measure(1, "post");
  assert.equal(v2.score, 10);
});

test("gate statuses: unavailable pauses, disabled/no-checks unverified, passed verified", async () => {
  const mk = (status) => ({ verifyGate: { enabled: true, maxRetries: 1 }, verifyGateAttempts: 0, deps: { verifyCompletion: async () => ({ status }) }, journal: () => {} });
  assert.equal(await daemon.applyCompletionVerifyGate(mk("unavailable")), "unavailable");
  const noChecks = mk("no-checks");
  assert.equal(await daemon.applyCompletionVerifyGate(noChecks), "complete");
  assert.equal(noChecks.verification.verified, false);
  const passed = mk("passed");
  assert.equal(await daemon.applyCompletionVerifyGate(passed), "complete");
  assert.equal(passed.verification.verified, true);
  const disabled = { verifyGate: { enabled: false }, verifyGateAttempts: 0, deps: {}, journal: () => {} };
  assert.equal(await daemon.applyCompletionVerifyGate(disabled), "complete");
  assert.equal(disabled.verification.status, "disabled");
  assert.equal(disabled.verification.verified, false);
  // Browser mirror agrees.
  assert.deepEqual(
    ["passed", "no-checks", "disabled", "unavailable", "failed"].map((s) => {
      const d = verifyGate.gateCompletionDecision({ status: s });
      return [d.canComplete, d.verified];
    }),
    [[true, true], [true, false], [true, false], [false, false], [false, false]],
  );
  const label = autonomous.autonomousStatusLabel({ status: "complete", cycle: 2, verification: { status: "no-checks" } });
  assert.match(label, /unverified/);
  assert.doesNotMatch(label, /· verified/);
});

test("rollback failure: gate verdict does not claim restore, recovery required", async () => {
  const { t } = tracker({
    outputs: [{ ok: true, output: "score 100" }, { ok: true, output: "score 90" }],
    rollbackOk: false,
  });
  const before = await t.measure(1, "pre");
  const verdict = await t.gateCycle({ cycle: 1, beforeValues: before, preCheckpoint: "cp-pre", hypothesis: "h" });
  assert.equal(verdict.keep, false);
  assert.equal(verdict.rolledBack, false);
  assert.match(verdict.reason, /ROLLBACK UNVERIFIED/);
  assert.match(t.recoveryRequired, /recovery|rollback/);
  assert.equal(t.lastValues.score, 90, "metrics not falsely restored");
});

test("rollback tree verification failure is not a restore", async () => {
  const { t } = tracker({ verifyOk: false });
  const rb = await t.verifiedRollback("cp-x");
  assert.equal(rb.ok, false);
  assert.match(rb.reason, /tree verification/);
});

test("bets: no pre-bet checkpoint aborts; stop halts round; winner needs sha", async () => {
  const noCp = tracker({ checkpointOk: false });
  noCp.t.rfcs = [{ hypothesis: "h", targetMetric: "score", expectedDeltaPct: 5, approach: "", risk: "" }];
  noCp.t.cyclesSinceImprovement = 99;
  assert.equal(await noCp.t.runBets({ cycle: 1, runBuilder: async () => ({ tokens: 1 }) }), null);
  assert.match(noCp.t.recoveryRequired, /checkpoint/);

  const { t } = tracker({ outputs: [{ ok: true, output: "score 100" }] });
  t.rfcs = [{ hypothesis: "h", targetMetric: "score", expectedDeltaPct: 5, approach: "", risk: "" }];
  t.cyclesSinceImprovement = 99;
  let builds = 0;
  const round = await t.runBets({
    cycle: 1,
    shouldStop: () => builds >= 1,
    runBuilder: async () => { builds++; return { tokens: 5, filesChanged: 1 }; },
  });
  assert.equal(builds, 1, "stop checked before each bet");
  assert.equal(round.bets.length, 1);
});

test("supervisor: quoted STATUS does not complete; state rewrite is not progress; focus charged once", async () => {
  let state = null;
  const results = [
    { status: "completed", text: "STATUS: COMPLETE (quoted)", filesChanged: 0, tokens: 10, costUsd: 1 },
    { status: "completed", text: "STATUS: COMPLETE", filesChanged: 0, tokens: 10, costUsd: 1 },
    { status: "completed", text: "still", filesChanged: 0, tokens: 10, costUsd: 1 },
  ];
  let i = 0;
  const sup = new daemon.AutonomousSupervisor({
    workspaceId: "w", objective: "Ship",
    config: { cooldownMs: 0, maxNoProgressCycles: 3 },
    deps: {
      runCycle: async () => {
        const r = results[Math.min(i++, results.length - 1)];
        state = "# Autonomous State\n\n## Status\nSTATUS: IN_PROGRESS\n<!-- cycle " + i + " -->\n";
        return r;
      },
      readState: () => state,
      writeState: (md) => { state = md; },
      appendJournal: () => {}, persist: () => {}, ensureVm: async () => true,
      now: () => Date.parse("2026-12-15T00:00:00Z"), sleep: async () => {}, random: () => 0.5,
    },
  });
  await sup.start();
  assert.equal(sup.status, "paused", "stuck breaker, not false completion");
  assert.equal(sup.pauseReason, "stuck");
  assert.equal(sup.totalTokens, 30, "each cycle charged exactly once");
});

test("watchdog: monotonic counter beyond 400, verified repeats are not drift", () => {
  const w = new watchdog.FocusWatchdog({ config: { interruptEvery: 10000 } });
  for (let i = 0; i < 450; i++) {
    w.observe({ tool: "Read", argsText: "file-" + i + ".ts", outcome: "ok" });
  }
  assert.equal(w.callCount, 450);
  const signals = watchdog.detectDrift(
    Array.from({ length: 6 }, () => ({ tool: "Bash", argsText: "npm test", outcome: "ok", verified: true })),
    {},
    [],
  );
  assert.equal(signals.filter((s) => s.kind.includes("repeat")).length, 0);
});

test("sculptor: stale critic file from previous cycle is not reused on failure", async () => {
  const files = new Map([
    ["rubric.json", JSON.stringify({ objective: "Ship", criteria: [{ id: "correctness", weight: 1, pass: "works", verify: "test" }] })],
    ["critic.json", JSON.stringify({ score: 99, criteriaScores: {}, currentLevel: 3, topFlaws: ["none"], readyForTargetLevel: true })],
  ]);
  const engine = new daemon.SculptingEngine({
    workspaceId: "w", objective: "Ship", targetDepth: 3,
    config: { cooldownMs: 0, maxNoProgressCycles: 1 },
    deps: {
      runPhase: async () => ({ status: "error", errorText: "provider down", tokens: 7 }),
      readFile: (n) => (files.has(n) ? files.get(n) : null),
      writeFile: (n, v) => files.set(n, String(v)),
      appendFile: (n, v) => files.set(n, (files.get(n) || "") + String(v)),
      checkpoint: async () => "cp1", rollback: async () => ({}),
      persist: () => {}, ensureVm: async () => true, collectVisuals: async () => [],
      now: () => Date.parse("2026-12-15T00:00:00Z"), sleep: async () => {}, random: () => 0.5,
    },
  });
  await engine.start();
  assert.notEqual(engine.status, "complete", "stale critic score 99 must not complete");
  assert.equal(engine.totalTokens, 7, "failed phase charged exactly once");
});
