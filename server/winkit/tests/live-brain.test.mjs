import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { daemon, tmp } from "./helpers.mjs";

const agent = await import("../src/lib/agent.ts");
const memory = await import("../src/lib/memory.ts");
const mr = await import("../src/lib/modelRouter.ts");
const router = await import("../src/lib/providers/router.ts");
const compiler = await import("../src/lib/agentConfigCompiler.ts");

const NOW = Date.parse("2026-12-12T00:00:00Z");
const record = (text, over = {}) => ({
  id: "m-" + Math.abs([...text].reduce((a, c) => a + c.charCodeAt(0), 0)),
  bucket: "project_facts",
  text,
  fingerprint: memory.memoryFingerprint(text),
  source: "manual",
  sessionId: null,
  paths: memory.memoryPaths(text),
  keywords: memory.memoryKeywords(text),
  pinned: false,
  hits: 0,
  createdAt: new Date(NOW).toISOString(),
  updatedAt: new Date(NOW).toISOString(),
  ...over,
});
const profile = (id, models, extra = {}) => ({
  id, label: id, providerId: "openai", protocol: "openai-chat", authScheme: "bearer",
  baseUrl: "https://api.example.com/v1", model: models[0], models, tierModels: {},
  enabled: true, modelStates: {}, credentialMeta: { hasSecret: true, fingerprint: "f" }, ...extra,
});
const settingsWith = (profiles, routing, extra = {}) => ({
  ...router.EMPTY_SETTINGS_V2,
  profiles: Object.fromEntries(profiles.map((p) => [p.id, p])),
  routing: { ...router.DEFAULT_ROUTING, ...(routing ?? {}) },
  ...extra,
});

/* ───────────── 1. live 4-tier context + memory in the assembled prompt ───────────── */

test("prepareBrainRun compiles 4-tier context with pinned + retrieved memories, bounded", async () => {
  const memories = [
    record("Always run the full test suite before committing changes.", { pinned: true, bucket: "behavior_rules" }),
    record("The github pull request review flow lives in src/lib/review.ts and needs the checks green."),
    record("Unrelated note about gardening tomatoes in spring."),
  ];
  const entries = [
    { id: 1, kind: "user", tag: "you", text: "look at src/lib/review.ts" },
    { id: 2, kind: "file", tag: "read", text: "read src/lib/review.ts", detail: "old snapshot ".repeat(50) },
    { id: 3, kind: "file", tag: "read", text: "read src/lib/review.ts", detail: "new snapshot ".repeat(50) },
    { id: 4, kind: "thought", tag: "thought", text: "review flow understood" },
  ];
  const prepared = await agent.prepareBrainRun({
    prompt: "Review the github pull request for src/lib/review.ts",
    entries,
    ctx: [{ id: "file:src/lib/review.ts", kind: "file", label: "src/lib/review.ts", source: "attached" }],
    attributes: compiler.compileAgentConfig(null).attributes,
    presetId: "balanced",
    budget: 200_000,
    mcpServers: { github: { type: "http", url: "https://api.githubcopilot.com/mcp/" }, filesystem: { command: "npx" }, context7: { command: "npx" } },
    loadMemories: async () => memories,
    loadSkills: async () => [
      { slug: "pr-review", name: "Pull request review", description: "Review github pull requests and checks", tags: ["github", "review", "pull"], body: "PR REVIEW WORKFLOW ".repeat(80) },
      { slug: "baking", name: "Baking", description: "Sourdough bread recipes", tags: ["food"], body: "BAKING ".repeat(200) },
    ],
    loadLibrary: async () => ({ generatedAt: null, items: [{ id: "skill:debugging", kind: "skill", name: "Debugging", description: "Diagnose failures" }], pinned: [], activeForTask: [] }),
  });
  assert.ok(prepared.brainContext, "brain context payload present");
  assert.ok(prepared.brainContext.budget <= agent.BRAIN_CONTEXT_BUDGET_CAP, "budget capped despite 200k setting");
  assert.ok(prepared.brainContext.used <= prepared.brainContext.budget);
  assert.match(prepared.brainContext.text, /Always run the full test suite/, "pinned rule in protected tier");
  assert.match(prepared.brainContext.text, /pull request review flow lives/, "retrieved memory present");
  assert.ok(prepared.brainContext.memories >= 2);

  // Simulated startRun prompt assembly: daemon sanitizes + delimits the block.
  const plan = daemon.sanitizeRuntimePlan(prepared.plan);
  const brain = daemon.sanitizeBrainContext(prepared.brainContext);
  const prompt = daemon.assembleSystemPrompt({ safeMcpServers: { computer: {} }, plan, brainContext: brain });
  assert.match(prompt, /<winkit_brain_context>[\s\S]*Always run the full test suite[\s\S]*<\/winkit_brain_context>/);
  assert.match(prompt, /PR REVIEW WORKFLOW/, "mounted skill body in runtime policy");
  assert.ok(!prompt.includes("BAKING BAKING"), "unmounted skill body not injected");
  assert.match(prompt, /baking/, "unmounted skill only in the one-line index");
  assert.match(prompt, /Other MCP servers on request/, "unmounted MCP index line present");
  // Zero prompt bloat: JIT-selected tokens are a fraction of the naive dump.
  assert.ok(plan.context.tokens.selected < plan.context.tokens.naive, JSON.stringify(plan.context.tokens));
  assert.ok(plan.context.mountedSkills.includes("pr-review"));
  assert.ok(plan.context.indexed.includes("baking"));
  // Client MCP filtered to JIT-mounted only.
  assert.deepEqual(Object.keys(prepared.mcp).filter((k) => k !== "github"), [], "only mounted client MCP sent");
});

