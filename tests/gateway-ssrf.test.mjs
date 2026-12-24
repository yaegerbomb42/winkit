/* SubQ P2: gateway provider baseUrl SSRF. Plain global fetch, ?-suffix path
   trick, agent model-command loopback. Failing-first.
   Run: node --import ./tests/register-ts-loader.mjs --test tests/gateway-ssrf.test.mjs */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const daemon = await import("../public/winkit.mjs");
const fakeRes = () => ({ status: 0, body: "", headers: {}, on() {}, removeListener() {},
  writeHead(s, h) { this.status = s; this.headers = h || {}; },
  write(c) { this.body += typeof c === "string" ? c : Buffer.from(c).toString(); },
  end(b) { if (b) this.body += b; } });
const okJson = { id: "x", choices: [{ message: { content: "done" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 2 } };
const resp = () => ({ ok: true, status: 200, headers: { get: () => null, forEach() {} }, text: async () => JSON.stringify(okJson), json: async () => okJson, body: null });

async function runGateway(cand, env = { WINKIT_ALLOW_LOCAL_PROVIDERS: "0", WINKIT_HOSTED: "0" }) {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-ssrf-"));
  const w = { id: "ws-ssrf", work, runtimePlan: null, run: null };
  const upstream = { protocol: "openai-chat", baseUrl: cand.baseUrl, apiKey: "k", model: cand.model, maxTokens: 1000,
    routing: { strategy: "fallback", candidates: [cand], health: {}, maxAttempts: 1 } };
  const res = fakeRes();
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push(String(url)); return resp(); };
  try {
    await daemon.gatewayMessages({}, res, { model: "claude-sonnet-4", max_tokens: 100, messages: [{ role: "user", content: "hi" }] }, upstream, w);
  } finally { globalThis.fetch = real; process.env = saved; }
  return { res, calls };
}
const cand = (baseUrl, extra = {}) => ({ profileId: "p1", providerId: "custom", protocol: "openai-chat", baseUrl, apiKey: "k", model: "m", label: "p1", ...extra });

test("loopback gateway baseUrl is refused before any fetch", async () => {
  const { calls, res } = await runGateway(cand("http://127.0.0.1:3000/api/daemon"));
  assert.deepEqual(calls, [], "no fetch to loopback");
  assert.notEqual(res.status, 200);
});

test("private LAN gateway baseUrl is refused before any fetch", async () => {
  const { calls } = await runGateway(cand("http://192.168.1.10:8080/v1"));
  assert.deepEqual(calls, []);
});

test("?-suffix baseUrl path trick is refused", async () => {
  const { calls } = await runGateway(cand("https://provider.example/api/daemon/local-pair?"));
  assert.deepEqual(calls, []);
});

test("fragment baseUrl is refused", async () => {
  const { calls } = await runGateway(cand("https://provider.example/v1#x"));
  assert.deepEqual(calls, []);
});

test("operator-allowed Ollama loopback still works, hosted never does", async () => {
  const ollama = cand("http://127.0.0.1:11434/v1", { providerId: "ollama" });
  const ok = await runGateway(ollama, { WINKIT_ALLOW_LOCAL_PROVIDERS: "1", WINKIT_HOSTED: "0" });
  assert.equal(ok.calls.length, 1, "ollama fetch dispatched");
  const hosted = await runGateway(ollama, { WINKIT_ALLOW_LOCAL_PROVIDERS: "1", WINKIT_HOSTED: "1" });
  assert.deepEqual(hosted.calls, [], "hosted refuses loopback even with flag");
  const noFlag = await runGateway(ollama, { WINKIT_ALLOW_LOCAL_PROVIDERS: "0", WINKIT_HOSTED: "0" });
  assert.deepEqual(noFlag.calls, [], "no operator flag, no loopback");
});

test("safeProviderBaseUrl rejects loopback/private/query/fragment (agent path)", () => {
  for (const bad of ["http://127.0.0.1:11434/v1", "http://10.0.0.5/v1", "http://[::1]/v1",
    "https://provider.example/v1?x=1", "https://provider.example/v1#frag", "http://localhost:3000/v1"]) {
    assert.equal(daemon.safeProviderBaseUrl(bad), null, bad);
  }
  assert.equal(daemon.safeProviderBaseUrl("https://api.groq.com/openai/v1"), "https://api.groq.com/openai/v1");
});
