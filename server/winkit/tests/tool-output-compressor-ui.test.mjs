import test from "node:test";
import assert from "node:assert/strict";

const model = await import("../src/lib/toolOutput.ts");

const lines = (n, prefix = "line") => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`).join("\n");

test("short output is never compressed", () => {
  const out = model.compressToolOutput("ok\n done");
  assert.equal(out.compressed, false);
  assert.equal(out.suppressedLines, 0);
  assert.equal(out.label, null);
});

test("long output keeps head+tail and counts the suppressed middle honestly", () => {
  const out = model.compressToolOutput(lines(50));
  assert.equal(out.compressed, true);
  assert.equal(out.totalLines, 50);
  assert.deepEqual(out.head, ["line 1", "line 2", "line 3"]);
  assert.deepEqual(out.tail, ["line 49", "line 50"]);
  assert.equal(out.suppressedLines, 45);
  assert.ok(out.suppressedChars > 0 && out.suppressedChars < out.totalChars);
  // Honest: view-only hiding, full output retained for expand — never
  // claimed as model-token savings.
  assert.match(out.label, /45 lines/);
  assert.match(out.label, /hidden in view/);
  assert.match(out.label, /expand/);
  assert.doesNotMatch(out.label, /saved|tokens/);
});

test("barely-long output stays whole instead of hiding a line or two", () => {
  assert.equal(model.compressToolOutput(lines(7)).compressed, false);
  assert.equal(model.compressToolOutput(lines(8)).compressed, true);
});

test("one very long line compresses by chars with head and tail kept", () => {
  const text = "a".repeat(2000) + "END";
  const out = model.compressToolOutput(text);
  assert.equal(out.compressed, true);
  assert.equal(out.suppressedLines, 0);
  assert.ok(out.suppressedChars > 1000);
  assert.ok(out.head[0].startsWith("aaa"));
  assert.ok(out.tail[0].endsWith("END"));
  assert.match(out.label, /chars hidden in view/);
});

test("consecutive repeated lines collapse with a count, non-consecutive do not", () => {
  const collapsed = model.collapseRepeatedLines(["warn x", "warn x", "warn x", "ok", "warn x"]);
  assert.deepEqual(collapsed, [
    { text: "warn x", count: 3 },
    { text: "ok", count: 1 },
    { text: "warn x", count: 1 },
  ]);
  const out = model.compressToolOutput([...Array(20).fill("same"), ...lines(20, "tail").split("\n")].join("\n"));
  assert.equal(out.repeatedCollapsed, 19);
});

test("only tool-ish kinds compress; prose and errors stay whole", () => {
  for (const kind of ["bash", "file", "tool", "browser", "computer"]) assert.equal(model.isCompressibleKind(kind), true, kind);
  for (const kind of ["user", "assistant", "thought", "thinking", "status", "error", "checkpoint", "rollback"]) assert.equal(model.isCompressibleKind(kind), false, kind);
});

test("outputTotals aggregates suppressed counts across a step group", () => {
  const totals = model.outputTotals([
    { kind: "bash", text: lines(50) },
    { kind: "file", text: "short" },
    { kind: "assistant", text: lines(100) },
  ]);
  assert.equal(totals.outputs, 2);
  assert.equal(totals.compressed, 1);
  assert.equal(totals.suppressedLines, 45);
  assert.ok(totals.suppressedChars > 0);
});
