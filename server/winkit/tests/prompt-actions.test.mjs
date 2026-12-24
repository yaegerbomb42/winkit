import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// User-prompt actions: competitor parity (Claude/ChatGPT edit-message
// pattern, clean-room). Long sent prompts collapse with an honest count,
// every user bubble can be copied, and Reuse loads the exact prompt back
// into the composer for editing/resending. Nothing is invented — the
// text is the user's own sent prompt, byte for byte.
const pa = await import("../src/lib/promptActions.ts");

test("shouldCollapse: short prompts stay whole, long or many-line collapse", () => {
  assert.equal(pa.shouldCollapse("fix the bug"), false);
  assert.equal(pa.shouldCollapse("x".repeat(pa.COLLAPSE_MAX_CHARS)), false);
  assert.equal(pa.shouldCollapse("x".repeat(pa.COLLAPSE_MAX_CHARS + 1)), true);
  const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n");
  assert.equal(pa.shouldCollapse(lines(pa.COLLAPSE_MAX_LINES)), false);
  assert.equal(pa.shouldCollapse(lines(pa.COLLAPSE_MAX_LINES + 1)), true);
  assert.equal(pa.shouldCollapse(""), false);
});

test("promptStats counts real chars and lines", () => {
  assert.deepEqual(pa.promptStats("hello"), { chars: 5, lines: 1 });
  assert.deepEqual(pa.promptStats("a\nb\nc"), { chars: 5, lines: 3 });
  assert.deepEqual(pa.promptStats(""), { chars: 0, lines: 0 });
});

test("collapseLabel is honest about size and direction", () => {
  const long = "x".repeat(1234) + "\n" + "y".repeat(10);
  assert.equal(pa.collapseLabel(long, false), "Show more · 1,245 chars · 2 lines");
  assert.equal(pa.collapseLabel(long, true), "Show less");
  assert.equal(pa.collapseLabel("one\ntwo", false), "Show more · 7 chars · 2 lines");
  assert.equal(pa.collapseLabel("x".repeat(700), false), "Show more · 700 chars · 1 line");
});

test("reuse detail round-trips the exact prompt text", () => {
  const text = "  keep  my\nspacing\tand trailing space  ";
  assert.deepEqual(pa.reuseDetail(text), { text });
  assert.equal(pa.parseReuseDetail(pa.reuseDetail(text)), text);
  assert.equal(pa.REUSE_EVENT, "winkit:reuse-prompt");
});

test("reuse refuses blank prompts and malformed details", () => {
  assert.equal(pa.reuseDetail(""), null);
  assert.equal(pa.reuseDetail("   \n  "), null);
  assert.equal(pa.parseReuseDetail(null), null);
  assert.equal(pa.parseReuseDetail("a string"), null);
  assert.equal(pa.parseReuseDetail({}), null);
  assert.equal(pa.parseReuseDetail({ text: 42 }), null);
  assert.equal(pa.parseReuseDetail({ text: "  " }), null);
});

test("copyLabel names idle, copied, and failed states honestly", () => {
  assert.equal(pa.copyLabel("idle"), "Copy");
  assert.equal(pa.copyLabel("copied"), "Copied");
  assert.equal(pa.copyLabel("failed"), "Copy failed");
});

test("ActivityLog wires collapse, copy, and reuse on user bubbles", () => {
  const log = readFileSync(new URL("../src/components/ActivityLog.tsx", import.meta.url), "utf8");
  assert.ok(log.includes("shouldCollapse"), "long prompts must collapse");
  assert.ok(log.includes("collapseLabel"), "toggle must name the real size");
  assert.ok(log.includes("line-clamp-"), "collapsed prompt must clamp lines");
  assert.ok(log.includes("navigator.clipboard.writeText"), "copy must write the prompt");
  assert.ok(log.includes("copyLabel"), "copy feedback must be labelled");
  assert.ok(log.includes("REUSE_EVENT"), "reuse must dispatch the shared event");
  assert.ok(log.includes("Reuse"), "reuse button must be visible");
});

test("InputBar listens for reuse: sets exact text, focuses, caret to end", () => {
  const bar = readFileSync(new URL("../src/components/InputBar.tsx", import.meta.url), "utf8");
  assert.ok(bar.includes("REUSE_EVENT"), "composer must listen for reuse");
  assert.ok(bar.includes("parseReuseDetail"), "composer must validate the detail");
  assert.ok(bar.includes("addEventListener(REUSE_EVENT"), "listener must be registered");
  assert.ok(bar.includes("removeEventListener(REUSE_EVENT"), "listener must be cleaned up");
  assert.ok(bar.includes("setSelectionRange"), "caret must land at the end");
});
