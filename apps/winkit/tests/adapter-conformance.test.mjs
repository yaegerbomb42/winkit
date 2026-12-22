/**
 * Step 54 — provider adapter conformance harness.
 *
 * Contract every wire adapter (anthropic, openai-chat, openai-responses,
 * gemini-native) must pass with fixture/mock payloads only: no real keys,
 * no network. Covers request shape + auth placement, streaming (incl.
 * malformed/truncated frames), tool-call mapping, error taxonomy
 * (401/429/5xx bodies must never read as success), and honest-unknown
 * usage. Plus the catalog scorecard over the bundled 330-provider
 * models.dev snapshot: exact counts, honest tiers.
 */
import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const A = await import("../src/lib/providers/adapters.ts");
const daemon = await import("../public/winkit.mjs");
const { adapterScorecard, classifyCatalogProvider, formatScorecardMarkdown } =
  await import("../shared/adapter-conformance.mjs");

const KEY = "fixture-key-not-real";
const req = (over = {}) => ({
  model: "fixture-model",
  system: "be brief",
  messages: [
    { role: "user", content: [{ type: "text", text: "read it" }] },
    { role: "assistant", content: [{ type: "tool_use", id: "call_1", name: "read_file", input: { path: "a.txt" } }] },
    { role: "user", content: [{ type: "tool_result", toolUseId: "call_1", text: "contents", images: [] }] },
  ],
  tools: [{ name: "read_file", description: "read", inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } }],
  stream: true,
  maxTokens: 512,
  ...over,
});
const profile = (authScheme) => ({ baseUrl: "https://api.fixture.example/v1", apiKey: KEY, authScheme });
const keyOccurrences = (spec) =>
  (JSON.stringify(spec.headers).split(KEY).length - 1) + (spec.url.split(KEY).length - 1);

for (const [protocol, adapter] of Object.entries(A.ADAPTERS)) {
  test(`${protocol}: auth key placed exactly once per scheme, never in body`, () => {
    for (const scheme of ["bearer", "header", "query"]) {
      const spec = adapter.buildRequest(req(), profile(scheme));
      assert.equal(keyOccurrences(spec), 1, `${scheme}: key must appear exactly once (url+headers)`);
      assert.ok(!JSON.stringify(spec.body).includes(KEY), `${scheme}: key leaked into body`);
      if (scheme === "query") assert.ok(spec.url.includes("key=" + KEY), "query scheme puts key in url only");
      else assert.ok(!spec.url.includes(KEY), `${scheme}: key must not ride the url`);
    }
    const none = adapter.buildRequest(req(), profile("none"));
    assert.equal(keyOccurrences(none), 0, "none scheme sends no key");
    const models = adapter.listModelsRequest(profile("query"));
    assert.equal(keyOccurrences(models), 1, "listModels query key exactly once");
  });

  test(`${protocol}: request carries model, system, tools and tool history`, () => {
    const spec = adapter.buildRequest(req(), profile("bearer"));
    const body = JSON.stringify(spec.body);
    assert.ok(body.includes("fixture-model") || spec.url.includes("fixture-model"), "model present");
    assert.ok(body.includes("be brief"), "system present");
    assert.ok(body.includes("read_file"), "tool definition/history present");
    assert.equal(spec.method, "POST");
    assert.ok(spec.url.startsWith("https://api.fixture.example"), "url on profile host");
  });

  test(`${protocol}: error bodies (401/429/5xx) never parse as success`, () => {
    for (const [status, message] of [[401, "bad key"], [429, "rate limited"], [502, "upstream down"]]) {
      const events = adapter.parseResponse({ error: { message, type: "x", code: status } });
      assert.deepEqual(events.map((e) => e.type), ["error"], `HTTP ${status} body`);
      assert.ok(events[0].message.includes(message));
      const p = adapter.createStreamParser();
      const streamed = [...p.push(JSON.stringify({ error: { message, code: status } })), ...p.end()];
      assert.ok(streamed.some((e) => e.type === "error"), `streamed ${status}`);
      assert.ok(!streamed.some((e) => e.type === "stop" && e.reason === "end_turn"), `streamed ${status} no fake end_turn`);
    }
  });

  test(`${protocol}: malformed frames ignored, empty truncated stream is an error`, () => {
    const p = adapter.createStreamParser();
    assert.deepEqual(p.push("not json{{"), []);
    assert.deepEqual(p.push(""), []);
    const end = p.end();
    assert.ok(end.some((e) => e.type === "error"), "truncated-before-content must not fake success: " + JSON.stringify(end));
    assert.ok(!end.some((e) => e.type === "stop"), "no stop on truncation");
  });

  test(`${protocol}: parseModels tolerates junk, extracts ids`, () => {
    assert.deepEqual(adapter.parseModels(null), []);
    assert.deepEqual(adapter.parseModels({ data: "nope", models: 42 }), []);
    const ids = adapter.parseModels({
      data: [{ id: "m1" }, { id: "" }, {}],
      models: [{ name: "models/m2" }, { name: "m3" }],
    });
    assert.ok(ids.length >= 1 && ids.every((i) => typeof i === "string" && i), JSON.stringify(ids));
  });
}

