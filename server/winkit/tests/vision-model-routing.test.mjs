import test from "node:test";
import assert from "node:assert/strict";

const daemon = await import("../public/winkit.mjs");
const router = await import("../src/lib/providers/router.ts");

// 1x1 PNG and a tiny JPEG header are unnecessary; a PNG header is enough for dimension parsing.
const PNG_1x1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const anthropicBody = () => ({
  model: "mercury-3",
  max_tokens: 100,
  messages: [
    {
      role: "user",
      content: [
        { type: "text", text: "look" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: PNG_1x1 } },
      ],
    },
    { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "computer_observe", input: {} }] },
    {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "t1",
          content: [
            { type: "text", text: "observed" },
            { type: "image", source: { type: "base64", media_type: "image/png", data: PNG_1x1 } },
          ],
        },
      ],
    },
  ],
});

const hasImagePayload = (body) => /image_url|input_image|inlineData|"type":"image"/.test(JSON.stringify(body));

test("vision capability classification: text-only vs vision models", () => {
  for (const m of ["mercury-3", "inception/mercury-3", "mercury-2", "deepseek-chat", "deepseek/deepseek-chat-v3.1", "qwen/qwen3-coder", "codestral-latest", "llama-3.3-70b-versatile", "gpt-oss-120b"]) {
    assert.equal(daemon.isVisionModel(m), false, "daemon text-only " + m);
    assert.equal(router.isVisionModel(m), false, "router text-only " + m);
  }
  for (const m of ["claude-sonnet-4-5", "gpt-4o", "gpt-5", "gemini-2.5-pro", "google/gemini-2.5-flash", "c4ai-aya-vision-32b", "qwen2.5-vl-72b", "pixtral-large-latest"]) {
    assert.equal(daemon.isVisionModel(m), true, "daemon vision " + m);
    assert.equal(router.isVisionModel(m), true, "router vision " + m);
  }
});

test("text-only models get image blocks replaced by a text placeholder, vision models keep images", () => {
  const canonical = daemon.fromAnthropicRequest(anthropicBody(), 100);
  assert.equal(daemon.requestHasImages(canonical), true);
  const stripped = daemon.stripImagesForTextModel(canonical, "mercury-3");
  assert.equal(stripped.replaced, 2);
  assert.equal(daemon.requestHasImages(stripped.req), false);
  const flat = JSON.stringify(stripped.req);
  assert.match(flat, /text-only and cannot see images/);
  assert.match(flat, /1x1 px/);

  const profiles = {
    "openai-chat": { protocol: "openai-chat", baseUrl: "https://api.inceptionlabs.ai/v1", apiKey: "k", model: "mercury-3" },
    "openai-responses": { protocol: "openai-responses", baseUrl: "https://api.openai.com/v1", apiKey: "k", model: "gpt-4o" },
    "gemini-native": { protocol: "gemini-native", baseUrl: "https://generativelanguage.googleapis.com/v1beta", apiKey: "k", model: "gemini-2.5-pro" },
    anthropic: { protocol: "anthropic", baseUrl: "https://api.anthropic.com", apiKey: "k", model: "claude-sonnet-4-5" },
  };
  // Text-only: no image payload on any wire.
  for (const proto of ["openai-chat", "openai-responses", "gemini-native", "anthropic"]) {
    const body = daemon.gatewayAdapters[proto].buildRequest({ ...stripped.req, model: "mercury-3" }, { ...profiles[proto], model: "mercury-3" }, null).body;
    assert.equal(hasImagePayload(body), false, proto + " text-only body has no images");
    assert.match(JSON.stringify(body), /cannot see images/, proto + " placeholder present");
  }
  // Vision-capable: images preserved (openai-chat image_url, responses input_image, gemini inlineData, anthropic image).
  const visionExpect = { "openai-chat": /image_url/, "openai-responses": /input_image/, "gemini-native": /inlineData/, anthropic: /"type":"image"/ };
  for (const [proto, re] of Object.entries(visionExpect)) {
    const body = daemon.gatewayAdapters[proto].buildRequest(canonical, profiles[proto], null).body;
    assert.match(JSON.stringify(body), re, proto + " keeps images for vision model");
  }
});

test("upstream model ids: Inception bare ids, OpenRouter prefixes, foreign slugs never forwarded", () => {
  const inception = { baseUrl: "https://api.inceptionlabs.ai/v1", providerId: "inception", model: "mercury-3" };
  const openrouter = { baseUrl: "https://openrouter.ai/api/v1", providerId: "openrouter", model: "inception/mercury-3" };
  const mistral = { baseUrl: "https://api.mistral.ai/v1", providerId: "mistral", model: "codestral-latest" };
  // Legacy saved ids with the OpenRouter-style prefix are migrated for Inception direct.
  assert.equal(daemon.normalizeUpstreamModelId("inception/mercury-3", inception), "mercury-3");
  assert.equal(daemon.resolveUpstreamModel("inception/mercury-3", inception), "mercury-3");
  assert.equal(daemon.resolveUpstreamModel("mercury-3", inception), "mercury-3");
  // OpenRouter gets the vendor prefix for bare Mercury ids.
  assert.equal(daemon.resolveUpstreamModel("claude-sonnet-4-5", openrouter), "inception/mercury-3");
  assert.equal(daemon.normalizeUpstreamModelId("mercury-3", openrouter), "inception/mercury-3");
  // mercury-decide is not a chat model.
  assert.equal(daemon.normalizeUpstreamModelId("mercury-decide", { ...inception, model: "mercury-decide" }), "mercury-3");
  // The bug: mercury-3 requested, routed to a Mistral candidate -> Mistral's own model.
  assert.equal(daemon.resolveUpstreamModel("mercury-3", mistral), "codestral-latest");
  assert.equal(daemon.resolveUpstreamModel("inception/mercury-3", mistral), "codestral-latest");
  // Claude aliases still map to the candidate model.
  assert.equal(daemon.resolveUpstreamModel("claude-sonnet-4-5", inception), "mercury-3");
  assert.equal(daemon.resolveUpstreamModel("", mistral), "codestral-latest");
  // Matching a requested model to its owning candidate.
  assert.equal(daemon.candidateMatchesRequested("mercury-3", inception), true);
  assert.equal(daemon.candidateMatchesRequested("mercury-3", openrouter), true);
  assert.equal(daemon.candidateMatchesRequested("mercury-3", mistral), false);
  assert.equal(daemon.candidateMatchesRequested("claude-sonnet-4-5", inception), false);
});

test("system prompt tells a text-only model it cannot see images", () => {
  const text = daemon.assembleSystemPrompt({ textOnlyModel: "mercury-3" });
  assert.match(text, /text-only and cannot see screenshots/);
  const vision = daemon.assembleSystemPrompt({});
  assert.doesNotMatch(vision, /text-only and cannot see/);
});
