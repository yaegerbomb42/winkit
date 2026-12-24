/* Runtime bounds for the no-VM browser loop: a provider call must not
   hang a deadline run forever (budget was only checked between steps,
   and the verify call has no deadline at all), and a provider response
   body must not be read unbounded into tab memory (custom endpoints are
   user-supplied; a buggy/hostile one could OOM the run). A timeout is a
   ProviderError so the fallback chain advances; a user kill stays an
   AbortError; whether a timed-out call spent tokens is UNCERTAIN. */
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import assert from "node:assert/strict";

const html = readFileSync(new URL("../landing/index.html", import.meta.url), "utf8");
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
assert.equal(scripts.length, 1);
new Script(scripts[0], { filename: "index.html:inline" });
const js = scripts[0];

function extract(kind, name) {
  const start = js.indexOf(kind + " " + name + (kind === "class" ? " " : "("));
  assert.ok(start >= 0, name + " exists");
  let depth = 0;
  for (let i = js.indexOf("{", start); i < js.length; i++) {
    if (js[i] === "{") depth++;
    if (js[i] === "}" && --depth === 0) return js.slice(start, i + 1);
  }
  throw new Error("unbalanced " + name);
}

const fns = eval(`(() => {
  const PROVIDERS = { test: { name: "TestProv", base: "https://example.test/v1" },
                      ollama: { name: "Ollama", base: "http://127.0.0.1:11434/v1", local: true } };
  const providerBase = (id) => PROVIDERS[id].base;
  const safeProviderBase = (b) => b;
  const authHeaders = () => ({ "Content-Type": "application/json" });
  ${extract("class", "ProviderError")}
  ${["redact", "plainHttpError", "networkError", "providerBodyCapBytes",
     "providerCallTimeoutMs"].map((n) => extract("function", n)).join("\n")}
  ${extract("async function", "readBodyCapped")}
  ${extract("async function", "providerFetch")}
  return { ProviderError, providerBodyCapBytes, providerCallTimeoutMs, providerFetch };
})()`);

/* Timeout sizing: no deadline still bounded; deadline remaining clamps;
   local models get longer (first load), never unbounded. */
assert.equal(fns.providerCallTimeoutMs(null, 0, false), 180000);
assert.equal(fns.providerCallTimeoutMs(null, 0, true), 600000);
assert.equal(fns.providerCallTimeoutMs(600000, 0, false), 180000, "per-call cap wins");
assert.equal(fns.providerCallTimeoutMs(600000, 570000, false), 30000, "remaining wins");
assert.equal(fns.providerCallTimeoutMs(600000, 999999, false), 10000, "past deadline floors, never hangs");
assert.ok(fns.providerBodyCapBytes() >= 1024 * 1024 && fns.providerBodyCapBytes() <= 16 * 1024 * 1024);

/* Stalled provider: timeout ProviderError (fallback can advance),
   UNCERTAIN spend disclosed, not an AbortError. */
globalThis.fetch = (url, opts) => new Promise((_, reject) => {
  opts.signal.addEventListener("abort", () => {
    const e = new Error("aborted"); e.name = "AbortError"; reject(e);
  });
});
await assert.rejects(
  fns.providerFetch("test", "k", "/chat/completions", { method: "POST", body: {}, timeoutMs: 30 }),
  (e) => e instanceof fns.ProviderError && /did not answer within/.test(e.message) && /UNCERTAIN/.test(e.message),
  "stalled call times out as ProviderError");

/* User kill during a call stays AbortError, never a provider error. */
const killer = new AbortController();
setTimeout(() => killer.abort(), 20);
await assert.rejects(
  fns.providerFetch("test", "k", "/chat/completions", { method: "POST", body: {}, timeoutMs: 60000, signal: killer.signal }),
  (e) => e.name === "AbortError" && !(e instanceof fns.ProviderError),
  "kill abort preserved");

/* Oversize body: refused while streaming, reader cancelled. */
let cancelled = false;
globalThis.fetch = async () => new Response(new ReadableStream({
  pull(c) { c.enqueue(new TextEncoder().encode("x".repeat(4096))); },
  cancel() { cancelled = true; }
}), { status: 200, headers: { "Content-Type": "application/json" } });
await assert.rejects(
  fns.providerFetch("test", "k", "/models", { maxBytes: 8192, timeoutMs: 60000 }),
  (e) => e instanceof fns.ProviderError && /more than/.test(e.message),
  "oversize body refused");
assert.ok(cancelled, "reader cancelled on cap");

/* Slow-drip body: timeout covers the read, not just the headers. */
globalThis.fetch = async (url, opts) => new Response(new ReadableStream({
  start(c) {
    c.enqueue(new TextEncoder().encode('{"partial":'));
    opts.signal.addEventListener("abort", () => {
      const e = new Error("aborted"); e.name = "AbortError"; c.error(e);
    });
  }
}), { status: 200 });
await assert.rejects(
  fns.providerFetch("test", "k", "/chat/completions", { method: "POST", body: {}, timeoutMs: 30 }),
  (e) => e instanceof fns.ProviderError && /did not answer within/.test(e.message),
  "slow-drip body times out");

/* Normal + error paths unchanged. */
globalThis.fetch = async () => new Response(JSON.stringify({ data: [{ id: "m1" }] }), { status: 200 });
assert.deepEqual(await fns.providerFetch("test", "k", "/models", {}), { data: [{ id: "m1" }] });
globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: "slow down" } }),
  { status: 429, headers: { "retry-after": "7" } });
await assert.rejects(fns.providerFetch("test", "k", "/models", {}),
  (e) => e instanceof fns.ProviderError && e.status === 429 && e.retryAfterMs === 7000);

/* Wiring: retry loop bounds each attempt by the deadline; setup
   validation is bounded too. */
const loop = js.slice(js.indexOf("async function chatWithRetries"), js.indexOf("async function runInBrowser"));
assert.ok(loop.includes("providerCallTimeoutMs(deadlineMs, active.elapsedMs"), "attempt timeout from deadline");
assert.ok(js.includes('providerFetch(id, key, "/models", { timeoutMs: 30000 })'), "validate bounded");

console.log("provider-call-bounds: ok");