test("anthropic: stream text/tool/usage/stop; text block stop is not tool_end", () => {
  const p = A.anthropicAdapter.createStreamParser();
  const ev = [
    ...p.push(JSON.stringify({ type: "message_start", message: { id: "msg1", usage: { input_tokens: 10 } } })),
    ...p.push(JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })),
    ...p.push(JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } })),
    ...p.push(JSON.stringify({ type: "content_block_stop", index: 0 })),
    ...p.push(JSON.stringify({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: "read_file" } })),
    ...p.push(JSON.stringify({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"path":"a"}' } })),
    ...p.push(JSON.stringify({ type: "content_block_stop", index: 1 })),
    ...p.push(JSON.stringify({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 7 } })),
    ...p.end(),
  ];
  assert.equal(ev.filter((e) => e.type === "tool_end").length, 1, "only the tool block ends a tool");
  assert.equal(ev.find((e) => e.type === "tool_start").name, "read_file");
  assert.deepEqual(ev.at(-1), { type: "stop", reason: "tool_use" });
  assert.ok(ev.some((e) => e.type === "usage" && e.outputTokens === 7));
});

test("openai-chat: split tool name/arguments across deltas are preserved", () => {
  const p = A.openaiChatAdapter.createStreamParser();
  const ev = [
    ...p.push(JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "", arguments: "" } }] } }] })),
    ...p.push(JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "read_", arguments: '{"pa' } }] } }] })),
    ...p.push(JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "file", arguments: 'th":"a"}' } }] }, finish_reason: "tool_calls" }] })),
    ...p.push("[DONE]"),
    ...p.end(),
  ];
  const start = ev.find((e) => e.type === "tool_start");
  assert.equal(start.name, "read_file", "name fragments accumulate");
  assert.equal(ev.filter((e) => e.type === "tool_delta").map((e) => e.json).join(""), '{"path":"a"}');
  assert.deepEqual(ev.at(-1), { type: "stop", reason: "tool_use" });
});

test("openai-chat: usage honest-unknown (absent/absurd reads 0, never fabricated)", () => {
  const absent = A.openaiChatAdapter.parseResponse({ choices: [{ message: { content: "x" }, finish_reason: "stop" }] });
  assert.deepEqual(absent.find((e) => e.type === "usage"),
    { type: "usage", inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 });
  const absurd = A.openaiChatAdapter.parseResponse({
    choices: [{ message: { content: "x" }, finish_reason: "stop" }],
    usage: { prompt_tokens: -5, completion_tokens: 1e12 },
  });
  assert.equal(absurd.find((e) => e.type === "usage").outputTokens, 0);
});

