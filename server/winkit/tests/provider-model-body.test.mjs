import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// Server-side model calls go to user-configured provider baseUrls, so their
// response bodies are untrusted and must never be buffered without bound
// (same class as the probe/validate 4 MiB caps).
const HOME = process.env.WINKIT_HOME;
fs.mkdirSync(HOME, { recursive: true });
fs.writeFileSync(
  path.join(HOME, "providers.json"),
  JSON.stringify({
    v: 1,
    active: { local: "p1" },
    profiles: {
      p1: {
        id: "p1",
        owner: "local",
        label: "P1",
        providerId: "custom",
        protocol: "openai-chat",
        authScheme: "none",
        baseUrl: "https://93.184.216.34/v1", // IP literal: no DNS in tests
        model: "test-model:free",
        models: ["test-model:free"],
        tierModels: {},
        enabled: true,
        modelStates: {},
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    },
  }),
);

const { callCampaignModel } = await import("../src/app/api/campaigns/_model.ts");
const extract = await import("../src/app/api/providers/extract/route.ts");

const CHUNK = new TextEncoder().encode("x".repeat(64 * 1024));
const TOTAL = 64 * 1024 * 1024; // stream would serve 64 MiB if fully drained
const BOUND = 8 * 1024 * 1024; // cap (4 MiB) + stream slack, far under TOTAL

function hugeResponse(counter, status = 200, prefix = "") {
  let sentPrefix = false;
  const body = new ReadableStream({
    pull(c) {
      if (prefix && !sentPrefix) {
        sentPrefix = true;
        const b = new TextEncoder().encode(prefix);
        counter.pulled += b.byteLength;
        return c.enqueue(b);
      }
      if (counter.pulled >= TOTAL) return c.close();
      counter.pulled += CHUNK.byteLength;
      c.enqueue(CHUNK);
    },
    cancel() {
      counter.cancelled = true;
    },
  });
  return new Response(body, { status, headers: { "content-type": "application/json" } });
}
const jsonResponse = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
const chatJson = (content) => ({ choices: [{ message: { content } }], usage: { prompt_tokens: 3, completion_tokens: 5 } });

async function withFetch(impl, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
  }
}
const extractReq = () =>
  new Request("http://localhost/api/providers/extract", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ redactedInput: "base https://example.com/v1 key {{SECRET_0}}" }),
  });

test("extract: oversized model body is refused at the cap, not buffered whole", async () => {
  const counter = { pulled: 0, cancelled: false };
  const r = await withFetch(async () => hugeResponse(counter), () => extract.POST(extractReq()));
  assert.equal(r.status, 502);
  assert.ok(counter.pulled < BOUND, `pulled ${counter.pulled} bytes`);
});

test("extract: error response body is cancelled, not left dangling", async () => {
  const counter = { pulled: 0, cancelled: false };
  const r = await withFetch(async () => hugeResponse(counter, 500), () => extract.POST(extractReq()));
  assert.equal(r.status, 502);
  assert.match((await r.json()).error, /HTTP 500/);
  assert.equal(counter.cancelled, true, "error body must be cancelled");
  assert.ok(counter.pulled < BOUND, `pulled ${counter.pulled} bytes`);
});

test("extract: normal small JSON still parses into a draft", async () => {
  const draft = JSON.stringify({ providerId: "custom", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://example.com/v1", model: "m1", secretRef: "{{SECRET_0}}", label: "Ex" });
  const r = await withFetch(async () => jsonResponse(chatJson(draft)), () => extract.POST(extractReq()));
  assert.equal(r.status, 200);
  assert.equal((await r.json()).draft.model, "m1");
});

test("campaign model: oversized body fails the attempt at the cap, never fake success", async () => {
  const counter = { pulled: 0, cancelled: false };
  const r = await withFetch(
    async () => hugeResponse(counter),
    () => callCampaignModel("local", { system: "s", prompt: "p" }),
  );
  assert.equal(r.ok, false);
  assert.match(r.attempts.at(-1)?.error ?? "", /oversized|too large/i);
  assert.ok(counter.pulled < BOUND, `pulled ${counter.pulled} bytes`);
});

test("campaign model: oversized error body is capped before slicing detail", async () => {
  const counter = { pulled: 0, cancelled: false };
  const r = await withFetch(
    async () => hugeResponse(counter, 500, "boom "),
    () => callCampaignModel("local", { system: "s", prompt: "p" }),
  );
  assert.equal(r.ok, false);
  assert.match(r.attempts.at(-1)?.error ?? "", /HTTP 500: boom/);
  assert.ok(counter.pulled < BOUND, `pulled ${counter.pulled} bytes`);
});

test("campaign model: normal small JSON still parses", async () => {
  const r = await withFetch(
    async () => jsonResponse(chatJson("hello campaign")),
    () => callCampaignModel("local", { system: "s", prompt: "p" }),
  );
  assert.equal(r.ok, true);
  assert.equal(r.text, "hello campaign");
});
