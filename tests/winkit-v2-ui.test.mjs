/* Offline checks for the Winkit v2 root UI. Run: node tests/winkit-v2-ui.test.mjs */
import { readFileSync, existsSync } from "node:fs";
import { Script, runInNewContext } from "node:vm";
import assert from "node:assert/strict";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");

const html = read("index.html");
const sw = read("sw.js");
const manifest = JSON.parse(read("manifest.webmanifest"));
const redirect = read("apps/winkit/index.html");
const touched = { "index.html": html, "sw.js": sw, "apps/winkit/index.html": redirect };

/* Inline JS must at least parse. */
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
assert.equal(scripts.length, 1, "exactly one inline script");
new Script(scripts[0], { filename: "index.html:inline" });
new Script(sw, { filename: "sw.js" });
const js = scripts[0];

/* First paint is one bar with the required presets. */
assert.match(html, /id="task"/);
for (const label of ["10m", "30m", "1h", "4h", "12h", "24h", "Until done"]) {
  assert.ok(js.includes('label: "' + label + '"'), "preset " + label);
}
assert.match(html, /viewport-fit=cover/);
assert.match(html, /safe-area-inset/);

/* No hub assets, no forbidden claims or domains, in any touched file. */
for (const [name, text] of Object.entries(touched)) {
  assert.ok(!new RegExp("wonder" + "ment", "i").test(text), name + " must not mention the old hub");
  assert.ok(!text.includes("assets/wonder-"), name + " must not reference hub assets");
  assert.ok(!text.includes("get.winkit.dev"), name + " must not publish an unowned domain");
  assert.ok(!/exactly-once/i.test(text), name + " must not claim exactly-once");
}
assert.ok(js.includes("UNCERTAIN"), "honest UNCERTAIN language present");

/* Providers: endpoints and free-only defaults as verified 2026-12-19. */
for (const base of [
  "https://generativelanguage.googleapis.com/v1beta/openai",
  "https://openrouter.ai/api/v1",
  "https://api.groq.com/openai/v1",
  "https://api.mistral.ai/v1",
  "https://api.cerebras.ai/v1",
  "http://localhost:11434/v1",
  "http://localhost:7311"
]) assert.ok(js.includes(base), "endpoint " + base);
assert.ok(js.includes('defaultModel: "gemini-3.5-flash-lite"'));
assert.ok(js.includes('defaultModel: "openrouter/free"'));
assert.ok(js.includes('defaultModel: "openai/gpt-oss-120b"'));
assert.ok(js.includes("No free API tier"), "Mistral labelled honestly");
assert.ok(js.includes("no permanent free tier"), "Cerebras labelled honestly");
assert.ok(js.includes('"/models"'), "validation via models endpoint");
assert.ok(js.includes('"/chat/completions"'), "real chat calls");
assert.ok(!/console\.(log|info|warn|error)/.test(js), "keys can never be logged: no console calls");

/* Behaviour of the pure helpers, extracted from the shipped script. */
function extract(name) {
  const start = js.indexOf("function " + name + "(");
  assert.ok(start >= 0, name + " exists");
  let depth = 0;
  for (let i = js.indexOf("{", start); i < js.length; i++) {
    if (js[i] === "{") depth++;
    if (js[i] === "}" && --depth === 0) return js.slice(start, i + 1);
  }
  throw new Error("unbalanced " + name);
}
const parseStep = eval("(" + extract("parseStep").replace(/^function parseStep/, "function") + ")");
const parsed = parseStep("STEP: drafted the plan\nWORK: some work\nSTATUS: done\nOUTPUT: final answer");
assert.equal(parsed.step, "drafted the plan");
assert.equal(parsed.done, true);
assert.equal(parsed.output, "final answer");
assert.equal(parseStep("just text").done, false);

