import test from "node:test";
import assert from "node:assert/strict";

const g = await import("../src/lib/genome.ts");
const archiveMod = await import("../src/lib/evolutionArchive.ts");
const compiler = await import("../src/lib/agentConfigCompiler.ts");
const plane = await import("../src/lib/attributePlane.ts");

const NOW = "2026-01-01T00:00:00.000Z";

const baseGenome = (over = {}) =>
  g.createSeedGenome({
    id: "g-base",
    name: "Base",
    createdAt: NOW,
    ...over,
    chromosomes: {
      providerRouting: {
        rotation: "ranked",
        costCeilingUsdPerMTok: 60,
        visionRoute: "google/gemini-2.5-pro",
        routes: [
          { profileId: "p-openai", providerId: "openai", model: "gpt-4.1", role: "worker" },
          { profileId: "p-anthropic", providerId: "anthropic", model: "claude-sonnet-4-5", role: "architect" },
          { profileId: "p-openrouter", providerId: "openrouter", model: "google/gemini-2.5-pro", role: "compactor" },
        ],
      },
      contextAndCorpus: { modalities: ["text", "image"] },
      ...(over.chromosomes ?? {}),
    },
    traits: over.traits,
  });

/** Applies a per-chromosome patch without dropping the other chromosomes. */
function withChromosomes(genome, patch) {
  const next = g.cloneGenome(genome);
  for (const [chromosomeId, fields] of Object.entries(patch)) Object.assign(next.chromosomes[chromosomeId], fields);
  return next;
}

/** Asserts every chromosome gene and trait allele sits inside its declared bounds. */
function assertSpecBounds(genome) {
  for (const [chromosomeId, spec] of Object.entries(g.CHROMOSOME_SPECS)) {
    const data = genome.chromosomes[chromosomeId];
    for (const [field, fs] of Object.entries(spec)) {
      const value = data[field];
      if (fs.kind === "number") {
        assert.ok(Number.isFinite(value), `${chromosomeId}.${field} is finite`);
        assert.ok(value >= fs.min && value <= fs.max, `${chromosomeId}.${field}=${value} within ${fs.min}..${fs.max}`);
        if (fs.integer) assert.ok(Number.isInteger(value), `${chromosomeId}.${field} is an integer`);
      } else if (fs.kind === "enum") {
        assert.ok(fs.options.includes(value), `${chromosomeId}.${field}=${value} is a known option`);
      } else if (fs.kind === "weighted-map") {
        for (const v of Object.values(value)) assert.ok(Number.isFinite(v) && v >= 0, `${chromosomeId}.${field} weights are non-negative`);
      }
    }
  }
  for (const [key, allele] of Object.entries(genome.traits)) {
    if (allele.kind === "numeric") assert.ok(allele.value >= allele.min && allele.value <= allele.max, `trait ${key} within bounds`);
    if (allele.kind === "enum") assert.ok(allele.options.includes(allele.value), `trait ${key} enum value is valid`);
    if (allele.kind === "weighted-map") for (const v of Object.values(allele.value)) assert.ok(Number.isFinite(v) && v >= 0, `trait ${key} weights are valid`);
  }
}

const anchorGenome = (anchor, id = "seed-" + anchor.id) => {
  const traits = {};
  compiler.ATTRIBUTE_NAMES.forEach((name, i) => {
    traits["attr:" + name.replace(/\s+/g, "-")] = g.numericTrait(anchor.values[i], 0, 100);
  });
  return g.createSeedGenome({ id, name: anchor.label, createdAt: NOW, traits });
};

/* ───────────────────────────── schema & extensibility ───────────────────────────── */

test("a seed genome is valid and carries every chromosome", () => {
  const genome = baseGenome();
  const validation = g.validateGenome(genome);
  assert.equal(validation.ok, true, JSON.stringify(validation.errors));
  assert.deepEqual(Object.keys(genome.chromosomes).sort(), [...g.CHROMOSOME_IDS].sort());
  assert.equal(genome.schemaVersion, 1);
  assert.equal(genome.generation, 0);
  assert.deepEqual(genome.parents, []);
  assertSpecBounds(genome);
});

