import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { tmp } from "./helpers.mjs";

const adapters = await import("../src/lib/providers/adapters.ts");
const router = await import("../src/lib/providers/router.ts");
const { probeProfileModels } = await import("../src/lib/providers/probe.ts");
const daemon = await import("../public/winkit.mjs");

// The in-VM MCP reads its workspace from the environment once at require time.
const MCP_WS = tmp("winkit-models-mcp-");
process.env.WINKIT_WORKSPACE = MCP_WS;
const modelsMcp = createRequire(import.meta.url)("../vm/models-mcp.cjs");

const HOME = process.env.WINKIT_HOME;
const profile = (id, models, extra = {}) => ({
  id,
  owner: "local",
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
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...extra,
});
const writeProfiles = (profiles, active = { local: Object.keys(profiles)[0] }) => {
  fs.mkdirSync(HOME, { recursive: true });
  fs.writeFileSync(path.join(HOME, "providers.json"), JSON.stringify({ v: 1, profiles, active }));
};

/* ───────────── translation hardening ───────────── */

test("schemas are cleaned recursively and empty object properties are normalized", () => {
  const dirty = {
    $schema: "http://json-schema.org/draft-07/schema#",
    type: "object",
    properties: {
      q: { $schema: "x", type: "string" },
      nested: { type: "object", properties: { a: { $schema: "y", type: "number" } } },
    },
    definitions: { foo: { $schema: "z", type: "string" } },
    $defs: { bar: { $schema: "w", type: "boolean" } },
  };
  for (const clean of [adapters.cleanJsonSchema, daemon.cleanJsonSchema]) {
    const out = clean(dirty);
    assert.equal(out.$schema, undefined);
    assert.equal(out.properties.q.$schema, undefined);
    assert.equal(out.properties.nested.properties.a.$schema, undefined);
    assert.equal(out.definitions.foo.$schema, undefined);
    assert.equal(out.$defs.bar.$schema, undefined);
    assert.equal(out.properties.nested.type, "object");
  }
  assert.deepEqual(adapters.normalizeToolSchema({ type: "object" }), { type: "object", properties: {} });
  assert.deepEqual(daemon.normalizeToolSchema({ type: "object" }), { type: "object", properties: {} });
  assert.deepEqual(adapters.normalizeToolSchema({ type: "object", properties: { x: { $schema: "s", type: "string" } } }), { type: "object", properties: { x: { type: "string" } } });
});

test("consecutive same-role turns merge and trailing assistant prefill is stripped in TS and daemon", () => {
  const messages = [
    { role: "user", content: [{ type: "text", text: "a" }] },
    { role: "user", content: [{ type: "text", text: "b" }] },
    { role: "assistant", content: [{ type: "text", text: "prefill" }] },
  ];
  for (const impl of [adapters, daemon]) {
    const merged = impl.mergeConsecutiveMessages(messages);
    assert.equal(merged.length, 2);
    assert.equal(merged[0].content[0].text, "a\n\nb");
    const stripped = impl.stripTrailingAssistantPrefill(merged);
    assert.equal(stripped.length, 1, "the prefill turn is dropped");
    assert.equal(stripped[0].role, "user");
    assert.equal(impl.stripTrailingAssistantPrefill([])[0].content[0].text, "Continue.", "an empty conversation still gets a user turn");
    // An assistant turn that carries tool calls is kept, and a user turn is appended after it.
    const withTool = impl.stripTrailingAssistantPrefill([
      { role: "user", content: [{ type: "text", text: "go" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "t", name: "bash", input: {} }] },
    ]);
    assert.equal(withTool.length, 3);
    assert.equal(withTool[1].role, "assistant");
    assert.equal(withTool[2].content[0].text, "Continue.");
    // Assistant tool calls are never merged into a following assistant turn.
    const twoAssistants = impl.mergeConsecutiveMessages([
      { role: "assistant", content: [{ type: "tool_use", id: "t", name: "x", input: {} }] },
      { role: "assistant", content: [{ type: "text", text: "second" }] },
    ]);
    assert.equal(twoAssistants.length, 2);
  }
});

