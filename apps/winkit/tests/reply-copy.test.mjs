import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Direct copy on assistant replies (Claude/ChatGPT copy-reply pattern,
// clean-room): the reply row copies the exact entry text verbatim with
// honest Copied/Copy failed feedback — no detour through Edit copy, never
// a trimmed preview or markdown-stripped variant. The button title names
// the exact size (real chars/lines), never a token estimate.
const ra = await import("../src/lib/replyActions.ts");

test("copyableReply returns the exact text, blank/non-string -> null", () => {
  assert.equal(ra.copyableReply("  **done**\n- one\n- two  "), "  **done**\n- one\n- two  ");
  assert.equal(ra.copyableReply(""), null);
  assert.equal(ra.copyableReply("  \n "), null);
  assert.equal(ra.copyableReply(undefined), null);
  assert.equal(ra.copyableReply(null), null);
});

test("replyMeta: exact chars/lines label, thousands separators, singular line", () => {
  const m = ra.replyMeta("first\nsecond\nthird");
  assert.equal(m.chars, 18);
  assert.equal(m.lines, 3);
  assert.equal(m.label, "18 chars · 3 lines");
  assert.equal(ra.replyMeta("x".repeat(1240)).label, "1,240 chars · 1 line");
  assert.equal(ra.replyMeta(""), null);
  assert.equal(ra.replyMeta("   "), null);
  assert.equal(ra.replyMeta(undefined), null);
});

test("wiring: AssistantRow copies exact reply text before Edit copy", () => {
  const log = readFileSync(new URL("../src/components/ActivityLog.tsx", import.meta.url), "utf8");
  assert.ok(log.includes("copyableReply(e.text)"), "copy must derive from exact entry text");
  assert.ok(log.includes('aria-label="Copy this reply"'), "copy button must be labelled");
  assert.ok(log.includes("replyMeta(e.text)"), "title size must derive from exact entry text");
  const copyAt = log.indexOf('aria-label="Copy this reply"');
  const editAt = log.indexOf(">Edit copy<");
  assert.ok(copyAt > 0 && editAt > copyAt, "Copy must sit before Edit copy in the action row");
});
