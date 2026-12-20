import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.mjs";

// Isolate vault + profiles before importing the host half.
process.env.WINKIT_HOME = tmp("winkit-byokey-");

const { detectByoKeys, classifyProbeFailure, redactSecret } = await import("../src/lib/providers/byokey.ts");
const { connectByoKey } = await import("../src/lib/server/byokey.ts");
const { probeProvider } = await import("../src/lib/providers/probe.ts");
const { listProfiles, getProfile, getProfileSecret } = await import("../src/lib/server/profiles.ts");
const { explainProviderError } = await import("../src/lib/ignition.ts");

const GROQ = "gsk_" + "a".repeat(40);
const ANTHROPIC = "sk-ant-" + "b".repeat(40);
const OPENROUTER = "sk-or-v1-" + "c".repeat(40);
const GEMINI = "AIza" + "d".repeat(35);
const DEEPSEEK = "sk-" + "e".repeat(32);
const OPAQUE = "f".repeat(32); // Mistral/Together/Cohere-style: no prefix

/* ── detect ── */

test("detect: distinctive key prefixes name the provider", () => {
  for (const [key, id] of [[GROQ, "groq"], [ANTHROPIC, "anthropic"], [OPENROUTER, "openrouter"], [GEMINI, "gemini"]]) {
    const r = detectByoKeys(key);
    assert.equal(r.error, null, id);
    assert.equal(r.candidates[0].providerId, id);
    assert.ok(r.candidates[0].baseUrl.startsWith("https://"), id);
    assert.ok(r.candidates[0].model, id);
  }
});

test("detect: env var name beats ambiguous sk- prefix (DeepSeek, not OpenAI)", () => {
  const r = detectByoKeys(`DEEPSEEK_API_KEY=${DEEPSEEK}`);
  assert.equal(r.candidates[0].providerId, "deepseek");
  assert.equal(r.candidates[0].source, "env");
});

test("detect: .env blob with several keys connects all of them", () => {
  const r = detectByoKeys(`GROQ_API_KEY=${GROQ}\nANTHROPIC_API_KEY=${ANTHROPIC}\nOTHER=1`);
  assert.deepEqual(r.candidates.map((c) => c.providerId), ["groq", "anthropic"]);
});

test("detect: endpoint URL names providers whose keys have no prefix", () => {
  const pasted = detectByoKeys(`${OPAQUE} https://api.mistral.ai/v1`);
  assert.equal(pasted.error, null);
  assert.equal(pasted.candidates[0].providerId, "mistral");
  assert.equal(pasted.candidates[0].source, "url");

  const field = detectByoKeys(OPAQUE, { endpoint: "https://api.deepseek.com/v1" });
  assert.equal(field.candidates[0].providerId, "deepseek");

  const custom = detectByoKeys(OPAQUE, { endpoint: "https://llm.example.com/v1", model: "my-model" });
  assert.equal(custom.candidates[0].providerId, "custom");
  assert.equal(custom.candidates[0].model, "my-model");
  assert.equal(custom.candidates[0].needsEndpoint, false);
});

test("detect: curl example extracts key + endpoint", () => {
  const r = detectByoKeys(
    `curl https://api.groq.com/openai/v1/chat/completions -H "Authorization: Bearer ${GROQ}" -d '{"model":"llama-3.3-70b-versatile"}'`,
  );
  assert.equal(r.candidates[0].providerId, "groq");
  assert.equal(r.candidates[0].apiKey, GROQ);
});

test("detect: invalid formats get clean next-step errors, no candidates saved", () => {
  for (const bad of ["", "hello world this is not a key", "GROQ_API_KEY=your-key-here", "https://example.com/docs"]) {
    const r = detectByoKeys(bad);
    assert.equal(r.candidates.length, 0, JSON.stringify(bad));
    assert.equal(r.error.kind, "invalid-format", JSON.stringify(bad));
    assert.equal(r.error.save, false);
    assert.ok(r.error.action.length > 10);
  }
  const truncated = detectByoKeys("gsk_short");
  assert.equal(truncated.error.kind, "invalid-format");
  assert.match(truncated.error.action, /truncated/);
});

test("detect: opaque key without endpoint asks for the endpoint", () => {
  const r = detectByoKeys(OPAQUE);
  assert.equal(r.error.kind, "unknown-provider");
  assert.match(r.error.action, /endpoint URL/);
  assert.equal(r.error.save, false);
});

