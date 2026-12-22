import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

// First-run honesty: a 200 with no usable models is not "verified", and a
// model that was only listed (never pinged) is not "healthy". Both used to
// produce green first-run success for an unusable provider, then every run
// failed with no actionable diagnosis.
const probe = await import("../src/lib/providers/probe.ts");
const byokey = await import("../src/lib/providers/byokey.ts");

const BASE = "https://93.184.216.34/v1"; // IP literal: no DNS in tests
const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });

test("probeProvider: 200 with wrong-shape JSON is not verified", async () => {
  const r = await probe.probeProvider(
    { baseUrl: BASE, apiKey: "k" },
    { fetchImpl: async () => json({ unexpected: true }) },
  );
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /no usable models/i);
  assert.deepEqual(r.models, []);
});

test("probeProvider: 200 with non-JSON body is not verified", async () => {
  const r = await probe.probeProvider(
    { baseUrl: BASE, apiKey: "k" },
    { fetchImpl: async () => new Response("<html>hello</html>", { status: 200 }) },
  );
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /no usable models/i);
});

test("probeProvider: 200 with empty catalog is not verified", async () => {
  const r = await probe.probeProvider(
    { baseUrl: BASE, apiKey: "k" },
    { fetchImpl: async () => json({ data: [] }) },
  );
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /no usable models/i);
});

test("probeProvider: empty catalog with a model hint falls through to completion probe", async () => {
  let calls = 0;
  const r = await probe.probeProvider(
    { baseUrl: BASE, apiKey: "k", model: "m1" },
    { fetchImpl: async () => (++calls === 1 ? json({ data: [] }) : json({ choices: [] })) },
  );
  assert.equal(r.ok, true);
  assert.equal(r.method, "completion");
  assert.deepEqual(r.models, ["m1"]);
});

test("classifyProbeFailure: no usable models is not saved as unchecked", () => {
  const info = byokey.classifyProbeFailure(
    { status: 200, error: "provider returned no usable models; check the endpoint URL and protocol" },
    "Acme",
    "k",
  );
  assert.equal(info.kind, "no-models");
  assert.equal(info.save, false);
  assert.match(info.action, /endpoint|protocol|model/i);
});

test("probeProfileModels listOnly: listed models are unchecked, never healthy", async () => {
  const r = await probe.probeProfileModels(
    { baseUrl: BASE, protocol: "openai-chat", apiKey: "k" },
    { fetchImpl: async () => json({ data: [{ id: "m1" }, { id: "m2" }] }), listOnly: true },
  );
  assert.equal(r.ok, true, "listing itself succeeded");
  assert.equal(r.models.length, 2);
  for (const m of r.models) {
    assert.equal(m.checked, false, `${m.id} was never pinged`);
    assert.equal(m.ok, false, `${m.id} must not read as healthy`);
  }
  assert.equal(r.best, undefined, "no pinged model, no best");
});

test("probeProfileModels pinged models are checked", async () => {
  let calls = 0;
  const r = await probe.probeProfileModels(
    { baseUrl: BASE, protocol: "openai-chat", apiKey: "k" },
    {
      fetchImpl: async () => (++calls === 1 ? json({ data: [{ id: "m1" }] }) : json({ choices: [] })),
    },
  );
  assert.equal(r.ok, true);
  assert.equal(r.models[0].checked, true);
  assert.equal(r.models[0].ok, true);
  assert.equal(r.best, "m1");
});
