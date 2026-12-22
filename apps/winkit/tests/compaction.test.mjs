import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { daemon, tmp } from "./helpers.mjs";

const {
  compactionConfig, contextWindowForModel, estimateCanonicalTokens, compactCanonicalRequest,
  isContextLengthError, sessionFacts, buildSessionStateSummary, writeSessionState,
  collectWorkspaceContexts, gatewayMessages, tokenPreflightCompact,
} = daemon;
const router = await import("../src/lib/providers/router.ts");

const bulky = (n) => "x".repeat(n);
const toolPair = (id, resultText, images = []) => [
  { role: "assistant", content: [{ type: "tool_use", id, name: "Bash", input: { command: "cat /workspace/src/app.ts" } }] },
  { role: "user", content: [{ type: "tool_result", toolUseId: id, text: resultText, images, isError: false }] },
];
const img = () => ({ mediaType: "image/png", data: bulky(4000) });

function longHistory() {
  const messages = [{ role: "user", content: [{ type: "text", text: "Build the dashboard feature" }] }];
  for (let i = 0; i < 10; i++) messages.push(...toolPair("toolu_" + i, bulky(20000), i % 3 === 0 ? [img()] : []));
  messages.push({ role: "assistant", content: [{ type: "text", text: "Recent progress note" }] });
  messages.push({ role: "user", content: [{ type: "text", text: "Now wire the chart" }] });
  return { model: "gpt-4o", system: "You are Winkit.", messages, tools: [], stream: false, maxTokens: 1000 };
}

const pairingIntact = (messages) => {
  const uses = messages.flatMap((m) => m.content.filter((b) => b.type === "tool_use").map((b) => b.id));
  const results = messages.flatMap((m) => m.content.filter((b) => b.type === "tool_result").map((b) => b.toolUseId));
  assert.deepEqual([...results].sort(), [...uses].sort(), "every tool_use keeps its tool_result");
};

test("compaction config: defaults, env overrides, kill switch", () => {
  assert.deepEqual(compactionConfig({}), { enabled: true, threshold: 0.8, keepRecent: 8 });
  assert.equal(compactionConfig({ WINKIT_COMPACT: "0" }).enabled, false);
  assert.equal(compactionConfig({ WINKIT_COMPACT_AT: "0.6" }).threshold, 0.6);
  assert.equal(compactionConfig({ WINKIT_COMPACT_AT: "9" }).threshold, 0.98, "clamped");
  assert.equal(compactionConfig({ WINKIT_COMPACT_KEEP: "4" }).keepRecent, 4);
  assert.equal(compactionConfig({ WINKIT_COMPACT_KEEP: "1" }).keepRecent, 2, "floor protects latest turn");
});

test("context windows: daemon and providers router agree", () => {
  for (const [model, tokens] of [["claude-sonnet-4", 200000], ["gpt-4o", 128000], ["gemini-2.5-pro", 1000000], ["deepseek-chat", 128000], ["grok-4", 256000], ["unknown-model", null], ["", null]]) {
    assert.equal(contextWindowForModel(model), tokens, model);
    assert.equal(router.contextWindowForModel(model), tokens, "router mirror: " + model);
  }
});

test("estimate: text chars/4, images at flat rate, tools counted", () => {
  const req = { system: bulky(400), messages: [{ role: "user", content: [{ type: "text", text: bulky(400) }, { type: "image", image: img() }] }], tools: [{ name: "Bash", description: bulky(40), inputSchema: {} }] };
  const est = estimateCanonicalTokens(req);
  assert.ok(est >= 100 + 100 + 1600, "system + text + image: " + est);
  assert.ok(est < 100 + 100 + 1600 + 60, "tool schema adds a little: " + est);
});

test("proactive compaction: under threshold untouched, over threshold elides old bulk only", () => {
  const req = longHistory();
  const under = compactCanonicalRequest(req, { budget: 1000000 });
  assert.equal(under.compacted, false);
  assert.equal(under.req, req, "unchanged request returned as-is");

  const out = compactCanonicalRequest(req, { budget: 40000, threshold: 0.8, keepRecent: 4 });
  assert.equal(out.compacted, true);
  assert.ok(out.before > 32000 && out.after <= out.target, `~${out.before} -> ~${out.after} (target ${out.target})`);
  assert.ok(out.elided.toolResults > 0 && out.elided.images > 0, "old tool results and screenshots elided");
  assert.equal(out.req.system, req.system, "system prompt never trimmed");
  // Recent turns fully intact.
  assert.deepEqual(out.req.messages.slice(-4), req.messages.slice(-4));
  assert.deepEqual(out.req.messages[out.req.messages.length - 1].content[0].text, "Now wire the chart");
  // Elided blocks carry placeholders, original request not mutated.
  const firstResult = out.req.messages[2].content[0];
  assert.match(firstResult.text, /compacted/);
  assert.equal(firstResult.images.length, 0);
  assert.equal(req.messages[2].content[0].text.length, 20000, "input not mutated");
  pairingIntact(out.req.messages);
});

