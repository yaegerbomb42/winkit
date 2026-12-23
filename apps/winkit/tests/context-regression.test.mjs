// Sprint 84 - REGRESSION PACK V2 (BUILDER-84)
//
// Permanent fast regression cases for the sprint-56 context-fuzz findings,
// FLIPPED to safe-output assertions now that orchestrator Patch A+B+C are live
// in the daemon (see sprint/83-triage.md + sprint/84-regression.md).
// node:test style, also runnable directly:
//   node tests/context-regression.test.mjs
//   node --test tests/context-regression.test.mjs
//   node tests/context-regression.test.mjs --selftest-buggy    (sensitivity proof F1/F1b/F2/F3)
//
// Naming: R56-1..7 are the sprint-56 report proposals updated to post-fix
// reality; R83-* are triage-cluster cases. Tests still labeled
// CHARACTERIZATION encode a deliberate CONTRACT boundary that remains after
// the patches (string content, null tool entries) -- not known bugs.
//
// Landing: copy to tests/context-regression.test.mjs and switch the import to
// the house pattern (tests/helpers.mjs: `import { daemon } from "./helpers.mjs"`,
// destructure the used functions), exactly as the archived sprint regression prototype landed.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  summarizeContextEvent, ContextAccumulator, compactContexts, compactCanonicalRequest,
  estimateCanonicalTokens, cachedTokensFromUsage, compactContextTurns,
  sessionFacts, buildSessionStateSummary,
} from "../public/winkit.mjs";

const longText = "x".repeat(5000);

/* ── Shared assertions (real fns in tests, buggy fixtures in selftest) ────── */
function expectSummarizeNullBlock(fn) {
  const r = fn({ type: "user", message: { content: [null, { type: "text", text: "hi" }] } });
  assert.ok(r.text.includes("hi"), "retained text includes block text");
  assert.ok(r.chars >= 2 && r.tokens >= 0);
}
function expectCompactNullBlock(fn) {
  const req = { system: "", tools: [], messages: [
    { role: "user", content: [{ type: "text", text: longText }, null] },
    { role: "user", content: [{ type: "text", text: "hi" }] },
    { role: "assistant", content: [{ type: "text", text: "hi" }] }] };
  const r = fn(req, { budget: 1000, threshold: 0.8, keepRecent: 2 });
  assert.ok(Number.isFinite(r.after) && r.after <= r.before, `after<=before finite, got after=${r.after} before=${r.before}`);
}
function expectCachedFinite(fn) {
  assert.equal(fn({ cached_tokens: Infinity }), 0);
  assert.equal(fn({ cached_tokens: "1e400" }), 0);
}

/* ── Buggy fixtures: pre-fix logic for sensitivity (--selftest-buggy) ─────── */
// Old eventText map (b.text deref) + old some() (b.type deref), 56-report F1.
function buggySummarize(ev) {
  const c = ev.message.content;
  const text = Array.isArray(c) ? c.map((b) => b.text || "").join("\n") : String(c || "");
  return { text, chars: text.length, toolResult: ev.type === "user" && Array.isArray(c) && c.some((b) => b.type === "tool_result") };
}
// Fixed eventText/countImages but PRE-Patch-A some() deref (the F1b residual
// site): only the user-event toolResult probe is wrong in this fixture.
function buggySummarizeSomeOnly(ev) {
  const c = ev.message && ev.message.content;
  const text = typeof c === "string" ? c
    : Array.isArray(c) ? c.map((b) => (!b || typeof b !== "object" ? (typeof b === "string" ? b : "") : b.text || "")).join("\n")
    : "";
  return { text, chars: text.length, toolResult: ev.type === "user" && Array.isArray(c) && c.some((b) => b.type === "tool_result") };
}
// Old candidate loop (block.type deref, no null skip), 56-report F2.
function buggyCompact(req, { budget = 200000, threshold = 0.8, keepRecent = 8 } = {}) {
  const before = estimateCanonicalTokens(req);
  const cap = budget;
  const target = Math.floor(cap * threshold);
  if (!Array.isArray(req.messages) || before <= target) return { after: before, before };
  const messages = JSON.parse(JSON.stringify(req.messages));
  const cutoff = Math.max(0, messages.length - Math.max(2, Math.round(keepRecent) || 8));
  for (let i = 0; i < cutoff; i++) {
    for (const block of messages[i].content || []) {
      if (block.type === "image") { /* candidate */ }
    }
  }
  return { after: before, before };
}
// Old cachedTokensFromUsage (Number(v) > 0 passthrough, no finite check), F3.
function buggyCached(u) {
  if (!u || typeof u !== "object") return 0;
  const v = u.prompt_tokens_details?.cached_tokens ?? u.input_tokens_details?.cached_tokens ?? u.cache_read_input_tokens ?? u.cached_tokens ?? u.prompt_cache_hit_tokens;
  return Number(v) > 0 ? Number(v) : 0;
}

