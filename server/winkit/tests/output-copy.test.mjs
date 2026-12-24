import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Copy exact tool output (terminal/result copy pattern, clean-room): every
// tool-ish trajectory row — not only compressed long output — gets a quiet
// Copy that writes the exact entry text verbatim, with honest copied/failed
// feedback. Prose rows (user/assistant/thinking) keep their own copy paths.
const oc = await import("../src/lib/outputCopy.ts");

test("copyableOutput: tool-ish kinds copy exact text, prose/blank -> null", () => {
  for (const kind of ["tool", "bash", "file", "browser", "computer"]) {
    assert.equal(oc.copyableOutput(kind, "exit 0\n  indented  "), "exit 0\n  indented  ", kind);
  }
  for (const kind of ["user", "assistant", "thought", "thinking", "status", "error", "checkpoint", "rollback"]) {
    assert.equal(oc.copyableOutput(kind, "some text"), null, kind);
  }
  assert.equal(oc.copyableOutput("bash", ""), null);
  assert.equal(oc.copyableOutput("bash", "  \n "), null);
  assert.equal(oc.copyableOutput("bash", undefined), null);
  assert.equal(oc.copyableOutput(undefined, "x"), null);
});

test("outputCopyMeta: exact lines/chars label, null when not copyable", () => {
  const m = oc.outputCopyMeta("bash", "a\nbb\nccc");
  assert.equal(m.lines, 3);
  assert.equal(m.chars, 8);
  assert.equal(m.label, "3 lines · 8 chars");
  assert.equal(oc.outputCopyMeta("tool", "x".repeat(1240)).label, "1 line · 1,240 chars");
  assert.equal(oc.outputCopyMeta("assistant", "hello"), null);
  assert.equal(oc.outputCopyMeta("bash", "   "), null);
});

test("wiring: Row copies exact output with honest feedback, no dup on compressed", () => {
  const log = readFileSync(new URL("../src/components/ActivityLog.tsx", import.meta.url), "utf8");
  assert.ok(log.includes("copyableOutput(e.kind, e.text)"), "copy must derive from exact entry text");
  assert.ok(log.includes('aria-label="Copy this output"'), "copy button must be labelled");
  assert.ok(log.includes("outputCopyMeta(e.kind, e.text)"), "meta must derive from exact entry text");
  assert.ok(log.includes("!compressed"), "compressed rows keep their single copy-full-output control");
});
