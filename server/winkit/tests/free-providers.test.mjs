// Free/BYO provider catalog + key validation + daemon configure (lane C).
// All provider traffic is mocked fetch; no real keys, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FREE_PROVIDERS, freeProviderCatalog, validateProviderKey } from "../shared/free-providers.mjs";
import { configureFreeProvider, vaultGet } from "../public/winkit.mjs";

const KEY = "test-key-fixture-not-real-1234567890";
const okJson = (body) => async () => ({ ok: true, status: 200, json: async () => body });
const errStatus = (status) => async () => ({ ok: false, status, json: async () => ({}) });

test("catalog: eight providers, honest free status labels", () => {
  const { providers, verifiedAt } = freeProviderCatalog();
  assert.deepEqual(providers.map((p) => p.id), ["gemini", "openrouter", "groq", "zai", "cloudflare", "mistral", "cerebras", "ollama"]);
  assert.match(verifiedAt, /^\d{4}-\d{2}-\d{2}$/);
  const byId = Object.fromEntries(providers.map((p) => [p.id, p]));
  assert.equal(byId.gemini.freeStatus, "free");
  assert.equal(byId.openrouter.freeStatus, "free");
  assert.equal(byId.groq.freeStatus, "free");
  assert.equal(byId.zai.freeStatus, "free");
  assert.equal(byId.cloudflare.freeStatus, "free");
  assert.equal(byId.cloudflare.requiresAccountId, true);
  assert.equal(byId.cerebras.freeStatus, "trial"); // $5/30-day trial, NOT a free tier
  assert.equal(byId.mistral.freeStatus, "not-free"); // Free mode has no API usage
  assert.equal(byId.ollama.freeStatus, "local");
  assert.deepEqual(byId.mistral.freeModels, []);
  assert.deepEqual(byId.cerebras.freeModels, []);
  // dead defaults from the old catalog must not come back
  const all = JSON.stringify(FREE_PROVIDERS);
  assert.doesNotMatch(all, /llama-3\.3-70b-versatile|gemini-2\.5-pro|qwen\/qwen3-32b/);
  assert.ok(!all.includes(KEY));
});

test("validate: groq key accepted, free models intersected with live list", async () => {
  let seen = null;
  const fetchFn = async (url, opts) => {
    seen = { url, headers: opts.headers };
    return { ok: true, status: 200, json: async () => ({ data: [{ id: "openai/gpt-oss-120b" }, { id: "openai/gpt-oss-20b" }, { id: "some-paid-model" }] }) };
  };
  const r = await validateProviderKey("groq", KEY, { fetch: fetchFn });
  assert.equal(r.ok, true);
  assert.deepEqual(r.freeModels, ["openai/gpt-oss-120b", "openai/gpt-oss-20b"]);
  assert.equal(seen.url, "https://api.groq.com/openai/v1/models");
  assert.equal(seen.headers.authorization, `Bearer ${KEY}`);
  assert.ok(!seen.url.includes(KEY), "key must never travel in a URL");
  assert.ok(!JSON.stringify(r).includes(KEY), "key must never appear in the result");
});