test("the dynamic trait registry scales past 1,000 typed attributes", () => {
  let genome = baseGenome({ id: "g-big" });
  const start = Object.keys(genome.traits).length;
  for (let i = 0; i < 1000; i++) genome = g.registerTrait(genome, "scale.trait" + i, g.numericTrait(i % 101));
  assert.equal(Object.keys(genome.traits).length, start + 1000);
  assert.equal(g.validateGenome(genome).ok, true);
  // Registry is immutable: the source genome never changed.
  assert.equal(Object.keys(baseGenome().traits).length, start);
  const mutated = g.mutateGenome(genome, { seed: "big", rate: 0.01 });
  assert.equal(g.validateGenome(mutated).ok, true);
  assert.equal(mutated.traits["scale.trait0"].kind, "numeric");
});

/* ───────────────────────────── mutation ───────────────────────────── */

test("mutation stays inside bounds, keeps lineage and is deterministic per seed", () => {
  const parent = baseGenome();
  const ids = new Set();
  for (let i = 0; i < 60; i++) {
    const child = g.mutateGenome(parent, { seed: "mut-" + i, rate: 0.5, now: () => NOW });
    const validation = g.validateGenome(child);
    assert.equal(validation.ok, true, `mut-${i}: ${JSON.stringify(validation.errors)}`);
    assertSpecBounds(child);
    assert.equal(child.generation, 1);
    assert.deepEqual(child.parents, [parent.id]);
    assert.notEqual(child.id, parent.id);
    ids.add(child.id);
  }
  assert.ok(ids.size > 50, "seeds explore distinct genomes");
  assert.deepEqual(g.mutateGenome(parent, { seed: "same" }), g.mutateGenome(parent, { seed: "same" }));
});

test("immune traits are never mutated", () => {
  const parent = g.createSeedGenome({
    id: "g-immune",
    createdAt: NOW,
    traits: { "locked.voice": g.fragmentTrait("Never change me."), "free.score": g.numericTrait(50) },
    chromosomes: { metaMutation: { immuneTraits: ["locked.voice"] } },
  });
  for (let i = 0; i < 25; i++) {
    const child = g.mutateGenome(parent, { seed: "immune-" + i, rate: 1 });
    assert.equal(child.traits["locked.voice"].value, "Never change me.");
  }
});

test("LLM-assisted mutation coerces proposals and discards invalid ones", async () => {
  const parent = baseGenome();
  const assisted = await g.mutateGenomeWithLlm(parent, {
    seed: "llm",
    proposer: async () => ({
      traits: { "llm.focus": 77, "voice.tone": "warm" },
      promptFragment: "When stuck, enumerate three alternatives before choosing.",
      rationale: "explore",
    }),
  });
  assert.equal(assisted.usedLlm, true);
  assert.equal(assisted.genome.traits["llm.focus"].kind, "numeric");
  assert.equal(assisted.genome.traits["llm.focus"].value, 77);
  assert.equal(assisted.genome.traits["voice.tone"].value, "warm");
  assert.ok(Object.values(assisted.genome.traits).some((a) => a.kind === "prompt-fragment" && a.value.includes("three alternatives")));
  assert.equal(g.validateGenome(assisted.genome).ok, true);

  const rejected = await g.mutateGenomeWithLlm(parent, { seed: "llm", proposer: async () => ({ traits: { "bad key with spaces": 5 } }) });
  assert.equal(rejected.usedLlm, false);
  assert.equal(g.validateGenome(rejected.genome).ok, true);
});

/* ───────────────────────────── crossover ───────────────────────────── */

