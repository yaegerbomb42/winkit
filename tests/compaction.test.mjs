import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { daemon, tmp } from "./helpers.mjs";

const {
  compactionConfig, contextWindowForModel, estimateCanonicalTokens, compactCanonicalRequest,
  isContextLengthError, sessionFacts, buildSessionStateSummary, writeSessionState,
  collectWorkspaceContexts, gatewayMessages, tokenPreflightCompact, normalizeMaxContextTokens, estimateTokens,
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
    // Distinct multi-line results: identical copies are now elided
    // losslessly by pillar2 dedupe before the first attempt.
    const distinct = Array.from({ length: 400 }, (_, j) =>
      `result${i} line${j} ` + "y".repeat(40)).join("\n");
    messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_" + i, content: distinct }] });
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

/* ── winkit-speed: copy-on-write compaction equivalence ── */

// Frozen copy of the pre-winkit-speed implementation (JSON deep clone + the
// same elision rules). This is the equivalence oracle: the shipped compactor
// must produce byte-identical requests against it on every fixture.
function referenceCompact(req, { budget = 200000, threshold = 0.8, keepRecent = 8, aggressive = false } = {}) {
  const before = estimateCanonicalTokens(req);
  const cap = normalizeMaxContextTokens(budget) ?? 200000;
  const target = aggressive ? Math.min(Math.floor(cap * 0.5), Math.floor(before * 0.6)) : Math.floor(cap * threshold);
  const elided = { images: 0, toolResults: 0, texts: 0, toolInputs: 0, chars: 0 };
  if (!req || !Array.isArray(req.messages) || before <= target) {
    return { req, compacted: false, before, after: before, target, budget: cap, elided };
  }
  const messages = JSON.parse(JSON.stringify(req.messages));
  const keep = Math.max(2, Math.round(keepRecent) || 8);
  const cutoff = Math.max(0, messages.length - keep);
  const candidates = [];
  for (let i = 0; i < cutoff; i++) {
    const content = messages[i].content || [];
    content.forEach((block, j) => {
      if (block.type === "image") candidates.push({ cls: 0, i, j });
      else if (block.type === "tool_result" && Array.isArray(block.images) && block.images.length) candidates.push({ cls: 0, i, j, images: true });
      if (block.type === "tool_result" && String(block.text || "").length > 1200) candidates.push({ cls: 1, i, j });
      else if (block.type === "text" && String(block.text || "").length > 3000) candidates.push({ cls: 2, i, j });
      else if (block.type === "tool_use" && JSON.stringify(block.input ?? {}).length > 3000) candidates.push({ cls: 3, i, j });
    });
  }
  candidates.sort((a, b) => a.cls - b.cls || a.i - b.i || a.j - b.j);
  const digestOf = (text, keepChars) => {
    const t = String(text || "");
    const head = t.slice(0, keepChars).trimEnd();
    return head + "\n[compacted: " + t.length + " chars elided to fit the context budget; working state is in .winkit/contexts/session-state.md]";
  };
  const blockTokens = (block) => {
    if (!block || typeof block !== "object") return 0;
    if (block.type === "text") return estimateTokens(block.text || "");
    if (block.type === "image") return 1600;
    if (block.type === "tool_use") return estimateTokens(block.name || "") + estimateTokens(JSON.stringify(block.input ?? {}));
    if (block.type === "tool_result") return estimateTokens(block.text || "") + (Array.isArray(block.images) ? block.images.length : 0) * 1600;
    return estimateTokens(JSON.stringify(block));
  };
  const shrink = (value, stats) => {
    if (typeof value === "string") {
      if (value.length <= 800) return value;
      stats.chars += value.length;
      return "[compacted: " + value.length + "-char value elided]";
    }
    if (Array.isArray(value)) return value.map((v) => shrink(v, stats));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shrink(v, stats)]));
    return value;
  };
  let after = before;
  let applied = 0;
  for (const c of candidates) {
    if (after <= target) break;
    const block = messages[c.i].content[c.j];
    const blockBefore = blockTokens(block);
    if (c.cls === 0 && c.images) {
      elided.images += block.images.length;
      block.text = (block.text ? block.text + "\n" : "") + "[compacted: " + block.images.length + " screenshot(s) elided]";
      block.images = [];
    } else if (c.cls === 0) {
      elided.images += 1;
      messages[c.i].content[c.j] = { type: "text", text: "[compacted: screenshot elided to fit the context budget]" };
    } else if (c.cls === 1) {
      elided.toolResults += 1;
      elided.chars += String(block.text || "").length;
      block.text = digestOf(block.text, 240);
    } else if (c.cls === 2) {
      elided.texts += 1;
      elided.chars += String(block.text || "").length;
      block.text = digestOf(block.text, 600);
    } else {
      elided.toolInputs += 1;
      block.input = shrink(block.input ?? {}, elided);
    }
    after -= blockBefore - blockTokens(messages[c.i].content[c.j]);
    applied++;
  }
  return { req: applied ? { ...req, messages } : req, compacted: applied > 0, before, after, target, budget: cap, elided };
}

