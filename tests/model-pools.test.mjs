import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const router = await import("../src/lib/providers/router.ts");
const mr = await import("../src/lib/modelRouter.ts");
const compiler = await import("../src/lib/agentConfigCompiler.ts");
const agent = await import("../src/lib/agent.ts");
const daemon = await import("../public/winkit.mjs");

const profile = (id, models, extra = {}) => ({
  id,
  label: id.toUpperCase(),
  providerId: "openai",
  protocol: "openai-chat",
  authScheme: "bearer",
  baseUrl: "https://api.example.com/v1",
  model: models[0],
  models,
  tierModels: {},
  enabled: true,
  modelStates: {},
  credentialMeta: { hasSecret: true, fingerprint: "f" },
  ...extra,
});

const settingsWith = (profiles, routing, extra = {}) => ({
  ...router.EMPTY_SETTINGS_V2,
  profiles: Object.fromEntries(profiles.map((p) => [p.id, p])),
  routing: { ...router.DEFAULT_ROUTING, ...(routing ?? {}) },
  ...extra,
});

// a = expensive, b = cheap, c = mid.
const pool = [
  { profileId: "a", model: "claude-opus-4-1" },
  { profileId: "b", model: "gemini-2.5-flash" },
  { profileId: "c", model: "gpt-4.1" },
];
const ids = (refs) => refs.map((r) => r.profileId);

/* ───────────── rotation styles ───────────── */

test("ranked keeps the user's priority order and picks the head", () => {
  const { order, cursor } = mr.orderModelPool(pool, "ranked");
  assert.deepEqual(ids(order), ["a", "b", "c"]);
  assert.equal(cursor, 0);
  assert.equal(mr.selectPoolModel(pool, "ranked").ref.profileId, "a");
});

test("round-robin rotates one model per turn and wraps around", () => {
  let cursor = 0;
  const picks = [];
  const cursors = [];
  for (let i = 0; i < 4; i++) {
    const sel = mr.selectPoolModel(pool, "round-robin", { cursor });
    picks.push(sel.ref.profileId);
    cursors.push(sel.cursor);
    cursor = sel.cursor;
  }
  assert.deepEqual(picks, ["a", "b", "c", "a"]);
  assert.deepEqual(cursors, [1, 2, 0, 1]);
  // the full order is the ring starting at the cursor
  assert.deepEqual(ids(mr.orderModelPool(pool, "round-robin", { cursor: 2 }).order), ["c", "a", "b"]);
});

test("random is a deterministic permutation with an injected RNG", () => {
  const seeded = (seed) => {
    let s = seed;
    return () => {
      s = (s * 1103515245 + 12345) % 2147483648;
      return s / 2147483648;
    };
  };
  const a = mr.orderModelPool(pool, "random", { random: seeded(7) });
  const b = mr.orderModelPool(pool, "random", { random: seeded(7) });
  assert.deepEqual(ids(a.order), ids(b.order), "same seed, same order");
  assert.deepEqual([...ids(a.order)].sort(), ["a", "b", "c"], "every model stays in the pool");
});

test("cost-first orders cheapest output price first, then input, with injectable pricing", () => {
  assert.deepEqual(ids(mr.orderModelPool(pool, "cost-first").order), ["b", "c", "a"]);
  const custom = mr.orderModelPool(pool, "cost-first", { price: (ref) => (ref.profileId === "c" ? { input: 0, output: 0 } : { input: 5, output: 5 }) });
  assert.equal(custom.order[0].profileId, "c");
  assert.deepEqual(ids(custom.order).slice(1), ["a", "b"], "ties keep pool order");
});

test("cooling (circuit-open) models are demoted behind ready ones in every style", () => {
  const now = 1_000;
  const health = {
    "a::claude-opus-4-1": { status: "error", cooldownUntil: 9_000 },
    "b::gemini-2.5-flash": { status: "error", cooldownUntil: 5_000 },
  };
  for (const style of mr.ROTATION_STYLES) {
    const { order } = mr.orderModelPool(pool, style, { health, now });
    assert.equal(order[0].profileId, "c", `${style}: only ready model leads`);
    assert.deepEqual(ids(order).slice(-2), ["b", "a"], `${style}: soonest-ready cooling model first`);
  }
});

