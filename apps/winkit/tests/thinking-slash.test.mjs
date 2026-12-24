import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Disclosure honesty (Claude/ChatGPT thinking + slash-menu patterns,
// clean-room): a collapsed Thinking row must say how much is hidden
// (real chars/lines of the actual text, never an estimate), and a slash
// query with zero matches must say so instead of silently showing nothing
// (which reads as a broken menu). Enter still sends it as a prompt.
const dm = await import("../src/lib/disclosureMeta.ts");

test("thinkingMeta counts the real text: chars, lines, label", () => {
  const m = dm.thinkingMeta("first line\nsecond line here");
  assert.equal(m.chars, 27);
  assert.equal(m.lines, 2);
  assert.equal(m.label, "27 chars · 2 lines");
  assert.equal(m.preview, "first line");
});

test("thinkingMeta: single line, thousands separators, blank lines skipped in preview", () => {
  assert.equal(dm.thinkingMeta("hello").label, "5 chars · 1 line");
  const big = dm.thinkingMeta("\n\n  \n" + "x".repeat(1240));
  assert.equal(big.chars, 1245);
  assert.equal(big.lines, 4);
  assert.equal(big.label, "1,245 chars · 4 lines");
  assert.equal(big.preview, "x".repeat(1240));
});

test("thinkingMeta: empty/whitespace/non-string -> null, never invented counts", () => {
  assert.equal(dm.thinkingMeta(""), null);
  assert.equal(dm.thinkingMeta("  \n \n"), null);
  assert.equal(dm.thinkingMeta(undefined), null);
  assert.equal(dm.thinkingMeta(null), null);
});

test("slashNoMatchLabel only when a real query matched nothing", () => {
  assert.equal(dm.slashNoMatchLabel("xyz", 0), 'No commands match "/xyz"');
  assert.equal(dm.slashNoMatchLabel("att", 2), null);
  assert.equal(dm.slashNoMatchLabel("", 0), null);
  assert.equal(dm.slashNoMatchLabel(null, 0), null);
  assert.equal(dm.slashNoMatchLabel(undefined, 0), null);
});

test("wiring: ThinkingRow shows meta + Show/Hide; InputBar shows no-match + Esc dismiss", () => {
  const log = readFileSync(new URL("../src/components/ActivityLog.tsx", import.meta.url), "utf8");
  assert.ok(log.includes("thinkingMeta(e.text)"), "ThinkingRow must derive meta from entry text");
  assert.ok(log.includes("meta.label"), "collapsed header must show chars/lines");
  assert.ok(log.includes('open ? "Hide" : "Show"'), "disclosure must name its action");
  const bar = readFileSync(new URL("../src/components/InputBar.tsx", import.meta.url), "utf8");
  assert.ok(bar.includes("slashNoMatchLabel(slashQuery, slashCmds.length)"), "no-match must derive from real query+count");
  assert.ok(bar.includes("slashNoMatch"), "no-match panel must render");
  assert.ok(bar.includes("send it as a prompt"), "hint must say Enter sends it as a prompt");
});