test("openai/gemini adapters harden the request: merged turns, cleaned tools, mapped tool_choice", () => {
  const body = {
    model: "m",
    max_tokens: 10,
    system: "sys",
    messages: [
      { role: "user", content: "hi" },
      { role: "user", content: "there" },
      { role: "assistant", content: "prefill" },
    ],
    tools: [{ name: "t", description: "d", input_schema: { $schema: "http://json-schema.org/draft-07/schema#", type: "object" } }],
    tool_choice: { type: "any" },
  };
  const tsCanonical = adapters.fromAnthropicRequest(body);
  const daemonCanonical = daemon.fromAnthropicRequest(body);
  const tsProfile = { baseUrl: "https://example.com/v1", apiKey: "k", authScheme: "bearer", model: "m" };
  const chat = adapters.openaiChatAdapter.buildRequest(tsCanonical, tsProfile);
  assert.deepEqual(chat.body.messages.map((m) => m.role), ["system", "user"]);
  assert.equal(chat.body.messages[1].content, "hi\n\nthere");
  assert.deepEqual(chat.body.tools[0].function.parameters, { type: "object", properties: {} });
  assert.equal(chat.body.tool_choice, "required");
  const jsChat = daemon.gatewayAdapters["openai-chat"].buildRequest(daemonCanonical, tsProfile, null);
  assert.deepEqual(jsChat.body, chat.body, "daemon chat body matches the TS adapter");

  const gem = adapters.geminiNativeAdapter.buildRequest({ ...tsCanonical, toolChoice: { name: "t" } }, { ...tsProfile, baseUrl: "https://generativelanguage.googleapis.com/v1beta", authScheme: "header" });
  assert.deepEqual(gem.body.toolConfig.functionCallingConfig, { mode: "AUTO", allowedFunctionNames: ["t"] });
  const jsGem = daemon.gatewayAdapters["gemini-native"].buildRequest({ ...daemonCanonical, toolChoice: { name: "t" } }, { ...tsProfile, baseUrl: "https://generativelanguage.googleapis.com/v1beta", authScheme: "header" }, null);
  assert.deepEqual(jsGem.body, gem.body, "daemon gemini body matches the TS adapter");

  const resp = adapters.openaiResponsesAdapter.buildRequest(tsCanonical, tsProfile);
  assert.equal(resp.body.tool_choice, "required");
  const jsResp = daemon.gatewayAdapters["openai-responses"].buildRequest(daemonCanonical, tsProfile, null);
  assert.deepEqual(jsResp.body, resp.body, "daemon responses body matches the TS adapter");
});

test("gemini-native sanitizes Claude-Code-style JSON Schemas into the Gemini Schema subset", () => {
  const claudeCodeStyle = {
    $schema: "http://json-schema.org/draft-07/schema#",
    type: "object",
    additionalProperties: false,
    $defs: {
      location: {
        type: "object",
        additionalProperties: false,
        properties: { path: { type: "string", format: "uri" } },
        required: ["path"],
      },
    },
    properties: {
      path: { type: ["string", "null"], format: "uri", minLength: 1, pattern: "^/", exclusiveMinimum: 0, description: "target" },
      count: { type: "integer", format: "int64", minimum: 0, maximum: 10, default: 1 },
      mode: { const: "fast" },
      choice: { oneOf: [{ type: "string" }, { type: "null" }] },
      nested: { type: "object", properties: {} },
      files: { type: "array" },
      loc: { $ref: "#/$defs/location" },
      tags: { type: "array", items: { type: "string", format: "email" }, uniqueItems: true },
      when: { type: "string", format: "date-time" },
    },
    required: ["path", "count", "missing"],
  };
  const ALLOWED = new Set(["type", "format", "title", "description", "nullable", "enum", "maxItems", "minItems", "properties", "required", "items", "minimum", "maximum", "anyOf"]);
  const assertAllowed = (s) => {
    if (!s || typeof s !== "object") return;
    for (const k of Object.keys(s)) assert.ok(ALLOWED.has(k), "unexpected Gemini Schema key " + k);
    for (const v of Object.values(s.properties || {})) assertAllowed(v);
    if (s.items) assertAllowed(s.items);
    for (const v of s.anyOf || []) assertAllowed(v);
  };
  for (const impl of [adapters, daemon]) {
    const out = impl.cleanGeminiToolParameters(claudeCodeStyle);
    assertAllowed(out);
    assert.equal(out.type, "object");
    assert.equal(out.$schema, undefined);
    assert.equal(out.additionalProperties, undefined);
    assert.equal(out.$defs, undefined);
    assert.deepEqual(out.properties.path, { type: "string", nullable: true, description: "target" });
    assert.deepEqual(out.properties.count, { type: "integer", format: "int64", minimum: 0, maximum: 10 });
    assert.deepEqual(out.properties.mode, { type: "string", enum: ["fast"] });
    assert.deepEqual(out.properties.choice, { type: "string", nullable: true }, "oneOf [T, null] collapses to T + nullable");
    assert.deepEqual(out.properties.nested, { type: "object" }, "empty OBJECT properties are omitted");
    assert.deepEqual(out.properties.files, { type: "array", items: { type: "string" } });
    assert.deepEqual(out.properties.loc, { type: "object", properties: { path: { type: "string" } }, required: ["path"] }, "$ref is inlined");
    assert.deepEqual(out.properties.tags, { type: "array", items: { type: "string" } });
    assert.deepEqual(out.properties.when, { type: "string", format: "date-time" });
    assert.deepEqual(out.required, ["path", "count"], "required only lists existing properties");
  }
  assert.deepEqual(daemon.cleanGeminiToolParameters(claudeCodeStyle), adapters.cleanGeminiToolParameters(claudeCodeStyle));
});

