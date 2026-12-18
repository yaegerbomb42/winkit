import test from "node:test";
import assert from "node:assert/strict";

const engine = await import("../src/lib/contextEngine.ts");
const trajectory = await import("../src/lib/trajectory.ts");
const receipt = await import("../shared/context-receipt.mjs");
const memory = await import("../src/lib/memory.ts");

const NOW = Date.parse("2026-12-15T00:00:00Z");
const daysAgo = (n) => new Date(NOW - n * 86_400_000).toISOString();

const rec = (id, text, over = {}) => ({
  id,
  bucket: "project_facts",
  text,
  fingerprint: memory.memoryFingerprint(text),
  source: "manual",
  sessionId: null,
  paths: memory.memoryPaths(text),
  keywords: memory.memoryKeywords(text),
  pinned: false,
  hits: 0,
  createdAt: daysAgo(1),
  updatedAt: daysAgo(1),
  ...over,
});

/* ───────────── context controls: pin / exclude / edit / weight ───────────── */

test("context controls: weight is clamped to [0.1, 4], invalid weights dropped", () => {
  const c = engine.normalizeContextControls({
    buckets: { memories: { weight: 99 }, rules: { weight: 0 }, goals: { weight: -2 }, pinnedFiles: { weight: "x" } },
  });
  assert.equal(c.buckets.memories.weight, 4, "clamped to max");
  assert.equal(c.buckets.rules.weight, undefined, "zero dropped");
  assert.equal(c.buckets.goals.weight, undefined, "negative dropped");
  assert.equal(c.buckets.pinnedFiles.weight, undefined, "non-numeric dropped");
  const tiny = engine.normalizeContextControls({ buckets: { memories: { weight: 0.01 } } });
  assert.equal(tiny.buckets.memories.weight, 0.1, "clamped to min");
});

test("context controls: disabling the rules bucket removes rules but never the task", () => {
  const c = engine.compilePromptContext({
    budget: 4000,
    task: "keep the task",
    pinnedRules: ["Rule A", "Rule B"],
    controls: { buckets: { rules: { enabled: false } } },
    now: NOW,
  });
  assert.ok(!c.promptText.includes("Rule A"), "rules excluded");
  assert.ok(!c.promptText.includes("Rule B"));
  assert.ok(c.promptText.includes("Task: keep the task"), "the ask itself always stays");
});

test("context controls: exclude and edit by ref on memories and live turns", () => {
  const base = {
    budget: 4000,
    task: "deploy question",
    memories: [rec("m1", "deploy alpha fact"), rec("m2", "deploy beta fact")],
    turns: [
      { id: "t1", role: "user", text: "first turn" },
      { id: "t2", role: "assistant", text: "second turn" },
    ],
    now: NOW,
  };
  const excluded = engine.compilePromptContext({ ...base, controls: { excludedRefs: ["m1", "t1"] } });
  assert.ok(!excluded.promptText.includes("alpha"), "memory ref excluded");
  assert.ok(excluded.promptText.includes("beta"));
  assert.ok(!excluded.promptText.includes("first turn"), "turn ref excluded");
  assert.ok(excluded.promptText.includes("second turn"));

  const edited = engine.compilePromptContext({ ...base, controls: { editedTexts: { m1: "user edited memory", t2: "user edited turn" } } });
  assert.ok(edited.promptText.includes("user edited memory"), "memory edit wins");
  assert.ok(edited.promptText.includes("user edited turn"), "turn edit wins");
  assert.ok(!edited.promptText.includes("deploy alpha"));
  assert.ok(!edited.promptText.includes("second turn"));
  assert.deepEqual(engine.verifyContextIdentity(edited), [], "identity holds after edits");
});

test("context controls: weight shifts the retrieved tier budget and memory tokens", () => {
  // A large pinned rule consumes the protected tier's nominal share so unused
  // capacity does not roll forward and mask the retrieved-tier weight.
  const bigRule = "R".repeat(5600);
  const mems = [
    rec("m1", "deploy pipeline runs on fridays through fly io for all production releases of the web application and its backend services across all regions"),
    rec("m2", "deploy database cluster lives in postgres for all production data of the web application analytics and reporting store across all regions"),
    rec("m3", "deploy encryption uses vault secrets for all production traffic of the web application edge gateway and api layer across all regions"),
    rec("m4", "deploy rollback procedure needs backup snapshots for all production changes of the web application artifact registry across all regions"),
    rec("m5", "deploy notification channel is slack for all production alerts of the web application oncall rotation and status page across all regions"),
    rec("m6", "deploy approval requires two reviewers for all production deploys of the web application security and compliance team across all regions"),
  ];
  const mk = (weight) =>
    engine.compilePromptContext({
      budget: 4000,
      task: "deploy memories please",
      pinnedRules: [bigRule],
      memories: mems,
      controls: { buckets: { memories: { weight } } },
      now: NOW,
    });
  const heavy = mk(4);
  const light = mk(0.1);
  const capOf = (c) => c.tiers.find((t) => t.tier === "retrieved").cap;
  const memTok = (c) => engine.contextBuckets(c).find((b) => b.id === "memories").tokens;
  assert.ok(capOf(heavy) > capOf(light), `weight shifts the tier budget (heavy ${capOf(heavy)} > light ${capOf(light)})`);
  assert.ok(memTok(heavy) > memTok(light), `weight shifts memory tokens (heavy ${memTok(heavy)} > light ${memTok(light)})`);
  assert.ok(heavy.used <= heavy.budget && light.used <= light.budget);
  assert.deepEqual(engine.verifyContextIdentity(heavy), []);
  assert.deepEqual(engine.verifyContextIdentity(light), []);
});

