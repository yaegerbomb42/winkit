/** Lane H (retry D+F): tool-output compressor + loop-breaker + MCP lazy
 * schema discovery + shadow-checkpoint invariant guard. Measured fixtures
 * print MEASURE lines (chars/4 token estimate, labelled as estimate). */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  budgetToolResult, compressToolOutputText, TOOL_RESULT_BUDGET_BYTES,
} from "../daemon/tools/result-budget.mjs";
import { ToolRegistry } from "../daemon/tools/registry.mjs";

const bridge = await import("../src/lib/connectors/mcpBridge.ts");

const ESC = "\u001b";
function noisyFixture() {
  const lines = ["$ npm test"];
  for (let i = 0; i < 500; i++) lines.push("warning: cache miss (same)");
  for (let i = 0; i < 4000; i++)
    lines.push(`${ESC}[36m[build]${ESC}[0m compiling module-${i % 50} ${ESC}[2m(${i}ms)${ESC}[0m`);
  lines.push("progress 10%\rprogress 55%\rprogress 100%");
  lines.push("", "", "", "");
  for (let i = 0; i < 2000; i++) lines.push(`ok ${i} - assertion passed in suite-${i % 20}`);
  lines.push("FAIL src/auth.test.ts > login rejects expired token");
  lines.push("  AssertionError: expected 401, got 500");
  lines.push("    at login (src/auth.ts:42:11)");
  for (let i = 0; i < 2000; i++) lines.push(`ok ${2000 + i} - assertion passed in suite-${i % 20}`);
  lines.push("Tests: 1 failed, 3999 passed");
  return lines.join("\n");
}

test("compressor: ANSI/noise stripped, duplicates collapsed, error context kept, capped+measured", () => {
  const raw = noisyFixture();
  const { result, originalBytes, bytes, elidedBytes } =
    budgetToolResult({ stdout: raw, exitCode: 1 });
  const out = result.stdout;
  assert.ok(!out.includes(ESC), "no ANSI escapes survive");
  assert.ok(!out.includes("\r"), "no CR progress residue");
  assert.match(out, /repeated \d+×|repeated \d+ times/, "duplicate lines collapsed with count");
  assert.ok(out.includes("AssertionError: expected 401, got 500"), "error line preserved");
  assert.ok(out.includes("at login (src/auth.ts:42:11)"), "error context line preserved");
  assert.ok(out.includes("Tests: 1 failed, 3999 passed"), "tail verdict preserved");
  assert.ok(bytes <= TOOL_RESULT_BUDGET_BYTES, `bytes=${bytes}`);
  assert.ok(elidedBytes > 0 && bytes < originalBytes * 0.25,
    `cut ${(100 - (bytes / originalBytes) * 100).toFixed(1)}%`);
  console.log(`MEASURE compressor raw=${raw.length} chars (~${Math.round(raw.length / 4)} tok est) -> ${out.length} chars (~${Math.round(out.length / 4)} tok est), saved ${Math.round((1 - out.length / raw.length) * 1000) / 10}%`);
});

test("compressor: long under-budget ANSI output cleaned+disclosed; short output identical; null budget = raw", () => {
  const ansi = Array.from({ length: 200 }, (_, i) => `${ESC}[31mline ${i}${ESC}[0m`).join("\n");
  const cleaned = budgetToolResult({ stdout: ansi });
  assert.ok(!cleaned.result.stdout.includes(ESC));
  assert.ok(cleaned.elidedBytes > 0, "cleaning disclosed via elidedBytes");
  const small = { stdout: "ok\n" };
  assert.equal(budgetToolResult(small).result, small, "small result identical object");
  const raw = budgetToolResult({ stdout: ansi }, { maxBytes: null });
  assert.equal(raw.result.stdout, ansi, "null budget = programmatic raw read");
  const direct = compressToolOutputText(ansi);
  assert.ok(!direct.text.includes(ESC) && direct.savedBytes > 0);
});

const mkReg = (handler, journal) => {
  const reg = new ToolRegistry({ journal });
  reg.register({
    id: "probe.tool", category: "coding", status: "implemented", version: "1.0.0",
    description: "probe tool for lane H tests", permissions: [], costCredits: 0,
    latencyP50Ms: 1, latencyP95Ms: 2, reliability: 0.9, verification: "n/a",
    input: { type: "object", properties: { q: { type: "string" } } },
    output: { type: "object" }, handler,
  });
  return reg;
};

test("loop-breaker: 3rd identical error trips, 4th approval-gated+journaled, approval retries, success clears", async () => {
  const events = [];
  let calls = 0, fail = true;
  const reg = mkReg(async () => {
    calls++;
    if (fail) throw new Error("boom 123 at /tmp/x");
    return { ok: true };
  }, { append: (e) => events.push(e) });
  for (let i = 0; i < 3; i++) {
    const env = await reg.invoke("probe.tool", { q: "same" }, { granted: [], runId: "run-h" });
    assert.equal(env.outcome, "error");
  }
  assert.equal(calls, 3);
  const denied = await reg.invoke("probe.tool", { q: "same" }, { granted: [], runId: "run-h" });
  assert.equal(denied.outcome, "denied", "4th identical attempt gated");
  assert.match(denied.error, /loop-breaker/);
  assert.equal(denied.loopBreaker.requiresApproval, true);
  assert.ok(denied.loopBreaker.fingerprint, "fingerprint disclosed");
  assert.equal(calls, 3, "handler not re-run while gated");
  assert.ok(events.some((e) => e.type === "tool.loop_breaker" && e.fingerprint === denied.loopBreaker.fingerprint),
    "journaled loop-breaker event with fingerprint, no input values");
  assert.ok(!JSON.stringify(events).includes('"same"'), "journal carries no input values");
  // Different input is not gated.
  fail = false;
  const other = await reg.invoke("probe.tool", { q: "different" }, { granted: [], runId: "run-h" });
  assert.equal(other.outcome, "ok");
  // Approval permits exactly the gated retry; success clears the fingerprint.
  const approved = await reg.invoke("probe.tool", { q: "same" }, { granted: [], runId: "run-h", approval: true });
  assert.equal(approved.outcome, "ok");
  const after = await reg.invoke("probe.tool", { q: "same" }, { granted: [], runId: "run-h" });
  assert.equal(after.outcome, "ok", "cleared after success, no stale gate");
});