test("gemini-native omits empty OBJECT parameters, guards cyclic $refs and keeps functionCall args plain", () => {
  const cyclic = {
    type: "object",
    $defs: { node: { type: "object", properties: { child: { $ref: "#/$defs/node" }, name: { type: "string" } } } },
    properties: { root: { $ref: "#/$defs/node" } },
    additionalProperties: false,
  };
  for (const impl of [adapters, daemon]) {
    const out = impl.cleanGeminiToolParameters(cyclic);
    assert.deepEqual(out.properties.root.properties.child, { type: "object" }, "cyclic $ref falls back safely");
    assert.deepEqual(out.properties.root.properties.name, { type: "string" });
  }

  const body = {
    model: "gemini-2.5-flash",
    max_tokens: 64,
    messages: [
      { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "bash", input: [1, 2] }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] },
    ],
    tools: [
      { name: "noop", description: "no args", input_schema: { type: "object", additionalProperties: false } },
      { name: "nested", description: "d", input_schema: { $schema: "s", type: "object", properties: { x: { type: ["string", "null"] } }, required: ["x", "gone"], additionalProperties: false } },
    ],
    tool_choice: { type: "tool", name: "nested" },
  };
  const tsProfile = { baseUrl: "https://generativelanguage.googleapis.com/v1beta", apiKey: "k", authScheme: "header", model: "m" };
  const ts = adapters.geminiNativeAdapter.buildRequest(adapters.fromAnthropicRequest(body), tsProfile);
  const js = daemon.gatewayAdapters["gemini-native"].buildRequest(daemon.fromAnthropicRequest(body), tsProfile, null);

  assert.equal(ts.body.tools[0].functionDeclarations[0].parameters, undefined, "empty OBJECT parameters are omitted");
  assert.deepEqual(ts.body.tools[0].functionDeclarations[1].parameters, { type: "object", properties: { x: { type: "string", nullable: true } }, required: ["x"] });
  assert.deepEqual(ts.body.toolConfig.functionCallingConfig, { mode: "AUTO", allowedFunctionNames: ["nested"] });
  assert.deepEqual(ts.body.contents[0].parts[0].functionCall.args, {}, "non-object tool input becomes {}");
  assert.deepEqual(js.body, ts.body, "daemon gemini body matches the TS adapter");
});