const toolInputHeavy = () => ({
  model: "claude-x",
  system: "You are Winkit.",
  tools: [],
  messages: [
    { role: "user", content: [{ type: "text", text: "first ask" }] },
    ...Array.from({ length: 6 }, (_, i) => ({
      role: "assistant",
      content: [{ type: "tool_use", id: "tu" + i, name: "Write", input: { file_path: "/workspace/big" + i + ".ts", content: "line " + i + " " + "body ".repeat(900) } }],
    })),
    { role: "user", content: [{ type: "tool_result", tool_use_id: "tu5", text: "ok" }] },
    { role: "assistant", content: [{ type: "text", text: "still working on it" }] },
  ],
});

const textHeavy = () => ({
  model: "claude-x",
  system: "You are Winkit.",
  tools: [],
  messages: [
    { role: "user", content: [{ type: "text", text: "summarize this " + "paragraph ".repeat(900) }] },
    { role: "assistant", content: [{ type: "text", text: "notes " + "detail ".repeat(900) }] },
    { role: "user", content: [{ type: "text", text: "latest ask" }] },
  ],
});

const assertCompactionEquivalent = (req, opts, label) => {
  const inputBefore = JSON.stringify(req);
  const ref = referenceCompact(req, opts);
  const out = compactCanonicalRequest(req, opts);
  assert.equal(JSON.stringify(req), inputBefore, label + ": input never mutated");
  assert.deepEqual(JSON.parse(JSON.stringify(out.req)), JSON.parse(JSON.stringify(ref.req)), label + ": identical compacted request");
  assert.equal(out.compacted, ref.compacted, label + ": compacted flag");
  assert.equal(out.before, ref.before, label + ": before");
  assert.equal(out.after, ref.after, label + ": after");
  assert.equal(out.target, ref.target, label + ": target");
  assert.equal(out.budget, ref.budget, label + ": budget");
  assert.deepEqual(out.elided, ref.elided, label + ": elision counters");
  // Contract the gateway's context-pressure bookkeeping now relies on:
  // `after` is exactly the token estimate of the returned request.
  assert.equal(out.after, estimateCanonicalTokens(out.req), label + ": after === estimateCanonicalTokens(result.req)");
  return out;
};

test("copy-on-write compaction is byte-identical to the deep-clone reference on every fixture", () => {
  assertCompactionEquivalent(longHistory(), { budget: 1000000 }, "under threshold");
  assertCompactionEquivalent(longHistory(), { budget: 40000, threshold: 0.8, keepRecent: 4 }, "images + tool results");
  assertCompactionEquivalent(longHistory(), { budget: 1000000, aggressive: true, keepRecent: 4 }, "aggressive");
  assertCompactionEquivalent(toolInputHeavy(), { budget: 40000, threshold: 0.8, keepRecent: 2 }, "tool inputs shrunk");
  assertCompactionEquivalent(textHeavy(), { budget: 40000, threshold: 0.8, keepRecent: 2 }, "long texts digested");
  const mixed = longHistory();
  mixed.messages.push(...toolInputHeavy().messages.slice(1, 7));
  assertCompactionEquivalent(mixed, { budget: 60000, threshold: 0.8, keepRecent: 4 }, "mixed classes");
});

