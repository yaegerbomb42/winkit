/* Settings persistence honesty (CEO cycle 2026-12-22 08:45): a failed
   localStorage write (quota / private mode / blocked storage) was
   swallowed, so the picker said "Connected" and a reload silently lost
   the key with no explanation. Malformed stored shapes (arrays where
   maps belong, non-string key values) also survived load and then
   silently dropped keys on the next persist (JSON.stringify of an
   array discards named properties) or rode out as "[object Object]".
   Run: node tests/settings-persistence.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const root = new URL("../", import.meta.url);
const html = readFileSync(new URL("landing/index.html", root), "utf8");
const picker = readFileSync(new URL("assets/provider-picker.js", root), "utf8");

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

/* --- loadSettings shape hardening, exercised with stubs --- */
function loadWith(stored) {
  const fn = new Function(
    "localStorage", "SETTINGS_KEY", "PROVIDERS", "PRESETS",
    "RUN_CONFIG_OPTIONS", "normalizeRunConfig",
    extract(html, "loadSettings") + "; return loadSettings();");
  return fn(
    { getItem: () => stored },
    "winkit.v2.settings",
    { gemini: { base: "https://x" }, ollama: { base: "http://localhost:11434" } },
    [{ id: "1h" }],
    { oversight: ["1h"] },
    (c) => c || {});
}

let s = loadWith(JSON.stringify({
  providerId: "gemini", keys: ["not", "a", "map"],
  validated: [], health: [], customProviders: [], viewToggles: []
}));
assert.deepEqual(s.keys, {}, "array keys map resets to a plain map, not an array that drops named props on persist");
assert.deepEqual(s.validated, {}, "array validated resets");
assert.deepEqual(s.health, {}, "array health resets");
assert.deepEqual(s.customProviders, {}, "array customProviders resets");

s = loadWith(JSON.stringify({
  providerId: "gemini",
  keys: { gemini: { nested: true }, ollama: 42, good: "sk-real" }
}));
assert.deepEqual(s.keys, { good: "sk-real" },
  "non-string key values are dropped at load, never sent as [object Object]");

s = loadWith(JSON.stringify({
  providerId: "__proto__",
  customProviders: { "__proto__": { base: "https://evil.example" }, constructor: { base: "https://evil.example" } }
}));
assert.equal(s.providerId, "gemini", "forbidden provider id never becomes active");
assert.deepEqual(s.customProviders, {}, "forbidden custom provider ids are dropped at load");

s = loadWith("null");
assert.equal(s.providerId, "gemini", "null stored settings load as defaults");
s = loadWith(JSON.stringify({ providerId: "gemini", keys: { gemini: "sk-keep" } }));
assert.equal(s.keys.gemini, "sk-keep", "well-formed saved key survives load");

/* --- persist failure is surfaced, never silent --- */
assert.match(html, /settingsPersistFailed/,
  "persist failure is tracked so callers can disclose it");
const persist = extract(html, "persistSettings");
assert.match(persist, /return false/, "persistSettings reports failure to its caller");
assert.match(persist, /setup-status/, "persist failure is written to the aria-live setup status");
assert.match(persist, /will not survive a reload|not saved/i,
  "failure message says what happened and the consequence");
assert.match(picker, /settingsPersistFailed/,
  "picker save discloses a persist failure instead of an unqualified Connected");

console.log("settings-persistence: all assertions passed");
