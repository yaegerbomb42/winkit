/* Connect-input normalization: the most common first-run pastes must not
   be refused or silently saved broken.
   - Scheme-less bases ("192.168.1.50:11434/v1", "localhost:11434/v1",
     "api.groq.com/openai/v1") failed URL parsing in safeProviderBase, so
     the keyless LAN connect shipped in #566 still refused the exact
     address a user copies from their Ollama box.
   - Endpoint URLs pasted as the base (".../v1/chat/completions",
     ".../v1/models") saved fine, then every call appended the path again
     (/chat/completions/chat/completions) and failed cryptically.
   - Keys pasted as "Bearer <key>" or wrapped in quotes were sent verbatim
     ("Bearer Bearer <key>") and rejected by the provider.
   Normalization only repairs the paste; safeProviderBase stays the final
   egress guard and keyEgressDecision still sees the normalized key, so a
   re-pasted saved key cannot ride to a new host by wearing a prefix.
   Run: node tests/connect-input-normalize.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const html = read("landing/index.html");
const picker = read("assets/provider-picker.js");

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

const normalizeConnectBase = load("normalizeConnectBase");
const normalizePastedKey = load("normalizePastedKey");
const safeProviderBase = load("safeProviderBase");

/* --- scheme-less bases get the scheme their host class implies --- */
assert.equal(normalizeConnectBase("192.168.1.50:11434/v1"), "http://192.168.1.50:11434/v1");
assert.equal(normalizeConnectBase("localhost:11434/v1"), "http://localhost:11434/v1");
assert.equal(normalizeConnectBase("127.0.0.1:1234/v1"), "http://127.0.0.1:1234/v1");
assert.equal(normalizeConnectBase("my-mac.local:11434/v1"), "http://my-mac.local:11434/v1");
assert.equal(normalizeConnectBase("100.101.2.3:11434/v1"), "http://100.101.2.3:11434/v1",
  "Tailscale CGNAT infers http like the other private classes");
assert.equal(normalizeConnectBase("api.groq.com/openai/v1"), "https://api.groq.com/openai/v1");
assert.equal(normalizeConnectBase("//api.example.com/v1"), "https://api.example.com/v1");
assert.equal(normalizeConnectBase("  api.example.com/v1/  "), "https://api.example.com/v1");

/* --- explicit schemes are never rewritten --- */
assert.equal(normalizeConnectBase("https://api.example.com/v1"), "https://api.example.com/v1");
assert.equal(normalizeConnectBase("http://192.168.1.50:11434/v1"), "http://192.168.1.50:11434/v1");
assert.equal(normalizeConnectBase("http://api.example.com/v1"), "http://api.example.com/v1",
  "explicit public http stays explicit so safeProviderBase can refuse it");

/* --- endpoint suffixes pasted as the base are trimmed to the base --- */
assert.equal(normalizeConnectBase("https://api.example.com/v1/chat/completions"),
  "https://api.example.com/v1");
assert.equal(normalizeConnectBase("https://api.example.com/v1/models"),
  "https://api.example.com/v1");
assert.equal(normalizeConnectBase("192.168.1.50:11434/v1/chat/completions/"),
  "http://192.168.1.50:11434/v1");
assert.equal(normalizeConnectBase("https://api.example.com/models/v1"),
  "https://api.example.com/models/v1", "only a trailing endpoint suffix is trimmed");

/* --- junk stays junk for the guard to refuse; empty stays empty --- */
assert.equal(normalizeConnectBase(""), "");
assert.equal(normalizeConnectBase("   "), "");
assert.equal(safeProviderBase(normalizeConnectBase("http://api.example.com/v1"), true), "",
  "normalization never launders a keyed public-http base past the egress guard");
assert.equal(safeProviderBase(normalizeConnectBase("192.168.1.50:11434/v1"), false),
  "http://192.168.1.50:11434/v1", "normalized LAN base passes the guard keyless");
assert.equal(safeProviderBase(normalizeConnectBase("192.168.1.50:11434/v1"), true), "",
  "keyed LAN http still refused by the guard, normalization or not");

/* --- pasted keys: Bearer prefix and wrapping quotes come off --- */
assert.equal(normalizePastedKey("sk-abc123"), "sk-abc123");
assert.equal(normalizePastedKey("  sk-abc123  "), "sk-abc123");
assert.equal(normalizePastedKey("Bearer sk-abc123"), "sk-abc123");
assert.equal(normalizePastedKey("bearer  sk-abc123"), "sk-abc123");
assert.equal(normalizePastedKey('"sk-abc123"'), "sk-abc123");
assert.equal(normalizePastedKey("'sk-abc123'"), "sk-abc123");
assert.equal(normalizePastedKey('"Bearer sk-abc123"'), "sk-abc123");
assert.equal(normalizePastedKey(""), "");
assert.equal(normalizePastedKey("sk-bearer-abc"), "sk-bearer-abc",
  "a key merely containing 'bearer' is untouched");

/* --- wiring: every connect surface normalizes before guarding/saving --- */
assert.ok(picker.includes("normalizeConnectBase($id(\"pp-base\").value)"),
  "picker collect() normalizes the base");
assert.ok(picker.includes("normalizePastedKey($id(\"pp-key\").value)"),
  "picker collect() normalizes the key before keyEgressDecision sees it");
assert.ok(html.includes("normalizeConnectBase($(\"ollama-url\").value)"),
  "setup Ollama address normalizes");
assert.ok(html.includes("normalizeConnectBase($(\"runner-url\").value)"),
  "setup daemon address normalizes");
assert.ok(html.includes("normalizePastedKey($(\"api-key\").value)"),
  "setup API key normalizes");

console.log("connect-input-normalize: ok");
