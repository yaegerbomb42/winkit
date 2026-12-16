import test from "node:test";
import assert from "node:assert/strict";
import { daemon } from "./helpers.mjs";

const client = await import("../src/lib/sculptor.ts");

/* ── fixtures ── */

const RUBRIC = {
  objective: "Ship the thing",
  deliverable: "app",
  criteria: [
    { id: "correctness", label: "Correctness", weight: 0.4, pass: "works", verify: "run tests" },
    { id: "tests", label: "Tests", weight: 0.3, pass: "tests cover", verify: "npm test" },
    { id: "ux", label: "UX", weight: 0.2, pass: "clear", verify: "walk ui" },
    { id: "edge", label: "Edge cases", weight: 0.1, pass: "handled", verify: "try boundaries" },
  ],
  levels: {
    1: { pass: "draft", verify: "run" },
    2: { pass: "structure", verify: "tests" },
    3: { pass: "detail", verify: "suite" },
    4: { pass: "masterwork", verify: "multi-path" },
  },
};

const criticJson = (score, ready, level = 3, flaw = "one flaw") => ({
  score,
  criteriaScores: { correctness: score },
  currentLevel: level,
  topFlaws: [flaw],
  readyForTargetLevel: ready,
});

const gateJson = (score, extra = {}) => ({ score, verified: true, regressed: false, milestone: false, reason: "", ...extra });

/**
 * Engine harness with in-memory files and injected phase results.
 * `results(phase, n)` returns `{ write, text, throw, kind, result }`.
 */
function harness({ targetDepth = 3, results = () => ({}), rubric = RUBRIC, config = {}, restored = null, stopAfterGate = 0 } = {}) {
  const files = new Map();
  if (rubric) files.set("rubric.json", JSON.stringify(rubric));
  const phases = [];
  const checkpoints = [];
  const rollbacks = [];
  const persists = [];
  let n = 0;
  let gates = 0;
  const engine = new daemon.SculptingEngine({
    workspaceId: "default",
    objective: "Ship the thing",
    targetDepth,
    config: { cooldownMs: 0, maxNoProgressCycles: 5, ...config },
    restored,
    deps: {
      runPhase: async (phase, prompt, opts = {}) => {
        phases.push({ phase, prompt, opts });
        const r = results(phase, n++) || {};
        if (r.write) for (const [k, v] of Object.entries(r.write)) files.set(k, typeof v === "string" ? v : JSON.stringify(v));
        if (r.throw) throw Object.assign(new Error(r.throw), { kind: r.kind });
        if (phase === "gate" && stopAfterGate && ++gates >= stopAfterGate) engine.stop();
        return r.result || { status: "completed", text: r.text || "" };
      },
      readFile: (name) => (files.has(name) ? files.get(name) : null),
      writeFile: (name, text) => files.set(name, String(text)),
      appendFile: (name, text) => files.set(name, (files.get(name) || "") + String(text)),
      checkpoint: async (label) => {
        const sha = "cp" + (checkpoints.length + 1);
        checkpoints.push({ label, sha });
        return sha;
      },
      rollback: async (sha) => {
        rollbacks.push(sha);
        return { targetSha: sha };
      },
      persist: (snap) => persists.push(snap),
      ensureVm: async () => true,
      collectVisuals: async () => [],
      stopCycle: () => {},
      onEvent: () => {},
      now: () => Date.parse("2026-12-12T00:00:00Z"),
      sleep: async () => {},
      random: () => 0.5,
    },
  });
  return { engine, files, phases, checkpoints, rollbacks, persists };
}

/* ── depth levels ── */

test("depth levels mirror the daemon exactly and map to target scores", () => {
  assert.equal(client.DEPTH_LEVELS.length, 5);
  assert.deepEqual(client.DEPTH_LEVELS.map((d) => d.targetScore), [60, 75, 88, 95, 100]);
  for (const d of client.DEPTH_LEVELS) {
    const dd = daemon.sculptDepthInfo(d.level);
    assert.equal(d.label, dd.label, "level " + d.level);
    assert.equal(d.targetScore, dd.targetScore, "level " + d.level);
    assert.equal(client.targetScoreFor(d.level), daemon.sculptTargetScore(d.level));
  }
  assert.equal(client.normalizeDepthLevel(undefined), 3);
  assert.equal(client.normalizeDepthLevel(9), 3);
  assert.equal(daemon.normalizeSculptDepth(9), 3);
  assert.equal(client.isContinuousDepth(5), true);
  assert.equal(client.isContinuousDepth(4), false);
});

