import test from "node:test";
import assert from "node:assert/strict";
import { daemon } from "./helpers.mjs";

const client = await import("../src/lib/gradient.ts");
const autoClient = await import("../src/lib/autonomous.ts");

const SCOREBOARD = {
  minImprovementPct: 1,
  metrics: [
    { name: "tests-passing", command: "npm test", extract: "pass (\\d+)", direction: "higher", weight: 2, regressionTolerancePct: 0 },
    { name: "build-seconds", command: "build", extract: "real ([0-9.]+)", direction: "lower", weight: 1, regressionTolerancePct: 5 },
  ],
};

/** In-memory gradient harness: files map + scripted metric outputs + fake checkpoints. */
function trackerHarness({ scoreboard = SCOREBOARD, outputs = [], config = {}, restored = null, diffFiles = null } = {}) {
  const files = new Map();
  if (scoreboard) files.set("scoreboard.json", JSON.stringify(scoreboard));
  const commands = [];
  const checkpoints = [];
  const rollbacks = [];
  const journal = [];
  let outIdx = 0;
  const tracker = new daemon.GradientTracker({
    config: { cooldownMs: 0, ...config },
    restored,
    deps: {
      readFile: (n) => (files.has(n) ? files.get(n) : null),
      writeFile: (n, t) => files.set(n, String(t)),
      appendFile: (n, t) => files.set(n, (files.get(n) || "") + String(t)),
      runScoreboardCommand: async (command) => {
        commands.push(command);
        const scripted = outputs[Math.min(outIdx, outputs.length - 1)] || {};
        return { ok: true, output: scripted[command] ?? "" };
      },
      nextOutput: () => { outIdx++; },
      checkpoint: async (label) => {
        const sha = "cp" + (checkpoints.length + 1);
        checkpoints.push({ label, sha });
        return sha;
      },
      rollback: async (sha) => { rollbacks.push(sha); return { targetSha: sha }; },
      diffFiles: diffFiles || (async () => []),
      now: () => Date.parse("2026-12-13T00:00:00Z"),
      journal: (e) => journal.push(e),
    },
  });
  return { tracker, files, commands, checkpoints, rollbacks, journal, advance: () => { outIdx++; } };
}

const measurePair = (tests, build) => ({ "npm test": `ℹ pass ${tests}`, build: `real ${build}` });

/* ── scoreboard schema + extraction ── */

test("scoreboard normalization drops invalid metrics, clamps fields, mirrors client", () => {
  const sb = daemon.normalizeScoreboard({
    minImprovementPct: 2,
    metrics: [
      { name: "Tests Passing!", command: "npm test", direction: "higher", weight: 2 },
      { name: "tests-passing", command: "x", direction: "sideways", weight: -1, regressionTolerancePct: 500 },
      { name: "no-command" },
      "junk",
      { command: "y" },
    ],
  });
  assert.equal(sb.minImprovementPct, 2);
  assert.equal(sb.metrics.length, 3);
  assert.equal(sb.metrics[0].name, "tests-passing");
  assert.equal(sb.metrics[1].name, "tests-passing-x");
  assert.equal(sb.metrics[1].direction, "higher", "unknown direction defaults higher");
  assert.equal(sb.metrics[1].weight, 1);
  assert.equal(sb.metrics[1].regressionTolerancePct, 100);
  assert.equal(sb.metrics[2].name, "metric-3");
  assert.equal(daemon.normalizeScoreboard({ metrics: [] }), null);
  assert.equal(daemon.normalizeScoreboard(null), null);
  assert.equal(daemon.normalizeScoreboard({ metrics: [{ name: "a" }] }), null, "no valid metric = gradient off");
  assert.deepEqual(client.normalizeScoreboard(SCOREBOARD), daemon.normalizeScoreboard(SCOREBOARD));
});

test("metric extraction: regex group, json path, last number, failures are null", () => {
  const m = (extract) => ({ name: "x", command: "c", extract, direction: "higher", weight: 1, regressionTolerancePct: 0 });
  assert.equal(daemon.extractMetricValue(m("pass (\\d+)"), "ℹ tests 530\nℹ pass 530"), 530);
  assert.equal(daemon.extractMetricValue(m("json:coverage.lines.pct"), '{"coverage":{"lines":{"pct":87.5}}}'), 87.5);
  assert.equal(daemon.extractMetricValue(m("json:p50"), 'noise {"p50": 42} tail'), 42);
  assert.equal(daemon.extractMetricValue(m(null), "took 1,234.5 ms total"), 1234.5);
  assert.equal(daemon.extractMetricValue(m("pass (\\d+)"), "no match here"), null);
  assert.equal(daemon.extractMetricValue(m("json:missing"), "{}"), null);
  assert.equal(daemon.extractMetricValue(m("([invalid"), "123"), null);
  assert.equal(daemon.extractMetricValue(m(null), ""), null);
});

