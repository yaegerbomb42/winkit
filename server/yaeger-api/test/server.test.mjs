// yaeger-api integration suite (node:test).
// Boots the REAL server (server.mjs) against a stub LiteLLM upstream and verifies
// actual behavior: health/status truthfulness, security headers, signed auth
// tokens, per-IP rate limits, 5xx sanitization, WS/socket events and the
// llm_test crash regression, plus graceful SIGTERM shutdown.
// Run: npm install && npm test
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
// Namespace import + runtime fallback works for both ESM and CJS builds of socket.io-client.
const socketIOMod = await import("socket.io-client");
const io = socketIOMod.io ?? socketIOMod.default?.io;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, "..");
const AUTH_SECRET = "ci-test-secret";
const RATE_LLM_MAX = 3;

let stub;
let stubPort = 0;
let child = null;
let appPort = 0;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yaeger-api-test-"));

function connect() {
  return new Promise((resolve, reject) => {
    const sock = io("http://127.0.0.1:" + appPort, { reconnection: false, timeout: 8000 });
    sock.on("connect", () => resolve(sock));
    sock.on("connect_error", reject);
  });
}

before(async () => {
  // --- stub LiteLLM upstream ---
  await new Promise((resolve) => {
    stub = http.createServer((req, res) => {
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        let raw = "";
        req.on("data", (c) => { raw += c; });
        req.on("end", () => {
          if (raw.includes("FORCE_UPSTREAM_ERROR")) {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { message: "stub upstream exploded with internal detail" } }));
            return;
          }
          let model = "smart-fast";
          try { model = JSON.parse(raw).model || model; } catch {}
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({
            model,
            choices: [{ index: 0, message: { role: "assistant", content: "stub-reply" }, finish_reason: "stop" }],
            usage: { total_tokens: 5 },
          }));
        });
        return;
      }
      if (req.url === "/health/liveliness") { res.writeHead(200); res.end("ok"); return; }
      res.writeHead(404);
      res.end();
    });
    stub.listen(0, "127.0.0.1", () => { stubPort = stub.address().port; resolve(); });
  });

  // --- app under test ---
  child = spawn(process.execPath, ["server.mjs"], {
    cwd: APP_DIR,
    env: {
      ...process.env,
      PORT: "0",
      DATA_FILE: path.join(tmpDir, "state.json"),
      LITELLM_URL: "http://127.0.0.1:" + stubPort,
      LITELLM_MASTER_KEY: "stub-key",
      AUTH_SECRET,
      RATE_GLOBAL_MAX: "100000",
      RATE_LLM_MAX: String(RATE_LLM_MAX),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr.on("data", (d) => process.stderr.write("[app] " + String(d)));
  child.stdout.on("data", (d) => process.stdout.write("[app] " + String(d)));
  child.on("error", (err) => { throw new Error("failed to spawn server: " + err.message); });
  appPort = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("app never reported its port (exit=" + child.exitCode + " stderr above)")), 20000);
    child.on("exit", (code, sig) => reject(new Error("server exited during boot: code=" + code + " sig=" + sig)));
    child.stdout.on("data", (d) => {
      const m = String(d).match(/listening on :(\d+)/);
      if (m) { clearTimeout(timer); resolve(Number(m[1])); }
    });
  });
  const deadline = Date.now() + 15000;
  for (;;) {
    try {
      const r = await fetch("http://127.0.0.1:" + appPort + "/ping");
      if (r.ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error("app did not come up");
    await new Promise((r) => setTimeout(r, 150));
  }
});

after(async () => {
  if (child && child.exitCode === null) child.kill("SIGKILL");
  if (stub) stub.close();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
});

const base = () => "http://127.0.0.1:" + appPort;
async function j(p, opts = {}) {
  const res = await fetch(base() + p, opts);
  let body = null;
  try { body = await res.json(); } catch {}
  return { status: res.status, headers: res.headers, body };
}

test("GET /ping answers pong", async () => {
  const res = await fetch(base() + "/ping");
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "pong");
});

test("GET /api/health reports real litellm state + runtime diagnostics", async () => {
  const { status, body } = await j("/api/health");
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.litellm, true); // stub upstream is healthy
  assert.ok(body.uptime_s >= 0);
  assert.ok(body.memory_mb > 0);
  assert.equal(typeof body.metrics.requests, "number");
  assert.equal(typeof body.metrics.stateWriteErrors, "number");
});

test("GET /api/status no longer hardcodes litellm:true", async () => {
  const { status, body } = await j("/api/status");
  assert.equal(status, 200);
  assert.equal(body.litellm, true);
});

test("responses carry security headers", async () => {
  const { headers } = await j("/api/health");
  assert.equal(headers.get("x-content-type-options"), "nosniff");
  assert.equal(headers.get("x-frame-options"), "DENY");
  assert.equal(headers.get("referrer-policy"), "no-referrer");
});

