/* Fleet lane2: provider card descriptions + ranking reasons +
   recommended-free polish + search quality (aliases / env / model /
   free-local-fast-vision-tools intents). Corpus runs against the real
   bundled catalog so a catalog refresh that breaks a top hit fails here.
   Honesty bar: catalog fields are id/name/api/env/doc + model
   id/name/price/ctx only — descriptions/reasons must derive from those,
   never invent prices, speed, vision or tool capability.
   Run: node tests/provider-cards-search.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const picker = read("assets/provider-picker.js");
const css = read("assets/studio.css");
const sw = read("sw.js");
const catalog = JSON.parse(read("assets/providers-catalog.json")).providers;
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
const names = ["freeModelCount", "rankProviders", "searchScore",
  "providerDescription", "rankReason", "searchProviders"];
const code = names.map((n) => extract(picker, n)).join("\n") +
  "\n;({freeModelCount,rankProviders,searchScore,providerDescription,rankReason,searchProviders})";
const { freeModelCount, rankProviders, searchScore,
  providerDescription, rankReason, searchProviders } = eval(code);
const byId = (id) => catalog.find((p) => p.id === id);
assert.ok(byId("openrouter") && byId("groq") && byId("lmstudio"), "catalog anchors present");

/* --- descriptions: derived, plain English, no invented claims --- */
for (const p of catalog) {
  const d = providerDescription(p);
  assert.ok(typeof d === "string" && d.length >= 12 && d.length <= 115,
    p.id + " description length: " + JSON.stringify(d));
  assert.ok(!d.includes("$"), p.id + " description invents a price: " + d);
  assert.ok(!/\b(best|fastest|cheapest|fast|vision|tools?|unlimited)\b/i.test(d),
    p.id + " description claims what catalog cannot prove: " + d);
  if (freeModelCount(p) === 0 && !/127\.0\.0\.1|localhost/.test(p.api || ""))
    assert.ok(!/\bfree\b/i.test(d), p.id + " paid description says free: " + d);
}
const orDesc = providerDescription(byId("openrouter"));
assert.ok(!orDesc.includes(freeModelCount(byId("openrouter")) + " free"),
  "description does not repeat the free count (tag + reason carry it): " + orDesc);
assert.ok(orDesc.includes(String(byId("openrouter").models.length)),
  "openrouter description carries its model count: " + orDesc);
assert.match(providerDescription(byId("anthropic")), /Claude/,
  "anthropic description names the model family it lists");
assert.match(providerDescription(byId("lmstudio")), /no key/i,
  "local description says no key needed");
assert.match(providerDescription(byId("lmstudio")), /local|your (own )?(computer|machine)/i,
  "local description says it runs locally");

/* --- ranking reasons: why this card sits where it sits --- */
assert.match(rankReason(byId("openrouter"), {}), /Recommended/,
  "recommended-free reason is visible");
assert.ok(rankReason(byId("openrouter"), {})
  .includes(freeModelCount(byId("openrouter")) + " free"),
  "reason carries free count: " + rankReason(byId("openrouter"), {}));
assert.match(rankReason(byId("groq"), { connectedIds: ["groq"] }), /Connected/,
  "connected beats recommended in the reason");
assert.match(rankReason(byId("groq"), { recentIds: ["groq"] }), /Recently used/,
  "recent reason visible");
assert.match(rankReason(byId("lmstudio"), {}), /Local.*no key|no key.*Local/i,
  "local reason visible");
assert.equal(rankReason(byId("anthropic"), {}), "",
  "paid reason empty: tag + description already say paid, no triple repeat");
assert.ok(!/no key/i.test(rankReason(byId("atomic-chat"), {})),
  "unknown local server must not claim no key needed");
for (const p of catalog) {
  const r = rankReason(p, {});
  assert.ok(!/\b(fast|vision|tools?)\b/i.test(r),
    p.id + " reason claims unprovable capability: " + r);
  assert.ok(r.length <= 70, p.id + " reason too long: " + r);
}

/* --- recommended-free ordering polish: most free first, zai included --- */
const M = (id, inn, out) => ({ id, in: inn, out, ctx: 8000 });
const freeModels = (n) => Array.from({ length: n }, (_, i) => M("f" + i, 0, 0));
const synth = [
  { id: "groq", name: "Groq", api: "", env: [], models: freeModels(1) },
  { id: "google", name: "Google", api: "", env: [], models: freeModels(2) },
  { id: "zai", name: "Z.AI", api: "", env: [], models: freeModels(3) },
  { id: "openrouter", name: "OpenRouter", api: "", env: [], models: freeModels(16) },
  { id: "nvidia", name: "Nvidia", api: "", env: [], models: freeModels(23) },
  { id: "lmstudio", name: "LMStudio", api: "http://127.0.0.1:1234/v1", env: [], models: freeModels(3) },
  { id: "zeta", name: "Zeta", api: "", env: [], models: [M("z1", 1, 2)] },
];
assert.deepEqual(rankProviders(synth, {}).map((p) => p.id),
  ["nvidia", "openrouter", "zai", "google", "groq", "lmstudio", "zeta"],
  "recommended-free sorted by free count desc, then local, then rest");