test("default depth is inferred from Quality/Speed, level 5 is manual only", () => {
  assert.equal(client.inferDepthLevel({ Quality: 90, Speed: 30 }), 4);
  assert.equal(client.inferDepthLevel({ Quality: 78, Speed: 64 }), 3);
  assert.equal(client.inferDepthLevel({ Quality: 60, Speed: 90 }), 1, "fast + moderate quality starts at a blockout");
  assert.equal(client.inferDepthLevel({ Quality: 50, Speed: 60 }), 2);
  assert.equal(client.inferDepthLevel({ Quality: 20, Speed: 10 }), 1);
  assert.equal(client.inferDepthLevel(null), 3, "missing attributes use the balanced default");
  for (const q of [0, 25, 50, 75, 100]) for (const s of [0, 25, 50, 75, 100]) assert.notEqual(client.inferDepthLevel({ Quality: q, Speed: s }), 5, "never inferred");
});

/* ── critic gating ── */

test("critic blocks premature completion until score and readiness agree", () => {
  const ready = criticJson(88, true);
  assert.equal(client.criticBlocksCompletion(ready, 3).blocked, false);
  assert.equal(client.criticBlocksCompletion({ ...ready, score: 87 }, 3).blocked, true, "score below target");
  assert.equal(client.criticBlocksCompletion({ ...ready, readyForTargetLevel: false }, 3).blocked, true, "critic not ready");
  assert.equal(client.criticBlocksCompletion(null, 3).blocked, true);
  assert.equal(client.criticBlocksCompletion(ready, 5).blocked, true, "level 5 never completes");
  assert.equal(daemon.sculptCompletionBlocked(ready, 3).blocked, false);
  assert.equal(daemon.sculptCompletionBlocked({ ...ready, score: 87 }, 3).blocked, true);
  assert.equal(daemon.sculptCompletionBlocked({ ...ready, readyForTargetLevel: false }, 3).blocked, true);
  assert.equal(daemon.sculptCompletionBlocked(ready, 5).blocked, true);
});

test("critic and gate results are normalized defensively", () => {
  const c = daemon.normalizeCriticResult({ score: 180, criteriaScores: { a: "70", b: "junk" }, currentLevel: 9, topFlaws: [" x ", "", 2], readyForTargetLevel: "yes" });
  assert.equal(c.score, 100);
  assert.deepEqual(c.criteriaScores, { a: 70 });
  assert.equal(c.currentLevel, 3);
  assert.deepEqual(c.topFlaws, ["x", "2"]);
  assert.equal(c.readyForTargetLevel, false, "only a true boolean is ready");
  assert.equal(daemon.normalizeCriticResult({ score: "junk" }), null);
  const g = daemon.normalizeGateResult({ score: -5, verified: 1, regressed: "no", milestone: true, reason: " x " });
  assert.deepEqual(g, { score: 0, verified: false, regressed: false, milestone: true, reason: "x" });
  assert.equal(daemon.normalizeGateResult({}), null);
});

/* ── rubric ── */

test("rubric normalization enforces 4-6 criteria and 100% weights", () => {
  const norm = daemon.normalizeRubric({ ...RUBRIC, criteria: RUBRIC.criteria.map((c) => ({ ...c, weight: c.weight * 10 })) });
  assert.equal(norm.criteria.length, 4);
  assert.ok(Math.abs(norm.criteria.reduce((a, c) => a + c.weight, 0) - 1) < 1e-9, "weights sum to 1");
  assert.deepEqual(Object.keys(norm.levels), ["1", "2", "3", "4"]);
  assert.equal(daemon.normalizeRubric({ ...RUBRIC, criteria: RUBRIC.criteria.slice(0, 3) }), null, "too few criteria");
  assert.equal(daemon.normalizeRubric({ ...RUBRIC, criteria: [...RUBRIC.criteria, ...RUBRIC.criteria.slice(0, 3)] }), null, "too many criteria");
  assert.equal(daemon.normalizeRubric({ criteria: "nope" }), null);

  const filled = daemon.normalizeRubric({ objective: "x", criteria: RUBRIC.criteria });
  assert.equal(Object.keys(filled.levels).length, 4, "missing level gates are filled with defaults");
  assert.ok(filled.levels["4"].verify);
});

test("fallback rubrics are deliverable-specific and complete", () => {
  const soft = daemon.fallbackRubric("Build a web app with tests");
  assert.equal(soft.criteria.length, 5);
  assert.equal(soft.criteria[0].id, "correctness");
  const car = daemon.fallbackRubric("Model a 3D car and render it");
  assert.equal(car.criteria.length, 6);
  assert.match(car.criteria.map((c) => c.verify).join(" "), /render/i);
  assert.equal(daemon.classifyDeliverable("write an essay"), "writing");
  assert.equal(daemon.classifyDeliverable("research report"), "research");
  for (const kind of ["software", "visual3d", "research", "design", "writing", "generic"]) {
    const r = daemon.fallbackRubric(kind);
    assert.ok(r.criteria.length >= 4 && r.criteria.length <= 6, kind);
    assert.ok(Math.abs(r.criteria.reduce((a, c) => a + c.weight, 0) - 1) < 1e-9, kind);
  }
});

