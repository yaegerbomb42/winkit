import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Copy-thinking + run thinking total (Claude/ChatGPT copy-reply pattern,
// clean-room): a Thinking row can be copied verbatim (exact text, honest
// Copied/Copy failed feedback, never a summary), and when a run has more
// than one thinking block the phase rail shows the exact summed size —
// real chars/blocks of the actual entries, never a token estimate.
const ta = await import("../src/lib/thinkingActions.ts");

test("copyableThinking returns the exact text, blank/non-string -> null", () => {
  assert.equal(ta.copyableThinking("  plan\nstep two  "), "  plan\nstep two  ");
  assert.equal(ta.copyableThinking(""), null);
  assert.equal(ta.copyableThinking("  \n "), null);
  assert.equal(ta.copyableThinking(undefined), null);
  assert.equal(ta.copyableThinking(null), null);
});

test("thinkingTotal sums only real thinking entries, exact chars/lines/blocks", () => {
  const t = ta.thinkingTotal([
    { kind: "user", text: "ignore me please" },
    { kind: "thinking", text: "first\nblock" },
    { kind: "tool", text: "bash output here" },
    { kind: "thinking", text: "second" },
    { kind: "thinking", text: "   " },
    { kind: "assistant", text: "reply" },
  ]);
  assert.equal(t.blocks, 2);
  assert.equal(t.chars, 11 + 6);
  assert.equal(t.lines, 3);
  assert.equal(t.label, "thinking 17 chars · 2 blocks");
});

test("thinkingTotal: thousands separators; zero/one block -> null (row already says it)", () => {
  const big = ta.thinkingTotal([
    { kind: "thinking", text: "x".repeat(1240) },
    { kind: "thinking", text: "y".repeat(10) },
  ]);
  assert.equal(big.label, "thinking 1,250 chars · 2 blocks");
  assert.equal(ta.thinkingTotal([{ kind: "thinking", text: "only one" }]), null);
  assert.equal(ta.thinkingTotal([{ kind: "user", text: "hi" }]), null);
  assert.equal(ta.thinkingTotal([]), null);
  assert.equal(ta.thinkingTotal(undefined), null);
});

test("wiring: ThinkingRow copies exact text; PhaseRail shows the total", () => {
  const log = readFileSync(new URL("../src/components/ActivityLog.tsx", import.meta.url), "utf8");
  assert.ok(log.includes("copyableThinking(e.text)"), "copy must derive from exact entry text");
  assert.ok(log.includes('aria-label="Copy this thinking"'), "copy button must be labelled");
  assert.ok(log.includes("thinkingTotal(entries)"), "phase rail total must derive from real entries");
  assert.ok(log.includes("thinkTotal.label"), "phase rail must render the summed label");
});
