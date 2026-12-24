import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Copy button on fenced code blocks (Claude/ChatGPT code-block pattern,
// clean-room): every fenced block in a reply gets a header naming its
// language (honest "code" fallback, never invented) plus exact lines/chars,
// and a Copy button that copies the exact block text verbatim — never the
// fences, never a trimmed or re-indented variant.
const cb = await import("../src/lib/codeBlock.ts");

test("copyableCode returns the exact block text, blank/non-string -> null", () => {
  assert.equal(cb.copyableCode("const a = 1;\n  indented();  "), "const a = 1;\n  indented();  ");
  assert.equal(cb.copyableCode(""), null);
  assert.equal(cb.copyableCode("  \n "), null);
  assert.equal(cb.copyableCode(undefined), null);
  assert.equal(cb.copyableCode(null), null);
});

test("codeBlockMeta: language, exact lines/chars, honest fallback", () => {
  const m = cb.codeBlockMeta("ts", "const a = 1;\nconst b = 2;");
  assert.equal(m.lang, "ts");
  assert.equal(m.lines, 2);
  assert.equal(m.chars, 25);
  assert.equal(m.label, "2 lines \u00b7 25 chars");
  assert.equal(cb.codeBlockMeta("", "x").lang, "code");
  assert.equal(cb.codeBlockMeta(undefined, "x").lang, "code");
  assert.equal(cb.codeBlockMeta("  python title=demo ", "x").lang, "python");
  assert.equal(cb.codeBlockMeta("ts", "x".repeat(1240)).label, "1 line \u00b7 1,240 chars");
  assert.equal(cb.codeBlockMeta("ts", ""), null);
  assert.equal(cb.codeBlockMeta("ts", "   "), null);
});

test("wiring: Markdown fenced blocks render CodeBlock with exact copy", () => {
  const log = readFileSync(new URL("../src/components/ActivityLog.tsx", import.meta.url), "utf8");
  assert.ok(log.includes("copyableCode(code)"), "copy must derive from exact block text");
  assert.ok(log.includes('aria-label="Copy this code block"'), "copy button must be labelled");
  assert.ok(log.includes("codeBlockMeta(lang, code)"), "header must derive from exact block text");
  assert.ok(log.includes("<CodeBlock"), "fenced branch must render CodeBlock");
});
