import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const agent = await import("../src/lib/agent.ts");

const entry = (id, kind, text, extra = {}) => ({ id, kind, tag: kind, text, ...extra });
const ctxItem = (id, kind, label) => ({ id, kind, label, source: "attached" });
const memory = (id, text, extra = {}) => ({ id, bucket: "project_facts", text, pinned: false, supersededAt: null, ...extra });

const entries = [
  entry(1, "user", "Refactor the deploy pipeline"),
  entry(2, "assistant", "I will inspect scripts/deploy.mjs"),
  entry(3, "tool", "read scripts/deploy.mjs", { detail: "exports deploy" }),
  entry(4, "bash", "pnpm test"),
  entry(5, "user", "Now fix the flaky retry"),
  entry(6, "assistant", "Added a bounded backoff"),
];
const ctx = [ctxItem("r1", "repo", "acme/winkit"), ctxItem("f1", "file", "src/lib/agent.ts"), ctxItem("i1", "image", "shot.png")];
const memories = [memory("m1", "Deploys run on Fridays"), memory("m2", "Never commit secrets", { pinned: true }), memory("m3", "old fact", { supersededAt: "2026-01-01T00:00:00Z" })];

const byId = (view, id) => view.stores.find((s) => s.id === id);

test("prefs normalize defensively and collapse auto/default-plane to absence", () => {
  assert.deepEqual(agent.normalizeContextStorePrefs(null), { states: {}, planes: {} });
  assert.deepEqual(agent.normalizeContextStorePrefs("nope"), { states: {}, planes: {} });
  const normalized = agent.normalizeContextStorePrefs({
    states: { longMemory: "pinned", toolHistory: "pruned", files: "auto", bogus: "pinned", images: "sideways" },
    planes: { files: "history", shortMemory: "stm", repos: "nope", bad: "visual" },
  });
  assert.deepEqual(normalized.states, { longMemory: "pinned", toolHistory: "pruned" });
  // shortMemory defaults to stm, files routes away from system
  assert.deepEqual(normalized.planes, { files: "history" });
});

test("applyContextStorePref sets, resets and rejects invalid input", () => {
  let prefs = agent.applyContextStorePref({ states: {}, planes: {} }, "longMemory", { state: "pinned" });
  assert.equal(prefs.states.longMemory, "pinned");
  prefs = agent.applyContextStorePref(prefs, "longMemory", { state: "auto" });
  assert.equal(prefs.states.longMemory, undefined, "auto deletes the entry");
  prefs = agent.applyContextStorePref(prefs, "files", { plane: "history" });
  assert.equal(prefs.planes.files, "history");
  prefs = agent.applyContextStorePref(prefs, "files", { plane: "system" });
  assert.equal(prefs.planes.files, undefined, "default plane deletes the override");
  assert.throws(() => agent.applyContextStorePref(prefs, "longMemory", { state: "sideways" }), /auto, pinned or pruned/);
  assert.throws(() => agent.applyContextStorePref(prefs, "files", { plane: "nope" }), /unknown context plane/);
});

test("buildContextStores groups every context into its typed store with plane budgets", () => {
  const view = agent.buildContextStores({ entries, ctx, memories, budget: 200_000 });
  assert.deepEqual(view.stores.map((s) => s.id), agent.CONTEXT_STORE_IDS);
  assert.equal(view.stores.length, 7);
  assert.equal(byId(view, "conversationHistory").count, 4, "user/assistant turns only");
  assert.equal(byId(view, "toolHistory").count, 2, "tool + bash rows only");
  assert.equal(byId(view, "shortMemory").count, 6, "rolling working set caps at newest 12");
  assert.equal(byId(view, "longMemory").count, 2, "superseded memories are excluded");
  assert.equal(byId(view, "repos").count, 1);
  assert.equal(byId(view, "files").count, 1);
  assert.equal(byId(view, "images").count, 1);
  assert.equal(byId(view, "longMemory").items.find((i) => i.ref === "m2").pinned, true);

  // Plane budgets mirror the daemon 5-plane split.
  const longTerm = byId(view, "longMemory");
  assert.equal(longTerm.plane, "ltm");
  assert.equal(longTerm.budget, Math.floor(200_000 * agent.CONTEXT_PLANE_SHARES.ltm));
  assert.equal(byId(view, "images").plane, "visual");
  assert.equal(byId(view, "toolHistory").plane, "history");
  // history is shared by conversation + tool stores; each shows the plane ceiling.
  assert.equal(byId(view, "conversationHistory").budget, Math.floor(200_000 * agent.CONTEXT_PLANE_SHARES.history));

  assert.equal(view.totalTokens, view.stores.reduce((n, s) => n + s.tokens, 0));
  assert.equal(view.pinned, 0);
  assert.equal(view.pruned, 0);
});