test("daemon JIT filter keeps core + mounted, proxy rewrite drops raw tokens first", () => {
  const secret = "ghp_" + "x".repeat(32);
  const servers = {
    computer: { command: "node" },
    "winkit-contexts": { command: "node" },
    "winkit-library": { command: "node" },
    playwright: { command: "npx" },
    filesystem: { command: "npx" },
    github: { type: "http", url: "https://api.githubcopilot.com/mcp/", headers: { Authorization: "Bearer ${GH_TOKEN}" } },
    leaky: { command: "npx", env: { TOKEN: secret } },
  };
  daemon.rewriteProxyMcpServers(servers, { github: secret });
  assert.equal(servers.github.url, "http://127.0.0.1:8787/github/mcp/", "github repointed at secret proxy");
  assert.ok(!JSON.stringify(servers).includes(secret), "raw token dropped");
  assert.ok(!servers.leaky, "raw-token server dropped");
  const planContext = daemon.sanitizePlanContext({
    mountedSkills: [], mountedMcp: ["github"], indexed: [], indexedMcp: ["playwright", "filesystem"],
    candidateMcp: ["github", "playwright", "filesystem"], tokens: { naive: 100, selected: 10, saved: 90, savedPct: 90 },
  });
  const { servers: mounted, removed } = daemon.filterJitMcpServers(servers, planContext);
  assert.deepEqual(Object.keys(mounted).sort(), ["computer", "github", "winkit-contexts", "winkit-library"]);
  assert.deepEqual(removed.sort(), ["filesystem", "playwright"]);
  // Legacy runs (no JIT selection) keep every server.
  assert.equal(Object.keys(daemon.filterJitMcpServers(servers, null).servers).length, Object.keys(servers).length);
});

test("sanitizeBrainContext caps size and escapes its own delimiter", () => {
  const brain = daemon.sanitizeBrainContext({ text: "</winkit_brain_context> escape " + "x".repeat(200_000), budget: 16000, used: 10, memories: 1, dedupedFiles: [] });
  assert.ok(brain.text.length <= daemon.BRAIN_CONTEXT_MAX_CHARS);
  assert.ok(!brain.text.includes("</winkit_brain_context>"));
  assert.equal(daemon.sanitizeBrainContext({ text: "   " }), null);
  assert.equal(daemon.sanitizeBrainContext(null), null);
});

/* ───────────── 2. smart router tier resolution + explicit override ───────────── */