/* ── keep / rollback rule ── */

test("gate decision keeps only verified non-regressions and never lowers the best", () => {
  const cases = [
    { beforeScore: 70, gate: gateJson(80), bestScore: 75 },
    { beforeScore: 70, gate: gateJson(65), bestScore: 60 },
    { beforeScore: 70, gate: gateJson(80, { verified: false, reason: "tests broke" }), bestScore: 75 },
    { beforeScore: 70, gate: gateJson(80, { regressed: true, reason: "worse" }), bestScore: 75 },
    { beforeScore: 70, gate: gateJson(76, { milestone: true }), bestScore: 76 },
    { beforeScore: 70, gate: null, bestScore: 75 },
    { beforeScore: 92, gate: gateJson(90), bestScore: 82 },
  ];
  for (const c of cases) assert.deepEqual(client.gateDecision(c), daemon.sculptGateDecision(c), JSON.stringify(c));
  assert.equal(daemon.sculptGateDecision(cases[0]).keep, true);
  assert.equal(daemon.sculptGateDecision(cases[1]).keep, true, "65 beats the previous best of 60 even though the critic had scored 70");
  assert.equal(daemon.sculptGateDecision(cases[2]).keep, false);
  assert.equal(daemon.sculptGateDecision(cases[3]).keep, false);
  assert.equal(daemon.sculptGateDecision(cases[4]).promoted, true, "a milestone tie still promotes");
  assert.equal(daemon.sculptGateDecision(cases[6]).keep, true, "improving the best wins even under the critic's before score");
  assert.equal(daemon.sculptGateDecision({ beforeScore: 70, gate: gateJson(70), bestScore: 75 }).keep, false, "below the best rolls back");
});

/* ── engine lifecycle ── */

test("cycle 0 initializes rubric.json before the first critic", async () => {
  const { engine, files, phases } = harness({
    rubric: null,
    results: (phase) => {
      if (phase === "init") return { write: { "rubric.json": { ...RUBRIC, criteria: RUBRIC.criteria.map((c) => ({ ...c, weight: 0.25 })) } } };
      if (phase === "critic") return { write: { "critic.json": criticJson(95, true, 4) } };
      return {};
    },
  });
  await engine.start();
  assert.equal(phases[0].phase, "init");
  assert.equal(phases[1].phase, "critic");
  assert.ok(files.get("rubric.json").includes("correctness"));
  assert.equal(engine.status, "complete");
  assert.equal(engine.cycle, 0, "rubric init is cycle 0");
});

test("invalid rubric output falls back to a usable rubric instead of stopping", async () => {
  const { engine, files } = harness({
    rubric: null,
    results: (phase) => {
      if (phase === "init") return { write: { "rubric.json": "{not json" } };
      if (phase === "critic") return { write: { "critic.json": criticJson(95, true, 4) } };
      return {};
    },
  });
  await engine.start();
  assert.ok(engine.rubric.criteria.length >= 4);
  assert.ok(files.get("rubric.json").includes("criteria"), "the fallback is persisted for the UI");
  assert.equal(engine.status, "complete");
});

test("a high score without readiness still runs a sculptor cycle first", async () => {
  let critics = 0;
  const { engine, phases } = harness({
    targetDepth: 3,
    results: (phase) => {
      if (phase === "critic") return { write: { "critic.json": criticJson(95, ++critics >= 2, 4, "flaw " + critics) } };
      if (phase === "gate") return { write: { "gate.json": gateJson(96) } };
      return {};
    },
  });
  await engine.start();
  assert.equal(engine.status, "complete");
  assert.equal(engine.cycle, 1, "one full cycle before completion");
  assert.deepEqual(phases.map((p) => p.phase), ["critic", "sculptor", "gate", "critic"]);
});

test("regression auto-rolls back to the best checkpoint and logs a dead end", async () => {
  let critics = 0;
  const { engine, files, rollbacks, checkpoints } = harness({
    targetDepth: 4,
    restored: { objective: "Ship the thing", sculpt: { targetDepth: 4, bestScore: 80, bestCheckpoint: "cp-best", level: 3 } },
    results: (phase) => {
      if (phase === "critic") {
        return critics++ === 0
          ? { write: { "critic.json": criticJson(85, false, 3, "ugly edge") } }
          : { write: { "critic.json": criticJson(96, true, 4, "none") } };
      }
      if (phase === "sculptor") return { text: "tried a new shader" };
      if (phase === "gate") return { write: { "gate.json": gateJson(70, { reason: "shader broke contrast" }) } };
      return {};
    },
  });
  await engine.start();
  assert.deepEqual(rollbacks, ["cp-best"]);
  assert.equal(checkpoints.length, 0, "no checkpoint is promoted for a regression");
  assert.match(files.get("dead-ends.md"), /below the best verified checkpoint/);
  assert.match(files.get("dead-ends.md"), /tried a new shader/);
  assert.match(files.get("progress.jsonl"), /"kept":false/);
  assert.equal(engine.bestScore, 80, "best score never decreases");
  assert.equal(engine.status, "complete");
});