function runSelftestBuggy() {
  const cases = [
    ["F1 summarize null block (buggy old eventText/some derefs)", () => expectSummarizeNullBlock(buggySummarize)],
    ["F1b summarize some() deref (buggy pre-Patch-A some, fixed text path)", () => expectSummarizeNullBlock(buggySummarizeSomeOnly)],
    ["F2 compact null block (buggy old candidate loop)", () => expectCompactNullBlock(buggyCompact)],
    ["F3 cached Infinity (buggy old passthrough)", () => expectCachedFinite(buggyCached)],
  ];
  let detected = 0;
  for (const [name, fn] of cases) {
    try {
      fn();
      console.log(`FAIL sensitivity: ${name} unexpectedly PASSED against buggy fixture`);
    } catch (err) {
      detected++;
      const msg = String((err && err.message) || err).replace(/\s+/g, " ").slice(0, 160);
      console.log(`expected-failure detected: ${name} :: ${msg}`);
    }
  }
  if (detected === cases.length) {
    console.log(`sensitivity OK: ${detected}/${cases.length} buggy fixtures correctly fail the F1/F2/F3 assertions`);
    process.exit(0);
  }
  console.error(`sensitivity FAILED: only ${detected}/${cases.length} buggy fixtures detected`);
  process.exit(1);
}
if (process.argv.slice(2).includes("--selftest-buggy")) runSelftestBuggy();

/* ── R56-1: summarize null blocks (eventText/countImages guards, post-fix) ── */
test("R56-1: summarize tolerates null blocks on guarded paths (assistant; user tool_result-first)", () => {
  const a = summarizeContextEvent({ type: "assistant", message: { content: [null, { type: "text", text: "hi" }] } });
  assert.equal(a.text, "\nhi");
  assert.equal(a.chars, 3);
  assert.equal(a.tokens, 1);
  assert.equal(a.images, 0);
  assert.equal(a.toolResult, false);
  const u = summarizeContextEvent({ type: "user", message: { content: [{ type: "tool_result", content: "x" }, null] } });
  assert.equal(u.toolResult, true); // some() stops at first match, never reaches null
  assert.ok(u.text.includes("x"));
});

test("R56-1b: summarize user + leading null block tolerated (Patch A some-guard live)", () => {
  const r = summarizeContextEvent({ type: "user", message: { content: [null, { type: "text", text: "hi" }] } });
  assert.equal(r.text, "\nhi");
  assert.equal(r.chars, 3);
  assert.equal(r.tokens, 1);
  assert.equal(r.toolResult, false); // null skipped, text block is not tool_result
});

/* ── R56-2: accumulator counters ──────────────────────────────────────────── */
test("R56-2: accumulator ingest assistant null-block event records turn, counters consistent", () => {
  const acc = new ContextAccumulator();
  assert.equal(acc.ingest({ type: "assistant", message: { content: [null, { type: "text", text: "hi" }] } }), true);
  assert.equal(acc.frames, 1);
  assert.equal(acc.turnIndex, 1);
  assert.equal(acc.turns.length, 1);
  assert.equal(acc.turns[0].turn, 1);
  assert.ok(acc.turns[0].text.includes("hi"));
});

test("R56-2b: accumulator user null-block event records turn with counters consistent with a clean event (no partial mutation)", () => {
  const acc = new ContextAccumulator();
  assert.equal(acc.ingest({ type: "user", message: { content: [null] } }), true);
  const clean = new ContextAccumulator();
  assert.equal(clean.ingest({ type: "user", message: { content: [{ type: "text", text: "hi" }] } }), true);
  // Same counter relationship as the clean event: frames/turns/turnIndex all match.
  assert.equal(acc.frames, clean.frames);
  assert.equal(acc.turns.length, clean.turns.length);
  assert.equal(acc.turnIndex, clean.turnIndex);
  assert.equal(acc.turns[0].turn, 0);
});

