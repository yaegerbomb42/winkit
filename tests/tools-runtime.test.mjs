import test from "node:test";
import assert from "node:assert/strict";
import { ToolRegistry, validateAgainstSchema, clampToolTimeoutMs, TOOL_RUNTIME_LIMITS } from "../daemon/tools/registry.mjs";

const mk = (handler, extra = {}, regOpts = {}) => {
  const events = [];
  const reg = new ToolRegistry({ journal: { append: (e) => events.push(e) }, ...regOpts });
  reg.register({
    id: "probe.tool", category: "coding", description: "probe tool for hostile dispatch cases",
    permissions: ["fs:read"], status: "implemented",
    input: { type: "object", properties: { x: { type: "string" }, command: { type: "string" }, arr: { type: "array", items: { type: "number" } } } },
    output: { type: "object" }, costCredits: 1, latencyP50Ms: 1, latencyP95Ms: 2,
    reliability: 0.9, verification: "probe", handler, ...extra,
  });
  return { reg, events };
};
const G = ["fs:read"];

test("step65 legit path preserved: ok, schema error, permission denied", async () => {
  const { reg } = mk(async () => ({ ok: 1 }));
  assert.equal((await reg.invoke("probe.tool", { x: "a" }, { granted: G })).outcome, "ok");
  assert.equal((await reg.invoke("probe.tool", { x: 5 }, { granted: G })).outcome, "error");
  assert.equal((await reg.invoke("probe.tool", {}, { granted: [] })).outcome, "denied");
});

test("step65 granted must be a string array: substring string and null fail closed, never throw", async () => {
  const { reg } = mk(async () => ({ ok: 1 }));
  assert.equal((await reg.invoke("probe.tool", {}, { granted: "xxfs:readxx" })).outcome, "denied");
  assert.equal((await reg.invoke("probe.tool", {}, { granted: null })).outcome, "denied");
  assert.equal((await reg.invoke("probe.tool", {}, { granted: [42] })).outcome, "denied");
});

test("step65 approval must be exactly true for destructive risk", async () => {
  const { reg } = mk(async () => ({ ok: 1 }));
  for (const approval of ["false", "true", 1, {}])
    assert.equal((await reg.invoke("probe.tool", { command: "rm -rf /" }, { granted: G, approval })).outcome, "denied", String(approval));
  assert.equal((await reg.invoke("probe.tool", { command: "rm -rf /" }, { granted: G, approval: true })).outcome, "ok");
});

test("step65 hostile input shapes return error envelopes, handler never runs", async () => {
  let calls = 0;
  const { reg } = mk(async () => { calls++; return { ok: 1 }; });
  const cyclic = { x: "a" }; cyclic.self = cyclic;
  assert.equal((await reg.invoke("probe.tool", cyclic, { granted: G })).outcome, "error");
  let deep = { x: "a" }; for (let i = 0; i < 200; i++) deep = { x: "a", n: deep };
  assert.equal((await reg.invoke("probe.tool", deep, { granted: G })).outcome, "error");
  assert.equal((await reg.invoke("probe.tool", JSON.parse('{"__proto__":{"p":1},"x":"a"}'), { granted: G })).outcome, "error");
  const evil = {}; Object.defineProperty(evil, "x", { enumerable: true, get() { throw new Error("getter boom"); } });
  assert.equal((await reg.invoke("probe.tool", evil, { granted: G })).outcome, "error");
  assert.equal((await reg.invoke("probe.tool", null, { granted: G })).outcome, "error");
  assert.equal((await reg.invoke("probe.tool", "str", { granted: G })).outcome, "error");
  assert.equal(calls, 0);
});

test("step65 input size/node budget enforced before dispatch", async () => {
  let calls = 0;
  const { reg } = mk(async () => { calls++; return { ok: 1 }; });
  const big = await reg.invoke("probe.tool", { x: "y".repeat(TOOL_RUNTIME_LIMITS.maxInputBytes + 1) }, { granted: G });
  assert.equal(big.outcome, "error"); assert.match(big.error, /input.*(exceeds|too large|budget)/i);
  const many = await reg.invoke("probe.tool", { arr: Array(TOOL_RUNTIME_LIMITS.maxInputNodes + 1).fill(1) }, { granted: G });
  assert.equal(many.outcome, "error");
  assert.equal(calls, 0);
  assert.equal((await reg.invoke("probe.tool", { x: "y".repeat(1024) }, { granted: G })).outcome, "ok");
});

test("step65 timeoutMs clamped: non-finite defaults, huge capped, no 1ms overflow kill", async () => {
  assert.equal(clampToolTimeoutMs(Infinity), TOOL_RUNTIME_LIMITS.defaultTimeoutMs);
  assert.equal(clampToolTimeoutMs(NaN), TOOL_RUNTIME_LIMITS.defaultTimeoutMs);
  assert.equal(clampToolTimeoutMs("x"), TOOL_RUNTIME_LIMITS.defaultTimeoutMs);
  assert.equal(clampToolTimeoutMs(1e12), TOOL_RUNTIME_LIMITS.maxTimeoutMs);
  assert.equal(clampToolTimeoutMs(3600000), TOOL_RUNTIME_LIMITS.maxTimeoutMs);
  assert.equal(clampToolTimeoutMs(250), 250);
  const { reg } = mk(async () => { await new Promise((s) => setTimeout(s, 60)); return { ok: 1 }; });
  const env = await reg.invoke("probe.tool", {}, { granted: G, timeoutMs: Infinity });
  assert.equal(env.outcome, "ok");
  assert.equal(env.timeoutMs, TOOL_RUNTIME_LIMITS.defaultTimeoutMs);
});