test("validate: openrouter free list comes from the live :free ids", async () => {
  const r = await validateProviderKey("openrouter", KEY, {
    fetch: okJson({ data: [{ id: "vendor/model-a:free" }, { id: "vendor/model-b" }, { id: "vendor/model-c:free" }] }),
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.freeModels, ["openrouter/free", "vendor/model-a:free", "vendor/model-c:free"]);
});

test("validate: gemini uses header auth and strips models/ prefix", async () => {
  let seen = null;
  const r = await validateProviderKey("gemini", KEY, {
    fetch: async (url, opts) => {
      seen = { url, headers: opts.headers };
      return { ok: true, status: 200, json: async () => ({ models: [{ name: "models/gemini-3.8-flash" }, { name: "models/gemini-4-carbon" }] }) };
    },
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.freeModels, ["gemini-3.8-flash"]);
  assert.equal(seen.headers["x-goog-api-key"], KEY);
  assert.ok(!seen.url.includes(KEY));
});

test("validate: 401/402/429 translated, key never echoed; mistral 402 is the expected free-mode answer", async () => {
  for (const [status, re] of [[401, /rejected this key/], [402, /wants payment/], [429, /rate limited/]]) {
    const r = await validateProviderKey("mistral", KEY, { fetch: errStatus(status) });
    assert.equal(r.ok, false);
    assert.equal(r.status, status);
    assert.match(r.error, re);
    assert.ok(!JSON.stringify(r).includes(KEY));
  }
  const noKey = await validateProviderKey("groq", "  ", { fetch: okJson({}) });
  assert.equal(noKey.ok, false);
  assert.match(noKey.error, /needs an API key/);
  const unknown = await validateProviderKey("nope", KEY, { fetch: okJson({}) });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /unknown provider/);
});

test("validate: ollama needs no key and lists pulled models; down = honest error", async () => {
  const r = await validateProviderKey("ollama", "", {
    fetch: okJson({ models: [{ name: "qwen3:8b" }] }),
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.freeModels, ["qwen3:8b"]);
  const down = await validateProviderKey("ollama", "", {
    fetch: async () => { throw new Error("ECONNREFUSED"); },
  });
  assert.equal(down.ok, false);
  assert.match(down.error, /did not answer/);
});

test("configure: profile in providers.json (0600, no key), key only in vault, idempotent", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-free-"));
  const fetchFn = okJson({ data: [{ id: "openai/gpt-oss-120b" }, { id: "openai/gpt-oss-20b" }] });
  const r = await configureFreeProvider({ providerId: "groq", apiKey: KEY }, { home, fetch: fetchFn });
  assert.equal(r.profile.id, "free-groq");
  assert.equal(r.profile.model, "openai/gpt-oss-120b");
  assert.equal(r.validation.ok, true);

  const file = path.join(home, "providers.json");
  const raw = fs.readFileSync(file, "utf8");
  assert.ok(!raw.includes(KEY), "providers.json must never hold the key");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const data = JSON.parse(raw);
  assert.equal(data.profiles["free-groq"].providerId, "groq");
  assert.equal(data.active.local, "free-groq");
  assert.equal(vaultGet("local", "profile:free-groq", home), KEY);
  assert.ok(!fs.readFileSync(path.join(home, "vault.enc"), "utf8").includes(KEY), "vault is encrypted at rest");

  // reconfigure replaces, does not duplicate
  const r2 = await configureFreeProvider({ providerId: "groq", apiKey: KEY, model: "openai/gpt-oss-20b" }, { home, fetch: fetchFn });
  assert.equal(r2.profile.model, "openai/gpt-oss-20b");
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, "utf8")).profiles), ["free-groq"]);
  fs.rmSync(home, { recursive: true, force: true });
});

test("configure: failed validation saves nothing", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-free-"));
  await assert.rejects(
    () => configureFreeProvider({ providerId: "mistral", apiKey: KEY }, { home, fetch: errStatus(402) }),
    /wants payment/,
  );
  assert.equal(fs.existsSync(path.join(home, "providers.json")), false);
  assert.equal(fs.existsSync(path.join(home, "vault.enc")), false);
  fs.rmSync(home, { recursive: true, force: true });
});

test("validate: zai free models intersected; cloudflare needs account id in URL", async () => {
  const z = await validateProviderKey("zai", KEY, {
    fetch: okJson({ data: [{ id: "glm-4.7-flash" }, { id: "glm-5.3-flash" }] }),
  });
  assert.equal(z.ok, true);
  assert.deepEqual(z.freeModels, ["glm-4.7-flash"], "paid glm-5.3-flash never offered as free");

  let fetched = false;
  const noAcct = await validateProviderKey("cloudflare", KEY, {
    fetch: async () => { fetched = true; return { ok: true, status: 200, json: async () => ({}) }; },
  });
  assert.equal(noAcct.ok, false);
  assert.match(noAcct.error, /account id/);
  assert.equal(fetched, false, "no network call without the account id");

  let seenUrl = "";
  const cf = await validateProviderKey("cloudflare", KEY, {
    accountId: "acct123",
    fetch: async (url) => { seenUrl = url; return { ok: true, status: 200, json: async () => ({ data: [{ id: "@cf/openai/gpt-oss-120b" }, { id: "@cf/moonshotai/kimi-k2.6" }] }) }; },
  });
  assert.equal(cf.ok, true);
  assert.equal(seenUrl, "https://api.cloudflare.com/client/v4/accounts/acct123/ai/v1/models");
  assert.deepEqual(cf.freeModels, ["@cf/openai/gpt-oss-120b"], "paid-only models intersected out");
  assert.ok(!JSON.stringify(cf).includes(KEY));
});