/* ── R56-3: compactCanonicalRequest null blocks ───────────────────────────── */
test("R56-3: compactCanonicalRequest skips null/undefined blocks pre-cutoff (F2 fixed)", () => {
  const req = { system: "", tools: [], messages: [
    { role: "user", content: [{ type: "text", text: longText }, null] },
    { role: "user", content: [{ type: "text", text: "hi" }] },
    { role: "assistant", content: [{ type: "text", text: "hi" }] }] };
  const r = compactCanonicalRequest(req, { budget: 1000, threshold: 0.8, keepRecent: 2 });
  assert.ok(Number.isFinite(r.after) && r.after <= r.before);
  assert.equal(r.req.messages[0].content.length, 2); // block count preserved
  const undefReq = { system: "", tools: [], messages: [
    { role: "user", content: [undefined, { type: "text", text: longText }] },
    { role: "user", content: [{ type: "text", text: "hi" }] },
    { role: "assistant", content: [{ type: "text", text: "hi" }] }] };
  const r2 = compactCanonicalRequest(undefReq, { budget: 1000, threshold: 0.8, keepRecent: 2 });
  assert.ok(Number.isFinite(r2.after) && r2.after <= r2.before);
});

test("R56-3b: compactCanonicalRequest skips null MESSAGE pre-cutoff (Patch B live)", () => {
  const req = { system: "", tools: [], messages: [null,
    { role: "user", content: [{ type: "text", text: longText }] },
    { role: "user", content: [{ type: "text", text: "hi" }] },
    { role: "assistant", content: [{ type: "text", text: "hi" }] }] };
  const r = compactCanonicalRequest(req, { budget: 1000, threshold: 0.8, keepRecent: 2 });
  assert.ok(Number.isFinite(r.after) && r.after <= r.before);
  assert.equal(r.req.messages.length, 4); // message count preserved, null entry retained
  assert.equal(r.req.messages[0], null);
});

test("R56-3c CHARACTERIZATION (contract): string content pre-cutoff throws forEach (canonical content is block arrays)", () => {
  const req = { system: "s".repeat(5000), tools: [], messages: [
    { role: "user", content: "string content here" },
    { role: "user", content: [{ type: "text", text: longText }] },
    { role: "assistant", content: [{ type: "text", text: "hi" }] }] };
  assert.throws(() => compactCanonicalRequest(req, { budget: 1000, threshold: 0.8, keepRecent: 2 }), /forEach is not a function/);
});

/* ── R56-4: cachedTokensFromUsage finite contract (post-fix) ──────────────── */
test("R56-4: cachedTokensFromUsage finite-check contract (F3 fixed)", () => {
  expectCachedFinite(cachedTokensFromUsage);
  assert.equal(cachedTokensFromUsage({ cached_tokens: "12.9" }), 12, "fractional upstream count floors (2026-12-23 null-guards lane)");
  assert.equal(cachedTokensFromUsage({ cached_tokens: 1e12 }), 0, "absurd upstream count reads as unmeasured");
  assert.equal(cachedTokensFromUsage({ cached_tokens: -5 }), 0);
  assert.equal(cachedTokensFromUsage({ prompt_tokens_details: { cached_tokens: 5 }, cached_tokens: 9 }), 5);
  assert.equal(cachedTokensFromUsage({ prompt_tokens_details: null, input_tokens_details: { cached_tokens: 7 } }), 7);
  assert.equal(cachedTokensFromUsage(null), 0);
  assert.equal(cachedTokensFromUsage("usage"), 0);
});

/* ── R56-5: compactContextTurns in-domain contract + F4 characterization ──── */
test("R56-5: compactContextTurns in-domain (normalized budget, finite tokens) is finite and exact", () => {
  const r = compactContextTurns(
    [{ turn: 0, text: "x".repeat(40), tokens: 10, chars: 40, images: 1, toolResult: false }],
    0, { budget: 1000 });
  assert.equal(r.total, 1610); // history 10 + visual kept image 1600
  assert.equal(r.usedPct, 161);
  assert.ok(Number.isFinite(r.total) && Number.isFinite(r.usedPct));
});