test("aggressive compaction shrinks even when the estimate looked fine", () => {
  const req = longHistory();
  const out = compactCanonicalRequest(req, { budget: 1000000, aggressive: true, keepRecent: 4 });
  assert.equal(out.compacted, true, "upstream rejected it, so shrink regardless of estimate");
  assert.ok(out.after <= Math.floor(out.before * 0.6) + 2000, `~${out.before} -> ~${out.after}`);
  pairingIntact(out.req.messages);
});

test("context-length error classification", () => {
  assert.equal(isContextLengthError(400, '{"error":{"code":"context_length_exceeded"}}'), true);
  assert.equal(isContextLengthError(400, "prompt is too long: 250000 tokens > 200000 maximum"), true);
  assert.equal(isContextLengthError(413, "input length exceeds the maximum context length"), true);
  assert.equal(isContextLengthError(400, "max_tokens is too large for this model"), false);
  assert.equal(isContextLengthError(429, "rate limit: too many tokens per minute"), false, "rate limits fail over, not compact");
  assert.equal(isContextLengthError(401, "invalid api key"), false);
  assert.equal(isContextLengthError(500, "context length exceeded"), false, "5xx fails over first");
});

test("session-state summary: goal, files, tools; written where contexts MCP lists it", () => {
  const req = longHistory();
  const facts = sessionFacts(req.messages);
  assert.equal(facts.goal, "Build the dashboard feature");
  assert.ok(facts.files.includes("/workspace/src/app.ts"));
  assert.equal(facts.tools.Bash, 10);
  const md = buildSessionStateSummary({ messages: req.messages, before: 90000, after: 30000, budget: 128000, model: "gpt-4o", reason: "threshold" });
  assert.match(md, /# Session working state/);
  assert.match(md, /Build the dashboard feature/);
  assert.match(md, /Now wire the chart/);
  assert.match(md, /90,000 → ~30,000/);

  const work = tmp("winkit-compact-ws-");
  const w = { id: "ws-test", work };
  const file = writeSessionState(w, md);
  assert.equal(file, path.join(work, ".winkit", "contexts", "session-state.md"));
  assert.equal(fs.readFileSync(file, "utf8"), md);
  const contexts = collectWorkspaceContexts(w, {});
  assert.ok(contexts.some((c) => c.source === ".winkit/contexts/session-state.md"), "listed as a workspace context");
});

/* ── gateway retry-once with a fake upstream ── */

const anthropicBody = () => {
  const messages = [{ role: "user", content: "Build the dashboard feature" }];
  for (let i = 0; i < 10; i++) {
    messages.push({ role: "assistant", content: [{ type: "tool_use", id: "toolu_" + i, name: "Bash", input: { command: "cat file" } }] });
    messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_" + i, content: bulky(20000) }] });
  }
  messages.push({ role: "user", content: "Now wire the chart" });
  return { model: "claude-sonnet-4", system: "You are Winkit.", messages, max_tokens: 1000, stream: false };
};
const upstream = () => ({ protocol: "openai-chat", baseUrl: "https://provider.example/v1", apiKey: "test-key", model: "gpt-4o", maxTokens: 1000 });
const fakeRes = () => ({
  status: 0, body: "",
  on() {},
  writeHead(s) { this.status = s; },
  end(b) { this.body = b || ""; },
});
const errResp = (status, text) => ({ ok: false, status, headers: { get: () => null }, text: async () => text, json: async () => ({}) });
const okResp = () => ({
  ok: true, status: 200, headers: { get: () => null },
  text: async () => "",
  json: async () => ({ id: "chatcmpl-1", choices: [{ message: { content: "done" }, finish_reason: "stop" }], usage: { prompt_tokens: 31000, completion_tokens: 42 } }),
});

async function withFetch(handler, fn) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return handler(calls.length); };
  try { return await fn(calls); } finally { globalThis.fetch = real; }
}

test("gateway: context-length 400 auto-compacts and retries once, then succeeds", async () => {
  const work = tmp("winkit-compact-gw-");
  const w = { id: "ws-gw", work, runtimePlan: null, run: null };
  const res = fakeRes();
  await withFetch(
    (n) => (n === 1 ? errResp(400, '{"error":{"code":"context_length_exceeded","message":"maximum context length"}}') : okResp()),
    async (calls) => {
      await gatewayMessages({}, res, anthropicBody(), upstream(), w);
      assert.equal(calls.length, 2, "exactly one retry");
      const first = JSON.stringify(calls[0].body);
      const second = JSON.stringify(calls[1].body);
      assert.ok(second.length < first.length * 0.75, "retry payload is compacted");
      assert.match(second, /compacted/);
      assert.match(second, /Now wire the chart/, "latest turn intact on retry");
    },
  );
  assert.equal(res.status, 200);
  assert.match(res.body, /done/);
  assert.ok(fs.existsSync(path.join(work, ".winkit", "contexts", "session-state.md")), "session state persisted");
  assert.ok(w.contextPressure.compactions >= 1, "compaction tracked");
  assert.equal(w.contextPressure.lastInputTokens, 31000, "actual usage recorded");
  assert.equal(w.contextPressure.budget, 128000, "budget capped by gpt-4o window");
});

