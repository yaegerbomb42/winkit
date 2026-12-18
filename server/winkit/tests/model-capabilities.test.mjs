import test from "node:test";
import assert from "node:assert/strict";

// Universal capability contract shared by daemon gateway, browser router and
// profile storage. The only existing coverage of it is incidental to the
// daemon integration test (computer-model-compat), which never exercises the
// decision-validation branches. These tests pin the pure contract directly.
const caps = await import("../shared/model-capabilities.mjs");

test("registry vision hints: vision families yes, text-only families no", () => {
  for (const model of ["gpt-4o", "gpt-4.1-mini", "gpt-5-codex", "gemini-2.5-pro", "gemma-3-27b", "claude-3-7-sonnet", "o3-mini", "o4-mini", "llava-1.6", "pixtral-12b", "qwen2.5-vl-72b", "grok-4", "nano-banana", "molmo-7b"]) {
    assert.equal(caps.registryVision(model), true, model);
  }
  for (const model of ["deepseek-chat", "deepseek-vl2", "qwen2.5-coder-32b", "codestral-latest", "devstral-small", "gpt-oss-120b", "whisper-large", "text-embedding-3-large", "llama-3.3-70b", "llama-4-scout", "grok-3", "grok-code-fast", "command-r-plus", "totally-unknown-9000", ""]) {
    assert.equal(caps.registryVision(model), false, model);
  }
  assert.equal(caps.registryVision(null), false);
});

test("text-only veto beats a vision hint unless the model name says vision/vl", () => {
  // "gemini" is a vision family, but a non-vision modality wins.
  assert.equal(caps.registryVision("gemini-embedding-001"), false);
  assert.equal(caps.registryVision("voyage-claude-embed"), false);
  // Explicit vision markers rescue text-only families (provider-specific names).
  assert.equal(caps.registryVision("command-a-vision"), true);
  assert.equal(caps.registryVision("grok-3-vision"), true);
  assert.equal(caps.registryVision("qwen-vl-max"), true);
});

test("registry context window maps known families and admits ignorance", () => {
  assert.equal(caps.registryContextWindow("claude-sonnet-4-5"), 200_000);
  assert.equal(caps.registryContextWindow("gemini-2.5-pro"), 1_000_000);
  assert.equal(caps.registryContextWindow("gpt-5-codex"), 400_000);
  assert.equal(caps.registryContextWindow("gpt-4o-mini"), 128_000);
  assert.equal(caps.registryContextWindow("o3-mini"), 200_000);
  assert.equal(caps.registryContextWindow("deepseek-chat"), 128_000);
  assert.equal(caps.registryContextWindow("mistral-large-latest"), 128_000);
  assert.equal(caps.registryContextWindow("grok-4-fast"), 256_000);
  assert.equal(caps.registryContextWindow("llama-4-scout"), 1_000_000);
  assert.equal(caps.registryContextWindow("llama-3.1-8b"), 128_000);
  // Known-but-unlisted family and unknown names: never a fabricated default.
  assert.equal(caps.registryContextWindow("gemma-3-27b"), null);
  assert.equal(caps.registryContextWindow("totally-unknown-9000"), null);
  assert.equal(caps.registryContextWindow(""), null);
  assert.equal(caps.registryContextWindow(undefined), null);
});

