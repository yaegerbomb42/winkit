// Tests for the canonical YAEGER_API_BRIDGE block injected at the top of the
// published app HTML. The block is extracted from apps/drive/index.html
// (falling back to apps/puckoff/index.html) and executed in node:vm with fake
// window/fetch/XHR/WebSocket globals, so no browser or network is involved.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const VPS_ORIGIN = "https://147-224-158-118.sslip.io";
const VPS_API = VPS_ORIGIN + "/api";

function bridgeSource() {
  for (const rel of ["apps/drive/index.html", "apps/puckoff/index.html"]) {
    const file = join(ROOT, rel);
    if (!existsSync(file)) continue;
    const html = readFileSync(file, "utf8");
    const m = html.match(/<!-- YAEGER_API_BRIDGE -->\s*<script>([\s\S]*?)<\/script>/);
    if (m) return { source: m[1], rel };
  }
  throw new Error("no YAEGER_API_BRIDGE block found in apps/drive or apps/puckoff");
}

function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function loadBridge({ prelude } = {}) {
  const { source, rel } = bridgeSource();
  const state = { reject: false };
  const calls = { fetch: [], xhr: [], ws: [], es: [] };
  const localStorage = makeStorage();
  const location = { href: "https://hub.test/apps/drive/index.html" };

  class FakeXHR {
    open(method, url) {
      calls.xhr.push({ method, url });
    }
  }
  class FakeWS {
    constructor(url, protos) {
      this.url = url;
      this.protos = protos;
      calls.ws.push({ url, protos });
    }
  }
  class FakeES {
    constructor(url, cfg) {
      calls.es.push({ url, cfg });
    }
  }

  const window = {
    fetch(input, init) {
      const url = typeof input === "string" ? input : String(input && input.url);
      calls.fetch.push({ url, init });
      if (state.reject) return Promise.reject(new TypeError("network down"));
      return Promise.resolve({ ok: true, url });
    },
    XMLHttpRequest: FakeXHR,
    WebSocket: FakeWS,
    EventSource: FakeES,
  };
  const sandbox = {
    window,
    location,
    localStorage,
    XMLHttpRequest: FakeXHR,
    WebSocket: FakeWS,
    EventSource: FakeES,
    URL,
    Request,
    Response,
    console,
  };
  const context = vm.createContext(sandbox);
  if (prelude) vm.runInContext(prelude, context, { filename: "bridge-test-prelude" });
  vm.runInContext(source, context, { filename: `YAEGER_API_BRIDGE (${rel})` });
  return { window, calls, state, localStorage, location, rel, source, context };
}

test("canonical bridge block is present and exposes YAEGER_API", () => {
  const env = loadBridge();
  assert.ok(env.source.trim().length > 0);
  assert.equal(env.window.YAEGER_API, VPS_API);
});

test("rewrites OpenAI chat-completions and model-listing requests", () => {
  const env = loadBridge();
  env.window.fetch("https://api.openai.com/v1/chat/completions", { method: "POST" });
  assert.equal(env.calls.fetch.at(-1).url, VPS_API + "/v1/chat/completions");
  env.window.fetch("https://api.openai.com/v1/models");
  assert.equal(env.calls.fetch.at(-1).url, VPS_API + "/v1/models");
});

test("routes /api/* requests to the VPS API origin", () => {
  const env = loadBridge();
  env.window.fetch("/api/notes");
  assert.equal(env.calls.fetch.at(-1).url, VPS_API + "/notes");
  env.window.fetch(VPS_API + "/notes");
  assert.equal(env.calls.fetch.at(-1).url, VPS_API + "/notes");
});

test("rewrites legacy hosts and bridge-relative prefixes", () => {
  const env = loadBridge();
  env.window.fetch("https://looper.icu/player/1");
  assert.equal(env.calls.fetch.at(-1).url, VPS_API + "/player/1");
  env.window.fetch("/challenges/abc");
  assert.equal(env.calls.fetch.at(-1).url, VPS_API + "/challenges/abc");
});

test("leaves data: URLs untouched", () => {
  const env = loadBridge();
  env.window.fetch("data:application/json,{}");
  assert.equal(env.calls.fetch.at(-1).url, "data:application/json,{}");
});

test("rewrites XMLHttpRequest.open targets", () => {
  const env = loadBridge();
  const xhr = new env.window.XMLHttpRequest();

  xhr.open("GET", "https://api.anthropic.com/v1/messages");
  assert.equal(env.calls.xhr.at(-1).method, "GET");
  assert.equal(env.calls.xhr.at(-1).url, VPS_API + "/v1/messages");

  xhr.open("POST", "https://api.openai.com/v1/chat/completions");
  assert.equal(env.calls.xhr.at(-1).method, "POST");
  assert.equal(env.calls.xhr.at(-1).url, VPS_API + "/v1/chat/completions");

  xhr.open("GET", "https://looper.icu/player/1");
  assert.equal(env.calls.xhr.at(-1).url, VPS_API + "/player/1");

  xhr.open("GET", "/api/notes");
  assert.equal(env.calls.xhr.at(-1).url, VPS_API + "/notes");

  xhr.open("GET", "data:application/json,{}");
  assert.equal(env.calls.xhr.at(-1).url, "data:application/json,{}");
});

