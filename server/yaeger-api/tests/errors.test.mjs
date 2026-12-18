// Error behaviour: invalid JSON, oversized bodies, missing-input 400s,
// LLM routes failing fast (JSON 500) against the dead upstream, thumb guard,
// and the SSE init event.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer } from "./helpers/server.mjs";

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });

test("invalid JSON on a readBody route is a 400 {error:'Invalid JSON'}", async () => {
  const cases = [
    ["/api/games/scores", "POST"],
    ["/api/notes", "POST"],
    ["/api/swarm/board", "POST"],
    ["/api/bucket", "POST"],
    ["/api/mynow/tally", "POST"],
    ["/api/auth/login", "POST"],
  ];
  for (const [path, method] of cases) {
    const r = await srv.req(path, {
      method,
      rawBody: "{not json",
      headers: { "Content-Type": "application/json" },
    });
    assert.equal(r.status, 400, `${method} ${path}`);
    assert.deepEqual(r.json, { error: "Invalid JSON" }, `${method} ${path}`);
  }
});

test("oversized body (>2MB): server destroys the socket; a 413 {error:'Payload too large'} is attempted", async () => {
  // readBody() calls req.destroy() once the cap is exceeded and the outer
  // catch then tries to answer 413. In practice the destroyed socket usually
  // wins the race and the client sees a connection reset instead of the
  // JSON response. Accept either observable outcome, but never a hang:
  // the raw helper's 5s timeout would reject with ETIMEDOUT instead.
  const big = "x".repeat(2_000_001);
  let outcome;
  try {
    const r = await srv.raw("/api/games/scores", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(big)) },
      body: big,
    });
    outcome = { status: r.status, json: r.json };
  } catch (err) {
    outcome = { error: err };
  }
  if (outcome.status !== undefined) {
    assert.equal(outcome.status, 413);
    assert.deepEqual(outcome.json, { error: "Payload too large" });
  } else {
    assert.notEqual(outcome.error.code, "ETIMEDOUT", "oversized request must not hang");
    assert.match(
      String(outcome.error.code ?? outcome.error.message),
      /ECONNRESET|EPIPE|socket hang up|fetch failed/i,
    );
  }
  // The server itself survives the aborted request.
  const ping = await srv.req("/ping");
  assert.equal(ping.status, 200);
});

test("missing chat input is a 400 {error:'messages array is required'} before any upstream call", async () => {
  for (const path of ["/api/llm/chat", "/api/chat/completions", "/api/chat", "/api/v1/chat/completions"]) {
    const r = await srv.req(path, { method: "POST", body: {} });
    assert.equal(r.status, 400, path);
    assert.deepEqual(r.json, { error: "messages array is required" }, path);
  }
});

test("missing prompt/input is a 400 {error:'prompt or messages is required'} on generate-style routes", async () => {
  for (const path of ["/api/generate", "/api/topics", "/api/studio/chat"]) {
    const r = await srv.req(path, { method: "POST", body: {} });
    assert.equal(r.status, 400, path);
    assert.deepEqual(r.json, { error: "prompt or messages is required" }, path);
  }
});

test("POST /api/ai without a query is a 400 {error:'Missing query.'}", async () => {
  const r = await srv.req("/api/ai", { method: "POST", body: {} });
  assert.equal(r.status, 400);
  assert.deepEqual(r.json, { error: "Missing query." });
});

test("LLM-backed routes fail fast with a JSON 500 when the upstream is dead", async () => {
  // Helper env: LITELLM_URL=http://127.0.0.1:9, no keys. callLiteLLM retries
  // once on smart-fast, then throws; the top-level catch answers
  // {error: err.message} with status 500. None of these may hang (the
  // helper's 5s AbortSignal would turn a hang into a test failure).
  const cases = [
    ["/api/llm/chat", { messages: [{ role: "user", content: "hi" }] }],
    ["/api/chat/completions", { messages: [{ role: "user", content: "hi" }] }],
    ["/api/chat/completions", { stream: true, messages: [{ role: "user", content: "hi" }] }],
    ["/api/generate", { prompt: "hi" }],
    ["/api/studio/chat", { prompt: "hi" }],
    ["/api/3d/generate", { prompt: "a camp" }],
    ["/api/games/mission", { game: "stickshot" }],
    ["/api/swarm/decompose", { goal: "build a thing" }],
    ["/api/mynow/insight", {}],
    ["/api/monk/reflect", { stream: "breathe" }],
    ["/api/generate-narration", { prompt: "scene" }],
    ["/api/board-agent/chat", { prompt: "status" }],
    ["/api/alexa/simulate", { query: "hi" }],
    ["/api/ai", { query: "why is the sky blue" }],
    ["/api/roadmap-analysis", { entries: [{ id: "e1" }] }],
    ["/api/v1/chat/completions", { messages: [{ role: "user", content: "hi" }] }],
    ["/api/v1/messages", { messages: [{ role: "user", content: "hi" }] }],
    ["/api/v1/gemini/models/gemini-test:generateContent", { contents: [{ parts: [{ text: "hi" }] }] }],
  ];
  for (const [path, body] of cases) {
    const started = Date.now();
    const r = await srv.req(path, { method: "POST", body });
    const elapsed = Date.now() - started;
    assert.equal(r.status, 500, `${path} -> ${r.status}: ${r.text.slice(0, 200)}`);
    assert.equal(typeof r.json.error, "string", path);
    assert.ok(r.json.error.length > 0, path);
    assert.ok(elapsed < 5000, `${path} took ${elapsed}ms`);
  }
});

test("GET /api/thumb only proxies allowed CDN hosts; others are a fast 400", async () => {
  for (const path of [
    "/api/thumb",
    "/api/thumb?u=" + encodeURIComponent("https://example.com/x.jpg"),
    "/api/thumb?u=" + encodeURIComponent("https://yaegerbomb42.github.io/x.jpg"),
  ]) {
    const r = await srv.req(path);
    assert.equal(r.status, 400, path);
    assert.deepEqual(r.json, { error: "thumb host not allowed" }, path);
  }
});

test("GET /api/stream sends an SSE init event immediately (then the client hangs up)", async () => {
  const controller = new AbortController();
  const res = await fetch(srv.base + "/api/stream", { signal: controller.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
  const reader = res.body.getReader();
  try {
    const first = await Promise.race([
      reader.read(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("no SSE chunk within 3s")), 3000)),
    ]);
    const text = new TextDecoder().decode(first.value ?? new Uint8Array());
    assert.match(text, /^data: /);
    const payload = JSON.parse(text.slice("data: ".length).trim());
    assert.equal(payload.type, "init");
    assert.equal(payload.current_step, 1);
    assert.ok(Array.isArray(payload.ledger));
  } finally {
    controller.abort();
    try { await reader.cancel(); } catch { /* already closed */ }
    try { reader.releaseLock(); } catch { /* already released */ }
  }
});