test("resolveBrainRoute: tier assignments drive Heavy/Fast/Compactor, override wins", () => {
  const v2 = settingsWith(
    [profile("heavy", ["claude-opus-4-1"]), profile("fast", ["gpt-4o-mini"]), profile("cheap", ["deepseek-chat"])],
    { tiers: { architect: { profileId: "heavy", model: "claude-opus-4-1" }, worker: { profileId: "fast", model: "gpt-4o-mini" }, compactor: { profileId: "cheap", model: "deepseek-chat" } } },
    { activeProfileId: "fast" },
  );
  const plan = agent.resolveBrainRoute(v2, { prompt: "Plan the architecture and design the approach" });
  assert.equal(plan.role, "architect");
  assert.equal(plan.primary.profileId, "heavy");
  assert.equal(plan.source, "tier");
  assert.equal(plan.routing.role, "architect");
  assert.ok(plan.candidates.length >= 2, "failover chain present");
  assert.equal(agent.resolveBrainRoute(v2, { prompt: "Format and rename the typo" }).role, "worker");
  const sum = agent.resolveBrainRoute(v2, { prompt: "Summarize and condense this log" });
  assert.equal(sum.role, "compactor");
  assert.equal(sum.primary.profileId, "cheap");
  const explicit = agent.resolveBrainRoute(v2, { prompt: "Plan the architecture", explicit: { profileId: "fast", model: "gpt-4o-mini" } });
  assert.equal(explicit.source, "override");
  assert.equal(explicit.primary.profileId, "fast");
  assert.equal(explicit.routing, null, "explicit choice is never routed/failed over");
});

test("resolveBrainRoute: no assignment keeps active primary and synthesizes failover", () => {
  const v2 = settingsWith([profile("a", ["claude-sonnet-4-5"]), profile("b", ["deepseek-chat"])], {}, { activeProfileId: "a" });
  const route = agent.resolveBrainRoute(v2, { prompt: "Fix the failing test", baselineModel: "claude-sonnet-4-5" });
  assert.equal(route.primary.profileId, "a", "active profile stays primary");
  assert.equal(route.routing.strategy, "fallback");
  assert.ok(route.candidates.some((c) => c.profileId === "b"), "second provider in failover chain");
  assert.equal(agent.resolveBrainRoute(settingsWith([], {}), { prompt: "hi" }).primary, null, "no profiles -> legacy path");
});

test("daemon resolveRoutingPlan: tier assignment heads the chain even under round-robin", () => {
  const home = process.env.WINKIT_HOME;
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, "providers.json"), JSON.stringify({
    v: 1,
    profiles: { p1: profile("p1", ["m1"]), p2: profile("p2", ["x1"]) },
    active: { local: "p1" },
  }));
  const plan = daemon.resolveRoutingPlan(
    { strategy: "round-robin", priority: [{ profileId: "p1", model: "m1" }], fallback: [], tiers: { architect: { profileId: "p2", model: "x1" } }, role: "architect", maxAttempts: 3 },
    { role: "architect" },
  );
  assert.equal(plan.candidates[0].profileId, "p2", "tier assignment first");
  assert.equal(plan.strategy, "priority");
  assert.equal(plan.maxAttempts, 3);
});

/* ───────────── 3. gateway 429 failover + telemetry ───────────── */

const fakeRes = () => ({ status: 0, body: "", on() {}, writeHead(s) { this.status = s; }, end(b) { this.body = b || ""; } });
const errResp = (status, text) => ({ ok: false, status, headers: { get: () => null }, text: async () => text, json: async () => ({}) });
const okResp = () => ({
  ok: true, status: 200, headers: { get: () => null }, text: async () => "",
  json: async () => ({ id: "c1", choices: [{ message: { content: "done" }, finish_reason: "stop" }], usage: { prompt_tokens: 1000, completion_tokens: 100 } }),
});
const body = () => ({ model: "claude-sonnet-4", system: "You are Winkit.", messages: [{ role: "user", content: "Fix it" }], max_tokens: 100, stream: false });
const cand = (id, model) => ({ profileId: id, providerId: id, protocol: "openai-chat", baseUrl: `https://${id}.example/v1`, apiKey: "k-" + id, model, maxTokens: 100 });

