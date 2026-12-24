import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const probe = await import("../src/lib/providers/probe.ts");

// A user-supplied provider baseUrl is untrusted: its responses must never be
// buffered without bound in the daemon (same class as the telegram body cap).
const CHUNK = new TextEncoder().encode("x".repeat(64 * 1024));
const TOTAL = 64 * 1024 * 1024; // stream would serve 64 MiB if fully drained

function hugeBody(counter) {
  return new ReadableStream({
    pull(c) {
      if (counter.pulled >= TOTAL) return c.close();
      counter.pulled += CHUNK.byteLength;
      c.enqueue(CHUNK);
    },
  });
}
const hugeResponse = (counter, status = 200) =>
  new Response(hugeBody(counter), { status, headers: { "content-type": "application/json" } });
const jsonResponse = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });

const BASE = "https://93.184.216.34/v1"; // IP literal: no DNS in tests
const BOUND = 8 * 1024 * 1024; // cap (4 MiB) + stream slack, far under TOTAL

test("probeProvider: oversized model-list body is refused, not buffered whole", async () => {
  const counter = { pulled: 0 };
  const r = await probe.probeProvider(
    { baseUrl: BASE, apiKey: "k" },
    { fetchImpl: async () => hugeResponse(counter) },
  );
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /oversized|too large/i);
  assert.ok(counter.pulled < BOUND, `pulled ${counter.pulled} bytes`);
});

test("probeProvider: normal model list still parses", async () => {
  const r = await probe.probeProvider(
    { baseUrl: BASE, apiKey: "k" },
    { fetchImpl: async () => jsonResponse({ data: [{ id: "m1" }, { id: "m2" }] }) },
  );
  assert.equal(r.ok, true);
  assert.deepEqual(r.models, ["m1", "m2"]);
});

test("probeProvider: completion fallback cancels an oversized body", async () => {
  const counter = { pulled: 0 };
  let calls = 0;
  const r = await probe.probeProvider(
    { baseUrl: BASE, apiKey: "k", model: "m1" },
    {
      fetchImpl: async () => (++calls === 1 ? jsonResponse({ error: "no" }, 404) : hugeResponse(counter)),
    },
  );
  assert.equal(r.ok, true);
  assert.equal(r.method, "completion");
  assert.ok(counter.pulled < BOUND, `pulled ${counter.pulled} bytes`);
});

test("probeProfileModels: oversized listing and ping bodies stay bounded", async () => {
  const counter = { pulled: 0 };
  const r = await probe.probeProfileModels(
    { baseUrl: BASE, apiKey: "k", models: ["m1"] },
    { fetchImpl: async () => hugeResponse(counter) },
  );
  // Listing over cap falls through to the hinted model; its ping is judged by
  // status, with the body cancelled at the cap instead of drained whole.
  assert.equal(r.ok, true);
  assert.equal(r.best, "m1");
  assert.ok(counter.pulled < BOUND * 2, `pulled ${counter.pulled} bytes`);
});