test("claude model aliases map to the configured model, tier hints and [1m] variants", () => {
  const p = { model: "mercury-2", tierModels: { fast: "gemini-2.5-flash", frontier: "gpt-5" } };
  const cases = [
    ["claude-sonnet-4-5", "mercury-2"],
    ["claude-haiku-4-5", "gemini-2.5-flash"],
    ["opus[1m]", "gpt-5"],
    ["haiku[1m]", "gemini-2.5-flash"],
    ["sonnet[1m]", "mercury-2"],
    ["my-own-model", "my-own-model"],
    ["", "mercury-2"],
  ];
  for (const [requested, expected] of cases) {
    assert.equal(router.resolveModelAlias(requested, p), expected, "ts " + requested);
    assert.equal(daemon.resolveModelAlias(requested, p), expected, "daemon " + requested);
  }
  // A tier argument only applies when the alias itself carries no family.
  assert.equal(router.resolveModelAlias("claude-3", { model: "m", tierModels: { balanced: "b" } }, "balanced"), "b");
  assert.equal(router.resolveModelAlias("claude-haiku-4-5", { model: "m", tierModels: { balanced: "b", fast: "f" } }, "balanced"), "f");
});

/* ───────────── routing strategies ───────────── */

const settingsWith = (profiles) => ({ ...router.EMPTY_SETTINGS_V2, profiles: Object.fromEntries(profiles.map((p) => [p.id, p])) });

test("priority, fallback, round-robin, random and auto strategies order active models", () => {
  const settings = settingsWith([profile("a", ["a1", "a2"]), profile("b", ["b1"]), profile("c", ["c1"], { enabled: false })]);
  const ref = (profileId, model) => ({ profileId, model });
  const order = (routing, opts = {}) => router.orderModelRefs({ active: router.activeModelRefs(settings), strategy: routing.strategy, priority: routing.priority, fallback: routing.fallback, agentOverride: routing.agentOverride, cursor: routing.roundRobinCursor, ...opts }).order.map(router.routeKey);
  const a1 = router.routeKey(ref("a", "a1"));
  const a2 = router.routeKey(ref("a", "a2"));
  const b1 = router.routeKey(ref("b", "b1"));

  assert.deepEqual(order({ strategy: "priority", priority: [ref("b", "b1"), ref("a", "a2")], fallback: [] }), [b1, a2, a1]);
  assert.deepEqual(order({ strategy: "fallback", priority: [ref("b", "b1")], fallback: [ref("a", "a2")] }), [b1, a2, a1]);
  assert.deepEqual(order({ strategy: "round-robin", priority: [], fallback: [], roundRobinCursor: 0 }), [a1, a2, b1]);
  const rr = router.orderModelRefs({ active: router.activeModelRefs(settings), strategy: "round-robin", cursor: 1 });
  assert.equal(rr.order[0].model, "a2");
  assert.equal(rr.cursor, 2, "round-robin cursor advances");
  assert.deepEqual(order({ strategy: "random", priority: [], fallback: [] }, { random: () => 0 }), [a2, b1, a1]);
  assert.deepEqual(order({ strategy: "auto", priority: [ref("a", "a2")], fallback: [], agentOverride: ref("a", "a1") }), [a1, a2, b1]);

  // Disabled providers and switched-off models are never candidates.
  assert.ok(!order({ strategy: "priority", priority: [], fallback: [] }).includes(router.routeKey(ref("c", "c1"))));
  const noA2 = settingsWith([profile("a", ["a1", "a2"], { modelStates: { a2: false } }), profile("b", ["b1"])]);
  const refs = router.activeModelRefs(noA2).map(router.routeKey);
  assert.ok(refs.includes(router.routeKey(ref("a", "a1"))));
  assert.ok(!refs.includes(a2));
});

test("cooldowns demote failing models, vision requests prefer image-capable models, and empty pools still resolve", () => {
  const settings = settingsWith([profile("a", ["text-model"]), profile("b", ["gemini-2.5-flash"])]);
  const active = router.activeModelRefs(settings);
  const now = 10_000;
  const health = { [router.routeKey({ profileId: "a", model: "text-model" })]: { status: "error", cooldownUntil: now + 5_000, failures: 1 } };
  const cooled = router.orderModelRefs({ active, strategy: "priority", health, now });
  assert.equal(cooled.order[0].profileId, "b", "cooling model goes last");
  assert.equal(cooled.order[1].profileId, "a", "everything is still returned");
  const vision = router.orderModelRefs({ active, strategy: "priority", hasImages: true, vision: (r) => router.isVisionModel(r.model) });
  assert.equal(vision.order[0].model, "gemini-2.5-flash");
  assert.equal(router.selectRoute(settings, { ...router.DEFAULT_ROUTING, strategy: "priority" }, { hasImages: true })?.primary.model, "gemini-2.5-flash");
  assert.equal(router.selectRoute(settingsWith([]), router.DEFAULT_ROUTING), null);
});