test("detect: explicit provider pick validates format and custom requirements", () => {
  assert.equal(detectByoKeys(GROQ, { providerId: "groq" }).candidates[0].providerId, "groq");
  assert.equal(detectByoKeys("short", { providerId: "groq" }).error.kind, "invalid-format");
  assert.equal(detectByoKeys(OPAQUE, { providerId: "custom" }).error.kind, "unknown-provider");
  const ok = detectByoKeys(OPAQUE, { providerId: "custom", endpoint: "https://llm.example.com/v1", model: "m1" });
  assert.equal(ok.error, null);
});


test("detect: catalog env names without a key prefix connect (Z.AI free path)", () => {
  const r = detectByoKeys("ZAI_API_KEY=" + OPAQUE);
  assert.equal(r.error, null);
  assert.equal(r.candidates[0].providerId, "zai");
  assert.ok(r.candidates[0].baseUrl.startsWith("https://api.z.ai/"));
});

test("detect: Cloudflare token alone needs the account-id endpoint, never a template save", () => {
  const alone = detectByoKeys("CLOUDFLARE_API_TOKEN=" + OPAQUE);
  assert.equal(alone.candidates[0].providerId, "cloudflare");
  assert.equal(alone.candidates[0].needsEndpoint, true);
  assert.equal(alone.error.kind, "unknown-provider");
  const resolved = detectByoKeys("CLOUDFLARE_API_TOKEN=" + OPAQUE, {
    endpoint: "https://api.cloudflare.com/client/v4/accounts/acct123/ai/v1",
  });
  assert.equal(resolved.error, null);
  assert.equal(resolved.candidates[0].providerId, "cloudflare");
  assert.equal(resolved.candidates[0].needsEndpoint, false);
});

/* ── error mapping ── */

test("classify: 401/402 reject unsaved, 429/unreachable save unchecked", () => {
  const cases = [
    [{ status: 401, error: "credential rejected by provider" }, "invalid-key", false, "Invalid"],
    [{ status: 403 }, "invalid-key", false, "Invalid"],
    [{ status: 402, error: "payment required by provider" }, "payment-required", false, "Invalid"],
    [{ status: 429, error: "rate limited by provider" }, "rate-limited", true, "Unchecked"],
    [{ error: "provider unreachable: timeout" }, "unreachable", true, "Unchecked"],
    [{ status: 500, error: "provider returned HTTP 500" }, "provider-error", true, "Unchecked"],
  ];
  for (const [outcome, kind, save, verdict] of cases) {
    const info = classifyProbeFailure(outcome, "Groq", GROQ);
    assert.equal(info.kind, kind, JSON.stringify(outcome));
    assert.equal(info.save, save, kind);
    assert.equal(info.verdict, verdict, kind);
    assert.ok(info.action.length > 10, kind);
    assert.ok(!JSON.stringify(info).includes(GROQ), kind);
  }
  assert.match(classifyProbeFailure({ status: 402 }, "Groq").action, /Ollama/);
});

test("redact: secret and key-shaped text never survive into copy", () => {
  const echoed = `bad key ${GROQ} for Bearer ${ANTHROPIC}`;
  const out = redactSecret(echoed, GROQ);
  assert.ok(!out.includes(GROQ) && !out.includes(ANTHROPIC));
  const info = explainProviderError(`HTTP 400: key ${GROQ} malformed`, "Groq");
  assert.ok(!JSON.stringify(info).includes(GROQ));
});

test("explainProviderError: 402 is payment, credential-rejected is invalid-key", () => {
  assert.equal(explainProviderError("provider returned HTTP 402", "Groq").kind, "payment-required");
  assert.equal(explainProviderError("credential rejected by provider", "Groq").kind, "invalid-key");
  assert.equal(explainProviderError("429 rate limit", "Groq").kind, "rate-limited");
});

/* ── probe: cheap call, final verdicts ── */

const probeAt = (fetchImpl) =>
  probeProvider(
    { baseUrl: "http://127.0.0.1:9999/v1", protocol: "openai-chat", authScheme: "bearer", apiKey: GROQ, model: "m1" },
    { fetchImpl },
  );

