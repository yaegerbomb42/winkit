import test from "node:test";
import assert from "node:assert/strict";

// Step 63 — MCP runtime: envelope, tool-schema validation, execution bounds.
// A malformed JSON-RPC message must never dispatch a tool (several bridge
// tools are destructive: vm_exec, checkpoint_rollback), a hung handler must
// not wedge the request forever, and results/echoes must be bounded.

const bridge = await import("../src/lib/connectors/mcpBridge.ts");

const checkpointDef = bridge.BRIDGE_TOOL_DEFS.find((d) => d.name === "winkit_checkpoint_create");
const execDef = bridge.BRIDGE_TOOL_DEFS.find((d) => d.name === "winkit_vm_exec");

function countingBridge(definition = checkpointDef, opts) {
  const state = { executed: 0, lastArgs: null };
  const b = bridge.createMcpBridge(
    [{ definition, handler: async (args) => ((state.executed++, (state.lastArgs = args)), { content: [{ type: "text", text: "ran" }] }) }],
    opts,
  );
  return { b, state };
}
const call = (name, args, extra = {}) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args }, ...extra });

test("mcp runtime: malformed arguments/params never dispatch a tool", async () => {
  for (const params of [
    { name: checkpointDef.name, arguments: "garbage" },
    { name: checkpointDef.name, arguments: ["x"] },
    { name: checkpointDef.name, arguments: 42 },
    { name: checkpointDef.name, arguments: null },
    "garbage",
    ["tools/call"],
  ]) {
    const { b, state } = countingBridge();
    const r = await b.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params });
    assert.equal(state.executed, 0, JSON.stringify(params));
    assert.equal(r.error.code, -32602, JSON.stringify(params));
  }
  // Missing arguments stays legal (existing clients omit it for no-arg tools).
  const { b, state } = countingBridge();
  const ok = await b.handle({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: checkpointDef.name } });
  assert.equal(state.executed, 1);
  assert.equal(ok.result.content[0].text, "ran");
});