test("best checkpoint tracking is monotonic across keep and revert cycles", async () => {
  const critics = [85, 88, 92, 96];
  const gates = [82, 78, 90];
  let ci = 0;
  let gi = 0;
  const { engine, checkpoints, rollbacks } = harness({
    targetDepth: 4,
    restored: { objective: "Ship the thing", sculpt: { targetDepth: 4, bestScore: 80, bestCheckpoint: "cp0", level: 3 } },
    results: (phase) => {
      if (phase === "critic") {
        const score = critics[Math.min(ci, critics.length - 1)];
        ci++;
        return { write: { "critic.json": criticJson(score, ci >= 4, 4, "flaw") } };
      }
      if (phase === "sculptor") return { text: "work" };
      if (phase === "gate") return { write: { "gate.json": gateJson(gates[Math.min(gi++, gates.length - 1)]) } };
      return {};
    },
  });
  await engine.start();
  assert.deepEqual(checkpoints.map((c) => c.sha), ["cp1", "cp2"], "only new bests are checkpointed");
  assert.deepEqual(rollbacks, ["cp1"], "the 78 regression is reverted to the 82 checkpoint");
  assert.equal(engine.bestScore, 90);
  assert.equal(engine.kept, 2);
  assert.equal(engine.reverted, 1);
});

test("level 5 never self-completes: it keeps cycling until stopped", async () => {
  const { engine, phases } = harness({
    targetDepth: 5,
    stopAfterGate: 3,
    results: (phase) => {
      if (phase === "critic") return { write: { "critic.json": criticJson(100, true, 5, "micro detail") } };
      if (phase === "gate") return { write: { "gate.json": gateJson(100) } };
      return {};
    },
  });
  await engine.start();
  assert.equal(engine.status, "stopped", "only the user stop ends level 5");
  assert.equal(engine.cycle, 3);
  assert.equal(phases.filter((p) => p.phase === "critic").length, 3, "kept sculpting despite a perfect score");
  assert.equal(engine.kept, 3);
});

test("rubric init prompt and phase prompts carry the contract", () => {
  const init = daemon.buildRubricInitPrompt({ objective: "Do X", targetDepth: 3 });
  assert.match(init, /rubric\.json/);
  assert.match(init, /4-6 criterion/);
  assert.match(init, /Do X/);
  const critic = daemon.buildSculptCriticPrompt({ objective: "Do X", rubric: RUBRIC, targetDepth: 3, cycle: 2, stateMd: "handoff", deadEndsMd: "tried shader" });
  assert.match(critic, /READ-ONLY/);
  assert.match(critic, /critic\.json/);
  assert.match(critic, /handoff/);
  assert.match(critic, /tried shader/);
  const sculptor = daemon.buildSculptorPrompt({ objective: "Do X", rubric: RUBRIC, flaw: "ugly edge", stateMd: "handoff", deadEndsMd: "tried shader", cycle: 2 });
  assert.match(sculptor, /ugly edge/);
  assert.match(sculptor, /15-30 turns/);
  assert.match(sculptor, /Never repeat|never repeat/);
  const gate = daemon.buildSculptGatePrompt({ objective: "Do X", rubric: RUBRIC, targetDepth: 3, beforeScore: 70, cycle: 2 });
  assert.match(gate, /gate\.json/);
  assert.match(gate, /Previous critic score: 70/);
});

test("vision attachments are bounded to real rendered images", () => {
  const picked = daemon.pickVisionFiles([
    { path: "renders/front.png", size: 1000 },
    { path: "notes.txt", size: 10 },
    { path: "renders/back.jpg", size: 1000 },
    { path: "renders/huge.png", size: 9 * 1024 * 1024 },
  ]);
  assert.deepEqual(picked.map((f) => f.path), ["renders/front.png", "renders/back.jpg"]);
  assert.equal(daemon.pickVisionFiles([{ path: "a.png", size: 1000 }], { max: 0 }).length, 0);
});

test("json extraction tolerates fenced and prose-wrapped critic output", () => {
  assert.deepEqual(daemon.extractJsonObject('```json\n{"score": 80}\n```'), { score: 80 });
  assert.deepEqual(daemon.extractJsonObject('Critic says: {"score": 81, "readyForTargetLevel": true} done'), { score: 81, readyForTargetLevel: true });
  assert.equal(daemon.extractJsonObject("no json here"), null);
  assert.equal(daemon.extractJsonObject(""), null);
});