test("crossover keeps both parents, raises generation and stays valid", () => {
  const a = baseGenome({ id: "g-a" });
  const b = g.mutateGenome(a, { seed: "partner", rate: 0.6, now: () => NOW });
  for (let i = 0; i < 12; i++) {
    const child = g.crossoverGenomes(a, b, { seed: "cross-" + i, now: () => NOW });
    assert.equal(g.validateGenome(child).ok, true);
    assertSpecBounds(child);
    assert.equal(child.generation, 2);
    assert.deepEqual(new Set(child.parents), new Set([a.id, b.id]));
    assert.notEqual(child.id, a.id);
    assert.notEqual(child.id, b.id);
    for (const key of Object.keys(child.traits)) assert.ok(key in a.traits || key in b.traits, "traits come from a parent");
  }
  assert.deepEqual(g.crossoverGenomes(a, b, { seed: "x" }), g.crossoverGenomes(a, b, { seed: "x" }));
});

test("genome diffing reports added, removed and changed genes", () => {
  const a = baseGenome({ id: "g-a" });
  const b = g.mutateGenome(a, { seed: "diff", rate: 0.8, now: () => NOW });
  b.traits["brand.new"] = g.enumTrait("x", ["x", "y"]);
  delete b.traits["attention.docs"];
  const diff = g.diffGenomes(a, b);
  assert.ok(diff.length > 0);
  assert.ok(diff.every((d) => ["added", "removed", "changed"].includes(d.kind)));
  assert.ok(diff.some((d) => d.path === "traits.brand.new" && d.kind === "added"));
  assert.ok(diff.some((d) => d.path === "traits.attention.docs" && d.kind === "removed"));
  assert.ok(diff.some((d) => d.path.startsWith("chromosomes.")));
  assert.deepEqual(g.diffGenomes(a, a), []);
});

/* ───────────────────────────── semantic validation ───────────────────────────── */

test("provider slugs never leak across providers", () => {
  assert.equal(g.validateRouteModel("anthropic", "claude-sonnet-4-5").length, 0);
  assert.ok(g.validateRouteModel("anthropic", "mercury-3").some((e) => e.code === "provider-model-mismatch"));
  assert.ok(g.validateRouteModel("openai", "google/gemini-2.5-pro").some((e) => e.code === "foreign-provider-slug"));
  assert.ok(g.validateRouteModel("xai", "gemini-2.5-pro").some((e) => e.code === "provider-model-mismatch"));
  assert.equal(g.validateRouteModel("openrouter", "google/gemini-2.5-pro").length, 0);
  assert.ok(g.validateRouteModel("openrouter", "gemini-2.5-pro").some((e) => e.code === "openrouter-bare-slug"));
  assert.equal(g.validateRouteModel("custom", "local/any-model").length, 0);
});

test("validateGenome rejects cross-provider routes and bad vision routing", () => {
  const badProvider = withChromosomes(baseGenome(), {
    providerRouting: { visionRoute: null, routes: [{ profileId: "p", providerId: "anthropic", model: "mercury-3", role: "worker" }] },
  });
  const v1 = g.validateGenome(badProvider);
  assert.equal(v1.ok, false);
  assert.ok(v1.errors.some((e) => e.code === "provider-model-mismatch"));

  const foreign = withChromosomes(baseGenome(), {
    providerRouting: { visionRoute: null, routes: [{ profileId: "p", providerId: "anthropic", model: "inception/mercury-3", role: "worker" }] },
  });
  assert.ok(g.validateGenome(foreign).errors.some((e) => e.code === "foreign-provider-slug"));

  const imageMercury = withChromosomes(baseGenome(), {
    contextAndCorpus: { modalities: ["text", "image"] },
    providerRouting: { visionRoute: null, routes: [{ profileId: "p", providerId: "inception", model: "mercury-3", role: "worker" }] },
  });
  const v2 = g.validateGenome(imageMercury);
  assert.equal(v2.ok, false);
  assert.ok(v2.errors.some((e) => e.code === "image-modality-text-only-route"));

  const imageWithVision = withChromosomes(imageMercury, {
    providerRouting: {
      visionRoute: "google/gemini-2.5-pro",
      routes: [
        { profileId: "p", providerId: "inception", model: "mercury-3", role: "worker" },
        { profileId: "q", providerId: "openrouter", model: "google/gemini-2.5-pro", role: "architect" },
      ],
    },
  });
  const v3 = g.validateGenome(imageWithVision);
  assert.equal(v3.ok, true, JSON.stringify(v3.errors));
  assert.ok(v3.warnings.some((w) => w.code === "image-modality-text-only-route"));

  const badVision = withChromosomes(imageWithVision, { providerRouting: { visionRoute: "mercury-3" } });
  assert.ok(g.validateGenome(badVision).errors.some((e) => e.code === "text-only-vision-route"));
});