/* ── composite math + golden rule ── */

test("composite delta is direction-aware and weighted (daemon + client agree)", () => {
  const sb = daemon.normalizeScoreboard(SCOREBOARD);
  const delta = daemon.scoreboardDelta(sb, { "tests-passing": 100, "build-seconds": 10 }, { "tests-passing": 110, "build-seconds": 9 });
  // tests +10% (w2), build -10% time = +10% improvement (w1) => composite +10
  assert.equal(delta.compositePct, 10);
  assert.deepEqual(delta.regressions, []);
  assert.deepEqual(client.scoreboardDelta(sb, { "tests-passing": 100, "build-seconds": 10 }, { "tests-passing": 110, "build-seconds": 9 }), delta);
  const worse = daemon.scoreboardDelta(sb, { "tests-passing": 100, "build-seconds": 10 }, { "tests-passing": 99, "build-seconds": 10.4 });
  assert.deepEqual(worse.regressions, ["tests-passing"], "build within 5% tolerance, tests regress past 0");
  assert.equal(daemon.metricImprovementPct({ direction: "higher" }, 0, 5), 5, "zero baseline uses capped absolute delta");
  assert.equal(daemon.metricImprovementPct({ direction: "lower" }, 0, 5), -5);
});

test("golden rule: keep only past threshold with zero regressions; unmeasurable fails", () => {
  const sb = daemon.normalizeScoreboard(SCOREBOARD);
  const before = { "tests-passing": 100, "build-seconds": 10 };
  assert.equal(daemon.goldenRuleDecision(sb, before, { "tests-passing": 103, "build-seconds": 10 }).keep, true);
  const tiny = daemon.goldenRuleDecision(sb, before, { "tests-passing": 100, "build-seconds": 9.9 });
  assert.equal(tiny.keep, false, "composite +0.33% < 1% threshold");
  assert.match(tiny.reason, /golden rule/);
  const regressed = daemon.goldenRuleDecision(sb, before, { "tests-passing": 99, "build-seconds": 5 });
  assert.equal(regressed.keep, false, "big build win cannot hide a tests regression");
  assert.match(regressed.reason, /regression beyond tolerance in tests-passing/);
  const unmeasurable = daemon.goldenRuleDecision(sb, before, { "tests-passing": null, "build-seconds": 5 });
  assert.equal(unmeasurable.keep, false);
  assert.match(unmeasurable.reason, /unmeasurable/);
});

test("assertion-loss heuristic flags net test weakening; gatekeeper blocks small wins", () => {
  const files = [
    { path: "tests/a.test.mjs", hunks: [{ lines: [
      { type: "-", text: "assert.equal(x, 1);" },
      { type: "-", text: "assert.ok(y);" },
      { type: "+", text: "assert.ok(z);" },
      { type: " ", text: "assert.equal(keep, true);" },
    ] }] },
    { path: "src/a.ts", hunks: [{ lines: [{ type: "-", text: "assert(internal);" }] }] },
  ];
  const loss = daemon.assertionLossInDiff(files);
  assert.equal(loss.testFilesChanged, 1);
  assert.equal(loss.assertionsRemoved, 2);
  assert.equal(loss.assertionsAdded, 1);
  assert.equal(loss.flagged, true);
  const sb = daemon.normalizeScoreboard(SCOREBOARD);
  const before = { "tests-passing": 100, "build-seconds": 10 };
  const small = daemon.goldenRuleDecision(sb, before, { "tests-passing": 103, "build-seconds": 10 }, { assertionLoss: loss });
  assert.equal(small.keep, false, "weakened tests block a +2% keep");
  assert.match(small.reason, /gatekeeper/);
  const large = daemon.goldenRuleDecision(sb, before, { "tests-passing": 120, "build-seconds": 10 }, { assertionLoss: loss });
  assert.equal(large.keep, true, "large improvement clears the assertion-loss bar");
});

/* ── tracker: measure, gate, rollback, graveyard ── */