test("empty pools and empty entries are safe", () => {
  for (const style of mr.ROTATION_STYLES) {
    assert.deepEqual(mr.orderModelPool([], style), { order: [], cursor: 0 });
    assert.equal(mr.selectPoolModel([], style).ref, null);
    assert.deepEqual(mr.orderModelPool([{ profileId: "" }], style).order, []);
  }
});

/* ───────────── pools from live settings ───────────── */

test("pool entries materialize only configured, enabled providers/models", () => {
  const s = settingsWith([
    profile("a", ["a1", "a2"]),
    profile("b", ["b1"], { enabled: false }),
    profile("c", ["c1"], { modelStates: { c1: false } }),
  ]);
  const out = mr.materializePool(s, [{ profileId: "a" }, { profileId: "b" }, { profileId: "c" }, { profileId: "missing" }, { profileId: "a", model: "a2" }]);
  assert.deepEqual(out, [
    { profileId: "a", model: "a1" },
    { profileId: "a", model: "a2" },
  ]);
  assert.deepEqual(mr.availablePoolModels(s).map((r) => r.model), ["a1", "a2"]);
  assert.deepEqual(mr.materializePool(s, undefined), []);
});

test("routing round-trips pools, rotation style and per-pool cursors", () => {
  const routing = { ...router.DEFAULT_ROUTING };
  const stored = { ...routing, ...mr.poolRoutingPatch({ modelPools: { main: pool.slice(0, 2), sub: pool.slice(2) }, rotationStyle: "round-robin" }) };
  const rotation = mr.rotationFromRouting(stored);
  assert.equal(rotation.style, "round-robin");
  assert.deepEqual(ids(rotation.main), ["a", "b"]);
  assert.deepEqual(ids(rotation.sub), ["c"]);
  assert.deepEqual(mr.poolCursorsFromRouting(stored), { main: 0, sub: 0 });

  const advanced = { ...stored, ...mr.poolCursorPatch(stored, { main: 2, sub: 1 }) };
  assert.deepEqual(mr.poolCursorsFromRouting(advanced), { main: 2, sub: 1 });
  assert.equal(mr.poolCursorPatch(advanced, { main: 2, sub: 1 }), null, "unchanged cursors produce no patch");

  const invalid = mr.rotationFromRouting({ ...router.DEFAULT_ROUTING, rotationStyle: "bogus", modelPools: { main: [{ profileId: "" }] } });
  assert.equal(invalid.style, "ranked");
  assert.deepEqual(invalid.main, []);
});

/* ───────────── sub-agent propagation ───────────── */

test("sub-agent env carries the selected model for Claude Code", () => {
  assert.deepEqual(mr.subAgentEnv({ profileId: "b", model: "gemini-2.5-flash" }), { CLAUDE_CODE_SUBAGENT_MODEL: "gemini-2.5-flash" });
  assert.deepEqual(mr.subAgentEnv({ profileId: "b" }), {}, "no model, no env");
  assert.deepEqual(mr.subAgentEnv(null), {});
  // body.env reaches the VM env through the daemon's connector allowlist.
  const forwarded = daemon.planAgentEnv({ CLAUDE_CODE_SUBAGENT_MODEL: "gemini-2.5-flash" });
  assert.deepEqual(forwarded.env, { CLAUDE_CODE_SUBAGENT_MODEL: "gemini-2.5-flash" });
  assert.deepEqual(forwarded.secretEnv, {});
});

test("resolveBrainRoute: main pool rotates and drives the failover order; sub pool rides along", () => {
  const s = settingsWith(
    [profile("a", ["claude-opus-4-1"]), profile("b", ["gemini-2.5-flash"]), profile("c", ["gpt-4.1"])],
    {
      modelPools: { main: [pool[0], pool[1]], sub: [pool[2]] },
      rotationStyle: "round-robin",
      poolCursors: { main: 1, sub: 0 },
    },
  );
  const route = agent.resolveBrainRoute(s, { prompt: "Update the changelog" });
  assert.equal(route.source, "pool");
  assert.equal(route.primary.profileId, "b", "cursor 1 starts the ring at the second model");
  assert.equal(route.rotation, "round-robin");
  assert.equal(route.pool.cursor, 0, "cursor wraps after two models");
  assert.deepEqual(ids(route.candidates), ["b", "a"]);
  assert.deepEqual(ids(route.routing.priority), ["b", "a"]);
  assert.equal(route.routing.role, "worker");
  assert.equal(route.subAgent.ref.model, "gpt-4.1");
  assert.deepEqual(mr.subAgentEnv(route.subAgent.ref), { CLAUDE_CODE_SUBAGENT_MODEL: "gpt-4.1" });

  // An explicit override still wins and keeps the sub-agent pool available.
  const explicit = agent.resolveBrainRoute(s, { prompt: "hi", explicit: { profileId: "c", model: "gpt-4.1" } });
  assert.equal(explicit.source, "override");
  assert.equal(explicit.primary.profileId, "c");
  assert.equal(explicit.pool, null);
  assert.equal(explicit.subAgent.ref.profileId, "c");
});