test("route outcomes compute escalating cooldowns and clear on success, identically in TS and daemon", () => {
  const run = (impl) => {
    let h = {};
    h = impl.recordRouteOutcome(h, "a::1", { ok: false, status: 429, now: 1_000 });
    const first = h["a::1"].cooldownUntil;
    h = impl.recordRouteOutcome(h, "a::1", { ok: false, status: 500, retryAfterMs: 3_000, now: 2_000 });
    const second = h["a::1"].cooldownUntil;
    h = impl.recordRouteOutcome(h, "a::1", { ok: true, latencyMs: 42, now: 3_000 });
    return { first, second, final: h["a::1"] };
  };
  const ts = run(router);
  const js = run(daemon);
  assert.equal(ts.first, 16_000);
  assert.equal(ts.second, 12_000, "second failure doubles the 5s window");
  assert.equal(ts.final.status, "ok");
  assert.equal(ts.final.cooldownUntil, 0);
  assert.equal(ts.final.latencyMs, 42);
  assert.deepEqual(js, ts, "daemon mirrors the TS cooldown policy");
});

test("configured routing wins over preset routes, but an untouched router keeps preset precedence", () => {
  const mk = (id) => ({ id, label: id, providerId: "openai", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://x", model: id + "-model", models: [id + "-model"], credentialMeta: { hasSecret: true, fingerprint: "f" }, enabled: true, modelStates: {} });
  const s = { ...router.EMPTY_SETTINGS_V2, profiles: { a: mk("a"), b: mk("b") }, activeProfileId: "a", presetRoutes: { flash: { profileId: "b" } } };
  assert.equal(router.resolveProviderRoute(s, { presetId: "flash" }).profileId, "b", "default router never overrides a preset");
  const routed = { ...s, routing: { strategy: "priority", priority: [{ profileId: "a", model: "a-model" }], fallback: [] } };
  assert.equal(router.resolveProviderRoute(routed, { presetId: "flash" }).profileId, "a", "explicit ranking wins");
  assert.equal(router.resolveProviderRoute(routed, { presetId: "flash", override: { profileId: "b" } }).source, "override");
});

test("gateway candidate ordering applies strategy, agent override, vision and cooldowns", () => {
  const cands = [
    { profileId: "a", model: "text-model" },
    { profileId: "b", model: "gemini-2.5-flash" },
    { profileId: "c", model: "m3" },
  ];
  const routing = { strategy: "round-robin", cursor: 1, health: {} };
  assert.deepEqual(daemon.orderGatewayCandidates(cands, routing, 1_000, false).map((c) => c.profileId), ["b", "c", "a"]);
  assert.equal(routing.cursor, 2, "cursor advances across requests");
  routing.strategy = "auto";
  routing.agentOverride = { profileId: "c", model: "m3" };
  assert.equal(daemon.orderGatewayCandidates(cands, routing, 1_000, false)[0].profileId, "c");
  routing.strategy = "priority";
  routing.health = { "a::text-model": { cooldownUntil: 2_000 } };
  assert.equal(daemon.orderGatewayCandidates(cands, routing, 1_000, false).at(-1).profileId, "a", "cooling route goes last");
  assert.equal(daemon.orderGatewayCandidates(cands, routing, 1_000, true)[0].profileId, "b", "image-bearing turns prefer a vision model");
});

/* ───────────── probe ───────────── */

test("probeProfileModels discovers models, measures latency and ranks the fastest working one", async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method || "GET" });
    if ((init.method || "GET") === "GET") return new Response(JSON.stringify({ data: [{ id: "m1" }, { id: "m2" }, { id: "m3" }] }), { status: 200 });
    const model = JSON.parse(init.body).model;
    if (model === "m3") return new Response("nope", { status: 500 });
    // Wide gap: under full-suite parallel load a 40ms/1ms pair can invert.
    await new Promise((r) => setTimeout(r, model === "m1" ? 300 : 1));
    return new Response(JSON.stringify({ choices: [] }), { status: 200 });
  };
  const r = await probeProfileModels({ baseUrl: "http://127.0.0.1:11434/v1", protocol: "openai-chat", apiKey: "k" }, { fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(r.best, "m2");
  assert.equal(r.models[0].id, "m2");
  assert.equal(r.models.find((m) => m.id === "m3").ok, false);
  assert.equal(r.models.find((m) => m.id === "m3").status, 500);
  assert.ok(r.models.every((m) => typeof m.latencyMs === "number"));
  assert.equal(calls.filter((c) => c.method === "POST").length, 3);

  calls.length = 0;
  const listOnly = await probeProfileModels({ baseUrl: "http://127.0.0.1:11434/v1", protocol: "openai-chat", apiKey: "k" }, { fetchImpl, listOnly: true });
  assert.equal(listOnly.ok, true);
  assert.equal(listOnly.models.length, 3);
  assert.equal(calls.filter((c) => c.method === "POST").length, 0, "listOnly never spends tokens");

  const rejected = await probeProfileModels({ baseUrl: "http://127.0.0.1:11434/v1", protocol: "openai-chat", apiKey: "bad" }, { fetchImpl: async () => new Response("{}", { status: 401 }) });
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /credential rejected/);

  const ssrf = await probeProfileModels({ baseUrl: "http://example.com/v1", protocol: "openai-chat" }, { fetchImpl });
  assert.equal(ssrf.ok, false);
  assert.match(ssrf.error, /HTTPS/);
});

