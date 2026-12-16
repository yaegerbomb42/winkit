import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const daemon = await import("../public/winkit.mjs");
const caps = await import("../shared/model-capabilities.mjs");
const ollama = await import("../src/lib/connectors/ollama.ts");

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const bodyWithImages = (model) => ({
  model, max_tokens: 100, stream: false,
  messages: [
    { role: "user", content: [{ type: "text", text: "Scene s1 [e1] button Save" }, { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } }] },
    { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "computer_observe", input: {} }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "observed scene text" }, { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } }] }] },
  ],
});
const hasImagePayload = (b) => /image_url|input_image|inlineData|"type":"image"|base64/.test(JSON.stringify(b)) && JSON.stringify(b).includes(PNG.slice(0, 24));

test("capability precedence: verified > reported > registry > unknown; explicit negative wins", () => {
  assert.equal(caps.resolveModelCapabilities({ model: "gpt-4o" }).vision, true);
  assert.equal(caps.resolveModelCapabilities({ model: "gpt-4o" }).source, "registry");
  assert.equal(caps.resolveModelCapabilities({ model: "gpt-4o", reported: { vision: false } }).vision, false, "reported negative beats registry");
  assert.equal(caps.resolveModelCapabilities({ model: "gpt-4o", reported: { vision: false }, verified: { vision: true } }).vision, true);
  assert.equal(caps.resolveModelCapabilities({ model: "totally-unknown-9000" }).vision, false);
  assert.equal(caps.resolveModelCapabilities({ model: "totally-unknown-9000" }).source, "unknown");
  assert.equal(caps.resolveModelCapabilities({ model: "unknown-x", reported: { vision: true, toolCalling: true, contextWindow: 32768 } }).contextWindow, 32768);
  assert.equal(caps.perceptionTier(caps.resolveModelCapabilities({ model: "claude-sonnet-4-5" })), "vision-native");
  assert.equal(caps.perceptionTier(caps.resolveModelCapabilities({ model: "gpt-4o" })), "vision-general");
  assert.equal(caps.perceptionTier(caps.resolveModelCapabilities({ model: "mercury-3" })), "text-only");
  // vision denial cascades to native computer-use
  assert.equal(caps.resolveModelCapabilities({ model: "claude-sonnet-4-5", verified: { vision: false } }).nativeComputerUse, false);
});

test("ollama reported metadata maps to descriptor and survives as reported source", () => {
  const parsed = ollama.parseOllamaShow({ capabilities: ["completion", "vision", "tools"], model_info: { "llama.context_length": 131072 }, details: { family: "llama" } });
  const meta = ollama.ollamaCapabilityMeta(parsed);
  const resolved = caps.resolveModelCapabilities({ model: "llama3.3", reported: meta });
  assert.equal(resolved.vision, true, "reported vision beats text-only registry hint");
  assert.equal(resolved.toolCalling, true);
  assert.equal(resolved.contextWindow, 131072);
  assert.equal(resolved.source, "reported");
});

test("tier shape: canonical object, legacy string accepted, sanitize idempotent", () => {
  const fromCompiler = daemon.sanitizeRuntimePlan({ tier: { model: "frontier", tierScore: 80, speedIndex: 40, capabilityIndex: 90 } });
  assert.equal(fromCompiler.tier.model, "frontier");
  assert.equal(fromCompiler.tier.tierScore, 80);
  const fromLegacy = daemon.sanitizeRuntimePlan({ tier: "fast" });
  assert.equal(fromLegacy.tier.model, "fast");
  assert.deepEqual(daemon.sanitizeRuntimePlan(fromCompiler), fromCompiler, "idempotent");
  assert.equal(daemon.sanitizeRuntimePlan({}).tier.model, "balanced");
});

test("nested image stripping preserves scene text at any depth", () => {
  const canonical = daemon.fromAnthropicRequest(bodyWithImages("mercury-3"), 100);
  const stripped = daemon.stripImagesForTextModel(canonical, "mercury-3");
  assert.equal(stripped.replaced, 2);
  assert.equal(daemon.requestHasImages(stripped.req), false);
  assert.match(JSON.stringify(stripped.req), /observed scene text/);
  const deep = daemon.stripImagesForTextModel({ messages: [{ role: "user", content: [{ type: "tool_result", toolUseId: "x", text: "scene", images: [], content: [{ type: "image", image: { mediaType: "image/png", data: PNG } }] }] }] }, "m");
  assert.equal(deep.replaced, 1);
});