test("routing applies pin/prune and plane overrides to the compiler inputs", () => {
  const prefs = agent.normalizeContextStorePrefs({
    states: { toolHistory: "pruned", conversationHistory: "pruned", longMemory: "pinned", files: "pinned" },
    planes: { images: "system" },
  });
  const view = agent.buildContextStores({ entries, ctx, memories, budget: 100_000, prefs });
  assert.equal(byId(view, "toolHistory").state, "pruned");
  assert.equal(byId(view, "longMemory").state, "pinned");
  assert.equal(byId(view, "images").plane, "system");
  assert.equal(byId(view, "images").budget, Math.floor(100_000 * agent.CONTEXT_PLANE_SHARES.system));

  const routed = agent.routeContextStoreInputs({ entries, ctx, memories }, view);
  // conversationHistory is pruned in this set, so no conversational entry survives.
  assert.equal(routed.entries.length, 0);
  assert.deepEqual(routed.ctx.map((c) => c.kind).sort(), ["file", "image", "repo"], "no ctx kind is pruned");
  assert.deepEqual(routed.pinnedFiles, ["src/lib/agent.ts"]);
  assert.deepEqual(routed.pinnedRules, ["Deploys run on Fridays", "Never commit secrets"]);
  assert.deepEqual(routed.excluded.sort(), ["conversationHistory", "toolHistory"]);

  const prunedMem = agent.buildContextStores({ entries, ctx, memories, budget: 100_000, prefs: { states: { longMemory: "pruned" }, planes: {} } });
  const routedMem = agent.routeContextStoreInputs({ entries, ctx, memories }, prunedMem);
  assert.deepEqual(routedMem.memories, [], "pruned long-term store never reaches the prompt");
  assert.deepEqual(routedMem.pinnedRules, []);
});

test("contextStorePlaneLoad sums the routed stores per plane", () => {
  const view = agent.buildContextStores({ entries, ctx, memories, budget: 120_000 });
  const load = agent.contextStorePlaneLoad(view);
  assert.deepEqual(Object.keys(load).sort(), [...agent.CONTEXT_PLANE_IDS].sort());
  assert.equal(load.history.budget, Math.floor(120_000 * agent.CONTEXT_PLANE_SHARES.history));
  assert.deepEqual(load.history.stores.sort(), ["conversationHistory", "toolHistory"]);
  assert.deepEqual(load.system.stores.sort(), ["files", "repos"]);
  assert.equal(load.visual.stores[0], "images");
  const total = agent.CONTEXT_PLANE_IDS.reduce((n, p) => n + load[p].tokens, 0);
  assert.equal(total, view.totalTokens);
});

test("pruning short-term memory drops only the rolling working set", () => {
  const many = Array.from({ length: 20 }, (_, i) => entry(i + 1, i % 4 === 3 ? "tool" : "user", `step ${i + 1}`));
  const view = agent.buildContextStores({ entries: many, ctx: [], memories: [], budget: 100_000 });
  assert.equal(byId(view, "shortMemory").count, 12, "the working set is the newest 12 entries");
  assert.equal(byId(view, "shortMemory").items.at(-1).id, "stm:20", "newest entry is last");

  const pruned = agent.buildContextStores({ entries: many, ctx: [], memories: [], budget: 100_000, prefs: { states: { shortMemory: "pruned" }, planes: {} } });
  const routed = agent.routeContextStoreInputs({ entries: many }, pruned);
  assert.deepEqual(routed.entries.map((e) => e.id), many.slice(0, 8).map((e) => e.id), "only the newest 12 leave the prompt");
  assert.deepEqual(routed.excluded, ["shortMemory"]);
});

/* ───────────── the send path honours the same board ───────────── */

const compiler = await import("../src/lib/agentConfigCompiler.ts");

const prepare = (storePrefs) =>
  agent.prepareBrainRun({
    prompt: "Refactor the deploy pipeline",
    entries,
    ctx,
    memories,
    attributes: compiler.compileAgentConfig(null).attributes,
    presetId: "balanced",
    budget: 200_000,
    mcpServers: {},
    storePrefs,
    loadMemories: async () => memories,
    loadSkills: async () => [],
    loadLibrary: async () => null,
  });

test("prepareBrainRun prunes stores out of the assembled prompt", async () => {
  const all = await prepare({ states: {}, planes: {} });
  assert.ok(all.brainContext, "context payload compiled");
  assert.match(all.brainContext.text, /pnpm test/, "tool history is in the auto prompt");
  assert.match(all.brainContext.text, /Added a bounded backoff/, "conversation turns are in the auto prompt");

  const noTools = await prepare({ states: { toolHistory: "pruned" }, planes: {} });
  assert.doesNotMatch(noTools.brainContext.text, /pnpm test/, "pruned tool history never reaches the prompt");
  assert.match(noTools.brainContext.text, /Added a bounded backoff/, "conversation survives");

  const noConversation = await prepare({ states: { conversationHistory: "pruned" }, planes: {} });
  assert.doesNotMatch(noConversation.brainContext.text, /Added a bounded backoff/, "pruned conversation never reaches the prompt");
  assert.match(noConversation.brainContext.text, /pnpm test/, "tool history survives");
});

test("prepareBrainRun pins memories and prunes the long-term store", async () => {
  const pinned = await prepare({ states: { longMemory: "pinned" }, planes: {} });
  assert.match(pinned.brainContext.text, /Deploys run on Fridays/, "pinned long-term store forces memories into the protected tier");
  assert.match(pinned.brainContext.text, /Never commit secrets/);

  const pruned = await prepare({ states: { longMemory: "pruned" }, planes: {} });
  assert.doesNotMatch(pruned.brainContext.text, /Deploys run on Fridays/, "pruned long-term store drops memories");
  assert.equal(pruned.brainContext.memories, 0);
});