assert.deepEqual(
  rankProviders(synth, { connectedIds: ["zeta"], recentIds: ["groq"] })
    .map((p) => p.id).slice(0, 2),
  ["zeta", "groq"], "connected > recent still wins over recommended polish");

/* --- search corpus: query -> expected top hit (real catalog) --- */
const corpus = [
  ["groq", "groq"], ["open router", "openrouter"], ["openrouter", "openrouter"],
  ["gemini", "google"], ["claude", "anthropic"], ["chatgpt", "openai"],
  ["gpt", "openai"], ["grok", "xai"], ["hf", "huggingface"],
  ["hugging face", "huggingface"], ["glm", "zai"], ["zhipu", "zai"],
  ["kimi", "moonshotai"], ["copilot", "github-copilot"],
  ["bedrock", "amazon-bedrock"], ["vertex", "google-vertex"],
  ["lm studio", "lmstudio"], ["GROQ_API_KEY", "groq"],
  ["GEMINI_API_KEY", "google"], ["HF_TOKEN", "huggingface"],
  ["groq api key", "groq"], ["claude-sonnet-5-5", "anthropic"],
  ["free", "nvidia"], ["local", "lmstudio"], ["offline", "lmstudio"],
  ["fast", "openrouter"], ["vision", "openrouter"], ["tools", "openrouter"],
  ["free vision", "openrouter"], ["claude free", "openrouter"],
  ["groq free", "groq"], ["opnrouter", "openrouter"],
  ["anthroic", "anthropic"], ["grq", "groq"],
  ["cheap", "nvidia"], ["coding", "openrouter"], ["local free", "lmstudio"],
];
for (const [q, want] of corpus) {
  const hits = searchProviders(catalog, q, {});
  assert.ok(hits.length, "query returns hits: " + q);
  assert.equal(hits[0].id, want,
    `query ${JSON.stringify(q)} top hit (got ${hits.slice(0, 3).map((p) => p.id)})`);
}
/* multi-token AND: every token must match something */
assert.equal(searchScore(byId("anthropic"), "claude free"), 0,
  "anthropic has no free models, so 'claude free' must not match it");
assert.ok(searchScore(byId("groq"), "groq free") > searchScore(byId("groq"), "groq"),
  "matching more tokens scores more");
assert.equal(searchScore(byId("groq"), "groq nonexistenttoken"), 0,
  "unmatched token excludes the provider");
/* tools intent is evidence-only: no tool-named models, no match */
assert.equal(searchScore(byId("anthropic"), "tools"), 0,
  "tools search must not invent tool capability");
assert.ok(searchScore(byId("openrouter"), "tools") > 0,
  "tool-named models are findable");
assert.ok(searchScore(byId("anthropic"), "paid") > 0, "paid intent matches paid models");
assert.equal(searchScore(byId("lmstudio"), "paid"), 0, "paid intent excludes local");
assert.equal(searchScore(byId("ollama-cloud"), "local"), 0,
  "cloud service with a local-sounding name is not local");
/* empty query falls back to ranked order, connected first */
assert.equal(searchProviders(synth, "", { connectedIds: ["zeta"] })[0].id, "zeta",
  "empty query keeps Connected>Recent>Recommended ranking");

/* --- wiring: cards render description + reason, escaped; search hints --- */
for (const s of ["providerDescription(", "rankReason(", "searchProviders(",
  "pp-desc", "pp-reason"])
  assert.ok(picker.includes(s), "wired: " + s);
assert.match(picker, /esc\(providerDescription\(/, "description escaped on render");
assert.match(picker, /esc\(rankReason\(/, "reason escaped on render");
assert.match(picker, /placeholder="Search[^"]*(free|vision|local)/,
  "search placeholder teaches intent queries");
assert.ok(css.includes(".pp-desc") && css.includes(".pp-reason"),
  "card description/reason styles exist");
assert.ok(sw.includes("provider-cards"), "sw cache bumped for card/search change");
assert.match(picker, /const isLocal =[^;]*!\/cloud\/i/,
  "isLocal excludes cloud-hosted lookalikes (ollama-cloud is not local)");
assert.ok(!picker.includes("free · ${freeModelCount"),
  "free count appears once per card (reason), not repeated in the tag");
console.log("provider-cards-search: ok (" + corpus.length + " corpus queries, " +
  catalog.length + " descriptions)");
