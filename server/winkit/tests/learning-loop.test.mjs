import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LearningStore, calibrateStallAlpha0, syntheticTrajectories,
  evaluateDefaults, promoteDefaults, SHIPPED_DEFAULTS } from "../daemon/runs/learning.mjs";
import { Capability, Router } from "../daemon/runs/pillar3.mjs";
import { ToolEconomy } from "../daemon/runs/pillar2.mjs";
import { StallDetector, BarrierGovernor } from "../daemon/runs/pillar1.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "winkit-learning-"));

test("persist across runs: capability+sufficiency+stall+governor", () => {
  const dir = tmp();
  const cap = new Capability(0.85, 4);
  cap.observe(true); cap.observe(false);
  const s1 = new LearningStore(dir);
  assert.equal(s1.loaded, "priors");
  const r = s1.recordOutcome({ provenance: "MEASURED", modelId: "m1", task: "code",
    capabilitySnapshot: cap.snapshot(), sufficiency: { refetched: true },
    stall: { trigger: true }, chainMs: 12345 });
  assert.equal(r.persisted, true);
  const s2 = new LearningStore(dir);
  assert.equal(s2.loaded, "disk");
  assert.equal(s2.state.outcomes, 1);
  assert.equal(s2.state.sufficiency.beta, 2);
  assert.equal(s2.state.stall.triggers, 1);
  assert.deepEqual(s2.state.governor.jumpSamplesMs, [12345]);
  const cap2 = new Capability(0.85, 4);
  assert.equal(cap2.restore(s2.capabilitySnapshot("m1", "code")), true);
  assert.equal(cap2.mean, cap.mean);
  const eco = s2.hydrateEconomy(new ToolEconomy());
  assert.equal(eco.beta, 2);
  const sd = new StallDetector(), bg = new BarrierGovernor();
  s2.hydratePillar1({ stallDetector: sd, barrierGovernor: bg });
  assert.deepEqual(bg.jumpSamples, [12345]);
});

test("corrupt state fails closed to priors and quarantines", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "state.json"), "{not json");
  const s = new LearningStore(dir);
  assert.equal(s.loaded, "corrupt->priors");
  assert.equal(s.state.outcomes, 0);
  assert.ok(fs.readdirSync(dir).some((f) => f.includes("corrupt")));
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify({ version: 99 }));
  assert.equal(new LearningStore(dir).loaded, "corrupt->priors");
});

test("fixtures never teach", () => {
  const s = new LearningStore(tmp());
  assert.equal(s.recordOutcome({ provenance: "FIXTURE_TABLE", chainMs: 5 }).recorded, false);
  assert.equal(s.state.outcomes, 0);
});

test("router beliefs export/import round-trip", () => {
  const mk = (id) => ({ id, provider: "p", family: "f", tier: "grunt", context: 128000,
    tools: true, latencyMs: 100, unitCost: 1, priorMean: 0.85, priorStrength: 4,
    pacer: { quote: () => ({ feasible: true, cost: 0, minMargin: 1 }) },
    breaker: { available: () => true } });
  const r1 = new Router([mk("a"), mk("b")]);
  r1.observe(r1.models[0], "code", false); r1.observe(r1.models[0], "code", false);
  const exported = r1.exportBeliefs();
  const r2 = new Router([mk("a"), mk("b")]);
  assert.ok(r2.importBeliefs(exported) > 0);
  assert.equal(r2.belief(r2.models[0], "code").mean, r1.belief(r1.models[0], "code").mean);
});

test("stall alpha0 calibration bounds and direction", () => {
  assert.equal(calibrateStallAlpha0({ falseAlarms: 1, confirmed: 1 }), 0.01);
  assert.ok(calibrateStallAlpha0({ falseAlarms: 9, confirmed: 1 }) > 0.01);
  assert.ok(calibrateStallAlpha0({ falseAlarms: 0, confirmed: 20 }) < 0.01);
  assert.ok(calibrateStallAlpha0({ falseAlarms: 100, confirmed: 0 }) <= 0.05);
});

test("offline eval: learned beats static after silent swap, gate records", () => {
  const trajectories = syntheticTrajectories({ seed: 42, steps: 600 });
  const candidate0 = { ...SHIPPED_DEFAULTS, version: 2, alphaUcb: 0.15 };
  const ev = evaluateDefaults({ trajectories, candidate: candidate0 });
  assert.equal(ev.provenance, "FIXTURE_TABLE");
  assert.ok(ev.learned.quality > ev.staticReference.quality,
    `learned ${ev.learned.quality} vs static-ref ${ev.staticReference.quality}`);
  assert.equal(ev.pass, true);
  const store = new LearningStore(tmp());
  const candidate = candidate0;
  const decision = promoteDefaults(store, candidate, ev);
  assert.equal(decision.pass, ev.pass);
  assert.equal(store.state.gateHistory.length, 1);
  if (ev.pass) assert.equal(store.state.defaults.version, 2);
  else assert.equal(store.state.defaults.version, 1);
  // Deterministic: same seed, same numbers.
  const ev2 = evaluateDefaults({ trajectories: syntheticTrajectories({ seed: 42, steps: 600 }), candidate: candidate0 });
  assert.equal(ev2.learned.quality, ev.learned.quality);
});