test("openai-responses: failed status and stream completion mapping", () => {
  const failed = A.openaiResponsesAdapter.parseResponse(
    { id: "r1", status: "failed", error: { message: "rate limited" }, output: [] });
  assert.deepEqual(failed.map((e) => e.type), ["error"]);
  const p = A.openaiResponsesAdapter.createStreamParser();
  const ev = [
    ...p.push(JSON.stringify({ type: "response.created", response: { id: "r2" } })),
    ...p.push(JSON.stringify({ type: "response.output_text.delta", delta: "hi" })),
    ...p.push(JSON.stringify({ type: "response.completed", response: { usage: { input_tokens: 3, output_tokens: 2 } } })),
    ...p.end(),
  ];
  assert.deepEqual(ev.at(-1), { type: "stop", reason: "end_turn" });
  assert.ok(ev.some((e) => e.type === "usage" && e.inputTokens === 3 && e.outputTokens === 2));
});

test("gemini-native: stream tool call, filtered finish, usage incl thoughts", () => {
  const p = A.geminiNativeAdapter.createStreamParser();
  const ev = [
    ...p.push(JSON.stringify({ candidates: [{ content: { parts: [{ text: "hi" }, { functionCall: { name: "read_file", args: { path: "a" } } }] }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, thoughtsTokenCount: 3 } })),
    ...p.end(),
  ];
  assert.equal(ev.find((e) => e.type === "tool_start").name, "read_file");
  assert.equal(ev.find((e) => e.type === "usage").outputTokens, 5);
  assert.deepEqual(ev.at(-1), { type: "stop", reason: "tool_use" });
  const blocked = A.geminiNativeAdapter.parseResponse({ promptFeedback: { blockReason: "SAFETY" }, candidates: [] });
  assert.deepEqual(blocked.at(-1), { type: "stop", reason: "content_filter" });
});

test("daemon gateway adapters meet the same error/truncation contract", () => {
  for (const [protocol, gw] of Object.entries(daemon.gatewayAdapters)) {
    const events = gw.parseResponse({ error: { message: "bad key", code: 401 } });
    assert.deepEqual(events.map((e) => e.type), ["error"], `${protocol} daemon error body`);
    const p = gw.parser();
    p.push("not json{{");
    const end = p.end();
    assert.ok(end.some((e) => e.type === "error"), `${protocol} daemon truncated stream`);
    assert.ok(!end.some((e) => e.type === "stop"), `${protocol} daemon no fake stop`);
  }
});

test("scorecard: bundled catalog exact counts and honest tiers", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const catalogPath = path.resolve(here, "../../../assets/providers-catalog.json");
  const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
  const card = adapterScorecard(catalog);
  assert.equal(card.providers, 330);
  assert.equal(card.models, 10714);
  const tierProviders = Object.values(card.tiers).reduce((n, t) => n + t.providers, 0);
  const tierModels = Object.values(card.tiers).reduce((n, t) => n + t.models, 0);
  assert.equal(tierProviders, 330, "every provider classified exactly once");
  assert.equal(tierModels, 10714);
  assert.equal(card.tiers["declared-compat"].providers, 289);
  assert.equal(card.tiers["native-anthropic"].providers, 9);
  assert.equal(card.tiers["native-gemini"].providers, 1);
  assert.equal(card.tiers["openai-sdk"].providers, 7);
  assert.equal(card.unclaimedProviders, 24);
  assert.equal(card.adapterCoveredProviders, 306);
  assert.equal(card.metadata.modelsMissingPrice, 446);
  assert.equal(card.metadata.modelsMissingContext, 146);
  assert.equal(card.metadata.providersNoApi, 25);
  assert.equal(card.metadata.providersNonHttpsApi, 5, "4 loopback + 1 template placeholder");
  assert.match(formatScorecardMarkdown(card), /not a live verification/);
  assert.equal(classifyCatalogProvider({ npm: "@ai-sdk/amazon-bedrock" }), "specific-sdk");
  assert.equal(classifyCatalogProvider({}), "specific-sdk");
  assert.deepEqual(adapterScorecard(null).providers, 0);
});