/* ───────────── daemon routing plan + agent-managed control ───────────── */

test("resolveRoutingPlan reads host profiles, honours switches and ranks the priority list", () => {
  writeProfiles({
    p1: profile("p1", ["m1", "m2"], { modelStates: { m2: false } }),
    p2: profile("p2", ["x1"]),
    p3: profile("p3", ["z1"], { enabled: false }),
  });
  const plan = daemon.resolveRoutingPlan({ strategy: "priority", priority: [{ profileId: "p2", model: "x1" }], fallback: [] });
  assert.equal(plan.strategy, "priority");
  assert.equal(plan.candidates[0].profileId, "p2");
  assert.ok(!plan.candidates.some((c) => c.model === "m2"), "switched-off model excluded");
  assert.ok(!plan.candidates.some((c) => c.profileId === "p3"), "disabled provider excluded");
  assert.ok(plan.candidates.every((c) => typeof c.apiKey === "string"), "upstream descriptors carry vaulted keys internally");
  assert.equal(plan.candidates.length, 2);
});

test("resolveRoutingPlan resolves every candidate from one profiles+vault snapshot (I/O budget + per-call equivalence)", () => {
  // Hot path (winkit-speed): one plan used to re-read providers.json and fully
  // re-decrypt the vault once per ordered candidate — 49 reads for 8 profiles.
  const ids = ["sp1", "sp2", "sp3", "sp4"];
  const profiles = {};
  for (const id of ids) profiles[id] = profile(id, [id + "-a", id + "-b"]);
  writeProfiles(profiles);
  for (const id of ids) daemon.vaultSet("local", "profile:" + id, "sk-" + id + "-secret");

  const orig = fs.readFileSync;
  const reads = [];
  fs.readFileSync = function (file, ...rest) { reads.push(String(file)); return orig.call(this, file, ...rest); };
  let plan;
  try {
    plan = daemon.resolveRoutingPlan({ strategy: "priority", priority: [], fallback: [] });
  } finally {
    fs.readFileSync = orig;
  }
  assert.equal(plan.candidates.length, ids.length * 2, "two active models per profile");
  assert.equal(reads.filter((f) => f.endsWith("providers.json")).length, 1, "providers.json read exactly once per plan");
  assert.equal(reads.filter((f) => f.endsWith("vault.enc")).length, 1, "vault decrypted exactly once per plan");

  // Equivalence with the unchanged per-call resolver: snapshot resolution may not
  // alter any descriptor field (model override aside — that comes from ordering).
  const strip = ({ model, ...rest }) => rest;
  for (const c of plan.candidates) {
    const naive = daemon.resolveProfileUpstream(c.profileId);
    assert.deepEqual(strip(c), strip(naive), "snapshot candidate equals per-call resolution for " + c.profileId);
    assert.equal(c.apiKey, "sk-" + c.profileId + "-secret", "vaulted key came from the single read");
  }
  assert.deepEqual(plan.candidates.map((c) => c.model), ids.flatMap((id) => [id + "-a", id + "-b"]), "ordering unchanged");

  // Latency: the snapshot plan beats the per-candidate resolution it replaced
  // (same process, same fixture — reads + AES decrypts are the difference).
  // Best of several interleaved rounds: one GC pause on a busy runner must not decide it.
  let planMs = Infinity, naiveMs = Infinity;
  for (let round = 0; round < 7; round++) {
    const t0 = performance.now();
    for (let i = 0; i < 10; i++) daemon.resolveRoutingPlan({ strategy: "priority", priority: [], fallback: [] });
    planMs = Math.min(planMs, performance.now() - t0);
    const t1 = performance.now();
    for (let i = 0; i < 10; i++) for (const id of ids) { daemon.resolveProfileUpstream(id); daemon.resolveProfileUpstream(id); }
    naiveMs = Math.min(naiveMs, performance.now() - t1);
  }
  assert.ok(planMs < naiveMs, `snapshot plan ${planMs.toFixed(2)}ms < per-candidate resolution ${naiveMs.toFixed(2)}ms`);

  // No cross-call caching: a key rotated between plans is visible to the next
  // plan (the gateway's mid-run model-command refresh depends on this).
  daemon.vaultSet("local", "profile:sp1", "sk-sp1-rotated");
  const next = daemon.resolveRoutingPlan({ strategy: "priority", priority: [], fallback: [] });
  assert.equal(next.candidates.find((c) => c.profileId === "sp1").apiKey, "sk-sp1-rotated");
});

