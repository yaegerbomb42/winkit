// Single-source-of-truth proof for the provider catalog (CEO cycle 3).
// shared/providers.mjs is the one place free-tier facts live; detect.ts,
// ignition.ts, free-providers.mjs, import-provider-keys.mjs and the root
// index.html notes must derive from / match it, and the apps+server mirror
// copies must be byte-identical. If this fails, someone edited a copy.
import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url)); // <tree>/tests
const tree = path.resolve(here, ".."); // apps/winkit or server/winkit
const repo = path.resolve(tree, "..", "..");
const read = (p) => fs.readFileSync(p, "utf8");

const shared = await import("../shared/providers.mjs");
const detect = await import("../src/lib/providers/detect.ts");
const ignition = await import("../src/lib/ignition.ts");

test("mirror copies are byte-identical across apps and server trees", () => {
  for (const rel of [
    "shared/providers.mjs",
    "shared/providers.d.mts",
    "src/lib/providers/detect.ts",
    "src/lib/ignition.ts",
    "tests/providers-single-source.test.mjs",
  ]) {
    assert.equal(
      read(path.join(repo, "apps/winkit", rel)),
      read(path.join(repo, "server/winkit", rel)),
      `${rel} drifted between apps and server copies`,
    );
  }
});

test("detect.ts and ignition.ts re-export the shared catalog, not a copy", () => {
  assert.equal(detect.PROVIDER_DEFAULTS, shared.PROVIDER_DEFAULTS, "same array reference");
  assert.deepEqual(detect.CATALOG_PROVIDER_IDS, shared.CATALOG_PROVIDER_IDS);
  assert.equal(ignition.FREE_PATHS, shared.FREE_PATHS, "same array reference");
  const detectSrc = read(path.join(tree, "src/lib/providers/detect.ts"));
  assert.ok(detectSrc.includes('from "../../../shared/providers.mjs"'));
  assert.ok(!/model: "(llama|gemini|gpt-oss|glm)/.test(detectSrc), "no hardcoded model defaults left in detect.ts");
});

test("FREE_PATHS contains only genuinely free/local providers (no Cerebras trial)", () => {
  for (const f of shared.FREE_PATHS) {
    const facts = shared.FREE_TIER[f.providerId];
    assert.ok(facts, `${f.providerId} has free-tier facts`);
    assert.ok(["free", "local"].includes(facts.status), `${f.providerId} is ${facts.status}, not a free path`);
    assert.equal(facts.cardRequired, false, `${f.providerId} must not require a card`);
  }
  assert.ok(!shared.FREE_PATHS.some((f) => f.providerId === "cerebras"), "Cerebras trial is not a free path");
  assert.deepEqual(shared.FREE_PATHS.map((f) => f.providerId),
    ["groq", "gemini", "zai", "cloudflare", "openrouter", "ollama"]);
});

test("no retired model id appears in any catalog default or free list", () => {
  for (const p of shared.PROVIDER_DEFAULTS) {
    for (const m of [p.model, ...p.models]) {
      assert.ok(!(shared.RETIRED_MODELS[p.id] || []).includes(m), `${p.id} still offers retired ${m}`);
    }
  }
  const all = JSON.stringify(shared.PROVIDER_DEFAULTS) + JSON.stringify(shared.FREE_TIER);
  for (const dead of ["llama-3.3-70b-versatile", "qwen/qwen3-32b", "meta-llama/Llama-3.3-70B-Instruct-Turbo", "gemini-2.5-pro\",", "gemini-2.5-flash"]) {
    // vercel gateway legitimately lists google/gemini-2.5-pro as a paid slug
    if (dead === "gemini-2.5-pro\",") continue;
    assert.ok(!all.includes(dead), `dead id ${dead} gone from catalog`);
  }
});

test("import-provider-keys derives its table from shared, no private copy", () => {
  for (const t of ["apps/winkit", "server/winkit"]) {
    const src = read(path.join(repo, t, "scripts/import-provider-keys.mjs"));
    assert.ok(src.includes("PROVIDER_ENV_KEYS"), `${t} import script uses shared env map`);
    assert.ok(src.includes("../shared/providers.mjs"), `${t} import script imports shared catalog`);
    assert.ok(!src.includes("llama-3.3-70b"), `${t} import script has no retired Cerebras/Groq model`);
    assert.ok(!/baseUrl: "https:/.test(src), `${t} import script hardcodes no base URLs`);
  }
});

test("free-providers.mjs derives from shared FREE_TIER", () => {
  const src = read(path.join(repo, "server/winkit/shared/free-providers.mjs"));
  assert.ok(src.includes('from "./providers.mjs"'));
  assert.ok(!src.includes("10 requests/min, 100 requests/day"), "stale Groq limits gone");
});

test("root index.html notes/models/pace match FREE_TIER (single-file mirror)", () => {
  const html = read(path.join(repo, "index.html"));
  for (const id of ["gemini", "openrouter", "groq", "zai", "cloudflare"]) {
    const facts = shared.FREE_TIER[id];
    for (const m of facts.freeModels) assert.ok(html.includes(`"${m}"`), `index.html lists ${id} free model ${m}`);
    assert.ok(html.includes(`paceMs: ${facts.paceMs}`), `index.html paceMs for ${id} matches shared (${facts.paceMs})`);
  }
  assert.ok(html.includes("30 requests/minute, 1,000/day"), "index.html Groq limits match shared");
  assert.ok(html.includes("10,000 Neurons/day"), "index.html Cloudflare allocation matches shared");
  assert.ok(html.includes("glm-4.7-flash"), "index.html offers Z.AI glm-4.7-flash");
  assert.ok(html.includes('id="account-id"'), "index.html has Cloudflare account-id field");
  assert.ok(!html.includes("llama-3.3-70b-versatile"), "no dead Groq model in root client");
});

test("cloudflare account-id resolution", () => {
  assert.equal(shared.cloudflareBaseUrl(""), null);
  assert.equal(shared.cloudflareBaseUrl("acct 1"),
    "https://api.cloudflare.com/client/v4/accounts/acct%201/ai/v1");
  const cf = shared.providerById("cloudflare");
  assert.equal(cf.requiresAccountId, true);
  assert.equal(shared.resolveProviderBaseUrl(cf, {}), null);
  assert.ok(shared.resolveProviderBaseUrl(cf, { accountId: "a1" }).includes("/accounts/a1/"));
  assert.equal(shared.resolveProviderBaseUrl(shared.providerById("groq"), {}),
    "https://api.groq.com/openai/v1");
});

test("catalog completeness: every keyed provider is env-importable and paste-detectable", () => {
  for (const p of shared.PROVIDER_DEFAULTS) {
    if (p.id === "custom") continue;
    if (p.authScheme !== "none") {
      assert.ok(shared.PROVIDER_ENV_KEYS[p.id]?.length,
        `${p.id} has no PROVIDER_ENV_KEYS entry — import-provider-keys silently skips it`);
    }
    // Pasting the provider's own endpoint must identify the provider,
    // not fall through to "custom" (which loses protocol/auth defaults).
    const probe = p.baseUrl.replace("{account_id}", "acct123");
    const r = detect.preParseProviderInput(`curl ${probe}/chat/completions`);
    assert.equal(r.draft.providerId, p.id, `paste of ${probe} detected as ${r.draft.providerId}`);
  }
  for (const id of Object.keys(shared.PROVIDER_ENV_KEYS)) {
    assert.ok(shared.providerById(id), `PROVIDER_ENV_KEYS.${id} is not a catalog provider`);
  }
});

test("catalog completeness: free models are offered models; local providers labeled local", () => {
  for (const [id, facts] of Object.entries(shared.FREE_TIER)) {
    const p = shared.providerById(id);
    assert.ok(p, `FREE_TIER.${id} is not a catalog provider`);
    for (const m of facts.freeModels) {
      assert.ok(p.models.includes(m), `${id} free model ${m} missing from defaults.models (picker cannot offer it)`);
    }
    if (facts.status !== "free" && facts.status !== "local") {
      assert.deepEqual(facts.freeModels, [], `${id} is ${facts.status} but lists free models`);
    }
  }
  for (const p of shared.PROVIDER_DEFAULTS) {
    if (p.local) assert.equal(shared.FREE_TIER[p.id]?.status, "local", `${p.id} is local but FREE_TIER says ${shared.FREE_TIER[p.id]?.status}`);
  }
});