test("context controls: pinned bucket packs first inside its tier under a tight cap", () => {
  const goal = { id: "g1", title: "Ship it", text: "GOAL_TEXT " + "g".repeat(600) };
  const mem = rec("m1", "MEMORY_TEXT deploy " + "m".repeat(600));
  const mk = (controls) =>
    engine.compilePromptContext({ budget: 300, task: "deploy goal", goals: [goal], memories: [mem], controls, now: NOW });

  const unpinned = mk(undefined);
  assert.ok(unpinned.promptText.includes("GOAL_TEXT"), "goals listed first by default");
  assert.ok(!unpinned.promptText.includes("MEMORY_TEXT"), "memory did not fit the tight cap");

  const memPinned = mk({ buckets: { memories: { pinned: true } } });
  assert.ok(memPinned.promptText.includes("MEMORY_TEXT"), "pinned bucket packs first");
  assert.ok(!memPinned.promptText.includes("GOAL_TEXT"), "unpinned goal lost the tight cap");
  assert.deepEqual(engine.verifyContextIdentity(memPinned), []);
});

/* ───────────── trajectory 1:1 with context ───────────── */

const ENTRIES = [
  { id: 1, kind: "user", text: "fix the deploy script" },
  { id: 2, kind: "assistant", text: "I will inspect scripts/deploy.mjs first" },
  { id: 3, kind: "bash", tag: "bash", text: "cat scripts/deploy.mjs", detail: "file content" },
  { id: 4, kind: "error", tag: "bash", text: "boom" },
  { id: 5, kind: "status", text: "" }, // empty entries produce no turn
];

test("trajectory 1:1: every log entry with text maps to exactly one compiler turn", () => {
  const turns = engine.turnsFromEntries(ENTRIES);
  const withText = ENTRIES.filter((e) => [e.text, e.detail].filter(Boolean).join("\n").trim());
  assert.equal(turns.length, withText.length, "one turn per non-empty entry");
  assert.deepEqual(turns.map((t) => t.id), withText.map((e) => `e${e.id}`));
  assert.equal(turns[2].filePath, "scripts/deploy.mjs", "file turns carry their path");
});

test("trajectory 1:1: compiled blocks map bijectively to turns (live + file tiers)", () => {
  const turns = engine.turnsFromEntries(ENTRIES);
  const compiled = engine.compilePromptContext({ budget: 100_000, task: "fix deploy", turns, now: NOW });

  const liveRefs = compiled.blocks.filter((b) => b.tier === "live").map((b) => b.ref);
  const plainTurns = turns.filter((t) => !t.filePath).map((t) => t.id);
  assert.deepEqual([...liveRefs].sort(), [...plainTurns].sort(), "every non-file turn appears exactly once as a live block");
  assert.equal(new Set(liveRefs).size, liveRefs.length, "no duplicate live blocks");

  const fileBlocks = compiled.blocks.filter((b) => b.bucket === "workspaceDiff");
  assert.deepEqual(fileBlocks.map((b) => b.ref), ["scripts/deploy.mjs"], "the file turn appears once, keyed by path");

  const turnIds = new Set(turns.map((t) => t.id));
  assert.ok(liveRefs.every((r) => turnIds.has(r)), "every live block ref resolves to a real turn");
  assert.deepEqual(engine.verifyContextIdentity(compiled), [], "bubble <-> block <-> prompt identity holds");

  const buckets = engine.contextBuckets(compiled);
  assert.equal(buckets.flatMap((b) => b.items).length, compiled.blocks.length, "bubble items are 1:1 with blocks");
});

test("trajectory 1:1 under budget pressure: dropped turns are counted, kept turns stay bijective", () => {
  const turns = engine.turnsFromEntries(ENTRIES);
  const manyTurns = [
    ...turns,
    ...Array.from({ length: 40 }, (_, i) => ({ id: `x${i}`, role: "assistant", text: `filler turn ${i} ` + "z".repeat(300) })),
  ];
  const compiled = engine.compilePromptContext({ budget: 400, task: "fix deploy", turns: manyTurns, now: NOW });
  assert.ok(compiled.used <= 400);
  assert.ok(compiled.droppedTurns > 0, "old turns dropped under pressure");
  const liveRefs = compiled.blocks.filter((b) => b.tier === "live").map((b) => b.ref);
  assert.equal(new Set(liveRefs).size, liveRefs.length, "kept live blocks stay unique");
  const turnIds = new Set(manyTurns.map((t) => t.id));
  assert.ok(liveRefs.every((r) => turnIds.has(r)), "every kept block ref resolves to a turn");
  assert.deepEqual(engine.verifyContextIdentity(compiled), []);
});

test("trajectory 1:1: compiled receipt carries exactly one item per block", () => {
  const turns = engine.turnsFromEntries(ENTRIES);
  const compiled = engine.compilePromptContext({ budget: 100_000, task: "fix deploy", turns, now: NOW });
  const r = engine.receiptForCompiled(compiled, { runId: "run1" });
  assert.equal(r.blocks.length, compiled.blocks.length, "receipt items are 1:1 with blocks");
  assert.equal(new Set(r.blocks.map((b) => b.id)).size, r.blocks.length, "receipt item ids unique");
  assert.equal(r.textDigest, receipt.sha256Hex(compiled.promptText), "digest covers the exact prompt text");
  assert.equal(r.stage, "compiled");
});

test("trajectory reducer stays consistent with the audited entry log", () => {
  const audit = trajectory.auditActionLog(ENTRIES);
  assert.equal(audit.total, ENTRIES.length);
  const turns = engine.turnsFromEntries(ENTRIES);
  assert.equal(turns.length, ENTRIES.filter((e) => e.text || e.detail).length, "context turns cover every audited entry with content");
});