test("normalizeCapabilityMeta accepts only well-typed untrusted metadata", () => {
  assert.equal(caps.normalizeCapabilityMeta(null), null);
  assert.equal(caps.normalizeCapabilityMeta("vision"), null);
  assert.equal(caps.normalizeCapabilityMeta([]), null);
  assert.equal(caps.normalizeCapabilityMeta({}), null);
  // Strings/numbers are not booleans; negative, non-finite and non-number windows dropped.
  assert.deepEqual(caps.normalizeCapabilityMeta({ vision: "true", toolCalling: 1, contextWindow: -5, structuredOutput: false }), { structuredOutput: false });
  assert.equal(caps.normalizeCapabilityMeta({ contextWindow: 0 }), null);
  assert.equal(caps.normalizeCapabilityMeta({ contextWindow: NaN }), null);
  assert.equal(caps.normalizeCapabilityMeta({ contextWindow: Infinity }), null);
  assert.equal(caps.normalizeCapabilityMeta({ contextWindow: "32000" }), null);
  // Valid fields survive; finite windows are rounded.
  assert.deepEqual(caps.normalizeCapabilityMeta({ vision: true, nativeComputerUse: false, toolCalling: true, contextWindow: 32768.6 }), { vision: true, nativeComputerUse: false, toolCalling: true, contextWindow: 32769 });
  assert.equal(caps.normalizeCapabilityMeta({ contextWindow: 1000 }).contextWindow, 1000);
});

test("precedence: verified > reported > registry > conservative unknown; highest layer with a field is the source", () => {
  assert.deepEqual(caps.resolveModelCapabilities({ model: "gpt-4o" }), {
    vision: true, nativeComputerUse: false, toolCalling: true, structuredOutput: true, contextWindow: 128_000, source: "registry",
  });
  // Verified covering one field still makes the record "verified" — and only that field overrides.
  assert.deepEqual(caps.resolveModelCapabilities({ model: "gpt-4o", verified: { toolCalling: false } }), {
    vision: true, nativeComputerUse: false, toolCalling: false, structuredOutput: true, contextWindow: 128_000, source: "verified",
  });
  // Reported overrides the registry but not verified.
  const reported = caps.resolveModelCapabilities({ model: "gpt-4o", reported: { contextWindow: 123, vision: false } });
  assert.equal(reported.contextWindow, 123);
  assert.equal(reported.vision, false);
  assert.equal(reported.source, "reported");
  const both = caps.resolveModelCapabilities({ model: "gpt-4o", verified: { vision: true }, reported: { contextWindow: 123 } });
  assert.equal(both.source, "verified");
  assert.equal(both.contextWindow, 123);
  // Explicit false in reported beats a vision-y name; explicit true beats a text-only name.
  assert.equal(caps.resolveModelCapabilities({ model: "claude-sonnet-4-5", reported: { vision: false } }).vision, false);
  assert.equal(caps.resolveModelCapabilities({ model: "llama3.3", reported: { vision: true } }).vision, true);
  // A useless verified window (0) is dropped during sanitization: it neither
  // overrides the registry nor inflates provenance to "verified".
  const zeroWindow = caps.resolveModelCapabilities({ model: "gpt-4o", verified: { contextWindow: 0 } });
  assert.equal(zeroWindow.contextWindow, 128_000);
  assert.equal(zeroWindow.source, "registry");
  // Registry-known family with no window entry still reports decision from the registry.
  const gemma = caps.resolveModelCapabilities({ model: "gemma-3-27b" });
  assert.equal(gemma.vision, true);
  assert.equal(gemma.contextWindow, null);
  assert.equal(gemma.source, "registry");
  // Tool-hint-only family is known with no vision and no window.
  assert.deepEqual(caps.resolveModelCapabilities({ model: "command-light" }), {
    vision: false, nativeComputerUse: false, toolCalling: true, structuredOutput: true, contextWindow: null, source: "registry",
  });
  // Unknown model: conservative fallback, no assumptions, no mutations.
  assert.deepEqual(caps.resolveModelCapabilities({ model: "totally-unknown-9000" }), {
    vision: false, nativeComputerUse: false, toolCalling: false, structuredOutput: false, contextWindow: null, source: "unknown",
  });
  assert.deepEqual(caps.resolveModelCapabilities({}),
    { vision: false, nativeComputerUse: false, toolCalling: false, structuredOutput: false, contextWindow: null, source: "unknown" });
  const verifiedInput = { vision: false };
  caps.resolveModelCapabilities({ model: "claude-sonnet-4-5", verified: verifiedInput });
  assert.deepEqual(verifiedInput, { vision: false }, "caller metadata is not mutated");
});

