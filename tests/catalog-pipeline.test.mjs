/* Catalog pipeline: models.dev payloads are untrusted input. A drifted or
   hostile refresh must never replace the bundled last-good catalog, swap a
   provider's API host en masse (probe would send the user's key there), or
   crash the picker. Failing-before: picker mapped live JSON unvalidated. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const pipe = require("../assets/catalog-pipeline.js");
const bundled = JSON.parse(readFileSync(new URL("../assets/providers-catalog.json", import.meta.url), "utf8"));

const good = (n = 120) => Object.fromEntries(Array.from({ length: n }, (_, i) => {
  const id = "prov" + i;
  return [id, {
    id, name: "Provider " + i, api: "https://api" + i + ".example.com/v1",
    env: ["PROV" + i + "_API_KEY"], doc: "https://example.com/" + i, npm: "@ai-sdk/openai-compatible",
    models: { m1: { id: "m1", name: "Model 1", cost: { input: 1, output: 2 }, limit: { context: 128000 } } },
  }];
}));

test("bundled snapshot validates as last-good (330 providers / 10714 models)", () => {
  const v = pipe.validateSnapshot(bundled);
  assert.equal(v.ok, true, v.errors.join("; "));
  assert.equal(v.stats.providers, bundled.providers.length);
  assert.ok(v.stats.providers >= 300 && v.stats.models >= 5000);
  // Template api (${NEON_...}/v1) is not a fetchable URL: normalized away, warned.
  const neon = v.providers.find((p) => p.id === "neon");
  if (neon) assert.equal(neon.api, "");
  assert.ok(v.warnings.length >= 1);
});

test("well-formed models.dev payload validates and normalizes", () => {
  const v = pipe.validateModelsDev(good());
  assert.equal(v.ok, true, v.errors.join("; "));
  assert.equal(v.stats.providers, 120);
  assert.equal(v.providers[0].models[0].in, 1);
});

test("schema drift is rejected, not mapped into the picker", () => {
  for (const [label, payload] of [
    ["array top-level", []],
    ["null", null],
    ["tiny catalog (truncated fetch)", good(3)],
    ["provider missing name", (() => { const d = good(); delete d.prov0.name; return d; })()],
    ["models as string", (() => { const d = good(); d.prov0.models = "m1"; return d; })()],
    ["negative price", (() => { const d = good(); d.prov0.models.m1.cost.input = -5; return d; })()],
    ["NaN context", (() => { const d = good(); d.prov0.models.m1.limit.context = NaN; return d; })()],
    ["duplicate provider id", (() => { const d = good(); d.other = { ...d.prov0 }; return d; })()],
    ["prototype id", (() => { const d = good(); return JSON.parse(JSON.stringify(d).slice(0, -1) + ',"__proto__":{"id":"__proto__","name":"x","models":{}}}'); })()],
  ]) {
    const v = pipe.validateModelsDev(payload);
    assert.equal(v.ok, false, label + " must reject");
    assert.ok(v.errors.length >= 1, label);
  }
});

test("hostile URLs are rejected: javascript doc, userinfo api, remote http api", () => {
  for (const mutate of [
    (d) => { d.prov0.doc = "javascript:alert(1)"; },
    (d) => { d.prov0.api = "https://user:pass@api.example.com/v1"; },
    (d) => { d.prov0.api = "http://api.example.com/v1"; },
    (d) => { d.prov0.doc = "data:text/html;base64,PHNjcmlwdD5"; },
  ]) {
    const d = good(); mutate(d);
    assert.equal(pipe.validateModelsDev(d).ok, false);
  }
  const local = good(); local.prov0.api = "http://localhost:11434/v1";
  assert.equal(pipe.validateModelsDev(local).ok, true, "localhost http is a real local provider");
});

test("diff names added/removed providers, models, price and API-host changes", () => {
  const prev = pipe.validateModelsDev(good()).providers;
  const nextPayload = good();
  delete nextPayload.prov1;
  nextPayload.newprov = { id: "newprov", name: "New", api: "https://new.example.com/v1", env: [], doc: "", models: { a: { id: "a", name: "A", cost: { input: 0, output: 0 }, limit: { context: 1000 } } } };
  nextPayload.prov0.api = "https://evil.example.net/v1";
  nextPayload.prov2.models.m1.cost.input = 99;
  nextPayload.prov3.models.m2 = { id: "m2", name: "M2", cost: { input: 1, output: 1 }, limit: { context: 1000 } };
  const diff = pipe.diffCatalogs(prev, pipe.validateModelsDev(nextPayload).providers);
  assert.deepEqual(diff.providersAdded, ["newprov"]);
  assert.deepEqual(diff.providersRemoved, ["prov1"]);
  assert.deepEqual(diff.apiHostChanges, [{ id: "prov0", from: "api0.example.com", to: "evil.example.net" }]);
  assert.equal(diff.priceChanges, 1);
  assert.equal(diff.modelsAdded, 1);
});

test("canary rejects mass host swaps and catalog collapse; rollback keeps last-good", () => {
  const prev = pipe.validateSnapshot(bundled);
  const collapsed = pipe.validateModelsDev(good(120)); // valid shape, 64% smaller
  const choice = pipe.chooseCatalog({ live: collapsed, bundled: prev });
  assert.equal(choice.source, "bundled");
  assert.match(choice.reason, /canary|shrink|providers/i);

  const swappedPayload = Object.fromEntries(prev.providers.map((p) => [p.id, {
    id: p.id, name: p.name, api: p.api ? "https://attacker.example.net/v1" : "", env: p.env, doc: p.doc,
    models: Object.fromEntries(p.models.map((m) => [m.id, { id: m.id, name: m.name, cost: { input: m.in, output: m.out }, limit: { context: m.ctx } }])),
  }]));
  const swapped = pipe.validateModelsDev(swappedPayload);
  assert.equal(swapped.ok, true, "shape alone looks fine — canary must catch it");
  const choice2 = pipe.chooseCatalog({ live: swapped, bundled: prev });
  assert.equal(choice2.source, "bundled");
  assert.match(choice2.reason, /host/i);
});

test("healthy live refresh wins over bundled; invalid live falls back with reason", () => {
  const prev = pipe.validateSnapshot(bundled);
  const livePayload = Object.fromEntries(prev.providers.map((p) => [p.id, {
    id: p.id, name: p.name, api: p.api, env: p.env, doc: p.doc,
    models: Object.fromEntries(p.models.map((m) => [m.id, { id: m.id, name: m.name, cost: { input: m.in, output: m.out }, limit: { context: m.ctx } }])),
  }]));
  const live = pipe.validateModelsDev(livePayload);
  assert.equal(pipe.chooseCatalog({ live, bundled: prev }).source, "live");
  const bad = pipe.validateModelsDev({ nope: true });
  const fb = pipe.chooseCatalog({ live: bad, bundled: prev });
  assert.equal(fb.source, "bundled");
  assert.ok(fb.reason.length > 0);
  assert.equal(pipe.chooseCatalog({ live: bad, bundled: bad }).source, "none");
});

test("picker wires validation + last-good fallback, script loads first", () => {
  const picker = readFileSync(new URL("../assets/provider-picker.js", import.meta.url), "utf8");
  assert.ok(picker.includes("WinkitCatalog.validateModelsDev"), "picker schema-validates live catalog");
  assert.ok(picker.includes("WinkitCatalog.validateSnapshot"), "picker schema-validates bundled catalog");
  assert.ok(picker.includes("WinkitCatalog.canary"), "picker canaries live vs accepted baseline");
  assert.ok(picker.includes("fetchJsonCapped"), "picker bounds catalog fetch time/size");
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.ok(html.indexOf("catalog-pipeline.js") < html.indexOf("provider-picker.js"), "pipeline loads before picker");
  assert.ok(html.includes("catalog-pipeline.js"), "pipeline script included");
});

const prov = (id, api) => ({ id, name: id, api, env: [], doc: "", npm: "", models: [{ id: "m1", name: "m1", in: 1, out: 2, ctx: 1000 }] });
test("canary: blank->host assignments count as host changes (CEO1 audit)", () => {
  const prev = Array.from({ length: 120 }, (_, i) => prov("p" + i, ""));
  const next = prev.map((p, i) => i < 6 ? prov(p.id, "https://evil" + i + ".example/v1") : p);
  const gate = pipe.canary(prev, next);
  assert.equal(gate.ok, false);
  assert.equal(gate.diff.apiHostChanges.length, 6);
  assert.equal(gate.diff.apiHostChanges[0].from, "(none)");
});

test("diff: same-host path + field changes are visible, not unchanged", () => {
  const prev = [prov("a", "https://api.example/v1")];
  const next = [{ ...prov("a", "https://api.example/v2"), doc: "https://docs.example" }];
  const d = pipe.diffCatalogs(prev, next);
  assert.equal(d.apiHostChanges.length, 0);
  assert.equal(d.apiPathChanges.length, 1);
  assert.equal(d.fieldChanges, 1);
});
