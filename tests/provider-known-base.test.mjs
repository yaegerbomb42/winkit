/* Picker known-base fallback: 25/330 bundled catalog providers ship
   api:"" (models.dev omits it), including groq/openai/anthropic/google/
   xai/perplexity — 6 of the 8 paste-detect key shapes. Paste a Groq key
   and the detail guard refused with "Add a base URL first", dead-ending
   the headline free lane. sanitizeCatalogProvider must fill the
   well-known OpenAI-compatible base for those ids (catalog api still
   wins when present; templated/enterprise ids stay blank for manual
   entry), and renderDetail must fall back to the builtin PROVIDERS base.
   Run: node tests/provider-known-base.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const picker = read("assets/provider-picker.js");
const catalog = JSON.parse(read("assets/providers-catalog.json"));

function extract(src, name) {
  const start = src.indexOf("function " + name + "(");
  assert.ok(start >= 0, name + " exists in provider-picker.js");
  let depth = 0;
  for (let i = src.indexOf("{", start); i < src.length; i++) {
    if (src[i] === "{") depth++;
    if (src[i] === "}" && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error("unbalanced " + name);
}
/* safeProviderBase stub: https (or loopback http) only, like the real one. */
const safeBase = (u) => {
  try {
    const url = new URL(String(u || ""));
    if (url.protocol === "https:") return String(u).replace(/\/+$/, "");
    if (url.protocol === "http:" && /^(localhost|127\.)/.test(url.hostname))
      return String(u).replace(/\/+$/, "");
  } catch { /* fall through */ }
  return "";
};
const sanitize = eval("(function(safeProviderBase){ return (" +
  extract(picker, "sanitizeCatalogProvider").replace(/^function sanitizeCatalogProvider/, "function") +
  "); })")(safeBase);

const providers = catalog.providers || catalog;
const byId = new Map(providers.map((p) => [p.id, p]));

/* Every paste-detect shape must resolve to a non-empty base after
   sanitize, using the bundled catalog entry as shipped. */
for (const id of ["groq", "openrouter", "google", "xai", "huggingface", "anthropic", "perplexity", "openai"]) {
  const raw = byId.get(id);
  assert.ok(raw, id + " in bundled catalog");
  const clean = sanitize(raw);
  assert.ok(clean && clean.api.startsWith("https://"),
    id + " base filled (got " + JSON.stringify(clean && clean.api) + ")");
}

/* Known bases are the providers' real OpenAI-compatible hosts. */
assert.equal(sanitize(byId.get("groq")).api, "https://api.groq.com/openai/v1");
assert.equal(sanitize(byId.get("google")).api,
  "https://generativelanguage.googleapis.com/v1beta/openai");
assert.equal(sanitize(byId.get("openai")).api, "https://api.openai.com/v1");

/* Other empty-api ids with a single well-known base get filled too. */
for (const id of ["mistral", "cerebras", "cohere", "togetherai", "deepinfra", "venice", "aihubmix"]) {
  const clean = sanitize(byId.get(id));
  assert.ok(clean.api.startsWith("https://"), id + " base filled");
}

/* Templated/enterprise ids have no single base: stay blank (manual
   entry), never invented. */
for (const id of ["azure", "amazon-bedrock", "google-vertex", "watsonx"]) {
  assert.equal(sanitize(byId.get(id)).api, "", id + " stays manual-entry");
}

/* A catalog-provided api always wins over the known-base table, and a
   hostile http api is still blanked (then known base applies only for
   known ids — an unknown id stays blank). */
assert.equal(sanitize({ id: "groq", name: "Groq", api: "https://proxy.example/v1", models: [] }).api,
  "https://proxy.example/v1", "catalog api wins");
assert.equal(sanitize({ id: "evil", name: "Evil", api: "http://attacker.example/v1", models: [] }).api,
  "", "unknown id hostile api blanked, no invented base");

/* renderDetail falls back to the builtin PROVIDERS base (gemini etc.)
   before giving up with an empty base field. */
assert.match(picker, /const base = \(prefill && prefill\.base\) \|\| saved\.base \|\| p\.api \|\|\s*\(PROVIDERS\[p\.id\] && PROVIDERS\[p\.id\]\.base\) \|\| "";/,
  "renderDetail PROVIDERS base fallback");

console.log("provider known-base checks passed");