test("raw images are never routed to known text-only models", () => {
  const textOnly = ["mercury-3", "deepseek-chat", "qwen/qwen3-coder", "codestral-latest", "llama-3.3-70b-versatile", "gpt-oss-120b"];
  for (const model of textOnly) {
    const genome = withChromosomes(baseGenome(), {
      contextAndCorpus: { modalities: ["text", "image"] },
      providerRouting: { visionRoute: null, routes: [{ profileId: "p", providerId: "custom", model, role: "worker" }] },
    });
    const validation = g.validateGenome(genome);
    assert.equal(validation.ok, false, model + " must not receive images");
    assert.ok(validation.errors.some((e) => e.code === "image-modality-text-only-route"), model);
  }
});

test("parseGenome repairs what it can and rejects what it cannot", () => {
  const good = g.parseGenome(baseGenome());
  assert.equal(good.validation.ok, true);
  assert.ok(good.genome);
  const outOfBounds = g.parseGenome(withChromosomes(baseGenome(), { cognition: { exploration: 250 } }));
  assert.equal(outOfBounds.genome.chromosomes.cognition.exploration, 100, "clamped on parse");
  assert.equal(g.parseGenome({ nope: true }).genome, null);
});

/* ───────────────────────────── MAP-Elites archive ───────────────────────────── */

test("MAP-Elites keeps one champion per niche and replaces it only with a better genome", () => {
  let archive = archiveMod.createArchive({ resolution: 8 });
  const r1 = archiveMod.recordEvaluation(archive, { genome: baseGenome({ id: "g1" }), fitness: 40, now: NOW });
  assert.equal(r1.outcome, "champion");
  const cell = r1.entry.cell;
  archive = r1.archive;

  const r2 = archiveMod.recordEvaluation(archive, { genome: baseGenome({ id: "g2" }), fitness: 70, now: NOW });
  assert.equal(r2.outcome, "champion");
  assert.equal(r2.replaced.genome.id, "g1");
  assert.equal(r2.archive.cells[cell].genome.id, "g2");
  archive = r2.archive;

  const r3 = archiveMod.recordEvaluation(archive, { genome: baseGenome({ id: "g3" }), fitness: 10, now: NOW });
  assert.notEqual(r3.outcome, "champion");
  assert.equal(r3.archive.cells[cell].genome.id, "g2");
  assert.equal(archiveMod.archiveChampions(r3.archive).length, 1);
});

