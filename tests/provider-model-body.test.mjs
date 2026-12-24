import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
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
        baseUrl: "http://127.0.0.1:9/v1", // replaced with the fixture server port below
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

const CHUNK = Buffer.alloc(64 * 1024, "x");
const TOTAL = 64 * 1024 * 1024; // stream would serve 64 MiB if fully drained
const BOUND = 8 * 1024 * 1024; // cap (4 MiB) + stream slack, far under TOTAL

// Mutable per-test response plan: {status, prefix, huge} or {status, json}.
let plan = { status: 200, json: {} };
let counter = { pulled: 0, cancelled: false };
const server = http.createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    counter = { pulled: 0, cancelled: false };
    res.writeHead(plan.status, { "content-type": "application/json" });
    if (!plan.huge) return res.end(JSON.stringify(plan.json));
    if (plan.prefix) { counter.pulled += plan.prefix.length; res.write(plan.prefix); }
    const pump = () => {
      while (counter.pulled < TOTAL) {
        counter.pulled += CHUNK.length;
        if (!res.write(CHUNK)) return res.once("drain", pump);
      }
      res.end();
    };
    res.on("close", () => { if (counter.pulled < TOTAL) counter.cancelled = true; });
    pump();
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const providersFile = path.join(HOME, "providers.json");
const providers = JSON.parse(fs.readFileSync(providersFile, "utf8"));
providers.profiles.p1.baseUrl = `http://127.0.0.1:${port}/v1`;
fs.writeFileSync(providersFile, JSON.stringify(providers));

const chatJson = (content) => ({ choices: [{ message: { content } }], usage: { prompt_tokens: 3, completion_tokens: 5 } });

async function withPlan(next, fn) {
  plan = next;
  try {
    return await fn();
  } finally {
    // Let the server observe the client cancelling an oversized body.
    await new Promise((r) => setTimeout(r, 50));
  }
}
const extractReq = () =>
  new Request("http://localhost/api/providers/extract", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ redactedInput: "base https://example.com/v1 key {{SECRET_0}}" }),
  });

test("extract: oversized model body is refused at the cap, not buffered whole", async () => {
  const r = await withPlan({ status: 200, huge: true }, () => extract.POST(extractReq()));
  assert.equal(r.status, 502);
  assert.ok(counter.pulled < BOUND, `pulled ${counter.pulled} bytes`);
});

test("extract: error response body is cancelled, not left dangling", async () => {
  const r = await withPlan({ status: 500, huge: true }, () => extract.POST(extractReq()));
  assert.equal(r.status, 502);
  assert.match((await r.json()).error, /HTTP 500/);
  assert.equal(counter.cancelled, true, "error body must be cancelled");
  assert.ok(counter.pulled < BOUND, `pulled ${counter.pulled} bytes`);
});

test("extract: normal small JSON still parses into a draft", async () => {
  const draft = JSON.stringify({ providerId: "custom", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://example.com/v1", model: "m1", secretRef: "{{SECRET_0}}", label: "Ex" });
  const r = await withPlan({ status: 200, json: chatJson(draft) }, () => extract.POST(extractReq()));
  assert.equal(r.status, 200);
  assert.equal((await r.json()).draft.model, "m1");
});

test("campaign model: oversized body fails the attempt at the cap, never fake success", async () => {
  const r = await withPlan({ status: 200, huge: true }, () => callCampaignModel("local", { system: "s", prompt: "p" }));
  assert.equal(r.ok, false);
  assert.match(r.attempts.at(-1)?.error ?? "", /oversized|too large/i);
  assert.ok(counter.pulled < BOUND, `pulled ${counter.pulled} bytes`);
});

test("campaign model: oversized error body is capped before slicing detail", async () => {
  const r = await withPlan({ status: 500, huge: true, prefix: "boom " }, () => callCampaignModel("local", { system: "s", prompt: "p" }));
  assert.equal(r.ok, false);
  assert.match(r.attempts.at(-1)?.error ?? "", /HTTP 500: boom/);
  assert.ok(counter.pulled < BOUND, `pulled ${counter.pulled} bytes`);
});

test("campaign model: normal small JSON still parses", async () => {
  const r = await withPlan({ status: 200, json: chatJson("hello campaign") }, () => callCampaignModel("local", { system: "s", prompt: "p" }));
  assert.equal(r.ok, true);
  assert.equal(r.text, "hello campaign");
});

test.after(() => server.close());