test("step65 verify() runs under the same deadline as the handler", async () => {
  const { reg } = mk(async () => ({ ok: 1 }), { verify: () => new Promise(() => {}) });
  const t0 = Date.now();
  const env = await reg.invoke("probe.tool", {}, { granted: G, timeoutMs: 120 });
  assert.equal(env.outcome, "uncertain"); assert.match(env.error, /timeout/);
  assert.ok(Date.now() - t0 < 1500, "verify hang bounded");
});

test("step65 timeout aborts the handler signal (cooperative cancellation)", async () => {
  let seen = null;
  const { reg } = mk(async (_input, ctx) => { seen = ctx.signal; await new Promise((s) => setTimeout(s, 300)); return { ok: 1 }; });
  const env = await reg.invoke("probe.tool", {}, { granted: G, timeoutMs: 50 });
  assert.equal(env.outcome, "uncertain");
  assert.ok(seen && seen.aborted === true, "signal aborted on timeout");
});

test("step65 result size bound + journal carries audit metadata, not the blob", async () => {
  const { reg, events } = mk(async () => ({ blob: "x".repeat(TOOL_RUNTIME_LIMITS.maxResultBytes + 1) }));
  const env = await reg.invoke("probe.tool", {}, { granted: G });
  assert.equal(env.outcome, "error"); assert.match(env.error, /result.*(exceeds|too large|budget)/i);
  assert.equal(env.result, undefined);
  const ev = events.at(-1);
  assert.equal(ev.result, undefined);
  assert.ok(ev.resultBytes > TOOL_RUNTIME_LIMITS.maxResultBytes);
  const small = mk(async () => ({ ok: 1 }));
  assert.equal((await small.reg.invoke("probe.tool", {}, { granted: G })).outcome, "ok");
  assert.equal(small.events.at(-1).result, undefined);
  assert.ok(small.events.at(-1).resultBytes > 0);
});

test("step65 concurrency cap: excess invocations denied honestly, slot frees after settle", async () => {
  const { reg } = mk(async () => { await new Promise((s) => setTimeout(s, 150)); return { ok: 1 }; }, {}, { maxConcurrent: 2 });
  const ps = [reg.invoke("probe.tool", {}, { granted: G }), reg.invoke("probe.tool", {}, { granted: G })];
  await new Promise((s) => setTimeout(s, 30));
  const third = await reg.invoke("probe.tool", {}, { granted: G });
  assert.equal(third.outcome, "denied"); assert.match(third.error, /concurrency/);
  assert.deepEqual((await Promise.all(ps)).map((e) => e.outcome), ["ok", "ok"]);
  assert.equal((await reg.invoke("probe.tool", {}, { granted: G })).outcome, "ok");
});

test("step65 contract egressHosts validated at registration (deny-default egress)", () => {
  const base = {
    id: "probe.net", category: "search", description: "probe net tool hostile egress hosts",
    permissions: ["net:read"], status: "implemented",
    input: { type: "object", properties: {} }, output: { type: "object" },
    costCredits: 1, latencyP50Ms: 1, latencyP95Ms: 2, reliability: 0.9, verification: "p",
    handler: async () => ({}),
  };
  for (const egressHosts of [["*"], ["169.254.169.254"], ["127.0.0.1"], "api.example.com", Array(100).fill("a.example.com"), ["exa mple.com"], ["https://api.example.com"]])
    assert.throws(() => new ToolRegistry().register({ ...base, egressHosts }), /egressHosts/, JSON.stringify(egressHosts).slice(0, 60));
  const reg = new ToolRegistry();
  reg.register({ ...base, egressHosts: ["api.example.com", "*.example.com"] });
  assert.deepEqual(reg.toCapabilityListing(reg.get("probe.net")).sandbox.network.hosts, ["api.example.com", "*.example.com"]);
});

test("step65 schema validation is depth/node bounded (no stack overflow)", () => {
  const schema = { type: "object", properties: { n: { type: "object", properties: {} } } };
  let v = {}; for (let i = 0; i < 5000; i++) v = { n: v };
  schema.properties.n.properties = { n: schema.properties.n };
  const err = validateAgainstSchema(v, schema);
  assert.equal(typeof err, "string");
});

test("tool timeout settles UNCERTAIN and holds the concurrency slot until the handler actually settles", async () => {
  let effects = 0, release;
  const gate = new Promise((s) => { release = s; });
  const { reg } = mk(async () => { await gate; effects++; return { ok: 1 }; }, {}, { maxConcurrent: 1 });
  const first = await reg.invoke("probe.tool", { command: "rm -rf /tmp/x" }, { granted: G, approval: true, timeoutMs: 30 });
  assert.equal(first.outcome, "uncertain", "timeout after handler start is UNCERTAIN, never plain error");
  assert.match(first.error, /timeout/);
  assert.equal(effects, 0, "handler still running at settle");
  const second = await reg.invoke("probe.tool", { command: "rm -rf /tmp/x" }, { granted: G, approval: true, timeoutMs: 30 });
  assert.equal(second.outcome, "denied", "slot held while timed-out handler runs: no concurrent re-act");
  assert.match(second.error, /concurrency/);
  release();
  await new Promise((s) => setTimeout(s, 20));
  assert.equal(effects, 1, "original landed exactly once");
  assert.equal((await reg.invoke("probe.tool", {}, { granted: G })).outcome, "ok", "slot frees after handler settles");
});