test("validate: oversized model-list body is capped, not buffered whole", async () => {
  let pulled = 0;
  const fetchFn = async () => new Response(new ReadableStream({
    pull(c) {
      const chunk = new Uint8Array(1024 * 1024).fill(32);
      pulled += chunk.byteLength;
      if (pulled > 64 * 1024 * 1024) { c.enqueue(new TextEncoder().encode('{"data":[]}')); c.close(); }
      else c.enqueue(chunk);
    },
  }), { status: 200, headers: { "content-type": "application/json" } });
  const r = await validateProviderKey("groq", KEY, { fetch: fetchFn });
  assert.equal(r.ok, false);
  assert.match(r.error, /larger than/);
  assert.ok(pulled <= 8 * 1024 * 1024, `pulled ${pulled} bytes before cap`);
  assert.ok(!JSON.stringify(r).includes(KEY));
});

test("validate: redirects refused so key headers cannot leak to a redirect target", async () => {
  let seenOpts = null;
  const r = await validateProviderKey("gemini", KEY, {
    fetch: async (url, opts) => { seenOpts = opts; return new Response('{"models":[{"name":"models/gemini-3.8-flash"}]}', { status: 200 }); },
  });
  assert.equal(r.ok, true);
  assert.equal(seenOpts.redirect, "error");
  assert.equal(seenOpts.headers["x-goog-api-key"], KEY);
});

test("validate: non-JSON 200 (captive portal) is not reported as key accepted", async () => {
  const r = await validateProviderKey("groq", KEY, {
    fetch: async () => new Response("<html>sign in to wifi</html>", { status: 200 }),
  });
  assert.equal(r.ok, false);
  assert.equal(r.status, 200);
  assert.match(r.error, /not proven accepted/);
});

test("validate: error response body is cancelled", async () => {
  let cancelled = false;
  const r = await validateProviderKey("groq", KEY, {
    fetch: async () => new Response(new ReadableStream({ pull() {}, cancel() { cancelled = true; } }), { status: 401 }),
  });
  assert.equal(r.ok, false);
  assert.equal(cancelled, true);
});

test("validate: returned model list capped, free intersection still sees the tail", async () => {
  const many = { data: [...Array.from({ length: 5000 }, (_, i) => ({ id: "m" + i })), { id: "openai/gpt-oss-120b" }] };
  const r = await validateProviderKey("groq", KEY, {
    fetch: async () => new Response(JSON.stringify(many), { status: 200 }),
  });
  assert.equal(r.ok, true);
  assert.ok(r.models.length <= 1000, `models ${r.models.length}`);
  assert.deepEqual(r.freeModels, ["openai/gpt-oss-120b"]);
});

test("validate: 200 JSON without a model list is not key accepted; openrouter/free never fabricated", async () => {
  // A captive portal / proxy / misrouted endpoint can answer 200 with JSON
  // that is not a model list. Shape-less or empty lists prove nothing about
  // the key, and configureFreeProvider would save the profile as verified.
  for (const body of [{}, { error: { message: "bad key" } }, { data: "nope" }, { data: [] }, [], { models: null }, { data: [{ id: "" }, {}] }]) {
    const r = await validateProviderKey("groq", KEY, { fetch: okJson(body) });
    assert.equal(r.ok, false, JSON.stringify(body));
    assert.equal(r.status, 200);
    assert.match(r.error, /not proven|no models/);
    assert.ok(!JSON.stringify(r).includes(KEY));
  }
  const gem = await validateProviderKey("gemini", KEY, { fetch: okJson({ models: [] }) });
  assert.equal(gem.ok, false);
  const oll = await validateProviderKey("ollama", "", { fetch: okJson({ models: [] }) });
  assert.equal(oll.ok, false);
  assert.match(oll.error, /no models pulled/);
  // No :free ids in the live list => no free models, alias included.
  const or = await validateProviderKey("openrouter", KEY, { fetch: okJson({ data: [{ id: "openai/gpt-4o" }] }) });
  assert.equal(or.ok, true);
  assert.deepEqual(or.freeModels, []);
  // Duplicate ids collapse, order preserved.
  const dup = await validateProviderKey("groq", KEY, {
    fetch: okJson({ data: [{ id: "openai/gpt-oss-120b" }, { id: "openai/gpt-oss-120b" }, { id: "x" }] }),
  });
  assert.deepEqual(dup.models, ["openai/gpt-oss-120b", "x"]);
});
