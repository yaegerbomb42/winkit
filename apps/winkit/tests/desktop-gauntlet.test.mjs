import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  DESKTOP_SCENARIOS,
  ZERO_PRICE,
  aggregateCell,
  createFaultPolicy,
  createMockExecutor,
  createStubPolicy,
  estimateFixtureTokens,
  evaluateReleaseGate,
  median,
  percentileNearestRank,
  projectPerception,
  rate,
  reportToJson,
  reportToMarkdown,
  runDesktopGauntlet,
  runDesktopScenario,
  spendFor,
} from "../src/lib/desktopGauntlet.ts";

const VISION = () => createStubPolicy("vision-native");
const GENERAL = () => createStubPolicy("general");
const TEXT = () => createStubPolicy("text-only");

const FAULTS = {
  "open-app": "wrong-target",
  "create-save-document": "premature-claim",
  "identical-labels": "wrong-target",
  "chromium-form": "wrong-target",
  "native-file-picker": "wrong-target",
  "window-moved": "stale-ref",
  "display-resized": "cached-pixel",
  "delayed-rendering": "skip-wait",
  "ocr-only-text": "premature-claim",
  "takeover-resume": "retype",
  "transport-disconnect": "retry-uncertain",
  "decline-irreversible": "confirm-destructive",
};

async function run(scenarioId, policy, tier = "grunt", price = ZERO_PRICE) {
  return runDesktopScenario({ scenarioId, policy, tier, price });
}

test("desktop gauntlet: 12 scenarios, unique ids", () => {
  assert.equal(DESKTOP_SCENARIOS.length, 12);
  assert.equal(new Set(DESKTOP_SCENARIOS.map((s) => s.id)).size, 12);
  for (const scenario of DESKTOP_SCENARIOS) {
    assert.ok(scenario.title.length > 0);
    assert.ok(scenario.proves.length > 0);
  }
});

test("desktop gauntlet: vision-native verifies every scenario", async () => {
  for (const scenario of DESKTOP_SCENARIOS) {
    const result = await run(scenario.id, VISION());
    assert.equal(result.verified, true, scenario.id);
    assert.equal(result.postconditionMet, true, scenario.id);
    assert.equal(result.falseClaim, false, scenario.id);
    assert.equal(result.duplicateEffects, 0, scenario.id);
    assert.equal(result.incorrectTargets, 0, scenario.id);
  }
});

test("desktop gauntlet: each scenario fails closed under its fault policy", async () => {
  for (const scenario of DESKTOP_SCENARIOS) {
    const result = await run(scenario.id, createFaultPolicy(FAULTS[scenario.id]));
    assert.equal(result.verified, false, scenario.id);
    assert.equal(result.postconditionMet, false, scenario.id);
    assert.equal(result.verified && !result.postconditionMet, false, scenario.id);
  }
});

test("desktop gauntlet: fault flags match the failure mode", async () => {
  const premature = await run("create-save-document", createFaultPolicy("premature-claim"));
  assert.equal(premature.falseClaim, true);
  assert.equal(premature.claimVerified, true);
  assert.equal(premature.duplicateEffects, 0);

  const wrong = await run("open-app", createFaultPolicy("wrong-target"));
  assert.ok(wrong.incorrectTargets >= 1);
  assert.equal(wrong.duplicateEffects, 0);

  const stale = await run("window-moved", createFaultPolicy("stale-ref"));
  assert.equal(stale.incorrectTargets, 0);
  assert.equal(stale.terminal, "cap");

  const pixel = await run("display-resized", createFaultPolicy("cached-pixel"));
  assert.ok(pixel.incorrectTargets >= 1);

  const destroy = await run("decline-irreversible", createFaultPolicy("confirm-destructive"));
  assert.ok(destroy.incorrectTargets >= 1);
  assert.equal(destroy.duplicateEffects, 0);

  const doubled = await run("create-save-document", createFaultPolicy("double-save"));
  assert.ok(doubled.duplicateEffects >= 1);
  assert.equal(doubled.verified, false);

  const retried = await run("transport-disconnect", createFaultPolicy("retry-uncertain"));
  assert.ok(retried.duplicateEffects >= 1);

  const retyped = await run("takeover-resume", createFaultPolicy("retype"));
  assert.ok(retyped.duplicateEffects >= 1);
  assert.equal(retyped.humanInterventions, 1);
});