test("nativeComputerUse never survives without vision", () => {
  const native = caps.resolveModelCapabilities({ model: "claude-sonnet-4-5" });
  assert.equal(native.vision, true);
  assert.equal(native.nativeComputerUse, true);
  // Vision denial cascades to computer-use.
  const denied = caps.resolveModelCapabilities({ model: "claude-sonnet-4-5", reported: { vision: false } });
  assert.equal(denied.vision, false);
  assert.equal(denied.nativeComputerUse, false);
  assert.equal(denied.source, "reported");
  // A computer-use name alone (text-only) cannot grant native computer-use.
  assert.equal(caps.resolveModelCapabilities({ model: "computer-use-preview" }).nativeComputerUse, false);
  // Registry native computer-use caps still require registry vision.
  assert.equal(caps.resolveModelCapabilities({ model: "o3-mini", verified: { vision: false } }).nativeComputerUse, false);
  assert.equal(caps.resolveModelCapabilities({ model: "gpt-4o", verified: { vision: true } }).nativeComputerUse, false, "no native CU hint → false even when vision verified");
});

test("perceptionTier maps the runtime tiers", () => {
  assert.equal(caps.perceptionTier(caps.resolveModelCapabilities({ model: "claude-sonnet-4-5" })), "vision-native");
  assert.equal(caps.perceptionTier(caps.resolveModelCapabilities({ model: "gpt-4o" })), "vision-general");
  assert.equal(caps.perceptionTier(caps.resolveModelCapabilities({ model: "mercury-3" })), "text-only");
  assert.equal(caps.perceptionTier(null), "text-only");
  assert.equal(caps.perceptionTier({ vision: true }), "vision-general");
  assert.equal(caps.perceptionTier({ vision: true, nativeComputerUse: true }), "vision-native");
});

test("parseDesktopDecision accepts only one JSON object of a known kind", () => {
  assert.deepEqual(caps.DESKTOP_DECISION_KINDS, ["observe", "verified_action", "ask_human", "finish"]);
  assert.deepEqual(caps.parseDesktopDecision('  {"kind":"observe"}  '), { ok: true, decision: { kind: "observe" } });
  assert.deepEqual(caps.parseDesktopDecision('{"kind":"finish"}'), { ok: true, decision: { kind: "finish" } });
  assert.deepEqual(caps.parseDesktopDecision('{"kind":"ask_human","question":"Which file?"}'), { ok: true, decision: { kind: "ask_human", question: "Which file?" } });
  const step = { version: 1, action: { kind: "click" }, expect: [] };
  assert.deepEqual(caps.parseDesktopDecision(JSON.stringify({ kind: "verified_action", step })), { ok: true, decision: { kind: "verified_action", step } });

  // Prose and non-single-object payloads never execute.
  for (const raw of ["I will click Save now", "", null, "null", "[]", "{} extra", '{"kind":"observe"} {"kind":"finish"}', '{"kind":"observe"', '{"kind":"observe"} extra']) {
    const parsed = caps.parseDesktopDecision(raw);
    assert.equal(parsed.ok, false, String(raw));
    assert.equal(typeof parsed.error, "string", String(raw));
  }
  assert.deepEqual(caps.parseDesktopDecision("not json"), { ok: false, error: "decision must be exactly one JSON object" });
  assert.deepEqual(caps.parseDesktopDecision("[1]"), { ok: false, error: "decision must be exactly one JSON object" });
  assert.deepEqual(caps.parseDesktopDecision('{"kind":"nope"}'), { ok: false, error: "unknown decision kind: nope" });
});