test("loop-breaker: error-field results count too; opt-out honored", async () => {
  let calls = 0;
  const reg = mkReg(async () => { calls++; return { error: "upstream 503" }; }, null);
  for (let i = 0; i < 3; i++) await reg.invoke("probe.tool", { q: "a" }, { granted: [] });
  const denied = await reg.invoke("probe.tool", { q: "a" }, { granted: [] });
  assert.equal(denied.outcome, "denied");
  assert.equal(calls, 3);
  const off = mkReg(async () => ({ error: "upstream 503" }), null);
  for (let i = 0; i < 5; i++) {
    const env = await off.invoke("probe.tool", { q: "a" }, { granted: [], loopBreaker: false });
    assert.equal(env.outcome, "ok", "opt-out never gates");
  }
});

test("mcp lazy schema: list stubs measured, tools/schema returns full, default list unchanged", async () => {
  const defs = Array.from({ length: 40 }, (_, i) => ({
    name: `tool_${i}`,
    description: `Tool number ${i} does a useful thing with several arguments`,
    inputSchema: {
      type: "object",
      properties: Object.fromEntries(Array.from({ length: 12 }, (_, j) =>
        [`arg_${j}`, { type: "string", description: `Argument ${j} with a long explanatory description for the model` }])),
      required: ["arg_0"],
      additionalProperties: false,
    },
  }));
  const b = bridge.createMcpBridge(defs.map((definition) => ({
    definition, handler: async () => ({ content: [{ type: "text", text: "ran" }] }),
  })));
  const full = await b.handle({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
  assert.deepEqual(full.result.tools[0].inputSchema, defs[0].inputSchema, "default list = full schemas (compat)");
  const lazy = await b.handle({ jsonrpc: "2.0", id: 2, method: "tools/list", params: { lazy: true } });
  assert.equal(lazy.result.tools.length, 40);
  assert.equal(lazy.result.tools[0]._meta.lazySchema, true);
  assert.deepEqual(lazy.result.tools[0]._meta.required, ["arg_0"]);
  assert.ok(lazy.result.tools[0]._meta.propertyNames.includes("arg_11"));
  const m = lazy.result._meta.lazySchema;
  assert.ok(m.savedBytes > 0 && m.lazyBytes < m.fullBytes * 0.5, JSON.stringify(m));
  console.log(`MEASURE mcp-lazy tools=${m.tools} full=${m.fullBytes}B (~${Math.round(m.fullBytes / 4)} tok est) lazy=${m.lazyBytes}B (~${Math.round(m.lazyBytes / 4)} tok est) saved=${m.savedPct}%`);
  const one = await b.handle({ jsonrpc: "2.0", id: 3, method: "tools/schema", params: { name: "tool_7" } });
  assert.deepEqual(one.result.tool.inputSchema, defs[7].inputSchema, "full schema on demand");
  const missing = await b.handle({ jsonrpc: "2.0", id: 4, method: "tools/schema", params: { name: "nope" } });
  assert.equal(missing.error.code, -32602);
  const init = await b.handle({ jsonrpc: "2.0", id: 5, method: "initialize", params: {} });
  assert.equal(init.result.capabilities.experimental.lazyToolSchema.method, "tools/schema");
});

test("shadow checkpoints invariant guard: SerialQueue, no git clean, STATIC_EXCLUDES (audit, no engine change)", () => {
  for (const rel of ["../public/winkit.mjs", "../../../apps/winkit/public/winkit.mjs"]) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), "utf8");
    const start = src.indexOf("const STATIC_EXCLUDES");
    assert.ok(start > 0, rel + " STATIC_EXCLUDES present");
    const seg = src.slice(start, start + 40000);
    for (const ex of ['".git/"', '"node_modules/"', '".env"', '".env.*"', '"*.pem"', '".winkit/"'])
      assert.ok(seg.includes(ex), `${rel} STATIC_EXCLUDES keeps ${ex}`);
    assert.match(seg, /class SerialQueue/, rel + " SerialQueue present");
    // 6 serialized ops on server (incl. forkRestoreInto), 5 on apps
    // (no fork-restore there — absent feature, not an unsafe one).
    assert.ok((seg.match(/this\.queue\.run\(/g) || []).length >= 5,
      rel + " all public engine ops serialized via queue.run");
    assert.ok(!/\[\s*"clean"/.test(seg) && !/git\(\[\s*"clean"/.test(seg),
      rel + " rollback never invokes git clean");
    assert.match(seg, /never git clean/, rel + " no-git-clean invariant documented at rollback");
  }
});
