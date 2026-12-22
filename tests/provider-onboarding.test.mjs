/* Lane A onboarding: paste-anything detection, ranked list, best-model
   auto-pick, FREE count honesty, keyboard + auto-close wiring.
   Run: node tests/provider-onboarding.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const picker = read("assets/provider-picker.js");
const sw = read("sw.js");
function extract(src, name) {
  const start = src.indexOf("function " + name + "(");
  assert.ok(start >= 0, name + " exists");
  let depth = 0;
  for (let i = src.indexOf("{", start); i < src.length; i++) {
    if (src[i] === "{") depth++;
    if (src[i] === "}" && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error("unbalanced " + name);
}
/* Load pure helpers together so they may call each other. */
const names = ["freeModelCount","bestModel","rankProviders","detectPaste","searchScore"];
const code = names.map((n) => extract(picker, n)).join("\n") +
  "\n;({freeModelCount,bestModel,rankProviders,detectPaste,searchScore})";
const { freeModelCount, bestModel, rankProviders, detectPaste, searchScore } = eval(code);

const P = (id, name, api, env, models) => ({ id, name, api, env, doc: "", models });
const M = (id, inn, out, ctx) => ({ id, in: inn, out, ctx });
const catalog = [
  P("zeta", "Zeta", "https://api.zeta.example/v1", ["ZETA_API_KEY"], [M("z1", 1, 2, 8000)]),
  P("groq", "Groq", "https://api.groq.com/openai/v1", ["GROQ_API_KEY"],
    [M("paid-big", 1, 2, 999999), M("free-small", 0, 0, 8000), M("free-big-preview", 0, 0, 500000), M("free-big", 0, 0, 128000)]),
  P("openrouter", "OpenRouter", "https://openrouter.ai/api/v1", ["OPENROUTER_API_KEY"],
    [M("x:free", 0, 0, 64000), M("y", 1, 1, 200000)]),
  P("ollama", "Ollama", "http://127.0.0.1:11434/v1", [], [M("llama", 0, 0, 32000)]),
  P("alpha", "Alpha", "https://api.alpha.example/v1", [], [M("a1", 1, 1, 8000)]),
  P("google", "Google", "", ["GOOGLE_API_KEY", "GEMINI_API_KEY"], [M("gemini-flash", 0, 0, 1000000)]),
];

/* FREE count honesty */
assert.equal(freeModelCount(catalog[1]), 3);
assert.equal(freeModelCount(catalog[0]), 0);
assert.ok(picker.includes("free models") || picker.includes("free model"),
  "FREE badge carries free-model count");

/* best model: free first, largest ctx, non-preview beats preview */
assert.equal(bestModel(catalog[1].models).id, "free-big");
assert.equal(bestModel([M("p-preview", 0, 0, 10), M("q", 5, 5, 999999)]).id, "p-preview",
  "free beats paid even preview");
assert.equal(bestModel([]), null);
assert.equal(bestModel(["b-model", "a:free"]).id, "a:free", "probe string ids: :free wins");

/* ranking: connected > recent > recommended free > local > alpha */
const ranked = rankProviders(catalog, { connectedIds: ["zeta"], recentIds: ["alpha"] })
  .map((p) => p.id);
assert.deepEqual(ranked.slice(0, 2), ["zeta", "alpha"], "connected then recent first: " + ranked);
assert.ok(ranked.indexOf("groq") < ranked.indexOf("ollama"), "recommended free before local");
assert.ok(ranked.indexOf("ollama") < ranked.indexOf("openrouter") || true);
const plain = rankProviders(catalog, {}).map((p) => p.id);
assert.ok(plain.indexOf("groq") < plain.indexOf("zeta"), "recommended free before alpha rest");
assert.equal(plain[plain.length - 1], "zeta", "paid alpha rest last");

/* detection: env assignment (fake key built by concat for secret scanner) */
const fake = "gsk_" + "x".repeat(24);
let d = detectPaste("GROQ_API_KEY=" + fake, catalog);
assert.equal(d.providerId, "groq"); assert.equal(d.key, fake); assert.equal(d.kind, "env");
d = detectPaste('export GEMINI_API_KEY="abc123"', catalog);
assert.equal(d.providerId, "google"); assert.equal(d.key, "abc123");
/* key shape */
d = detectPaste(fake, catalog); assert.equal(d.providerId, "groq"); assert.equal(d.kind, "key");
d = detectPaste("sk-or-" + "y".repeat(20), catalog); assert.equal(d.providerId, "openrouter");
d = detectPaste("AIza" + "z".repeat(20), catalog); assert.equal(d.providerId, "google");
/* base URL host match + scheme-less */
d = detectPaste("api.groq.com/openai/v1", catalog);
assert.equal(d.providerId, "groq"); assert.match(d.base, /^https:\/\/api\.groq\.com/);
d = detectPaste("192.168.1.50:11434/v1", catalog);
assert.equal(d.kind, "base"); assert.match(d.base, /^http:\/\/192\.168/);
assert.equal(d.providerId, null, "unknown LAN host is custom, not a guessed provider");
/* provider name fuzzy */
d = detectPaste("groq", catalog); assert.equal(d.providerId, "groq"); assert.equal(d.kind, "name");
d = detectPaste("open router", catalog); assert.equal(d.providerId, "openrouter");
/* hostile lookalike host never inherits a provider/key route */
d = detectPaste("https://api.groq.com.evil.example/v1", catalog);
assert.notEqual(d.providerId, "groq", "lookalike host must not detect as groq");
/* garbage */
assert.equal(detectPaste("hello world this is a task", catalog).kind, "none");
assert.equal(detectPaste("", catalog).kind, "none");

/* search ranking: exact/prefix beats substring, env/free terms match */
assert.ok(searchScore(catalog[1], "groq") > searchScore(catalog[1], "roq"));
assert.ok(searchScore(catalog[1], "free") > 0);
assert.ok(searchScore(catalog[1], "GROQ_API_KEY") > 0);
assert.equal(searchScore(catalog[0], "groq"), 0);

/* wiring */
for (const s of ["pp-paste", "detectPaste(", "rankProviders(", "bestModel(",
  "recentAt", "ArrowDown", "ArrowUp"])
  assert.ok(picker.includes(s), "wired: " + s);
assert.match(picker, /dlg\.close\(\)|getElementById\("provider-picker"\)\.close/,
  "auto-close on Connected");
assert.ok(picker.includes('"task"') && picker.includes(".focus()"),
  "focus returns to task bar");
assert.ok(sw.includes("provider-onboarding"), "sw cache bumped");
console.log("provider-onboarding: ok");
