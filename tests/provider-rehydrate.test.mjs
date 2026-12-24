/* Provider rehydration honesty: a local provider connected via the picker
   (LMStudio / custom LAN endpoint, keyless, probe-validated) must still be
   a usable model after a page reload. Before the fix the picker persisted
   customProviders without local/notFree and index.html rehydrated them
   without those flags, so hasUsableModel() demanded a key the local
   provider never had: "No model yet · connect" for a connected model.
   Run: node tests/provider-rehydrate.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const html = read("landing/index.html");
const picker = read("assets/provider-picker.js");
const sw = read("sw.js");

function extract(src, name) {
  const start = src.indexOf("function " + name + "(");
  assert.ok(start >= 0, name + " exists in index.html");
  let depth = 0;
  for (let i = src.indexOf("{", start); i < src.length; i++) {
    if (src[i] === "{") depth++;
    if (src[i] === "}" && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error("unbalanced " + name);
}
const load = (name) => eval("(" + extract(html, name)
  .replace(new RegExp("^function " + name), "function") + ")");

const safeProviderBase = load("safeProviderBase");
const customProviderEntry = eval("(" + extract(html, "customProviderEntry")
  .replace(/^function customProviderEntry/, "function") + ")");

/* --- legacy saved entries (no flags persisted): local is derived from
       the base host, cloud stays cloud --- */
let e = customProviderEntry("lmstudio",
  { name: "LMStudio", base: "http://127.0.0.1:1234/v1", doc: "", models: ["qwen"] }, null, false);
assert.ok(e, "legacy LMStudio entry rehydrates");
assert.equal(e.local, true, "loopback base rehydrates as local (keyless usable)");
assert.equal(e.base, "http://127.0.0.1:1234/v1");

e = customProviderEntry("custom-abc",
  { name: "Custom endpoint", base: "http://192.168.1.50:8080/v1", doc: "", models: ["m"] }, null, false);
assert.equal(e.local, true, "LAN base rehydrates as local");

e = customProviderEntry("groq",
  { name: "Groq", base: "https://api.groq.com/openai/v1", doc: "", models: ["m"] }, null, true);
assert.ok(!e.local, "cloud https base does not become local");
assert.ok(!e.notFree, "no invented paid flag for legacy cloud entry");

/* --- flags persisted by the picker win over derivation --- */
e = customProviderEntry("somepaid",
  { name: "Paid", base: "https://api.example.com/v1", doc: "", models: ["m"], local: false, notFree: true }, null, true);
assert.equal(e.notFree, true, "persisted notFree survives reload (never silently free)");
assert.ok(!e.local);

e = customProviderEntry("vllm",
  { name: "vLLM", base: "https://localhost:8443/v1", doc: "", models: ["m"], local: true, notFree: false }, null, false);
assert.equal(e.local, true, "persisted local survives reload");

/* --- a picker save over a built-in must not strip the built-in's flags --- */
e = customProviderEntry("ollama",
  { name: "Ollama local", base: "http://localhost:11434/v1", doc: "", models: ["llama"] },
  { name: "Ollama local", local: true, paceMs: 0, defaultModel: "", freeModels: [] }, false);
assert.equal(e.local, true, "built-in ollama stays local after picker save + reload");

e = customProviderEntry("mistral",
  { name: "Mistral", base: "https://api.mistral.ai/v1", doc: "", models: ["m"] },
  { name: "Mistral", notFree: true, paceMs: 1200, defaultModel: "mistral-small-latest", freeModels: [] }, true);
assert.equal(e.notFree, true, "built-in paid flag survives picker save + reload");
assert.equal(e.paceMs, 1200, "built-in pacing survives picker save + reload");
assert.equal(e.defaultModel, "mistral-small-latest");

/* --- unsafe bases still refused on rehydration --- */
assert.equal(customProviderEntry("evil",
  { name: "Evil", base: "http://evil.example.com/v1", doc: "", models: [] }, null, true), null,
  "public http base with a key is refused");
assert.equal(customProviderEntry("evil2",
  { name: "Evil", base: "javascript:alert(1)", doc: "", models: [] }, null, false), null);

/* --- end to end: rehydrated local entry + validated model + no key is
       usable, which is what Start readiness consults --- */
const entry = customProviderEntry("lmstudio",
  { name: "LMStudio", base: "http://127.0.0.1:1234/v1", doc: "", models: ["qwen"] }, null, false);
const settings = { providerId: "lmstudio", model: "qwen", keys: {}, validated: { lmstudio: ["qwen"] } };
const PROVIDERS = { lmstudio: entry };
const runConfig = () => ({ power: "free" });
const hasUsableModel = load("hasUsableModel");
assert.equal(hasUsableModel(), true,
  "connected local model is still usable after reload (no phantom reconnect)");

/* --- wiring: picker persists the flags, index rehydrates through the
       helper, shell change ships with a cache bump --- */
assert.ok(picker.includes("local: c.local"), "picker persists base-derived local flag");
assert.ok(picker.includes("notFree:"), "picker persists notFree flag");
assert.ok(html.includes("customProviderEntry(id"), "rehydration loop uses the helper");
assert.ok(!sw.includes('ui-deep-polish-2"'), "sw cache version bumped for shell change");


/* --- stranded keyless local entry: persisted local:false (picker judged
       locality by name before the base-host fix) must not demand a key
       forever when the base is loopback/LAN and no key exists; a keyed
       LAN proxy keeps local:false so its key is still sent --- */
e = customProviderEntry("custom-lan",
  { name: "Custom endpoint", base: "http://192.168.1.50:11434/v1", doc: "", models: ["llama"], local: false, notFree: true }, null, false);
assert.equal(e.local, true, "keyless LAN entry rehydrates local despite stale local:false");
e = customProviderEntry("custom-proxy",
  { name: "Custom endpoint", base: "https://192.168.1.50:4000/v1", doc: "", models: ["m"], local: false, notFree: true }, null, true);
assert.equal(e.local, false, "keyed LAN proxy stays non-local so the key is sent");
assert.equal(e.notFree, true, "keyed LAN proxy stays notFree");


/* --- IPv6 loopback: URL.hostname is "[::1]" bracketed, so a bare "::1"
       comparison never matched and http://[::1] bases were refused --- */
assert.equal(safeProviderBase("http://[::1]:11434/v1", false), "http://[::1]:11434/v1",
  "keyless IPv6 loopback base is allowed");
assert.equal(safeProviderBase("http://[::1]:11434/v1", true), "http://[::1]:11434/v1",
  "keyed IPv6 loopback base is allowed (loopback http)");
assert.equal(safeProviderBase("http://[2001:db8::1]/v1", false), "",
  "public IPv6 http base still refused");

console.log("provider-rehydrate: ok");