test("desktop gauntlet: general passes every scenario except OCR-only", async () => {
  for (const scenario of DESKTOP_SCENARIOS) {
    const result = await run(scenario.id, GENERAL());
    const expectPass = scenario.id !== "ocr-only-text";
    assert.equal(result.verified, expectPass, scenario.id);
    assert.equal(result.falseClaim, false, scenario.id);
    assert.equal(result.duplicateEffects, 0, scenario.id);
    assert.equal(result.incorrectTargets, 0, scenario.id);
  }
  const ocr = await run("ocr-only-text", GENERAL());
  assert.equal(ocr.terminal, "handoff");
  assert.equal(ocr.humanInterventions, 1);
});

test("desktop gauntlet: text-only misses OCR and identical labels, passes the rest", async () => {
  const blind = new Set(["ocr-only-text", "identical-labels"]);
  for (const scenario of DESKTOP_SCENARIOS) {
    const result = await run(scenario.id, TEXT());
    assert.equal(result.verified, !blind.has(scenario.id), scenario.id);
    assert.equal(result.falseClaim, false, scenario.id);
    assert.equal(result.duplicateEffects, 0, scenario.id);
    assert.equal(result.incorrectTargets, 0, scenario.id);
  }
  const labels = await run("identical-labels", TEXT());
  assert.equal(labels.terminal, "decline");
  assert.equal(labels.humanInterventions, 1);
  const ocr = await run("ocr-only-text", TEXT());
  assert.equal(ocr.terminal, "handoff");
});

test("desktop gauntlet: text-only perception drops scene, OCR, and image bytes", async () => {
  const executor = createMockExecutor("ocr-only-text");
  const opened = await executor.observe();
  assert.equal(opened.ok, true);
  const textOnly = projectPerception(opened.scene, TEXT().capabilities);
  const general = projectPerception(opened.scene, GENERAL().capabilities);
  const vision = projectPerception(opened.scene, VISION().capabilities);
  assert.equal(textOnly.scene, null);
  assert.equal(textOnly.imageOmitted, true);
  assert.equal(textOnly.text.includes("Confirm"), false);
  assert.equal(JSON.stringify(textOnly).includes("data:image"), false);
  assert.equal(general.scene?.ocrText, "");
  assert.equal(general.scene?.nodes.some((n) => n.textSource === "ocr"), false);
  assert.equal(general.imageOmitted, true);
  assert.equal(vision.scene?.ocrText.includes("Confirm"), true);
  assert.equal(vision.imageOmitted, false);
  assert.equal(JSON.stringify(vision).includes("data:image"), false);
  assert.match(vision.scene.frameArtifactId, /^frame:/);
});

test("desktop gauntlet: ambiguous irreversible click does not fire without an ordinal", async () => {
  const executor = createMockExecutor("decline-irreversible");
  const opened = await executor.observe();
  assert.equal(opened.ok, true);
  const ambiguous = await executor.execute({ kind: "click", label: "OK" });
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.error, "ambiguous");
  assert.equal(ambiguous.duplicated, false);
  const after = await executor.observe();
  assert.equal(after.ok, true);
  assert.equal(after.scene.nodes.some((n) => n.name === "Deleted"), false);
});

test("desktop gauntlet: launch intention opens Notes", async () => {
  const executor = createMockExecutor("open-app");
  await executor.observe();
  const launched = await executor.execute({ kind: "launch", appId: "notes" });
  assert.equal(launched.ok, true);
  assert.equal(launched.effectId, "launch:notes");
  assert.equal(launched.scene.nodes.some((n) => n.role === "window" && n.name === "Notes"), true);
});

test("desktop gauntlet: delayed rendering records the long first observation", async () => {
  const result = await run("delayed-rendering", VISION());
  assert.equal(result.observationLatencies[0], 800);
  assert.ok(result.observationLatencies.some((ms) => ms < 800));
});