test("gateway: retry failure surfaces the upstream error; non-context 400 does not retry", async () => {
  const w = { id: "ws-gw2", work: tmp("winkit-compact-gw2-"), runtimePlan: null, run: null };
  const res = fakeRes();
  await withFetch(
    () => errResp(400, "context_length_exceeded"),
    async (calls) => {
      await gatewayMessages({}, res, anthropicBody(), upstream(), w);
      assert.equal(calls.length, 2, "one retry, no loop");
    },
  );
  assert.equal(res.status, 400);
  assert.match(res.body, /context_length_exceeded/);

  const res2 = fakeRes();
  await withFetch(
    () => errResp(400, "invalid request: unknown field"),
    async (calls) => {
      await gatewayMessages({}, res2, anthropicBody(), upstream(), w);
      assert.equal(calls.length, 1, "real client errors surface immediately");
    },
  );
  assert.equal(res2.status, 400);
});

test("token preflight: proof run strips harness overhead; turn cap compacts old bulk", () => {
  const proof = {
    model: "openai.gpt-oss-120b", system: bulky(40000),
    messages: [{ role: "user", content: [{ type: "text", text: "Reply exactly: winkit cloud proof ok" }] }],
    tools: [{ name: "Bash", description: bulky(20000), inputSchema: { type: "object" } }],
    stream: false, maxTokens: 100,
  };
  const out = tokenPreflightCompact(proof, { budget: 128000 });
  assert.ok(out.before > 10000, "harness overhead measured: " + out.before);
  assert.equal(out.preflight.mode, "proof-minimal");
  assert.ok(out.after < 1000, "proof input compacted: " + out.after);
  assert.deepEqual(out.req.tools, []);
  assert.equal(out.req.messages[0].content[0].text, "Reply exactly: winkit cloud proof ok");
  assert.equal(proof.tools.length, 1, "input not mutated");

  const capped = tokenPreflightCompact(longHistory(), { budget: 128000 });
  assert.equal(capped.preflight.mode, "turn-cap");
  assert.ok(capped.after <= 32000, "turn cap enforced: " + capped.after);
  pairingIntact(capped.req.messages);

  const normal = tokenPreflightCompact(
    { model: "gpt-4o", system: "You are Winkit.", messages: [{ role: "user", content: [{ type: "text", text: "Build the dashboard" }] }], tools: [] },
    { budget: 128000 },
  );
  assert.equal(normal.compacted, false);
  assert.equal(normal.preflight.mode, "none");
});

test("token preflight: proof ask drops injected reminder blocks, keeps real user content", () => {
  // Harness-shaped first turn sized to the real measurements: after
  // system+tools were stripped, the injected <system-reminder> block kept
  // verbatim in messages still cost 3,158 / 3,233 real input tokens.
  const reminder = "<system-reminder>\n" + "workspace context line\n".repeat(560) + "</system-reminder>";
  const ask = "Reply exactly: winkit cloud proof ok";
  const harness = (blocks) => ({
    model: "openai.gpt-oss-120b", system: bulky(40000),
    messages: [{ role: "user", content: blocks.map((text) => ({ type: "text", text })) }],
    tools: [{ name: "Bash", description: bulky(20000), inputSchema: { type: "object" } }],
    toolChoice: { name: "Bash" }, thinking: { enabled: true, budgetTokens: 4096 },
    stream: false, maxTokens: 100,
  });
  for (const blocks of [[reminder, ask], [ask, reminder]]) {
    const req = harness(blocks);
    const out = tokenPreflightCompact(req, { budget: 128000 });
    assert.equal(out.preflight.mode, "proof-minimal");
    assert.ok(out.after < 1000, "proof input under target: " + out.after);
    assert.deepEqual(out.req.messages, [{ role: "user", content: [{ type: "text", text: ask }] }]);
    assert.equal(out.req.toolChoice, undefined, "named tool_choice cannot ride with tools=[]");
    assert.equal(out.req.thinking, undefined);
    assert.equal(req.messages[0].content.length, 2, "input not mutated");
  }
  // Real user content next to the ask is never dropped (only system/tools strip).
  const withDoc = tokenPreflightCompact(harness(["my notes " + bulky(8000), ask]), { budget: 128000 });
  assert.equal(withDoc.preflight.mode, "proof-minimal");
  assert.equal(withDoc.req.messages[0].content.length, 2, "user content preserved");
  // An image attachment is not a proof run: nothing is stripped.
  const withImage = harness([ask]);
  withImage.messages[0].content.push({ type: "image", image: { mediaType: "image/png", data: bulky(4000) } });
  assert.equal(tokenPreflightCompact(withImage, { budget: 128000 }).preflight.mode, "none");
  // A real task that merely mentions proof/reply in a long block is untouched.
  const task = harness(["Build the proof dashboard and reply with a summary. " + bulky(8000)]);
  assert.equal(tokenPreflightCompact(task, { budget: 128000 }).preflight.mode, "none");
});