test("tracker measures, baselines, gates, rolls back and graveyards a losing cycle", async () => {
  const h = trackerHarness({ outputs: [measurePair(100, 10), measurePair(100, 10)] });
  h.tracker.load();
  assert.equal(h.tracker.active, true);
  const before = await h.tracker.measure(1, "pre");
  assert.deepEqual(before, { "tests-passing": 100, "build-seconds": 10 });
  assert.equal(h.tracker.baseline["tests-passing"], 100);
  h.advance();
  const verdict = await h.tracker.gateCycle({ cycle: 1, beforeValues: before, preCheckpoint: "cp0", hypothesis: "polish the thing" });
  assert.equal(verdict.keep, false, "no metric movement = rollback");
  assert.deepEqual(h.rollbacks, ["cp0"]);
  assert.match(h.files.get("GRAVEYARD.md"), /polish the thing/);
  assert.match(h.files.get("scoreboard-history.jsonl"), /"phase":"post"/);
  assert.equal(h.tracker.cyclesSinceImprovement, 1);
  assert.equal(h.tracker.view().graveyardCount, 1);
  assert.equal(h.tracker.view().lastVerdict.keep, false);
});

test("tracker keeps a winning cycle, consumes RFC, resets plateau", async () => {
  const h = trackerHarness({ outputs: [measurePair(100, 10), measurePair(110, 10)] });
  h.tracker.load();
  h.tracker.rfcs = [{ hypothesis: "cache the hot path", targetMetric: "tests-passing", expectedDeltaPct: 5, approach: "", risk: "" }];
  const before = await h.tracker.measure(1, "pre");
  h.advance();
  const verdict = await h.tracker.gateCycle({ cycle: 1, beforeValues: before, preCheckpoint: "cp0", hypothesis: "cache the hot path" });
  assert.equal(verdict.keep, true);
  assert.deepEqual(h.rollbacks, []);
  assert.equal(h.tracker.currentRfc, null, "RFC consumed on kept improvement");
  assert.equal(h.tracker.cyclesSinceImprovement, 0);
  assert.ok(h.tracker.bestCheckpoint, "post-cycle checkpoint recorded as best");
});

test("no scoreboard = inert tracker, authoring prompt, legacy behavior", async () => {
  const h = trackerHarness({ scoreboard: null });
  h.tracker.load();
  assert.equal(h.tracker.active, false);
  assert.equal(await h.tracker.measure(1, "pre"), null);
  assert.equal(h.tracker.architectDue(9), false);
  assert.equal(h.tracker.betsDue(), false);
  assert.equal(h.tracker.view().hasScoreboard, false);
  assert.match(daemon.buildScoreboardAuthoringBlock(), /scoreboard\.json/);
  assert.match(daemon.buildScoreboardAuthoringBlock(), /Cosmetic work is banned/);
});

/* ── plateau + RFC validation ── */

test("plateau detection counts trailing non-improving verdicts", () => {
  assert.equal(daemon.scoreboardPlateau([{ keep: true, compositePct: 2 }, { keep: false }, { keep: false }], 3), false);
  assert.equal(daemon.scoreboardPlateau([{ keep: false }, { keep: false }, { keep: false }], 3), true);
  assert.equal(daemon.scoreboardPlateau([{ keep: true, compositePct: 0 }, { keep: false }, { keep: false }], 3), true, "kept-but-flat is not improvement");
});

test("RFC validation rejects trivial tickets and unknown metrics (daemon + client agree)", () => {
  const input = { rfcs: [
    { hypothesis: "Replace polling with event ring buffer", targetMetric: "build-seconds", expectedDeltaPct: 40, approach: "rewrite" },
    { hypothesis: "Add docstrings everywhere", targetMetric: "build-seconds" },
    { hypothesis: "Speed up X", targetMetric: "nope" },
    { hypothesis: "No metric named" },
  ] };
  const { rfcs, rejected } = daemon.normalizeRfcs(input, ["tests-passing", "build-seconds"]);
  assert.equal(rfcs.length, 1);
  assert.equal(rejected.length, 3);
  assert.match(rejected[0].reason, /trivial/);
  assert.deepEqual(client.normalizeRfcs(input, ["tests-passing", "build-seconds"]), { rfcs, rejected });
});

/* ── bets ── */

test("bet winner selection: best golden-rule composite wins, losers ignored", () => {
  const winner = daemon.pickBetWinner([
    { id: "a", keep: true, compositePct: 2 },
    { id: "b", keep: false, compositePct: 9 },
    { id: "c", keep: true, compositePct: 5 },
  ]);
  assert.equal(winner.id, "c");
  assert.equal(daemon.pickBetWinner([{ id: "a", keep: false, compositePct: 9 }]), null);
});