test("the models snapshot is secret-free and the MCP command queue switches models and stores keys", () => {
  writeProfiles({ p1: profile("p1", ["m1", "m2"]) });
  const w = {
    work: tmp("winkit-model-ws-"),
    activeRoute: null,
    secrets: { translator: { routing: { strategy: "auto", priority: [], fallback: [], health: {}, candidates: [] } } },
  };
  const snap = daemon.writeModelsSnapshot(w, w.secrets.translator.routing);
  assert.equal(snap.agentManaged, true);
  const raw = fs.readFileSync(path.join(w.work, ".winkit", "models.json"), "utf8");
  assert.ok(!raw.includes("apiKey"), "snapshot never contains secrets");
  assert.equal(JSON.parse(raw).providers[0].models.length, 2);

  const cmdFile = path.join(w.work, ".winkit", "model-command.json");
  fs.writeFileSync(cmdFile, JSON.stringify({ action: "switch", profileId: "p1", model: "m2" }));
  const switched = daemon.applyModelCommand(w);
  assert.equal(switched.ok, true);
  assert.deepEqual(w.secrets.translator.routing.agentOverride, { profileId: "p1", model: "m2" });
  assert.equal(fs.existsSync(cmdFile), false, "command is consumed exactly once");

  const key = "sk-agent-managed-" + "k".repeat(20);
  fs.writeFileSync(cmdFile, JSON.stringify({ action: "set_key", profileId: "p1", apiKey: key }));
  const stored = daemon.applyModelCommand(w);
  assert.equal(stored.ok, true);
  assert.equal(daemon.vaultGet("local", "profile:p1"), key);
  assert.equal(fs.existsSync(cmdFile), false);

  // Unknown profiles never touch the vault.
  fs.writeFileSync(cmdFile, JSON.stringify({ action: "switch", profileId: "nope", model: "x" }));
  const rejected = daemon.applyModelCommand(w);
  assert.equal(rejected.ok, false);

  // Metadata / link-local base URLs are refused for new providers.
  fs.writeFileSync(cmdFile, JSON.stringify({ action: "set_key", baseUrl: "http://169.254.169.254/latest", apiKey: key }));
  assert.equal(daemon.applyModelCommand(w).ok, false);

  // Commands only apply under Auto / Agent-managed routing.
  w.secrets.translator.routing.strategy = "priority";
  fs.writeFileSync(cmdFile, JSON.stringify({ action: "switch", profileId: "p1", model: "m1" }));
  const notAuto = daemon.applyModelCommand(w);
  assert.equal(notAuto.ok, false);
  assert.match(notAuto.error, /not agent-managed/);
});