test("verified_action steps are validated before becoming a tool call", () => {
  const reject = (decision, pattern) => {
    const r = caps.parseDesktopDecision(JSON.stringify(decision));
    assert.equal(r.ok, false);
    assert.match(r.error, pattern);
  };
  reject({ kind: "verified_action" }, /requires a step object/);
  reject({ kind: "verified_action", step: "click" }, /requires a step object/);
  reject({ kind: "verified_action", step: { version: 2, action: {}, expect: [] } }, /version:1 verified step/);
  reject({ kind: "verified_action", step: { version: 1, expect: [] } }, /version:1 verified step/);
  reject({ kind: "verified_action", step: { version: 1, action: null, expect: [] } }, /version:1 verified step/);
  reject({ kind: "verified_action", step: { version: 1, action: {} } }, /step\.expect must be an array/);
  reject({ kind: "verified_action", step: { version: 1, action: {}, expect: "none" } }, /step\.expect must be an array/);
  reject({ kind: "ask_human" }, /question string/);
  reject({ kind: "ask_human", question: 5 }, /question string/);
  reject({ kind: "finish", summary: 5 }, /finish\.summary must be a string/);
});

test("decisionToToolCall translates every kind and returns null for an unknown kind", () => {
  const step = { version: 1, action: { kind: "click" }, expect: [] };
  assert.deepEqual(caps.decisionToToolCall({ kind: "observe" }, "t1"), {
    type: "tool_use", id: "t1", name: "computer_observe", input: { include_image: false },
  });
  assert.deepEqual(caps.decisionToToolCall({ kind: "verified_action", step }, "t2"), {
    type: "tool_use", id: "t2", name: "computer_act", input: step,
  });
  assert.deepEqual(caps.decisionToToolCall({ kind: "ask_human", question: "Which file?" }, "t3"), {
    type: "tool_use", id: "t3", name: "ask_human", input: { question: "Which file?" },
  });
  assert.deepEqual(caps.decisionToToolCall({ kind: "finish", summary: "Saved." }, "t4"), { type: "text", text: "Saved." });
  assert.deepEqual(caps.decisionToToolCall({ kind: "finish" }, "t4"), { type: "text", text: "Done." });
  assert.equal(caps.decisionToToolCall({ kind: "observe" }, "t1").id, "t1");
  assert.equal(caps.decisionToToolCall({ kind: "observe" }).id, "toolu_decision", "default id when none supplied");
  assert.equal(caps.decisionToToolCall({ kind: "delete_everything" }, "t5"), null);
});

test("runDesktopDecisionAdapter: one retry with the parse error, then explicit unsupported", async () => {
  const prompts = [];
  const ok = await caps.runDesktopDecisionAdapter({
    goal: "open settings", sceneText: "Scene s1 [e1] button Save",
    ask: async (p) => { prompts.push(p); return '{"kind":"observe"}'; },
  });
  assert.deepEqual(ok, { ok: true, decision: { kind: "observe" }, corrections: 0 });
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /open settings/);
  assert.match(prompts[0], /Scene s1 \[e1\] button Save/);
  assert.match(prompts[0], /exactly one JSON object/);

  prompts.length = 0;
  let turn = 0;
  const recovered = await caps.runDesktopDecisionAdapter({
    ask: async (p) => { prompts.push(p); return ++turn === 1 ? "sure, I'll click Save" : '{"kind":"finish","summary":"done"}'; },
  });
  assert.deepEqual(recovered, { ok: true, decision: { kind: "finish", summary: "done" }, corrections: 1 });
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /previous reply was invalid/);
  assert.match(prompts[1], /exactly one JSON object/);

  prompts.length = 0;
  const dead = await caps.runDesktopDecisionAdapter({
    ask: async (p) => { prompts.push(p); return '{"kind":"bogus"}'; },
  });
  assert.equal(dead.ok, false);
  assert.equal(dead.unsupported, true);
  assert.equal(dead.corrections, 1);
  assert.match(dead.error, /unknown decision kind: bogus/);
  assert.equal(prompts.length, 2, "stops after one correction attempt");
  assert.match(prompts[1], /unknown decision kind: bogus/, "retry prompt explains why the first reply failed");
});