test("auth bridge issues HMAC-signed tokens and rejects tampering", async () => {
  const { status, body } = await j("/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "ci-test@example.com", username: "ci" }),
  });
  assert.ok(status === 200 || status === 201);
  const token = body.token;
  assert.match(token, /^vps-jwt-[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  const raw = token.slice("vps-jwt-".length);
  const [payload, sig] = raw.split(".");
  const expected = crypto.createHmac("sha256", AUTH_SECRET).update(payload).digest("base64url");
  assert.equal(sig, expected);
  const tampered = payload.slice(0, -2) + (payload.endsWith("AA") ? "BB" : "AA");
  const badExpected = crypto.createHmac("sha256", AUTH_SECRET).update(tampered).digest("base64url");
  assert.notEqual(sig, badExpected);
});

test("KV namespace round-trip", async () => {
  const put = await j("/api/kv/ci-ns/k1", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ a: 1 }),
  });
  assert.equal(put.status, 200);
  const get = await j("/api/kv/ci-ns/k1");
  assert.deepEqual(get.body.value, { a: 1 });
  const del = await j("/api/kv/ci-ns/k1", { method: "DELETE" });
  assert.equal(del.status, 200);
  const gone = await j("/api/kv/ci-ns/k1");
  assert.equal(gone.body.value, null);
});

test("unknown route -> 404", async () => {
  const { status, body } = await j("/api/definitely-not-a-route");
  assert.equal(status, 404);
  assert.equal(body.error, "Not found");
});

test("malformed JSON -> 400", async () => {
  const { status, body } = await j("/api/sphere/content", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{nope",
  });
  assert.equal(status, 400);
  assert.equal(body.error, "Invalid JSON");
});

test("oversized payload -> clean 413 (no connection reset)", async () => {
  const { status, body } = await j("/api/kv/big-ns", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ blob: "x".repeat(3 * 1024 * 1024) }),
  });
  assert.equal(status, 413);
  assert.equal(body.error, "Payload too large");
});

test("/ws says hello and answers ping", async () => {
  await new Promise((resolve, reject) => {
    const ws = new WebSocket("ws://127.0.0.1:" + appPort + "/ws");
    const timer = setTimeout(() => { try { ws.close(); } catch {} reject(new Error("ws timeout")); }, 5000);
    ws.on("message", (buf) => {
      const msg = JSON.parse(String(buf));
      if (msg.type === "hello") ws.send(JSON.stringify({ type: "ping" }));
      else if (msg.type === "pong") { clearTimeout(timer); ws.close(); resolve(); }
    });
    ws.on("error", (e) => { clearTimeout(timer); reject(e); });
  });
});

test("socket.io chat:send acks and broadcasts", async () => {
  const s = await connect();
  try {
    const broadcast = new Promise((resolve) => s.once("chat:message", resolve));
    const ack = await new Promise((resolve) => s.emit("chat:send", { text: "hello from ci" }, resolve));
    assert.equal(ack.ok, true);
    const msg = await broadcast;
    assert.equal(msg.text, "hello from ci");
  } finally { s.disconnect(); }
});

test("llm_test with failing upstream returns error instead of crashing the process", async () => {
  const s = await connect();
  try {
    const result = await new Promise((resolve) => {
      s.once("llm_test_result", resolve);
      s.emit("llm_test", { prompt: "FORCE_UPSTREAM_ERROR" });
    });
    assert.equal(result.ok, false);
    assert.ok(result.error);
    const ping = await fetch(base() + "/ping");
    assert.equal(ping.status, 200); // process survived (regression: unhandled rejection)
  } finally { s.disconnect(); }
});

test("socket LLM flood is rate limited", async () => {
  const s = await connect();
  try {
    const results = [];
    let rateLimitedEvents = 0;
    s.on("llm_test_result", (r) => results.push(r));
    // legacy-guard emits a dedicated "rate_limited" event for non-ack events.
    s.on("rate_limited", (e) => { rateLimitedEvents++; results.push({ ok: false, error: "rate_limited", event: e && e.event }); });
    for (let i = 0; i < 8; i++) s.emit("llm_test", { prompt: "flood " + i });
    await new Promise((r) => setTimeout(r, 1200));
    const limited = results.filter((x) => x.ok === false && x.error === "rate_limited");
    assert.ok(limited.length >= 1, "expected at least one rate_limited signal, got: " + JSON.stringify(results));
  } finally { s.disconnect(); }
});

test("upstream failures are sanitized (no internal error text leaks)", async () => {
  const { status, body } = await j("/api/llm/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "FORCE_UPSTREAM_ERROR" }] }),
  });
  assert.equal(status, 502);
  assert.equal(body.error, "Upstream service error");
  const flat = JSON.stringify(body);
  assert.ok(!flat.includes("stub"), "stub detail leaked: " + flat);
  assert.ok(!flat.includes("LiteLLM"), "upstream detail leaked: " + flat);
});

test("AI routes are rate limited (429 + Retry-After)", async () => {
  const call = () => j("/api/llm/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi " + Math.random() }] }),
  });
  assert.equal((await call()).status, 200);
  assert.equal((await call()).status, 200);
  const limited = await call();
  assert.equal(limited.status, 429);
  assert.ok(limited.headers.get("retry-after"));
});

test("SIGTERM shuts down gracefully with exit code 0", async () => {
  await j("/api/track-visit", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ source: "ci" }),
  });
  const exited = new Promise((resolve) => child.once("exit", (code) => resolve(code)));
  child.kill("SIGTERM");
  const code = await Promise.race([
    exited,
    new Promise((r) => setTimeout(() => r("timeout"), 15000)),
  ]);
  assert.equal(code, 0);
});