test("over-budget compaction does no whole-history JSON round-trip (copy-on-write)", () => {
  const req = longHistory();
  const inputBefore = JSON.stringify(req);
  const origParse = JSON.parse;
  let parses = 0;
  JSON.parse = function (...args) { parses++; return origParse.apply(this, args); };
  let out;
  try {
    out = compactCanonicalRequest(req, { budget: 40000, threshold: 0.8, keepRecent: 4 });
  } finally {
    JSON.parse = origParse;
  }
  assert.equal(out.compacted, true, "fixture is over budget");
  assert.equal(parses, 0, "no JSON.parse deep clone — only elided blocks are copied");
  assert.equal(JSON.stringify(req), inputBefore, "input untouched");
  assert.equal(out.after, estimateCanonicalTokens(out.req), "after still exact without the clone");
});

test("copy-on-write compaction beats the deep-clone reference on a long session", () => {
  const messages = [{ role: "user", content: [{ type: "text", text: "Build the dashboard feature" }] }];
  for (let i = 0; i < 300; i++) {
    messages.push({ role: "assistant", content: [{ type: "tool_use", id: "t" + i, name: "Bash", input: { command: "grep -rn pattern src | head -50 " + i } }] });
    messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: "t" + i, text: "output line\n".repeat(120) }] });
  }
  messages.push({ role: "assistant", content: [{ type: "text", text: "Recent progress note" }] });
  const req = { model: "gpt-4o", system: "You are Winkit.", messages, tools: [], stream: false, maxTokens: 1000 };
  const opts = { budget: 60000, threshold: 0.8, keepRecent: 4 };

  referenceCompact(req, opts); // warm
  compactCanonicalRequest(req, opts);
  const t0 = performance.now();
  for (let i = 0; i < 3; i++) referenceCompact(req, opts);
  const refMs = (performance.now() - t0) / 3;
  const t1 = performance.now();
  for (let i = 0; i < 3; i++) compactCanonicalRequest(req, opts);
  const newMs = (performance.now() - t1) / 3;
  assert.ok(newMs < refMs, `copy-on-write ${newMs.toFixed(2)}ms < deep-clone reference ${refMs.toFixed(2)}ms`);
  assertCompactionEquivalent(req, opts, "long session");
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

test("token preflight: proof ask with Winkit-appended runner/isolation suffix still strips", () => {
  // Real harness shape measured 2026-12-22: startRun appends
  // "  [runner] ... [isolation] ..." to the task, so the ask block was
  // 631 chars and isProofAsk's 500-char cap missed it. Proof-minimal
  // never fired; ~22k harness tokens hit Groq free tier's 8k TPM and
  // the run died in an api_retry 429 storm.
  const reminder = "<system-reminder>\n" + "workspace context line\n".repeat(560) + "</system-reminder>";
  const ask = "Reply with exactly: winkit-proof-ok";
  const suffixed = ask + "  [runner] You are running headless on a daemon runner (no desktop VM attached): shell and file tools plus browser-via-proxy connectors are available; computer-use/GUI automation is not.\n\n[isolation] You are one of possibly several concurrent runs. Your working directory is /workspace — do all file work inside it and do not edit files outside it. The desktop/browser is shared; prefer files in your working directory and verify outcomes with evidence before reporting done.";
  assert.ok(suffixed.length > 500, "fixture reproduces the over-cap ask block: " + suffixed.length);
  const req = {
    model: "openai/gpt-oss-120b", system: bulky(40000),
    messages: [{ role: "user", content: [reminder, suffixed].map((text) => ({ type: "text", text })) }],
    tools: [{ name: "Bash", description: bulky(20000), inputSchema: { type: "object" } }],
    stream: false, maxTokens: 100,
  };
  const out = tokenPreflightCompact(req, { budget: 128000 });
  assert.equal(out.preflight.mode, "proof-minimal");
  assert.ok(out.after < 1000, "proof input under target: " + out.after);
  assert.deepEqual(out.req.messages, [{ role: "user", content: [{ type: "text", text: ask }] }]);
  // A long real task with the same suffix is not a proof run.
  const task = { ...req, messages: [{ role: "user", content: [{ type: "text", text: "Build the proof dashboard and reply with a summary. " + bulky(8000) + "\n\n[runner] headless" }] }] };
  assert.equal(tokenPreflightCompact(task, { budget: 128000 }).preflight.mode, "none");
});