test("evolutionary bets: sequential from one checkpoint, winner restored, losers graveyarded", async () => {
  // measure sequence: pre-bet, bet A (flat), bet B (win), bet C (small win), post-bet
  const h = trackerHarness({
    outputs: [measurePair(100, 10), measurePair(100, 10), measurePair(115, 10), measurePair(105, 10), measurePair(115, 10)],
    config: { plateauCycles: 1 },
  });
  h.tracker.load();
  h.tracker.cyclesSinceImprovement = 1;
  h.tracker.rfcs = [{ hypothesis: "attack the bottleneck", targetMetric: "tests-passing", expectedDeltaPct: 10, approach: "", risk: "" }];
  assert.equal(h.tracker.betsDue(), true);
  const variants = [];
  const round = await h.tracker.runBets({
    cycle: 4,
    runBuilder: async (variant) => { variants.push(variant.id); h.advance(); return { status: "completed", text: variant.id, tokens: 10, filesChanged: 1 }; },
  });
  assert.deepEqual(variants, ["optimize", "rewrite", "simplify"]);
  assert.equal(round.winner.id, "rewrite", "biggest composite wins");
  assert.ok(h.rollbacks.length >= 3, "restore between bets + winner restore");
  assert.equal(h.rollbacks[h.rollbacks.length - 1], round.winner.sha, "winner tree restored last");
  const graveyard = h.files.get("GRAVEYARD.md");
  assert.match(graveyard, /Optimize existing/);
  assert.match(graveyard, /lost the bet round/);
  assert.equal(h.tracker.currentRfc, null);
  assert.equal(h.tracker.view().lastBets.winner, "rewrite");
});

test("all bets failing falsifies the RFC itself and restores pre-bet", async () => {
  const h = trackerHarness({
    outputs: [measurePair(100, 10), measurePair(100, 10), measurePair(100, 10), measurePair(100, 10)],
    config: { plateauCycles: 1 },
  });
  h.tracker.load();
  h.tracker.cyclesSinceImprovement = 1;
  h.tracker.rfcs = [{ hypothesis: "wrong hypothesis", targetMetric: "tests-passing", expectedDeltaPct: 10, approach: "", risk: "" }];
  const round = await h.tracker.runBets({ cycle: 4, runBuilder: async () => { h.advance(); return { status: "completed", tokens: 1, filesChanged: 1 }; } });
  assert.equal(round.winner, null);
  assert.match(h.files.get("GRAVEYARD.md"), /all 3 evolutionary bets failed/);
  assert.equal(h.tracker.currentRfc, null, "falsified RFC consumed");
  assert.equal(h.rollbacks[h.rollbacks.length - 1], round.preBet);
});

/* ── graveyard / decisions rendering ── */