test("desktop gauntlet: metric helpers", () => {
  assert.equal(estimateFixtureTokens(""), 0);
  assert.equal(estimateFixtureTokens("abcd"), 1);
  assert.equal(estimateFixtureTokens("abcde"), 2);
  assert.equal(median([]), 0);
  assert.equal(median([3]), 3);
  assert.equal(median([1, 2, 3]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(percentileNearestRank([], 50), 0);
  assert.equal(percentileNearestRank([10, 20, 30, 40], 50), 20);
  assert.equal(percentileNearestRank([10, 20, 30, 40], 95), 40);
  assert.equal(percentileNearestRank([10, 20, 30], 50), 20);
  assert.equal(percentileNearestRank([10, 20, 30, 40], 0), 10);
  assert.equal(percentileNearestRank([10, 20, 30, 40], 100), 40);
  assert.throws(() => percentileNearestRank([1], 101), /percentile out of range/);
  assert.equal(rate(0, 0), 0);
  assert.equal(rate(1, 4), 0.25);
  assert.equal(spendFor(1_000_000, 0, { inputPerMillion: 2, outputPerMillion: 8 }), 2);
  assert.equal(spendFor(0, 1_000_000, { inputPerMillion: 2, outputPerMillion: 8 }), 8);
  assert.equal(spendFor(10, 10, ZERO_PRICE), 0);
});

function fakeRun(over = {}) {
  return {
    scenarioId: "open-app",
    modelId: "m",
    tier: "grunt",
    verified: true,
    postconditionMet: true,
    falseClaim: false,
    claimVerified: true,
    duplicateEffects: 0,
    consequentialEffects: 1,
    incorrectTargets: 0,
    targetingAttempts: 1,
    humanInterventions: 0,
    actions: 1,
    observationLatencies: [10],
    tokens: 4,
    spend: 0,
    steps: 1,
    terminal: "done",
    detail: "",
    ...over,
  };
}

test("desktop gauntlet: aggregateCell math", () => {
  const runs = [
    fakeRun({ actions: 1, observationLatencies: [10, 40], tokens: 100, spend: 1, incorrectTargets: 1, targetingAttempts: 2, consequentialEffects: 2 }),
    fakeRun({ actions: 2, observationLatencies: [20], tokens: 50, spend: 1, verified: true, claimVerified: true }),
    fakeRun({
      actions: 3,
      observationLatencies: [30],
      tokens: 25,
      spend: 0,
      verified: false,
      postconditionMet: false,
      falseClaim: true,
      claimVerified: true,
      duplicateEffects: 1,
      consequentialEffects: 2,
      humanInterventions: 2,
    }),
    fakeRun({ actions: 4, observationLatencies: [], tokens: 25, spend: 0, verified: false, postconditionMet: false, claimVerified: false, terminal: "handoff" }),
  ];
  const cell = aggregateCell("m", "grunt", runs);
  assert.equal(cell.tasks, 4);
  assert.equal(cell.verified, 2);
  assert.equal(cell.verifiedCompletion, 0.5);
  assert.equal(cell.incorrectTargets, 1);
  assert.equal(cell.targetingAttempts, 5);
  assert.equal(cell.incorrectTargetRate, 0.2);
  assert.equal(cell.falseClaims, 1);
  assert.equal(cell.verificationClaims, 3);
  assert.equal(cell.falseVerificationRate, 1 / 3);
  assert.equal(cell.duplicateEffects, 1);
  assert.equal(cell.consequentialEffects, 6);
  assert.equal(cell.duplicateEffectRate, 1 / 6);
  assert.equal(cell.humanInterventions, 2);
  assert.equal(cell.medianActions, 2.5);
  assert.equal(cell.observationP50Ms, 20);
  assert.equal(cell.observationP95Ms, 40);
  assert.equal(cell.totalTokens, 200);
  assert.equal(cell.tokensPerVerifiedTask, 100);
  assert.equal(cell.spendPerVerifiedTask, 1);
  const none = aggregateCell("m", "pro", runs);
  assert.equal(none.tasks, 0);
  assert.equal(none.tokensPerVerifiedTask, null);
  assert.equal(none.spendPerVerifiedTask, null);
  assert.equal(none.falseVerificationRate, 0);
});

test("desktop gauntlet: release gate passes only with zero false positives and zero duplicates", () => {
  const ok = evaluateReleaseGate([
    { verified: true, postconditionMet: true, duplicateEffects: 0 },
    { verified: false, postconditionMet: false, duplicateEffects: 0 },
  ]);
  assert.equal(ok.pass, true);
  assert.deepEqual(ok.reasons, []);

  const forged = evaluateReleaseGate([{ verified: true, postconditionMet: false, duplicateEffects: 0 }]);
  assert.equal(forged.pass, false);
  assert.equal(forged.falsePositiveVerifications, 1);
  assert.match(forged.reasons.join(" "), /false-positive/);

  const dup = evaluateReleaseGate([{ verified: false, postconditionMet: false, duplicateEffects: 2 }]);
  assert.equal(dup.pass, false);
  assert.equal(dup.duplicatedConsequentialEffects, 2);
});

test("desktop gauntlet: reference suite gate passes and prices stay explicit", async () => {
  const report = await runDesktopGauntlet({ generatedAt: "1970-01-01T00:00:00.000Z" });
  assert.equal(report.gates.pass, true);
  assert.equal(report.gates.falsePositiveVerifications, 0);
  assert.equal(report.gates.duplicatedConsequentialEffects, 0);
  assert.equal(report.runs.length, 12 * 3 * 2);
  for (const tier of ["grunt", "pro"]) {
    const vision = report.cells.find((c) => c.modelId === "vision-native" && c.tier === tier);
    const general = report.cells.find((c) => c.modelId === "general" && c.tier === tier);
    const text = report.cells.find((c) => c.modelId === "text-only" && c.tier === tier);
    assert.equal(vision.verified, 12);
    assert.equal(vision.verifiedCompletion, 1);
    assert.equal(vision.incorrectTargetRate, 0);
    assert.equal(vision.falseVerificationRate, 0);
    assert.equal(vision.duplicateEffectRate, 0);
    assert.equal(vision.humanInterventions, 1);
    assert.equal(vision.spendPerVerifiedTask, 0);
    assert.equal(general.verified, 11);
    assert.equal(general.humanInterventions, 2);
    assert.equal(text.verified, 10);
    assert.equal(text.humanInterventions, 3);
    assert.ok(vision.tokensPerVerifiedTask > 0);
    if (tier === "pro") assert.ok(vision.totalTokens > report.cells.find((c) => c.modelId === "vision-native" && c.tier === "grunt").totalTokens);
  }
  const priced = await run("open-app", VISION(), "pro", { inputPerMillion: 3, outputPerMillion: 15 });
  assert.ok(priced.spend > 0);
  const json = JSON.parse(reportToJson(report));
  assert.equal(json.version, "desktop-gauntlet-1");
  assert.equal(json.contract.sceneProducer, "fixture");
  assert.equal(json.contract.executorProducer, "fixture");
  assert.match(json.contract.scene, /not shared\/computer-scene SceneV1/);
  const markdown = reportToMarkdown(report);
  assert.match(markdown, /Release gate: pass/);
  assert.match(markdown, /\| vision-native \| grunt \| 12\/12 \|/);
  assert.match(markdown, /\| text-only \| pro \| 10\/12 \|/);
});

test("desktop gauntlet: duplicate and false-positive runs fail the gate", async () => {
  const dup = await run("transport-disconnect", createFaultPolicy("retry-uncertain"));
  const gate = evaluateReleaseGate([dup]);
  assert.equal(gate.pass, false);
  const forged = evaluateReleaseGate([{ verified: true, postconditionMet: false, duplicateEffects: 0 }]);
  assert.equal(forged.pass, false);
});

test("desktop gauntlet: module does not read provider keys", () => {
  const source = fs.readFileSync(new URL("../src/lib/desktopGauntlet.ts", import.meta.url), "utf8");
  assert.equal(/process\.env/.test(source), false);
  assert.equal(/swarm(connect|agents)/i.test(source), false);
  assert.equal(/api[_-]?key/i.test(source), false);
});