test("stepping stones survive later champion replacements and are capped", () => {
  const architect = anchorGenome(plane.PLANE_ANCHORS.find((a) => a.id === "architect"));
  const spark = anchorGenome(plane.PLANE_ANCHORS.find((a) => a.id === "spark"), "spark-seed");
  let archive = archiveMod.recordEvaluation(archiveMod.createArchive(), { genome: architect, fitness: 90, now: NOW }).archive;
  archive = archiveMod.recordEvaluation(archive, { genome: spark, fitness: 80, now: NOW }).archive;

  // Same phenotype coordinates as spark, different fingerprint, lower fitness -> stepping stone.
  const sparkLow = { ...g.registerTrait(spark, "variant.marker", g.numericTrait(1)), id: "spark-variant" };
  const low = archiveMod.recordEvaluation(archive, { genome: sparkLow, fitness: 25, now: NOW, noveltyThreshold: 0.01, steppingStoneFloor: 10 });
  assert.equal(low.outcome, "stepping-stone");
  assert.ok(low.archive.steppingStones.some((s) => s.genome.id === sparkLow.id));
  archive = low.archive;

  const balanced = anchorGenome(plane.PLANE_ANCHORS.find((a) => a.id === "balanced"), "balanced-seed");
  archive = archiveMod.recordEvaluation(archive, { genome: balanced, fitness: 95, now: NOW }).archive;
  assert.ok(archive.steppingStones.some((s) => s.genome.id === sparkLow.id), "stepping stone kept after another niche changed");

  // Force-displaced champions accumulate as stones but never exceed the cap.
  let capArchive = archiveMod.createArchive();
  for (let i = 1; i <= 40; i++) {
    const genome = g.registerTrait(baseGenome({ id: "cap-" + i }), "cap.marker", g.numericTrait(i));
    capArchive = archiveMod.recordEvaluation(capArchive, { genome, fitness: i, now: NOW, noveltyThreshold: -1, steppingStoneFloor: 0 }).archive;
  }
  assert.ok(capArchive.steppingStones.length <= archiveMod.MAX_STEPPING_STONES);
  assert.ok(capArchive.steppingStones.length > 0);
});

test("parent selection is deterministic and gives stepping stones real probability", () => {
  const architect = anchorGenome(plane.PLANE_ANCHORS.find((a) => a.id === "architect"));
  const spark = anchorGenome(plane.PLANE_ANCHORS.find((a) => a.id === "spark"), "spark-seed");
  let archive = archiveMod.recordEvaluation(archiveMod.createArchive(), { genome: architect, fitness: 90, now: NOW }).archive;
  archive = archiveMod.recordEvaluation(archive, { genome: spark, fitness: 80, now: NOW }).archive;
  archive = archiveMod.recordEvaluation(archive, { genome: { ...g.registerTrait(spark, "variant.marker", g.numericTrait(2)), id: "spark-variant" }, fitness: 25, now: NOW, noveltyThreshold: 0.01, steppingStoneFloor: 10 }).archive;

  const s1 = archiveMod.selectParents(archive, { count: 3, rng: g.seededRng("parents") });
  const s2 = archiveMod.selectParents(archive, { count: 3, rng: g.seededRng("parents") });
  assert.deepEqual(s1.parents.map((p) => p.genome.id), s2.parents.map((p) => p.genome.id));
  assert.equal(new Set(s1.parents.map((p) => p.genome.id)).size, 3);

  let stoneHits = 0;
  for (let i = 0; i < 200; i++) {
    const sel = archiveMod.selectParents(archive, { count: 1, rng: g.seededRng("stone-" + i) });
    if (sel.parents[0]?.steppingStone) stoneHits++;
  }
  assert.ok(stoneHits > 0, "stepping stones are selectable, not museum pieces");
});

test("promoteChampion moves a stepping stone into its niche", () => {
  const a = anchorGenome(plane.PLANE_ANCHORS.find((x) => x.id === "architect"));
  const b = anchorGenome(plane.PLANE_ANCHORS.find((x) => x.id === "spark"), "spark-seed");
  let archive = archiveMod.recordEvaluation(archiveMod.createArchive(), { genome: a, fitness: 90, now: NOW }).archive;
  archive = archiveMod.recordEvaluation(archive, { genome: b, fitness: 80, now: NOW }).archive;
  const stone = { ...g.registerTrait(b, "variant.marker", g.numericTrait(3)), id: "spark-stone" };
  archive = archiveMod.recordEvaluation(archive, { genome: stone, fitness: 25, now: NOW, noveltyThreshold: 0.01, steppingStoneFloor: 10 }).archive;
  const promoted = archiveMod.promoteChampion(archive, stone.id, { now: NOW });
  const entry = archiveMod.findArchiveEntry(promoted, stone.id);
  assert.ok(entry);
  assert.equal(promoted.cells[entry.cell].genome.id, stone.id);
  assert.ok(!promoted.steppingStones.some((s) => s.genome.id === stone.id));
});

