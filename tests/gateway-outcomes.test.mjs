import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const daemon = await import("../public/winkit.mjs");

const fakeRes = () => ({
  status: 0, body: "", headers: {},
  on() {}, removeListener() {},
  writeHead(s, h) { this.status = s; this.headers = h || {}; },
  write(c) { this.body += typeof c === "string" ? c : Buffer.from(c).toString(); },
  end(b) { if (b) this.body += b; },
});
const okJson = { id: "chatcmpl-1", choices: [{ message: { content: "done" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 2 } };
const body = (stream = false) => ({ model: "claude-sonnet-4", max_tokens: 100, stream, messages: [{ role: "user", content: "hi" }] });

async function runGateway({ candidates, handler, run = null, stream = false }) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-gw-"));
  const w = { id: "ws-gw", work, runtimePlan: null, run };
  const upstream = { protocol: "openai-chat", baseUrl: "https://provider.example/v1", apiKey: "k", model: candidates[0].model, maxTokens: 1000,
    routing: { strategy: "fallback", candidates, health: {}, maxAttempts: 5 } };
  const res = fakeRes();
  const real = globalThis.fetch;
  let n = 0;
  globalThis.fetch = async () => handler(++n);
  try { await daemon.gatewayMessages({}, res, body(stream), upstream, w); }
  finally { globalThis.fetch = real; }
  return { res, w };
}
const cand = (profileId, model) => ({ profileId, providerId: "openai", protocol: "openai-chat", baseUrl: "https://provider.example/v1", apiKey: "k", model, label: profileId });
const resp = (status, json = okJson) => ({ ok: status < 300, status, headers: { get: () => null, forEach() {} }, text: async () => JSON.stringify(json), json: async () => json, body: null });

test("429→success: outage recorded, success is unknown-outcome evidence, attribution unknown without run", async () => {
  const { w } = await runGateway({
    candidates: [cand("p1", "gpt-4o"), cand("p2", "deepseek-chat")],
    handler: (n) => (n === 1 ? resp(429, { error: "rate" }) : resp(200)),
  });
  const outcomes = w.routeOutcomes || [];
  assert.equal(outcomes.length, 2);
  assert.equal(outcomes[0].outcome, "provider-outage");
  assert.equal(outcomes[0].status, 429);
  assert.equal(outcomes[1].outcome, "unknown", "HTTP 200 is not verified success");
  assert.equal(outcomes[1].servedModel, "deepseek-chat");
  assert.equal(outcomes[1].requestedModel, "claude-sonnet-4");
  assert.equal(outcomes[1].fallbackReason, "failover");
  assert.ok(outcomes.every((o) => o.attribution === "unknown" && o.runId === null), "never guess attribution");
  assert.ok(outcomes.every((o) => typeof o.timeToHeadersMs === "number"));
});

test("vision→text fallback strips images and records capability tier", async () => {
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-gw-"));
  const w = { id: "ws-gw", work, runtimePlan: null, run: { runId: "run-1" } };
  const upstream = { protocol: "openai-chat", baseUrl: "https://provider.example/v1", apiKey: "k", model: "mercury-3", maxTokens: 1000,
    routing: { strategy: "fallback", candidates: [cand("p1", "mercury-3")], health: {}, maxAttempts: 5 } };
  const res = fakeRes();
  const real = globalThis.fetch;
  let sent = "";
  globalThis.fetch = async (_url, init) => { sent = init.body; return resp(200); };
  try {
    await daemon.gatewayMessages({}, res, { model: "claude-sonnet-4", max_tokens: 100, messages: [{ role: "user", content: [{ type: "text", text: "scene" }, { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } }] }] }, upstream, w);
  } finally { globalThis.fetch = real; }
  assert.equal(sent.includes(PNG.slice(0, 24)), false, "no raw image to text-only model");
  assert.equal(w.routeOutcomes[0].capabilityTier, "text-only");
  assert.equal(w.routeOutcomes[0].attribution, "known");
  assert.equal(w.routeOutcomes[0].runId, "run-1");
});

test("stream error is terminal outcome, no success trailer, outcome stays unknown", async () => {
  const encoder = new TextEncoder();
  const streamBody = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n'));
      controller.error(new Error("upstream died"));
    },
  });
  const { res, w } = await runGateway({
    candidates: [cand("p1", "gpt-4o")], stream: true,
    handler: () => ({ ok: true, status: 200, headers: { get: () => null, forEach() {} }, text: async () => "", json: async () => okJson, body: streamBody }),
  });
  assert.match(res.body, /event: error/);
  assert.equal(res.body.includes("message_stop"), false, "no success trailer after stream error");
  const terminal = (w.routeOutcomes || []).at(-1);
  assert.equal(terminal.terminalStream, "error");
  assert.equal(terminal.outcome, "unknown");
});

test("emitRouteOutcome dedupes and bounds; gatewayOutcomeKind separates outage from model failure", () => {
  const w = { run: null };
  daemon.emitRouteOutcome(w, { attemptId: "x:0", model: "m", outcome: "unknown", terminalStream: "headers", prompt: "secret" });
  daemon.emitRouteOutcome(w, { attemptId: "x:0", model: "m", outcome: "unknown", terminalStream: "completed", latencyMs: 10 });
  assert.equal(w.routeOutcomes.length, 1);
  assert.equal(w.routeOutcomes[0].terminalStream, "completed");
  assert.equal(w.routeOutcomes[0].prompt, undefined);
  assert.equal(daemon.gatewayOutcomeKind(429), "provider-outage");
  assert.equal(daemon.gatewayOutcomeKind(503), "provider-outage");
  assert.equal(daemon.gatewayOutcomeKind(404), "model-failure");
  assert.equal(daemon.gatewayOutcomeKind(200), "unknown");
});
