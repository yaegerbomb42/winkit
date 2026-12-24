/**
 * Tool-result budget (CEO2 token/context slice): results entering model
 * context were bounded only by the 8 MiB hard cap — a 1 MiB terminal
 * stream (~262k tokens) passed whole, and terminal capture was head-only
 * so the tail (errors/test summary) was lost. Budget: head+tail elision
 * with an honest marker, structure preserved, measured before/after.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  budgetToolResult, elideMiddle, createOutputCollector,
  TOOL_RESULT_BUDGET_BYTES,
} from "../daemon/tools/result-budget.mjs";
import { ToolRegistry, measureToolValue } from "../daemon/tools/registry.mjs";

const HEAD = "HEAD-MARKER first lines\n";
const TAIL = "\nTAIL-MARKER 3 failed, 41 passed";
const bigStream = HEAD + "x".repeat(1024 * 1024) + TAIL; // ~1 MiB, terminal cap

test("budget: 1MiB stream -> <=32KiB, head+tail kept, marker honest (quantitative)", () => {
  const before = measureToolValue({ stdout: bigStream, stderr: bigStream }, {}).bytes;
  const { result, elidedBytes, originalBytes, bytes } =
    budgetToolResult({ stdout: bigStream, stderr: bigStream, exitCode: 1 });
  assert.ok(before > 2 * 1024 * 1024, `before=${before}`);
  assert.ok(bytes <= TOOL_RESULT_BUDGET_BYTES, `after=${bytes} budget=${TOOL_RESULT_BUDGET_BYTES}`);
  assert.ok(bytes < before * 0.02, `cut ${(100 - (bytes / before) * 100).toFixed(1)}%`);
  assert.equal(originalBytes, measureToolValue({ stdout: bigStream, stderr: bigStream, exitCode: 1 }, {}).bytes);
  assert.ok(elidedBytes > 2 * 1024 * 1024 - TOOL_RESULT_BUDGET_BYTES);
  for (const s of [result.stdout, result.stderr]) {
    assert.ok(s.startsWith(HEAD), "head preserved");
    assert.ok(s.endsWith(TAIL), "tail preserved (errors/summary live there)");
    assert.match(s, /elided \d+ bytes/, "honest elision marker with byte count");
    assert.match(s, /re-run narrower/, "marker says how to see the middle");
  }
  assert.equal(result.exitCode, 1, "non-string fields untouched");
});

test("budget: under-budget result returned identical, zero elision", () => {
  const input = { stdout: "ok\n", hits: [{ file: "a.js", line: 3, text: "hit" }] };
  const { result, elidedBytes } = budgetToolResult(input);
  assert.equal(result, input);
  assert.equal(elidedBytes, 0);
});

test("budget: nested/array strings elided, structure and types preserved", () => {
  const input = { rows: Array.from({ length: 50 }, (_, i) => ({ i, text: "y".repeat(4000) })) };
  const { result, bytes } = budgetToolResult(input);
  assert.ok(bytes <= TOOL_RESULT_BUDGET_BYTES, `bytes=${bytes}`);
  assert.equal(result.rows.length, 50);
  assert.equal(result.rows[49].i, 49);
  assert.ok(result.rows.some((r) => /elided \d+ bytes/.test(r.text)));
});

test("elideMiddle: exact cap, head+tail, small input unchanged", () => {
  assert.equal(elideMiddle("short", 100), "short");
  const out = elideMiddle(HEAD + "z".repeat(100_000) + TAIL, 4000);
  assert.ok(out.length <= 4000, `len=${out.length}`);
  assert.ok(out.startsWith(HEAD) && out.endsWith(TAIL));
  assert.match(out, /elided \d+ bytes of \d+/);
});

test("collector: streaming capture keeps true head+tail within cap, counts total", () => {
  const c = createOutputCollector(4096);
  c.push(Buffer.from(HEAD));
  for (let i = 0; i < 100; i++) c.push(Buffer.from("q".repeat(4096)));
  c.push(Buffer.from(TAIL));
  const out = c.text();
  assert.ok(out.length <= 4096 + 200, `len=${out.length} (cap + marker)`);
  assert.ok(out.startsWith(HEAD), "head kept");
  assert.ok(out.endsWith(TAIL), "true tail kept, not head-only");
  assert.match(out, /elided \d+ bytes/);
  assert.equal(c.totalBytes, HEAD.length + 100 * 4096 + TAIL.length);
  assert.equal(c.truncated, true);
  const small = createOutputCollector(4096);
  small.push(Buffer.from("hello"));
  assert.equal(small.text(), "hello");
  assert.equal(small.truncated, false);
});

const mkReg = (handler) => {
  const reg = new ToolRegistry({});
  reg.register({
    id: "probe.tool", category: "coding", status: "implemented", version: "1.0.0",
    description: "probe tool for budget tests", permissions: [], costCredits: 0,
    latencyP50Ms: 1, latencyP95Ms: 2, reliability: 0.9, verification: "n/a",
    input: { type: "object", properties: {} },
    output: { type: "object" }, handler,
  });
  return reg;
};

test("invoke: oversized result budgeted before context, envelope discloses it", async () => {
  const reg = mkReg(async () => ({ stdout: bigStream, exitCode: 0 }));
  const env = await reg.invoke("probe.tool", {}, { granted: [] });
  assert.equal(env.outcome, "ok");
  assert.ok(env.result.stdout.startsWith(HEAD) && env.result.stdout.endsWith(TAIL));
  assert.ok(env.resultBudget.bytes <= TOOL_RESULT_BUDGET_BYTES, `bytes=${env.resultBudget.bytes}`);
  assert.ok(env.resultBudget.originalBytes > 1024 * 1024);
  assert.ok(env.resultBudget.elidedBytes > 1024 * 1024 - TOOL_RESULT_BUDGET_BYTES);
  assert.equal(env.resultBudget.budgetBytes, TOOL_RESULT_BUDGET_BYTES);
});

test("invoke: caller can raise/disable budget for programmatic full reads", async () => {
  const reg = mkReg(async () => ({ stdout: bigStream }));
  const raised = await reg.invoke("probe.tool", {}, { granted: [], resultBudgetBytes: 2 * 1024 * 1024 });
  assert.equal(raised.result.stdout.length, bigStream.length);
  assert.equal(raised.resultBudget, undefined);
  const off = await reg.invoke("probe.tool", {}, { granted: [], resultBudgetBytes: null });
  assert.equal(off.result.stdout.length, bigStream.length);
});

test("invoke: 8MiB hard cap still refuses (memory safety unchanged)", async () => {
  const reg = mkReg(async () => ({ blob: "x".repeat(8 * 1024 * 1024 + 1) }));
  const env = await reg.invoke("probe.tool", {}, { granted: [] });
  assert.equal(env.outcome, "error");
  assert.match(env.error, /result exceeds tool runtime budget/);
});
