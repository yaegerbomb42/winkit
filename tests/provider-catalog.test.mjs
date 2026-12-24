import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const detect = await import("../src/lib/providers/detect.ts");
const { PROVIDER_DEFAULTS, catalogProviders, searchProviders, validateKeyEntry, catalogSavePayload, preParseProviderInput } = detect;

const EXPECTED = [
  ["anthropic", "Anthropic"],
  ["openai", "OpenAI"],
  ["gemini", "Google Gemini"],
  ["openrouter", "OpenRouter"],
  ["xai", "xAI (Grok)"],
  ["deepseek", "DeepSeek"],
  ["groq", "Groq"],
  ["zai", "Z.AI"],
  ["cloudflare", "Cloudflare Workers AI"],
  ["cerebras", "Cerebras"],
  ["nvidia", "NVIDIA NIM"],
  ["mistral", "Mistral"],
  ["together", "Together"],
  ["fireworks", "Fireworks"],
  ["cohere", "Cohere"],
  ["vercel", "Vercel AI Gateway"],
  ["bedrock", "AWS Bedrock (Mantle)"],
  ["radium", "Radium"],
  ["ollama", "Ollama (Local)"],
  ["custom", "Custom OpenAI-Compatible"],
];

test("catalog has all 20 providers with valid endpoints and auth", () => {
  const catalog = catalogProviders();
  assert.equal(catalog.length, 20);
  assert.deepEqual(catalog.map((p) => [p.id, p.label]), EXPECTED);
  for (const p of catalog) {
    assert.ok(["anthropic", "openai-chat", "openai-responses", "gemini-native"].includes(p.protocol), p.id);
    assert.ok(["bearer", "header", "query", "none"].includes(p.authScheme), p.id);
    if (p.id !== "custom") assert.match(p.baseUrl, /^https?:\/\//, p.id);
    if (p.id !== "custom" && p.id !== "ollama") assert.ok(p.model, `${p.id} default model`);
  }
  // No duplicate ids anywhere in defaults.
  assert.equal(new Set(PROVIDER_DEFAULTS.map((p) => p.id)).size, PROVIDER_DEFAULTS.length);
});

test("catalog search filters by label and id", () => {
  assert.deepEqual(searchProviders("").length, 20);
  assert.deepEqual(searchProviders("grok").map((p) => p.id), ["xai"]);
  assert.deepEqual(searchProviders("NVIDIA").map((p) => p.id), ["nvidia"]);
  assert.deepEqual(searchProviders("zzz"), []);
});

test("key entry validation: key required except local, custom needs URL + model", () => {
  assert.match(validateKeyEntry("openai", {}), /API key/);
  assert.equal(validateKeyEntry("openai", { apiKey: "sk-test" }), null);
  assert.equal(validateKeyEntry("ollama", {}), null);
  assert.match(validateKeyEntry("custom", { apiKey: "k" }), /base URL/);
  assert.match(validateKeyEntry("custom", { apiKey: "k", baseUrl: "https://example.com/v1" }), /model/);
  assert.equal(validateKeyEntry("custom", { apiKey: "k", baseUrl: "https://example.com/v1", model: "m1" }), null);
});

test("save payload carries catalog defaults, probed models, and the key exactly once", () => {
  const payload = catalogSavePayload("cerebras", { apiKey: " csk-secret " }, ["gpt-oss-120b", "qwen-3.8-27b"]);
  assert.equal(payload.providerId, "cerebras");
  assert.equal(payload.protocol, "openai-chat");
  assert.equal(payload.authScheme, "bearer");
  assert.equal(payload.baseUrl, "https://api.cerebras.ai/v1");
  assert.equal(payload.model, "gpt-oss-120b");
  assert.deepEqual(payload.models, ["gpt-oss-120b", "qwen-3.8-27b"]);
  assert.equal(payload.apiKey, "csk-secret");
  assert.equal(payload.activate, true);

  const local = catalogSavePayload("ollama", {});
  assert.equal(local.authScheme, "none");
  assert.ok(!("apiKey" in local), "no key field for local provider");

  const custom = catalogSavePayload("custom", { apiKey: "k", baseUrl: "https://example.com/v1/", model: "m1" });
  assert.equal(custom.baseUrl, "https://example.com/v1");
  assert.equal(custom.model, "m1");
});

test("paste detection recognizes new provider keys and hosts, redacting secrets", () => {
  for (const [paste, id] of [
    ["csk-abcdefghijklmnopqrstuvwx", "cerebras"],
    ["nvapi-abcdefghijklmnopqrstuvwx", "nvidia"],
    ["fw_abcdefghijklmnopqrstuvwx", "fireworks"],
    ["vck_abcdefghijklmnopqrstuvwx", "vercel"],
    ["curl https://api.deepseek.com/v1/chat/completions", "deepseek"],
    ["curl https://api.mistral.ai/v1/chat/completions", "mistral"],
    ["curl https://api.together.xyz/v1/chat/completions", "together"],
    ["curl https://api.cohere.com/compatibility/v1/chat/completions", "cohere"],
    ["curl https://ai-gateway.vercel.sh/v1/chat/completions", "vercel"],
  ]) {
    const r = preParseProviderInput(paste);
    assert.equal(r.draft.providerId, id, paste);
    assert.ok(!r.redactedInput.includes("abcdefghijklmnopqrstuvwx"), `secret redacted: ${paste}`);
  }
});

test("zai + cloudflare are free catalog entries; cloudflare needs account id", () => {
  const zai = catalogProviders().find((p) => p.id === "zai");
  assert.equal(zai.model, "glm-4.7-flash");
  assert.equal(zai.baseUrl, "https://api.z.ai/api/paas/v4");
  assert.equal(validateKeyEntry("zai", { apiKey: "k" }), null);
  assert.match(validateKeyEntry("cloudflare", { apiKey: "k" }), /account id/);
  assert.equal(validateKeyEntry("cloudflare", { apiKey: "k", accountId: "acct123" }), null);
  const payload = catalogSavePayload("cloudflare", { apiKey: "k", accountId: "acct123" });
  assert.equal(payload.baseUrl, "https://api.cloudflare.com/client/v4/accounts/acct123/ai/v1");
  assert.ok(!payload.baseUrl.includes("{account_id}"), "template never stored unresolved");
  assert.equal(payload.model, "@cf/openai/gpt-oss-120b");
  // paste detection by host
  assert.equal(preParseProviderInput("curl https://api.z.ai/api/paas/v4/chat/completions").draft.providerId, "zai");
  assert.equal(preParseProviderInput("curl https://api.cloudflare.com/client/v4/accounts/x/ai/v1/chat/completions").draft.providerId, "cloudflare");
});

test("base URL normalization never stores URL credentials or query secrets", () => {
  const { normalizeBaseUrl } = detect;
  // Paste path strips these (preParse), but the catalog/custom entry path
  // (catalogSavePayload -> saveProfile) goes through normalizeBaseUrl only:
  // a credentialed or ?key= base URL must not persist in the profile, where
  // it is shown back in the edit form and breaks path appending.
  for (const [input, expected] of [
    ["https://user:SECRET1@proxy.example.com/v1", "https://proxy.example.com/v1"],
    ["https://proxy.example.com/v1?api_key=SECRET2", "https://proxy.example.com/v1"],
    ["https://proxy.example.com/v1/chat/completions?key=SECRET3#frag", "https://proxy.example.com/v1"],
    ["https://proxy.example.com/v1/models?key=SECRET4", "https://proxy.example.com/v1"],
  ]) {
    const out = normalizeBaseUrl(input);
    assert.equal(out, expected, input);
    assert.ok(!out.includes("SECRET"), `secret stripped: ${input}`);
  }
  const payload = catalogSavePayload("custom", { apiKey: "k", baseUrl: "https://user:SECRET5@proxy.example.com/v1?key=SECRET6", model: "m1" });
  assert.equal(payload.baseUrl, "https://proxy.example.com/v1");
  // Cloudflare template placeholder survives normalization unresolved.
  assert.equal(
    normalizeBaseUrl("https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1"),
    "https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1",
  );
});

test("bedrock/radium catalog honesty; github models retired, never saved", async () => {
  const shared = await import("../shared/providers.mjs");
  const byo = await import("../src/lib/providers/byokey.ts");
  assert.equal(shared.FREE_TIER.bedrock.status, "not-free");
  assert.match(shared.FREE_TIER.bedrock.note, /not a free tier/);
  assert.equal(shared.FREE_TIER.radium.status, "trial");
  assert.match(shared.FREE_TIER.radium.note, /\$25 trial credit/);
  assert.equal(shared.FREE_TIER.openrouter.status, "free");
  assert.ok(!shared.FREE_PATHS.some((f) => ["bedrock", "radium", "github-models"].includes(f.providerId)));
  assert.equal(preParseProviderInput("curl https://bedrock-mantle.eu-west-1.api.aws/v1/chat/completions").draft.providerId, "bedrock");
  assert.equal(preParseProviderInput("curl https://api.radium.cloud/v1/chat/completions").draft.providerId, "radium");
  const env = byo.detectByoKeys("AWS_BEARER_TOKEN_BEDROCK=bedrock-test-token-1234567890");
  assert.equal(env.candidates[0].providerId, "bedrock");
  assert.equal(env.candidates[0].model, "openai.gpt-oss-120b");
  const retired = byo.detectByoKeys("ghp_testtoken1234567890 https://models.github.ai/inference/chat/completions");
  assert.equal(retired.candidates.length, 0);
  assert.match(retired.error.action, /fully retired/);
  assert.equal(retired.error.save, false);
});

test("stage B redactedInput: shared-redactor shapes never leak to the extract LLM", () => {
  const A = "A".repeat(30);
  const cases = [
    "pplx-" + A, "ya29." + A, "glpat-" + A, "whsec_" + A, "pk_live_" + A,
    "wks_" + A, "wkr_" + A, "wkt_" + A,
    "https://x.example/cb?refresh_token=" + A,
    "https://x.example/v1?X-Amz-Signature=" + "a".repeat(64),
    "https://x.example/v1?X-Goog-Signature=" + "b".repeat(64),
    "Authorization: Token " + A,
    "Authorization: ApiKey " + A,
    "postgres://user:" + "P".repeat(20) + "@db.example/app",
    "https://" + A + "@api.example/v1",
    '{"cookie":"session=' + A + '"}',
    "session_id: " + A,
    "https://hooks.slack.com/services/T00000000/B00000000/" + A,
  ];
  for (const c of cases) {
    const { redactedInput } = preParseProviderInput("connect this provider " + c);
    assert.ok(!redactedInput.includes(A), "leaked: " + c.slice(0, 40) + " -> " + redactedInput);
    assert.ok(!redactedInput.includes("P".repeat(20)), "leaked password: " + redactedInput);
    assert.ok(!redactedInput.includes("a".repeat(64)), "leaked signature");
    assert.ok(!redactedInput.includes("b".repeat(64)), "leaked signature");
  }
  // Placeholders survive the final sweep intact.
  const ok = preParseProviderInput("OPENAI_API_KEY=sk-" + A + " base https://api.openai.com/v1");
  assert.match(ok.redactedInput, /\{\{SECRET_0\}\}/);
  assert.ok(!ok.redactedInput.includes(A));
});