test("2D coordinate blending mixes the nearest champions into a valid genome", () => {
  const seeded = archiveMod.seedArchiveFromAnchors({ now: NOW });
  const blend = archiveMod.blendChampionsAtPoint(seeded, { x: 0.3, y: 0.7 }, { now: () => NOW, seed: "blend" });
  assert.ok(blend);
  assert.ok(blend.contributors.length >= 1);
  const weightSum = blend.contributors.reduce((s, c) => s + c.weight, 0);
  assert.ok(Math.abs(weightSum - 1) < 1e-6);
  assert.equal(g.validateGenome(blend.genome).ok, true);
  assert.equal(blend.genome.parents.length, blend.contributors.length);
  assert.equal(archiveMod.blendChampionsAtPoint(archiveMod.createArchive(), { x: 0.5, y: 0.5 }), null);
});

test("archive serialization round-trips and rejects garbage", () => {
  const seeded = archiveMod.seedArchiveFromAnchors({ now: NOW });
  const restored = archiveMod.deserializeArchive(archiveMod.serializeArchive(seeded));
  assert.ok(restored);
  assert.deepEqual(archiveMod.archiveSummary(restored).stats, archiveMod.archiveSummary(seeded).stats);
  assert.deepEqual(
    archiveMod.archiveSummary(restored).champions.map((c) => c.id),
    archiveMod.archiveSummary(seeded).champions.map((c) => c.id),
  );
  assert.equal(archiveMod.deserializeArchive("{not json"), null);
  assert.equal(archiveMod.deserializeArchive({ version: 99 }), null);
});

/* ───────────────────────────── compiler integration ───────────────────────────── */

test("genome attributes map onto all 12 compiler attributes within 0..100", () => {
  const genome = baseGenome();
  const attrs = compiler.genomeToAttributes(genome);
  assert.deepEqual(Object.keys(attrs).sort(), [...compiler.ATTRIBUTE_NAMES].sort());
  assert.ok(Object.values(attrs).every((v) => v >= 0 && v <= 100));
  assert.equal(compiler.genomeToAttributeValues(genome).length, 12);
  // Explicit attr: trait overrides win.
  const overridden = g.registerTrait(genome, "attr:Speed", g.numericTrait(12, 0, 100));
  assert.equal(compiler.genomeToAttributes(overridden).Speed, 12);
});

test("compileGenomeToRuntimeConfig preserves the 12-attribute base plan", () => {
  const genome = baseGenome();
  const attrs = compiler.genomeToAttributes(genome);
  const basePlan = compiler.compileAgentConfig(attrs);
  const plan = compiler.compileGenomeToRuntimeConfig(genome);
  assert.equal(plan.version, 1);
  assert.equal(plan.fingerprint, basePlan.fingerprint);
  assert.deepEqual(plan.attributes, basePlan.attributes);
  assert.equal(plan.tier.model, basePlan.tier.model);
  assert.equal(plan.sampling.temperature, basePlan.sampling.temperature);
  assert.equal(plan.memory.effectiveContextCap, basePlan.memory.effectiveContextCap);
  assert.equal(plan.genome.id, genome.id);
  assert.equal(plan.genome.fingerprint, g.genomeFingerprint(genome));
  assert.equal(plan.genome.attributes.Speed, attrs.Speed);
  // Existing gradient behavior: same attributes -> same compiled plan, before and after this feature.
  const gradient = Array.from({ length: 12 }, (_, i) => i * 8);
  assert.equal(compiler.compileAgentConfig(gradient).fingerprint, compiler.compileAgentConfig([...gradient]).fingerprint);
  assert.notEqual(compiler.compileAgentConfig(gradient).fingerprint, compiler.compileAgentConfig(gradient.map((v) => 100 - v)).fingerprint);
});