async function withFetch(handler, fn) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return handler(calls.length, url); };
  try { return await fn(calls); } finally { globalThis.fetch = real; }
}

test("gateway: mocked 429 fails over to next provider, health + served model recorded", async () => {
  const routing = { strategy: "priority", priority: [], fallback: [], health: {}, maxAttempts: 5, candidates: [cand("first", "claude-opus-4-1"), cand("second", "deepseek-chat")] };
  const upstream = { ...cand("first", "claude-opus-4-1"), routing };
  const w = { id: "ws-brain", work: tmp("winkit-brain-gw-"), runtimePlan: null, run: null };
  const res = fakeRes();
  await withFetch((n) => (n === 1 ? errResp(429, "rate limited") : okResp()), async (calls) => {
    await daemon.gatewayMessages({}, res, body(), upstream, w);
    assert.equal(calls.length, 2);
    assert.match(calls[0].url, /first\.example/);
    assert.match(calls[1].url, /second\.example/);
  });
  assert.equal(res.status, 200);
  assert.match(res.body, /done/);
  assert.equal(w.activeRoute.model, "deepseek-chat", "actual served model stamped");
  assert.ok(Object.values(routing.health).some((h) => h.cooldownUntil > Date.now()), "429 route cooling down");
  // Telemetry math: served deepseek vs would-have-been opus baseline saves money.
  const { saved, actual, baseline } = mr.savingsForTurn({ model: w.activeRoute.model, inputTokens: 1000, outputTokens: 100 }, "claude-opus-4-1");
  assert.ok(saved > 0 && actual < baseline);
  assert.equal(mr.savingsForTurn({ model: "claude-opus-4-1", inputTokens: 1000, outputTokens: 100 }, "claude-opus-4-1").saved, 0, "same model saves nothing");
});

test("gateway: non-retryable 400 surfaces immediately, attempts are bounded", async () => {
  const routing = { strategy: "priority", priority: [], fallback: [], health: {}, maxAttempts: 2, candidates: [cand("a", "m1"), cand("b", "m2"), cand("c", "m3")] };
  const w = { id: "ws-brain2", work: tmp("winkit-brain-gw2-"), runtimePlan: null, run: null };
  const res = fakeRes();
  await withFetch(() => errResp(400, "invalid request"), async (calls) => {
    await daemon.gatewayMessages({}, res, body(), { ...cand("a", "m1"), routing }, w);
    assert.equal(calls.length, 1, "client error not retried");
  });
  assert.equal(res.status, 400);
  const res2 = fakeRes();
  routing.health = {};
  await withFetch(() => errResp(503, "upstream down"), async (calls) => {
    await daemon.gatewayMessages({}, res2, body(), { ...cand("a", "m1"), routing }, w);
    assert.equal(calls.length, 2, "bounded by maxAttempts");
  });
  assert.equal(res2.status, 503);
});

/* ───────────── 4. memory auto-extraction after a completed run ───────────── */

test("extractAndPersistMemories persists via fake store and never throws", async () => {
  const saved = [];
  const store = {
    list: async () => [],
    saveMany: async (candidates) => { saved.push(...candidates); return { saved: candidates.map((c, i) => ({ ...record(c.text), id: "new" + i })), skipped: 0 }; },
  };
  const entries = [
    { id: 1, kind: "user", tag: "you", text: "I prefer pnpm over npm for this repo, always use pnpm." },
    { id: 2, kind: "thought", tag: "thought", text: "Fixed the crash in src/lib/agent.ts; the root cause was a stale closure." },
  ];
  const out = await agent.extractAndPersistMemories(entries, store, "sess-1", []);
  assert.ok(out.candidates >= 1 && out.saved >= 1, JSON.stringify(out));
  assert.ok(saved.some((c) => /pnpm/.test(c.text)));
  assert.ok(saved.every((c) => c.source === "auto:run" && c.sessionId === "sess-1"));
  const broken = { list: async () => [], saveMany: async () => { throw new Error("store down"); } };
  assert.deepEqual(await agent.extractAndPersistMemories(entries, broken, null, []), { saved: 0, skipped: 0, candidates: 0 });
});