test("winkit-models MCP lists state and queues valid commands, refusing when not agent-managed", () => {
  fs.mkdirSync(path.join(MCP_WS, ".winkit"), { recursive: true });
  const modelsFile = path.join(MCP_WS, ".winkit", "models.json");
  const commandFile = path.join(MCP_WS, ".winkit", "model-command.json");
  fs.writeFileSync(
    modelsFile,
    JSON.stringify({
      strategy: "auto",
      agentManaged: true,
      activeRoute: { profileId: "p1", model: "m1" },
      providers: [{ profileId: "p1", label: "P1", protocol: "openai-chat", enabled: true, models: [{ id: "m1", active: true, status: "ok", latencyMs: 12 }, { id: "m2", active: true, status: "unknown" }] }],
    }),
  );
  const listed = modelsMcp.listModels({});
  assert.equal(listed.agentManaged, true);
  assert.equal(listed.providers[0].models.length, 2);
  assert.equal(modelsMcp.listModels({ onlyActive: true }).providers[0].models.length, 2);
  const switched = modelsMcp.switchModel({ profileId: "p1", model: "m2", reason: "vision" });
  assert.equal(switched.queued, true);
  const queued = JSON.parse(fs.readFileSync(commandFile, "utf8"));
  assert.equal(queued.action, "switch");
  assert.equal(queued.profileId, "p1");
  assert.equal(queued.model, "m2");
  assert.equal(queued.reason, "vision");
  assert.throws(() => modelsMcp.switchModel({ profileId: "nope" }), /unknown profileId/);
  const keyQueued = modelsMcp.setProviderKey({ profileId: "p1", apiKey: "sk-" + "x".repeat(24) });
  assert.equal(keyQueued.queued, true);
  assert.equal(JSON.parse(fs.readFileSync(commandFile, "utf8")).action, "set_key");
  assert.throws(() => modelsMcp.setProviderKey({ profileId: "p1", apiKey: "short" }), /too short/);
  fs.writeFileSync(modelsFile, JSON.stringify({ strategy: "priority", agentManaged: false, providers: [] }));
  assert.throws(() => modelsMcp.switchModel({ profileId: "p1", model: "m1" }), /not agent-managed/);
  assert.throws(() => modelsMcp.setProviderKey({ apiKey: "sk-" + "x".repeat(24) }), /not agent-managed/);
});

test("adapters: negative/absurd upstream usage reads as unmeasured, never negative or huge", () => {
  const usageOf = (events) => events.find((e) => e.type === "usage");
  // OpenAI-chat shape: -5000 in, 1e20 out previously passed through verbatim.
  assert.deepEqual(
    usageOf(adapters.openaiChatAdapter.parseResponse({
      choices: [{ message: { content: "hi" }, finish_reason: "stop" }],
      usage: { prompt_tokens: -5000, completion_tokens: 1e20 },
    })),
    { type: "usage", inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
  );
  // Gemini shape: negative thoughts previously made output negative (-95).
  assert.deepEqual(
    usageOf(adapters.geminiNativeAdapter.parseResponse({
      candidates: [{ content: { parts: [{ text: "hi" }] }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: -9, candidatesTokenCount: 5, thoughtsTokenCount: -100, cachedContentTokenCount: -3 },
    })),
    { type: "usage", inputTokens: 0, outputTokens: 5, cacheReadTokens: 0 },
  );
  // Plausible counts survive (floored); the Anthropic-format encoder also
  // refuses implausible canonical usage from any other source.
  assert.equal(adapters.usageTokens(1200.9), 1200);
  assert.equal(adapters.usageTokens(adapters.MAX_USAGE_TOKENS), adapters.MAX_USAGE_TOKENS);
  assert.equal(adapters.usageTokens(adapters.MAX_USAGE_TOKENS + 1), 0);
  assert.deepEqual(
    adapters.canonicalToAnthropicMessage(
      [{ type: "text", text: "hi" }, { type: "usage", inputTokens: -5, outputTokens: 1e20 }],
      "m",
    ).usage,
    { input_tokens: 0, output_tokens: 0 },
  );
});