/* Exercise the shipped routing primitives under deterministic fixture scenarios. */
const routeContext = {
  FREE_PROVIDER_IDS: ["gemini", "groq", "openrouter", "ollama"],
  ROUTING_POLICY: "free-router-ucb-v1",
  PROVIDERS: {
    gemini: { local: false, defaultModel: "flash-lite", freeModels: ["flash-lite"] },
    groq: { local: false, defaultModel: "oss-20b", freeModels: ["oss-20b"] },
    openrouter: { local: false, defaultModel: "openrouter/free", freeModels: ["openrouter/free"] },
    ollama: { local: true, defaultModel: "", freeModels: [] },
    mistral: { local: false, defaultModel: "paid", freeModels: [] },
  },
  settings: {
    providerId: "gemini", model: "flash-lite",
    keys: { gemini: "fixture-gem-key", groq: "fixture-groq-key", mistral: "fixture-paid-key" },
    validated: { gemini: ["flash-lite", "paid-model"], groq: ["oss-20b"], mistral: ["paid"] },
    routeOutcomes: {},
  },
  saveSettings() {},
};
runInNewContext(["isEligibleFreeModel", "eligibleRoutes", "routeOutcomeKey", "routeTaskKind", "routePriority", "selectRoute", "updateRouteOutcome"]
  .map((name) => extract(name)).join("\n"), routeContext);
const candidates = routeContext.selectRoute("standard", Date.now());
assert.deepEqual(Array.from(candidates, (r) => r.id).sort(), ["gemini", "groq"], "routing is restricted to validated free providers; paid-labelled providers are excluded");
assert.ok(!candidates.some((r) => r.model === "paid-model"), "persisted validation cannot add a paid model to the free route pool");
assert.equal(routeContext.isEligibleFreeModel("openrouter", "vendor/model:free"), true);
assert.equal(routeContext.isEligibleFreeModel("openrouter", "vendor/model"), false, "OpenRouter paid routes are excluded even if settings are tampered");
const quotaCliff = candidates[0];
routeContext.updateRouteOutcome(quotaCliff, "standard", "availability-failure", 429, null);
const afterQuota = routeContext.selectRoute("standard", Date.now());
assert.ok(afterQuota.length > 0, "quota cliff leaves a feasible route; no quota deadlock");
assert.ok(!afterQuota.some((r) => r.id === quotaCliff.id), "429 route is cooled down");
assert.ok(routeContext.settings.routeOutcomes[quotaCliff.key].dualWaitMs > 0, "quota pressure raises the virtual pacing queue");
const selectedFixture = afterQuota[0];
routeContext.updateRouteOutcome(selectedFixture, "standard", "response-valid", 200, 12);
assert.equal(routeContext.settings.routeOutcomes[selectedFixture.key].valid, 1, "local response-valid evidence is counted");
assert.ok(routeContext.selectRoute("standard", Date.now()).some((r) => r.id === selectedFixture.id), "healthy route remains feasible");
const shapeRoute = afterQuota.find((r) => r.id !== selectedFixture.id) || selectedFixture;
for (let i = 0; i < 4; i++) routeContext.updateRouteOutcome(shapeRoute, "standard", "response-invalid", 200, null);
assert.ok(routeContext.settings.routeOutcomes[shapeRoute.key].cooldownUntil > Date.now(), "CUSUM shape drift quarantines a route temporarily");
assert.ok(routeContext.settings.routeOutcomes[shapeRoute.key].resetReason.includes("quarantine"), "CUSUM reset is journalable with a reason");

const redact = eval("(" + extract("redact").replace(/^function redact/, "function") + ")");
assert.ok(!redact("key is sk-secret-123 ok", "sk-secret-123").includes("sk-secret-123"));
assert.ok(!redact("Authorization: Bearer abc.def-123", "").includes("abc.def-123"));

const fmtDuration = eval("(" + extract("fmtDuration").replace(/^function fmtDuration/, "function") + ")");
assert.equal(fmtDuration(90_000), "1m 30s");
assert.equal(fmtDuration(3_660_000), "1h 01m");

/* PWA: manifest, icons, versioned offline shell. */
assert.equal(manifest.name, "Winkit");
assert.equal(manifest.display, "standalone");
assert.ok(manifest.theme_color && manifest.background_color);
for (const icon of manifest.icons) {
  assert.ok(existsSync(new URL(icon.src.replace("./", ""), root)), "icon exists: " + icon.src);
}
assert.match(sw, /winkit-v2-/);
assert.ok(sw.includes('startsWith(BASE + "apps/")'), "service worker leaves other apps alone");

/* apps/winkit redirects to root, preserving query and hash. */
assert.match(redirect, /location\.replace\("\.\.\/\.\.\/" \+ location\.search \+ location\.hash\)/);
assert.ok(existsSync(new URL("apps/winkit/public/winkit.mjs", root)), "daemon asset kept");

console.log("winkit-v2-ui: all checks passed");