test("probe: models list is the cheap validation call", async () => {
  const calls = [];
  const r = await probeAt(async (url, init) => {
    calls.push({ url, method: init.method, redirect: init.redirect });
    return new Response(JSON.stringify({ data: [{ id: "m1" }, { id: "m2" }] }), { status: 200 });
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.models, ["m1", "m2"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].redirect, "manual"); // secret-proxy invariant: never follow redirects with a key
});

test("probe: 401/402/429 from models list are final — no completion fallback", async () => {
  for (const status of [401, 402, 429]) {
    let calls = 0;
    const r = await probeAt(async () => {
      calls++;
      return new Response(JSON.stringify({ error: `echo ${GROQ}` }), { status });
    });
    assert.equal(r.ok, false, String(status));
    assert.equal(r.status, status);
    assert.equal(calls, 1, String(status));
    assert.ok(!JSON.stringify(r).includes(GROQ), "provider-echoed secret must not surface");
  }
});

/* ── connect: detect → validate (mocked) → vault-first save ── */

const mockProbe = (outcome) => async () => ({
  ok: false, protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.groq.com/openai/v1",
  models: [], method: "none", latencyMs: 1, ...outcome,
});

test("connect: verified key saves vault-first, activates, secret never in result", async () => {
  const logs = [];
  const orig = console.log;
  console.log = (...a) => logs.push(a.join(" "));
  let res;
  try {
    res = await connectByoKey("owner-a", GROQ, {}, {
      probe: mockProbe({ ok: true, models: ["llama-3.3-70b-versatile"], method: "models", status: 200 }),
    });
  } finally {
    console.log = orig;
  }
  assert.equal(res.error, null);
  assert.equal(res.results[0].status, "verified");
  assert.equal(res.results[0].saved, true);
  assert.equal(res.activeProfileId, res.results[0].profile.id);
  assert.ok(!JSON.stringify(res).includes(GROQ), "secret echoed in result");
  assert.ok(!logs.join("\n").includes(GROQ), "secret logged");
  // Vault holds it; profile metadata on disk does not.
  const stored = getProfile("owner-a", res.results[0].profile.id);
  assert.equal(getProfileSecret(stored), GROQ);
  const meta = fs.readFileSync(path.join(process.env.WINKIT_HOME, "providers.json"), "utf8");
  assert.ok(!meta.includes(GROQ), "secret in providers.json");
  assert.equal(res.results[0].profile.credentialMeta.hasSecret, true);
});

test("connect: 401 and 402 are rejected and nothing is saved", async () => {
  for (const [status, kind] of [[401, "invalid-key"], [402, "payment-required"]]) {
    const owner = `owner-${status}`;
    const res = await connectByoKey(owner, GROQ, {}, {
      probe: mockProbe({ status, error: `provider said no to ${GROQ}` }),
    });
    assert.equal(res.results[0].status, "rejected", String(status));
    assert.equal(res.results[0].saved, false);
    assert.equal(res.results[0].info.kind, kind);
    assert.equal(listProfiles(owner).length, 0, "rejected key must not persist");
    assert.ok(!JSON.stringify(res).includes(GROQ));
  }
});

test("connect: 429 saves unchecked so the user needn't re-paste", async () => {
  const res = await connectByoKey("owner-429", GROQ, {}, {
    probe: mockProbe({ status: 429, error: "rate limited by provider" }),
  });
  assert.equal(res.results[0].status, "saved-unchecked");
  assert.equal(res.results[0].info.kind, "rate-limited");
  assert.equal(listProfiles("owner-429").length, 1);
});

test("connect: reconnecting the same provider updates instead of duplicating", async () => {
  const probe = mockProbe({ ok: true, models: ["llama-3.3-70b-versatile"], method: "models", status: 200 });
  const first = await connectByoKey("owner-dupe", GROQ, {}, { probe });
  const second = await connectByoKey("owner-dupe", GROQ, {}, { probe });
  assert.equal(first.results[0].profile.id, second.results[0].profile.id);
  assert.equal(listProfiles("owner-dupe").length, 1);
});

test("connect: unusable paste returns the detect error and saves nothing", async () => {
  const res = await connectByoKey("owner-bad", "not a key at all", {}, { probe: mockProbe({ ok: true }) });
  assert.equal(res.results.length, 0);
  assert.equal(res.error.kind, "invalid-format");
  assert.equal(listProfiles("owner-bad").length, 0);
});