test("rewrites WebSocket URLs for legacy hosts and path-only URLs", () => {
  const env = loadBridge();
  // The WebSocket/EventSource wrappers are installed lazily by the fetch wrapper.
  env.window.fetch("https://example.com/ping");

  new env.window.WebSocket("wss://puckoff.tech/socket.io/?EIO=4");
  assert.equal(env.calls.ws.at(-1).url, "wss://147-224-158-118.sslip.io/socket.io/?EIO=4");

  new env.window.WebSocket("/socket.io/?EIO=4");
  assert.equal(env.calls.ws.at(-1).url, "wss://147-224-158-118.sslip.io/socket.io/?EIO=4");

  new env.window.WebSocket("wss://example.com/ws");
  assert.equal(env.calls.ws.at(-1).url, "wss://example.com/ws");

  new env.window.EventSource("https://looper.icu/stream/feed");
  assert.equal(env.calls.es.at(-1).url, VPS_API + "/stream/feed");
});

test("offline fallback serves localStorage-backed JSON for notes, kv and health", async () => {
  const env = loadBridge();
  env.state.reject = true;
  env.localStorage.setItem("yaeger_offline_store:/api/notes", JSON.stringify([{ id: "n1", content: "cached" }]));
  env.localStorage.setItem("yaeger_kv:/api/kv/x", JSON.stringify({ a: 1 }));

  const notes = await (await env.window.fetch("/api/notes")).json();
  assert.deepEqual(notes, [{ id: "n1", content: "cached" }]);

  const kv = await (await env.window.fetch("/api/kv/x")).json();
  assert.deepEqual(kv, { value: { a: 1 }, items: { a: 1 } });

  const health = await (await env.window.fetch(VPS_API + "/health")).json();
  assert.deepEqual(health, { ok: true, status: "ok", service: "offline-fallback" });

  // POST /api/notes both returns the new item and persists it to localStorage.
  const created = await (
    await env.window.fetch("/api/notes", { method: "POST", body: JSON.stringify({ content: "fresh" }) })
  ).json();
  assert.match(created.id, /^local-\d+$/);
  assert.equal(created.content, "fresh");
  const stored = JSON.parse(env.localStorage.getItem("yaeger_offline_store:/api/notes"));
  assert.equal(stored[0].content, "fresh");
  assert.equal(stored[1].content, "cached");
});

test("BUG: WebSocket/EventSource rewrites are installed before the first fetch", {
  skip: "BUG: apps/drive/index.html:185-205 installs the WebSocket/EventSource wrappers inside window.fetch, so sockets opened before any fetch keep the legacy host",
}, () => {
  const env = loadBridge();
  new env.window.WebSocket("wss://puckoff.tech/socket.io/?EIO=4");
  assert.equal(env.calls.ws.at(-1).url, "wss://147-224-158-118.sslip.io/socket.io/?EIO=4");
  new env.window.EventSource("https://looper.icu/stream/feed");
  assert.equal(env.calls.es.at(-1).url, VPS_API + "/stream/feed");
});

test("BUG: rewriteUrl is defined once, not re-wrapped on every fetch", {
  skip: "BUG: apps/drive/index.html:172-184 reassigns rewriteUrl inside the fetch wrapper, nesting one wrapper per fetch call",
}, async () => {
  // Count extraHostRe.test() calls: each nested rewrite wrapper runs one.
  const env = loadBridge({
    prelude: `
      globalThis.__extraHostTests = 0;
      {
        const origTest = RegExp.prototype.test;
        RegExp.prototype.test = function (...args) {
          if (String(this).includes("puckoff")) globalThis.__extraHostTests++;
          return origTest.apply(this, args);
        };
      }
    `,
  });
  for (let i = 0; i < 5; i++) await env.window.fetch("https://example.com/" + i);

  env.context.__extraHostTests = 0;
  await env.window.fetch("https://example.com/probe");
  // One fetch performs at most two rewrite passes; a single wrapper means at
  // most two extraHostRe tests no matter how many fetches came before.
  assert.ok(
    env.context.__extraHostTests <= 2,
    `rewriteUrl wrappers nested after 5 fetches: ${env.context.__extraHostTests} extraHostRe tests for one fetch`,
  );
});

test("propagates failures for non-VPS requests", async () => {
  const env = loadBridge();
  env.state.reject = true;
  await assert.rejects(env.window.fetch("https://example.com/data"), /network down/);
});