const fakeRes = () => ({
  status: 0, body: "", headers: {},
  on() {}, removeListener() {},
  writeHead(s, h) { this.status = s; this.headers = h || {}; },
  write(c) { this.body += typeof c === "string" ? c : Buffer.from(c).toString(); },
  end(b) { if (b) this.body += b; },
});
const okJson = (protocol) => protocol === "gemini-native"
  ? { candidates: [{ content: { parts: [{ text: "done" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2 } }
  : protocol === "openai-responses"
    ? { id: "resp_1", output: [{ type: "message", content: [{ type: "output_text", text: "done" }] }], usage: { input_tokens: 5, output_tokens: 2 } }
    : protocol === "anthropic"
      ? { id: "msg_1", type: "message", role: "assistant", model: "x", content: [{ type: "text", text: "done" }], stop_reason: "end_turn", usage: { input_tokens: 5, output_tokens: 2 } }
      : { id: "chatcmpl-1", choices: [{ message: { content: "done" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 2 } };

async function runGateway({ protocol, model, candExtra = {}, handler }) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-compat-"));
  const w = { id: "ws-compat", work, runtimePlan: null, run: null };
  const upstream = { protocol, baseUrl: "https://provider.example/v1", apiKey: "k", model, maxTokens: 1000, ...candExtra };
  const res = fakeRes();
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return handler ? handler(calls.length) : { ok: true, status: 200, headers: { get: () => null, forEach() {} }, text: async () => "", json: async () => okJson(protocol), body: null }; };
  try { await daemon.gatewayMessages({}, res, bodyWithImages("claude-sonnet-4"), upstream, w); }
  finally { globalThis.fetch = real; }
  return { calls, res, w };
}

test("all four wire protocols: text-only model receives zero image payloads", async () => {
  for (const protocol of ["anthropic", "openai-chat", "openai-responses", "gemini-native"]) {
    const { calls, res } = await runGateway({ protocol, model: "mercury-3" });
    assert.equal(calls.length, 1, protocol);
    assert.equal(hasImagePayload(calls[0].body), false, protocol + " wire must carry no image");
    assert.match(JSON.stringify(calls[0].body), /observed scene text/, protocol + " keeps scene text");
    assert.ok(res.status === 200 || res.body.includes("done"), protocol);
  }
});

test("vision model keeps images; explicit negative metadata strips despite vision name", async () => {
  const vision = await runGateway({ protocol: "openai-chat", model: "gpt-4o" });
  assert.equal(hasImagePayload(vision.calls[0].body), true);
  assert.equal(vision.w.activeRoute.servedModel, "gpt-4o");
  assert.equal(vision.w.activeRoute.requestedModel, "claude-sonnet-4");
  const denied = await runGateway({ protocol: "openai-chat", model: "gpt-4o", candExtra: { verifiedCapabilities: { vision: false } } });
  assert.equal(hasImagePayload(denied.calls[0].body), false, "verified negative wins on the wire");
  assert.equal(denied.w.activeRoute.perceptionTier, "text-only");
});

test("vision→text failover re-resolves capabilities per attempt", async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-compat-"));
  const w = { id: "ws-fo", work, runtimePlan: null, run: null };
  const routing = {
    strategy: "priority", maxAttempts: 5, health: {}, tier: null, role: null, tiers: {},
    candidates: [
      { profileId: "a", protocol: "openai-chat", baseUrl: "https://a.example/v1", apiKey: "k", model: "gpt-4o", tierModels: {} },
      { profileId: "b", protocol: "openai-chat", baseUrl: "https://b.example/v1", apiKey: "k", model: "mercury-3", tierModels: {} },
    ],
  };
  const upstream = { ...routing.candidates[0], maxTokens: 1000, routing };
  const res = fakeRes();
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    if (calls.length === 1) return { ok: false, status: 429, headers: { get: () => null }, text: async () => "rate limited", json: async () => ({}) };
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => "", json: async () => okJson("openai-chat") };
  };
  try { await daemon.gatewayMessages({}, res, bodyWithImages("claude-sonnet-4"), upstream, w); }
  finally { globalThis.fetch = real; }
  assert.equal(calls.length, 2);
  assert.equal(hasImagePayload(calls[0].body), true, "vision attempt keeps images");
  assert.equal(hasImagePayload(calls[1].body), false, "text failover strips images");
  assert.equal(w.activeRoute.servedModel, "mercury-3");
});

test("constrained decision adapter: one JSON only, one correction, then unsupported", async () => {
  assert.equal(caps.parseDesktopDecision("I will click Save now").ok, false, "prose never executes");
  assert.equal(caps.parseDesktopDecision('{"kind":"observe"}').ok, true);
  assert.equal(caps.decisionToToolCall({ kind: "observe" }, "t9").input.include_image, false);
  const step = { version: 1, sceneId: "s1", desktopEpoch: "e1", action: { kind: "activate", target: { ref: "e2" } }, expect: [] };
  assert.equal(caps.decisionToToolCall({ kind: "verified_action", step }, "t9").name, "computer_act");
  let n = 0;
  const recovered = await caps.runDesktopDecisionAdapter({ ask: async () => (++n === 1 ? "sure thing" : '{"kind":"finish","summary":"ok"}') });
  assert.equal(recovered.ok, true); assert.equal(recovered.corrections, 1);
  const dead = await caps.runDesktopDecisionAdapter({ ask: async () => "nope" });
  assert.equal(dead.ok, false); assert.equal(dead.unsupported, true);
});

test("partial SSE stream error is terminal: no success trailer", async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-compat-"));
  const w = { id: "ws-sse", work, runtimePlan: null, run: null };
  const upstream = { protocol: "openai-chat", baseUrl: "https://p.example/v1", apiKey: "k", model: "gpt-4o", maxTokens: 100 };
  const res = fakeRes();
  const real = globalThis.fetch;
  const enc = new TextEncoder();
  let reads = 0;
  globalThis.fetch = async () => ({
    ok: true, status: 200, headers: { get: () => null },
    body: { getReader: () => ({ read: async () => (++reads === 1
      ? { done: false, value: enc.encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n') }
      : (() => { throw new Error("upstream exploded"); })()), cancel: async () => {} }) },
  });
  try { await daemon.gatewayMessages({}, res, { ...bodyWithImages("claude-sonnet-4"), stream: true }, upstream, w); }
  finally { globalThis.fetch = real; }
  assert.match(res.body, /event: error/);
  assert.doesNotMatch(res.body, /message_stop/, "no success trailer after stream error");
});