test("resolveBrainRoute: cost-first picks the cheapest model in the main pool", () => {
  const s = settingsWith(
    [profile("a", ["claude-opus-4-1"]), profile("b", ["gemini-2.5-flash"]), profile("c", ["gpt-4.1"])],
    { modelPools: { main: pool }, rotationStyle: "cost-first" },
  );
  const route = agent.resolveBrainRoute(s, { prompt: "Plan the migration" });
  assert.equal(route.primary.profileId, "b");
  assert.equal(route.role, "architect");
  assert.deepEqual(ids(route.candidates), ["b", "c", "a"]);
});

test("tierRoute ranks a configured main pool ahead of the global active list", () => {
  const s = settingsWith([profile("a", ["claude-opus-4-1"]), profile("b", ["gemini-2.5-flash"]), profile("c", ["gpt-4.1"])], {
    modelPools: { main: [{ profileId: "c", model: "gpt-4.1" }, { profileId: "a", model: "claude-opus-4-1" }] },
    rotationStyle: "ranked",
  });
  const route = mr.tierRoute(s, "worker");
  assert.equal(route.primary.profileId, "c");
  assert.deepEqual(ids(route.candidates).slice(0, 2), ["c", "a"]);
  // Without a pool the compactor still prefers the cheapest active model.
  const plain = settingsWith([profile("a", ["claude-opus-4-1"]), profile("b", ["gemini-2.5-flash"])]);
  assert.equal(mr.tierRoute(plain, "compactor").primary.profileId, "b");
  assert.equal(mr.tierRoute(settingsWith([]), "worker"), null);
});

/* ───────────── compiled plan carries rotation ───────────── */

test("prepareBrainRun compiles the pools + rotation into the runtime plan", async () => {
  const rotation = { style: "random", main: [{ profileId: "a", model: "m1" }], sub: [{ profileId: "b", model: "m2" }] };
  const prepared = await agent.prepareBrainRun({
    prompt: "hello",
    entries: [],
    ctx: [],
    attributes: compiler.DEFAULT_ATTRIBUTES,
    presetId: "balanced",
    budget: 8_000,
    mcpServers: {},
    rotation,
    loadMemories: async () => [],
    loadSkills: async () => [],
    loadLibrary: async () => null,
  });
  assert.equal(prepared.plan.rotation.style, "random");
  assert.deepEqual(prepared.plan.rotation.main, [{ profileId: "a", model: "m1" }]);
  assert.deepEqual(prepared.plan.rotation.sub, [{ profileId: "b", model: "m2" }]);
  assert.ok(prepared.plan.inspectorSummary.some((b) => b.label === "rotation"));
  assert.notEqual(prepared.plan.fingerprint, compiler.compileAgentConfig(compiler.DEFAULT_ATTRIBUTES).fingerprint);
});

test("rotation config normalizes, dedupes and caps each pool", () => {
  const rot = compiler.normalizeModelRotation({ style: "random", main: [{ profileId: "a" }, { profileId: "a" }, { profileId: "b", model: "x" }, { profileId: "" }], sub: "nope" });
  assert.equal(rot.style, "random");
  assert.deepEqual(rot.main, [{ profileId: "a" }, { profileId: "b", model: "x" }]);
  assert.deepEqual(rot.sub, []);
  const many = compiler.normalizeModelRotation({ main: Array.from({ length: 20 }, (_, i) => ({ profileId: "p" + i })) });
  assert.equal(many.main.length, compiler.MAX_POOL_SIZE);
  assert.equal(compiler.normalizeModelRotation({ style: "bogus" }).style, "ranked");
  assert.deepEqual(compiler.normalizeModelRotation(null), compiler.DEFAULT_MODEL_ROTATION);
});