test("genome thinking budget, context cap and guardrails overlay the plan", () => {
  const genome = baseGenome();
  const thinking = withChromosomes(genome, { thinkingBudget: { mode: "fixed", effort: "high", budgetTokens: 12288 } });
  const plan = compiler.compileGenomeToRuntimeConfig(thinking);
  assert.equal(plan.reasoning.enabled, true);
  assert.equal(plan.reasoning.budgetTokens, 12288);
  assert.equal(plan.reasoning.effort, "high");

  const off = withChromosomes(genome, { thinkingBudget: { mode: "off", budgetTokens: 16000 } });
  const offPlan = compiler.compileGenomeToRuntimeConfig(off);
  assert.equal(offPlan.reasoning.enabled, false);
  assert.equal(offPlan.reasoning.budgetTokens, 0);

  const smallCtx = withChromosomes(genome, { contextAndCorpus: { maxContextTokens: 32000 } });
  assert.equal(compiler.compileGenomeToRuntimeConfig(smallCtx).memory.maxContextPerTurn, 32000);
  assert.equal(compiler.compileGenomeToRuntimeConfig(smallCtx, { maxContextTokens: 64000 }).memory.maxContextPerTurn, 64000);

  const readOnly = withChromosomes(genome, { toolPreferences: { riskTolerance: "read-only" } });
  const roPlan = compiler.compileGenomeToRuntimeConfig(readOnly);
  assert.equal(roPlan.hitl.mode, "strict");
  for (const risk of ["write", "execute", "destructive_or_external"]) assert.ok(roPlan.hitl.approvalRequiredFor.includes(risk));
});

test("prompt-fragment traits become runtime directives and genome policy", () => {
  const genome = g.registerTrait(baseGenome(), "voice.checklist", g.fragmentTrait("Always end with a checklist of verified claims."));
  const plan = compiler.compileGenomeToRuntimeConfig(genome);
  assert.ok(plan.runtimePolicy.includes("Always end with a checklist of verified claims."));
  assert.ok(plan.runtimePolicy.includes("<genome_policy>"));
  assert.ok(plan.genome.directives.some((d) => d.text.includes("checklist")));
  assert.ok(plan.directives.some((d) => d.id.startsWith("genome_")));
});

test("genome API persists under .winkit/genomes and activates a session", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-genome-api-"));
  const previous = process.env.WINKIT_HOME;
  process.env.WINKIT_HOME = home;
  try {
    const root = await import("../src/app/api/genomes/route.ts");
    const activate = await import("../src/app/api/genomes/activate/route.ts");
    const req = (p, method = "GET", body) =>
      new Request("http://localhost:3000" + p, { method, headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });

    const seeded = await (await root.POST(req("/api/genomes", "POST", { workspaceId: "default", action: "seed" }))).json();
    assert.equal(seeded.seeded, true);
    assert.ok(seeded.archive.champions.length >= 6);
    assert.ok(fs.existsSync(path.join(home, "workspaces", "default", ".winkit", "genomes", "archive.json")), "archive lives under .winkit/genomes");

    const activated = await (await activate.POST(req("/api/genomes/activate", "POST", { workspaceId: "default", sessionId: "s1", point: { x: 0.4, y: 0.6 } }))).json();
    assert.equal(activated.ok, true);
    assert.equal(activated.source, "blend");
    assert.ok(activated.plan.genome.id);
    assert.ok(activated.plan.reasoning);

    const active = await (await activate.GET(req("/api/genomes/activate?workspaceId=default&sessionId=s1"))).json();
    assert.equal(active.record.sessionId, "s1");
    assert.equal(active.record.genomeId, activated.genomeId);
  } finally {
    if (previous === undefined) delete process.env.WINKIT_HOME;
    else process.env.WINKIT_HOME = previous;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("every seeded anchor compiles to a distinct runtime plan", () => {
  const seeded = archiveMod.seedArchiveFromAnchors({ now: NOW });
  const champions = archiveMod.archiveChampions(seeded);
  assert.ok(champions.length >= 6);
  const fingerprints = new Set(champions.map((c) => compiler.compileGenomeToRuntimeConfig(c.genome).genome.fingerprint));
  assert.equal(fingerprints.size, champions.length);
});