test("R56-5b: compactContextTurns garbage budget/tokens normalized finite (Patch C live)", () => {
  const z = compactContextTurns([], 0, { budget: 0 });
  assert.ok(Number.isFinite(z.usedPct) && z.usedPct === 0 && Number.isFinite(z.budget) && z.budget > 0);
  const n = compactContextTurns(
    [{ turn: 0, text: "x", tokens: NaN, chars: 1, images: 0, toolResult: false }], 0, { budget: 200000 });
  assert.ok(Number.isFinite(n.total));
  const neg = compactContextTurns(
    [{ turn: 0, text: "x", tokens: -50, chars: 1, images: 0, toolResult: false }], 0, { budget: 200000 });
  assert.ok(Number.isFinite(neg.total) && neg.total >= 0);
});

/* ── R56-6: threshold clamp (post-fix thr) ────────────────────────────────── */
test("R56-6: compactCanonicalRequest threshold finite-clamped (F5 fixed)", () => {
  const req = { system: "", tools: [], messages: [{ role: "user", content: [{ type: "text", text: longText }] }] };
  assert.equal(compactCanonicalRequest(req, { budget: 200000, threshold: NaN }).target, 160000);
  assert.equal(compactCanonicalRequest(req, { budget: 200000, threshold: Infinity }).target, 160000);
  assert.equal(compactCanonicalRequest(req, { budget: 200000, threshold: 2 }).target, 200000);
  assert.equal(compactCanonicalRequest(req, { budget: 200000, threshold: -1 }).target, 0);
  assert.equal(compactCanonicalRequest(req, { budget: 200000, threshold: 0.5 }).target, 100000);
});

/* ── R56-7: budget monotonicity in-domain + F6 characterization ───────────── */
test("R56-7: compactContextTurns budget-monotonicity holds for in-domain tokens (>= 0)", () => {
  const turns = [2000, 0, 2000].map((tokens, idx) => ({ turn: idx, text: "x", tokens, chars: 1, images: 0, toolResult: false }));
  const small = compactContextTurns(turns, 2, { budget: 1000 }).total;
  const big = compactContextTurns(turns, 2, { budget: 4000 }).total;
  assert.ok(big >= small, `expected ${big} >= ${small}`);
});

test("R56-7b: compactContextTurns monotonicity holds on the former negative-token repro (Patch C token guard live)", () => {
  const turns = [2000, -1500, 2000].map((tokens, idx) => ({ turn: idx, text: "x", tokens, chars: 1, images: 0, toolResult: false }));
  const small = compactContextTurns(turns, 2, { budget: 889 }).total;
  const big = compactContextTurns(turns, 2, { budget: 1334 }).total;
  assert.ok(Number.isFinite(small) && Number.isFinite(big));
  assert.ok(big >= small, `expected ${big} >= ${small}`);
});

/* ── R83 new cases from triage ────────────────────────────────────────────── */
test("R83-1: sessionFacts tolerates null messages and null blocks (orchestrator guard)", () => {
  const f = sessionFacts([null, { role: "user", content: [null, { type: "text", text: "hi there" }] }, undefined, 42]);
  assert.equal(f.goal, "hi there");
  assert.equal(f.turns, 4);
  const s = buildSessionStateSummary({ messages: [null, { content: [null] }], at: "T" });
  assert.ok(s.includes("Messages so far: 2"));
});

test("R83-2: estimateCanonicalTokens skips null messages, still counts null blocks as 0", () => {
  assert.equal(estimateCanonicalTokens({ system: "", tools: [], messages: [null, { role: "user", content: [{ type: "text", text: "x".repeat(400) }] }] }), 100);
  assert.equal(estimateCanonicalTokens({ system: "", tools: [], messages: [{ role: "user", content: [null, { type: "text", text: "x".repeat(400) }] }] }), 100);
});

test("R83-3: estimateCanonicalTokens skips null tool entries (fixed 2026-12-23 null-guards lane)", () => {
  assert.equal(estimateCanonicalTokens({ system: "", tools: [null], messages: [] }), 0);
});

test("R83-4: compactContexts over assistant null-block event yields finite zero total", () => {
  const r = compactContexts([{ type: "assistant", message: { content: [null] } }], { budget: 200000 });
  assert.equal(r.total, 0);
  assert.equal(r.history.length, 1);
  assert.ok(Number.isFinite(r.usedPct));
});