test("graveyard append, count, latest, compaction; decisions seed", () => {
  let md = daemon.appendGraveyard("", { cycle: 1, hypothesis: "try A", targetMetric: "tests-passing", measuredDeltaPct: -2, why: "regressed" });
  md = daemon.appendGraveyard(md, { cycle: 2, hypothesis: "try B", why: "flat", lesson: "different mechanism" });
  assert.equal(daemon.countGraveyardEntries(md), 2);
  assert.match(daemon.latestGraveyardEntry(md), /try B/);
  const compact = daemon.compactGraveyard(md.repeat(20), 500);
  assert.ok(compact.length < 1200);
  assert.match(compact, /older graveyard entries omitted/);
  const seed = daemon.renderDecisionsSeed({ objective: "Ship it", rubric: { criteria: [{ id: "correctness", weight: 0.5, pass: "works" }] } });
  assert.match(seed, /scoreboard is the fitness function/);
  assert.match(seed, /correctness \(50%\)/);
  const state = daemon.upsertStateSection("# S\n\n## Status\nSTATUS: IN_PROGRESS\n", "Scoreboard", "- KEPT +2%");
  assert.match(state, /## Scoreboard\n- KEPT/);
  assert.match(daemon.upsertStateSection(state, "Scoreboard", "- ROLLED BACK"), /ROLLED BACK/);
  assert.equal((daemon.upsertStateSection(state, "Scoreboard", "- x").match(/## Scoreboard/g) || []).length, 1);
});

/* ── prompts carry telemetry, graveyard, RFC, cosmetic ban ── */

test("builder prompt context: telemetry + RFC + graveyard + cosmetic ban", async () => {
  const h = trackerHarness({ outputs: [measurePair(100, 10)] });
  h.tracker.load();
  h.tracker.rfcs = [{ hypothesis: "cache it", targetMetric: "build-seconds", expectedDeltaPct: 20, approach: "memoize", risk: "staleness", preMortem: "cache serves stale data" }];
  h.tracker.appendGraveyard({ cycle: 1, hypothesis: "threads everywhere", why: "flat" });
  await h.tracker.measure(2, "pre");
  const telemetry = h.tracker.telemetryBlock(2);
  assert.match(telemetry, /tests-passing.*current 100/);
  assert.match(telemetry, /Worst metric/);
  assert.match(telemetry, /Cosmetic work is banned/);
  const ctx = h.tracker.promptContext();
  assert.match(ctx.rfcBlock, /cache it/);
  assert.match(ctx.rfcBlock, /Pre-mortem \(avoid this disappointment\): cache serves stale data/);
  assert.match(ctx.graveyardMd, /threads everywhere/);
  const prompt = daemon.buildAutonomousCyclePrompt({ objective: "Ship", stateMd: "handoff", cycle: 2, gradientBlock: telemetry + "\n\n" + ctx.rfcBlock });
  assert.match(prompt, /Telemetry \(measured, cycle 2\)/);
  assert.match(prompt, /Your assignment \(Architect RFC\)/);
  assert.match(daemon.renderBetBlock(daemon.BET_VARIANTS[1], 1, 3), /sequentially/);
});

/* ── supervisor integration ── */

function supervisorHarness({ scoreboard = SCOREBOARD, outputs = [], results = [], config = {} } = {}) {
  const files = new Map();
  if (scoreboard) files.set("scoreboard.json", JSON.stringify(scoreboard));
  let state = null;
  const prompts = [];
  const rollbacks = [];
  const journal = [];
  let outIdx = 0;
  let resIdx = 0;
  const sup = new daemon.AutonomousSupervisor({
    workspaceId: "default",
    objective: "Ship the thing",
    config: { cooldownMs: 0, maxNoProgressCycles: 5, focusEveryCycles: 50, architectEveryCycles: 50, ...config },
    deps: {
      runCycle: async (prompt) => {
        prompts.push(prompt);
        const r = results[Math.min(resIdx++, results.length - 1)] || {};
        if (r.stateMd !== undefined) state = r.stateMd;
        if (r.write) for (const [k, v] of Object.entries(r.write)) files.set(k, typeof v === "string" ? v : JSON.stringify(v));
        return { status: "completed", text: "", tokens: 10, filesChanged: 1, ...r };
      },
      readState: () => state,
      writeState: (md) => { state = md; },
      appendJournal: (e) => journal.push(e),
      readFile: (n) => (files.has(n) ? files.get(n) : null),
      writeFile: (n, t) => files.set(n, String(t)),
      appendFile: (n, t) => files.set(n, (files.get(n) || "") + String(t)),
      runScoreboardCommand: async (command) => {
        const scripted = outputs[Math.min(outIdx, outputs.length - 1)] || {};
        return { ok: true, output: scripted[command] ?? "" };
      },
      checkpoint: async (label) => "cp-" + label,
      rollback: async (sha) => { rollbacks.push(sha); },
      diffFiles: async () => [],
      persist: () => {},
      ensureVm: async () => true,
      stopCycle: () => {},
      onEvent: () => {},
      now: () => Date.parse("2026-12-13T00:00:00Z"),
      sleep: async () => {},
      random: () => 0.5,
    },
  });
  return { sup, files, prompts, rollbacks, journal, advance: () => { outIdx++; }, getState: () => state };
}

const stateMd = (status = "IN_PROGRESS") =>
  ["# Autonomous State", "", "## Objective", "Ship the thing", "", "## Status", "STATUS: " + status, ""].join("\n");

test("supervisor: golden rule rolls back a flat cycle and cites it in state.md", async () => {
  const h = supervisorHarness({
    outputs: [measurePair(100, 10), measurePair(100, 10)],
    results: [{ stateMd: stateMd() }, { stateMd: stateMd("COMPLETE") }],
  });
  // advance metric script after first measurement pair via runCycle side effect is
  // unnecessary: both measurements read the same flat values.
  const origRun = h.sup.deps.runCycle;
  h.sup.deps.runCycle = async (p, c) => { const r = await origRun(p, c); h.sup.stop(); return r; };
  await h.sup.start();
  assert.equal(h.sup.cycle, 1);
  assert.equal(h.rollbacks.length, 1, "flat cycle rolled back to pre-cycle checkpoint");
  assert.match(h.getState(), /## Scoreboard/);
  assert.match(h.getState(), /ROLLED BACK/);
  assert.equal(h.sup.statusView().gradient.lastVerdict.keep, false);
  assert.match(h.prompts[0], /Telemetry \(measured, cycle 1\)/);
});

test("supervisor: no scoreboard prompts authoring, then measures next cycle", async () => {
  const h = supervisorHarness({
    scoreboard: null,
    outputs: [measurePair(100, 10), measurePair(110, 10)],
    results: [
      { stateMd: stateMd(), write: { "scoreboard.json": SCOREBOARD, "latent.json": { literal: "ship", latent: "users succeed", successFeel: "fast and obvious" } } },
      { stateMd: stateMd("COMPLETE") },
    ],
  });
  const origRun2 = h.sup.deps.runCycle;
  let calls2 = 0;
  h.sup.deps.runCycle = async (p, c) => { const r = await origRun2(p, c); if (++calls2 === 2) h.advance(); return r; };
  await h.sup.start();
  assert.match(h.prompts[0], /author the scoreboard FIRST/);
  assert.match(h.prompts[1], /Telemetry \(measured, cycle 2\)/);
  assert.match(h.prompts[1], /Latent goal: users succeed/);
  assert.equal(h.sup.status, "complete");
  assert.equal(h.sup.statusView().gradient.hasScoreboard, true);
});

/* ── Phase 2: focus supervisor ── */

test("focus verdict normalization: invalid degrades to CONTINUE, STOP_ASK needs a question", () => {
  assert.equal(daemon.normalizeFocusVerdict({ verdict: "PIVOT", reason: "rabbit hole" }).verdict, "PIVOT");
  assert.equal(daemon.normalizeFocusVerdict({ verdict: "stop & ask", question: "Which market?" }).verdict, "STOP_ASK");
  const noQ = daemon.normalizeFocusVerdict({ verdict: "STOP_ASK" });
  assert.equal(noQ.verdict, "CONTINUE");
  assert.equal(noQ.valid, false);
  assert.equal(daemon.normalizeFocusVerdict({ verdict: "EXPLODE" }).verdict, "CONTINUE");
  assert.equal(daemon.normalizeFocusVerdict(null).verdict, "CONTINUE");
  assert.equal(daemon.normalizeFocusVerdict({ verdict: "PIVOT" }).valid, false, "PIVOT needs a reason");
});

test("supervisor: PIVOT kills the RFC line and changes the next assignment", async () => {
  const auction = {
    candidates: [
      { lens: "minimalist", hypothesis: "delete the plugin layer", targetMetric: "build-seconds", userVisibleImpact: 7, confidence: 7, cost: 3, justification: "less code", approach: "remove", risk: "" },
      { lens: "impatient-user", hypothesis: "instant first paint", targetMetric: "build-seconds", userVisibleImpact: 9, confidence: 5, cost: 6, justification: "feel", approach: "stream", risk: "" },
      { lens: "performance-engineer", hypothesis: "cache builds", targetMetric: "build-seconds", userVisibleImpact: 6, confidence: 8, cost: 4, justification: "hot", approach: "memo", risk: "" },
      { lens: "product-designer", hypothesis: "one-click deploy", targetMetric: "tests-passing", userVisibleImpact: 10, confidence: 4, cost: 9, justification: "tier jump", approach: "wizard", risk: "" },
    ],
    ignored: [{ hypothesis: "rewrite in Rust", why: "cost dwarfs metric gain" }],
    preMortem: { hypothesis: "delete the plugin layer", text: "users needed plugins", fatal: false },
  };
  const h = supervisorHarness({
    outputs: [measurePair(100, 10), measurePair(100, 10), measurePair(100, 10), measurePair(100, 10), measurePair(100, 10), measurePair(100, 10)],
    config: { focusEveryCycles: 2, architectEveryCycles: 1 },
    results: [
      { write: { "auction.json": auction }, filesChanged: 0, text: JSON.stringify(auction) }, // architect cycle 1
      { stateMd: stateMd() }, // builder cycle 1 (flat -> rolled back)
      { write: { "focus.json": { verdict: "PIVOT", reason: "plugin deletion is a rabbit hole", pivotTarget: "first-paint speed" } }, filesChanged: 0 }, // focus cycle 2
      { write: { "auction.json": auction }, filesChanged: 0, text: JSON.stringify(auction) }, // architect after pivot
      { stateMd: stateMd("COMPLETE"), filesChanged: 0 }, // builder cycle 2: no file change, no gate, complete honored
    ],
  });
  await h.sup.start();
  const builder2 = h.prompts[4]; // architect, builder, focus, architect, builder
  assert.match(builder2, /Focus Supervisor PIVOT/);
  assert.match(builder2, /Pivot toward: first-paint speed/);
  assert.match(h.files.get("GRAVEYARD.md"), /PIVOT: plugin deletion is a rabbit hole/);
  assert.equal(h.sup.statusView().gradient.focus.lastVerdict, "PIVOT");
});

test("supervisor: STOP & ASK pauses in needs-input with the question surfaced", async () => {
  const h = supervisorHarness({
    outputs: [measurePair(100, 10), measurePair(110, 10), measurePair(110, 10)],
    config: { focusEveryCycles: 2 },
    results: [
      { stateMd: stateMd() },
      { write: { "focus.json": { verdict: "STOP_ASK", reason: "two markets", question: "Optimize for solo devs or teams?" } }, filesChanged: 0 },
    ],
  });
  const origRun = h.sup.deps.runCycle;
  let calls = 0;
  h.sup.deps.runCycle = async (p, c) => { const r = await origRun(p, c); if (++calls === 1) h.advance(); return r; };
  await h.sup.start();
  assert.equal(h.sup.status, "paused");
  assert.equal(h.sup.pauseReason, "needs-input");
  assert.match(h.getState(), /Needs input/);
  assert.match(h.getState(), /solo devs or teams/);
  assert.equal(h.sup.statusView().gradient.focus.needsInput, true);
  assert.match(autoClient.autonomousStatusLabel(h.sup.statusView()), /needs input/);
});

/* ── Phase 2: auction ── */

test("auction: priority recomputed, argmax wins, fatal pre-mortem disqualifies to #2", () => {
  const input = {
    candidates: [
      { lens: "impatient-user", hypothesis: "instant paint", targetMetric: "build-seconds", userVisibleImpact: 9, confidence: 9, cost: 3, justification: "x", priority: 999 },
      { lens: "minimalist", hypothesis: "delete layer", targetMetric: "build-seconds", userVisibleImpact: 7, confidence: 7, cost: 7, justification: "x" },
      { lens: "performance-engineer", hypothesis: "add docstrings for speed", targetMetric: "build-seconds", userVisibleImpact: 10, confidence: 10, cost: 1, justification: "x" },
    ],
    ignored: [{ hypothesis: "rewrite", why: "too costly" }],
    preMortem: { hypothesis: "instant paint", text: "paint is instant but wrong", fatal: true },
  };
  const auction = daemon.normalizeAuction(input, ["build-seconds"]);
  assert.equal(auction.candidates.length, 2, "trivial candidate rejected");
  assert.equal(auction.candidates[0].priority, 27, "priority recomputed, model arithmetic ignored");
  assert.equal(auction.disqualified, "instant paint");
  assert.equal(auction.winner.hypothesis, "delete layer", "fatal pre-mortem disqualifies to runner-up");
  assert.equal(client.auctionPriority({ userVisibleImpact: 9, confidence: 9, cost: 3 }), 27);
  const rfcs = daemon.auctionToRfcs(auction);
  assert.equal(rfcs[0].hypothesis, "delete layer");
});

test("auction without deliberately-ignoring list is rejected whole by the tracker", async () => {
  const h = trackerHarness({});
  h.tracker.load();
  const bad = { candidates: [{ lens: "minimalist", hypothesis: "delete layer", targetMetric: "build-seconds", userVisibleImpact: 7, confidence: 7, cost: 3, justification: "x" }], ignored: [], preMortem: { text: "meh", fatal: false } };
  const out = await h.tracker.architectPhase({
    objective: "Ship",
    cycle: 4,
    runArchitect: async () => ({ status: "completed", text: JSON.stringify(bad) }),
  });
  assert.equal(out.rfcs.length, 0);
  assert.equal(h.tracker.currentRfc, null);
  assert.match(h.files.get("GRAVEYARD.md"), /auction rejected: missing mandatory deliberately-ignoring list/);
  assert.equal(h.tracker.forceArchitect, true, "fresh auction forced next cycle");
});

test("architect auction queues winner RFC with pre-mortem and persists auction.json", async () => {
  const h = trackerHarness({});
  h.tracker.load();
  const good = {
    candidates: [
      { lens: "impatient-user", hypothesis: "instant paint", targetMetric: "build-seconds", userVisibleImpact: 9, confidence: 8, cost: 4, justification: "feel", approach: "stream shell", risk: "layout shift" },
      { lens: "minimalist", hypothesis: "delete layer", targetMetric: "build-seconds", userVisibleImpact: 6, confidence: 6, cost: 6, justification: "less", approach: "remove", risk: "" },
    ],
    ignored: [{ hypothesis: "rewrite in Rust", why: "cost" }],
    preMortem: { hypothesis: "instant paint", text: "shell paints but content jumps", fatal: false },
  };
  const out = await h.tracker.architectPhase({
    objective: "Ship",
    cycle: 4,
    runArchitect: async (prompt) => {
      assert.match(prompt, /impatient-user/);
      assert.match(prompt, /deliberately ignoring/);
      assert.match(prompt, /pre-mortem/i);
      return { status: "completed", text: JSON.stringify(good) };
    },
  });
  assert.equal(out.rfcs[0].hypothesis, "instant paint");
  assert.match(out.rfcs[0].preMortem, /content jumps/);
  const saved = JSON.parse(h.files.get("auction.json"));
  assert.equal(saved.winner.hypothesis, "instant paint");
  assert.equal(saved.ignored.length, 1);
  assert.equal(h.tracker.view().auction.winner.priority, 18);
});

/* ── Phase 2: taste + latent ── */

test("taste distillation only from events, evidence-counted, capped", async () => {
  assert.deepEqual(daemon.distillTasteRules([]), []);
  assert.equal(daemon.renderTasteMd([]), "", "empty ledger injects nothing");
  const one = daemon.distillTasteRules([{ kind: "cycle-rolled-back", hypothesis: "add abstraction layer" }]);
  assert.deepEqual(one, [], "single event is not a rule");
  const rules = daemon.distillTasteRules([
    { kind: "cycle-rolled-back", hypothesis: "add abstraction layer" },
    { kind: "cycle-rolled-back", hypothesis: "new framework wrapper" },
    { kind: "cycle-kept", hypothesis: "delete dead code, simplify" },
    { kind: "cycle-kept", hypothesis: "remove the old path" },
    { kind: "user-stop" },
    { kind: "user-stop" },
  ]);
  assert.ok(rules.some((r) => /deletion\/simplicity over added abstraction/.test(r.rule) && r.evidence === 2));
  assert.ok(rules.some((r) => /Rewards deletion/.test(r.rule)));
  const h = trackerHarness({});
  h.tracker.load();
  h.tracker.recordTasteEvent("cycle-rolled-back", { hypothesis: "abstract engine layer" });
  h.tracker.recordTasteEvent("cycle-rolled-back", { hypothesis: "wrapper framework" });
  h.tracker.distillTaste();
  assert.match(h.files.get("TASTE.md"), /Prefers deletion\/simplicity over added abstraction \(2 events\)/);
  assert.match(h.tracker.promptContext().tasteMd, /Taste/);
});

test("latent pre-pass shape validation and injection", async () => {
  assert.equal(daemon.normalizeLatentPrePass({ literal: "x" }), null);
  const latent = daemon.normalizeLatentPrePass({ literalAsk: "make it faster", latentGoal: "users stop waiting", success: "feels instant" });
  assert.deepEqual(latent, { literal: "make it faster", latent: "users stop waiting", successFeel: "feels instant" });
  assert.match(daemon.renderLatentBlock(latent), /Latent goal: users stop waiting/);
  const focusPrompt = daemon.buildFocusPrompt({ objective: "Ship", latent, cycle: 3 });
  assert.match(focusPrompt, /judge pivots against the latent goal/);
  assert.match(daemon.buildLatentPrePassBlock(), /latent\.json/);
  const h = trackerHarness({});
  h.files.set("latent.json", JSON.stringify(latent));
  h.tracker.load();
  assert.equal(h.tracker.view().latent.latent, "users stop waiting");
});

/* ── config parity ── */

test("gradient config defaults and clamping agree daemon/client", () => {
  const cfg = daemon.normalizeAutonomousConfig({});
  assert.equal(cfg.gradientEnabled, true);
  assert.equal(cfg.architectEveryCycles, 4);
  assert.equal(cfg.plateauCycles, 3);
  assert.equal(cfg.betCount, 3);
  assert.equal(cfg.focusEveryCycles, 3);
  assert.deepEqual(autoClient.normalizeAutonomousConfig({}), cfg);
  const clamped = daemon.normalizeAutonomousConfig({ betCount: 99, gradientEnabled: false, plateauCycles: 0 });
  assert.equal(clamped.betCount, 5);
  assert.equal(clamped.gradientEnabled, false);
  assert.equal(clamped.plateauCycles, 1);
  assert.deepEqual(autoClient.normalizeAutonomousConfig({ betCount: 99, gradientEnabled: false, plateauCycles: 0 }), clamped);
});