test("mcp runtime: envelope violations never dispatch (jsonrpc version, id shape)", async () => {
  const bad = [
    { jsonrpc: "1.0", id: 1, method: "tools/call", params: { name: checkpointDef.name, arguments: {} } },
    { id: 1, method: "tools/call", params: { name: checkpointDef.name, arguments: {} } },
    { jsonrpc: "2.0", id: null, method: "tools/call", params: { name: checkpointDef.name, arguments: {} } },
    { jsonrpc: "2.0", id: { x: 1 }, method: "tools/call", params: { name: checkpointDef.name, arguments: {} } },
    { jsonrpc: "2.0", id: true, method: "tools/call", params: { name: checkpointDef.name, arguments: {} } },
    { jsonrpc: "2.0", id: 1.5, method: "tools/call", params: { name: checkpointDef.name, arguments: {} } },
    { jsonrpc: "2.0", id: "x".repeat(300), method: "tools/call", params: { name: checkpointDef.name, arguments: {} } },
    [{ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: checkpointDef.name, arguments: {} } }],
    "tools/call",
    null,
  ];
  for (const msg of bad) {
    const { b, state } = countingBridge();
    const r = await b.handle(msg);
    assert.equal(state.executed, 0, JSON.stringify(msg)?.slice(0, 80));
    assert.equal(r.error.code, -32600, JSON.stringify(msg)?.slice(0, 80));
    // A usable id is echoed; an unusable/absent one is answered as null.
    assert.ok(r.id === null || r.id === 1, "id echoed only when usable, got " + JSON.stringify(r.id));
  }
  // String and integer ids still work; notifications still get no response.
  const { b, state } = countingBridge();
  assert.equal((await b.handle(call(checkpointDef.name, {}, { id: "abc-1" }))).id, "abc-1");
  assert.equal(state.executed, 1);
  assert.equal(await b.handle({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  assert.equal(await b.handle({ jsonrpc: "2.0", method: "tools/call", params: { name: checkpointDef.name, arguments: {} } }), null, "no-id tools/call is a notification: never dispatched");
  assert.equal(state.executed, 1);
});

test("mcp runtime: schema validation closes prototype-key and pattern escapes", async () => {
  for (const args of [
    JSON.parse('{"command":"id","constructor":{"x":1}}'),
    JSON.parse('{"command":"id","__proto__":{"polluted":1}}'),
    { command: "id", toString: "x" },
    { command: "id", hasOwnProperty: "x" },
    { command: "id", workspaceId: "../evil" },
    { command: "id", workspaceId: "UPPER" },
    { command: "id", workspaceId: "a" },
  ]) {
    const { b, state } = countingBridge(execDef);
    const r = await b.handle(call(execDef.name, args));
    assert.equal(state.executed, 0, JSON.stringify(args));
    assert.equal(r.error.code, -32602, JSON.stringify(args));
  }
  assert.equal({}.polluted, undefined, "no prototype pollution");
  const { b, state } = countingBridge(execDef);
  const ok = await b.handle(call(execDef.name, { command: "id", workspaceId: "ok-id_1", timeoutMs: 5000 }));
  assert.equal(state.executed, 1);
  assert.equal(ok.result.content[0].text, "ran");
  // validateToolArgs is exported: same rules when called directly.
  assert.match(bridge.validateToolArgs(execDef, { command: "id", workspaceId: "../evil" }), /workspaceId/);
  assert.equal(bridge.validateToolArgs(execDef, { command: "id" }), null);
});

test("mcp runtime: hung handler times out as honest UNCERTAIN, fast handler unaffected", async () => {
  const hung = bridge.createMcpBridge(
    [{ definition: checkpointDef, handler: () => new Promise(() => {}) }],
    { toolTimeoutMs: 40 },
  );
  const r = await hung.handle(call(checkpointDef.name, {}));
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /timed out after 40ms/);
  assert.match(r.result.content[0].text, /UNCERTAIN/);

  const { b } = countingBridge(checkpointDef, { toolTimeoutMs: 1000 });
  assert.equal((await b.handle(call(checkpointDef.name, {}))).result.content[0].text, "ran");
});

test("mcp runtime: oversized/malformed handler results are bounded, echoes capped", async () => {
  const big = bridge.createMcpBridge(
    [{ definition: checkpointDef, handler: async () => ({ content: [{ type: "text", text: "x".repeat(100_000) }], structuredContent: { blob: "y".repeat(100_000) } }) }],
    { maxResultChars: 1000 },
  );
  const r = await big.handle(call(checkpointDef.name, {}));
  assert.ok(JSON.stringify(r.result).length <= 1100, "serialized result bounded, got " + JSON.stringify(r.result).length);
  assert.match(r.result.content[0].text, /truncated/);
  assert.equal(r.result.structuredContent, undefined, "oversized structuredContent dropped, not silently kept");

  const malformed = bridge.createMcpBridge([{ definition: checkpointDef, handler: async () => ({ nope: true }) }]);
  const m = await malformed.handle(call(checkpointDef.name, {}));
  assert.equal(m.result.isError, true);
  assert.match(m.result.content[0].text, /malformed/);

  const { b } = countingBridge();
  const echo = await b.handle({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "n".repeat(100_000) } });
  assert.ok(echo.error.message.length <= 200, "unknown-tool echo capped, got " + echo.error.message.length);
  const echoMethod = await b.handle({ jsonrpc: "2.0", id: 10, method: "m".repeat(100_000) });
  assert.ok(echoMethod.error.message.length <= 200, "method echo capped, got " + echoMethod.error.message.length);
});

test("mcp runtime: registry integrity — duplicate or nameless tools fail fast", () => {
  const tool = { definition: checkpointDef, handler: async () => ({ content: [] }) };
  assert.throws(() => bridge.createMcpBridge([tool, tool]), /duplicate/);
  assert.throws(
    () => bridge.createMcpBridge([{ definition: { name: "", description: "", inputSchema: {} }, handler: tool.handler }]),
    /name/,
  );
  assert.equal(bridge.createMcpBridge([tool]).tools.length, 1);
});
