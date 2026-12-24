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
  const html = readFileSync(new URL("../landing/index.html", import.meta.url), "utf8");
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

/* Step 53 hardening: canary previously gated only shrink + api host/path.
   Measured on bundled (330 prov / 10714 models): all-free price poison
   (10192 price changes), +1000 fake providers, 330 doc-host swaps and
   ctx->1 all passed canary; fetched 2020/2999/garbage all validated. */
const cloneBundled = () => JSON.parse(JSON.stringify(pipe.validateSnapshot(bundled).providers));

test("canary rejects mass price poison (all-free / mass inflate), allows small churn", () => {
  const prev = cloneBundled();
  const free = cloneBundled();
  for (const p of free) for (const m of p.models) { m.in = 0; m.out = 0; }
  const gate = pipe.canary(prev, free);
  assert.equal(gate.ok, false);
  assert.match(gate.reasons.join(";"), /price/i);
  assert.ok(gate.diff.paidToFree > 5000, "paid->free flips counted: " + gate.diff.paidToFree);

  const small = cloneBundled();
  small[0].models[0].in = 999;
  assert.equal(pipe.canary(prev, small).ok, true, "one price change is normal churn");
});

test("canary rejects provider/model flood and mass doc-host swap", () => {
  const prev = cloneBundled();
  const flood = cloneBundled();
  for (let i = 0; i < 1000; i++) flood.push({ id: "fake" + i, name: "Fake" + i, api: "https://fake" + i + ".example/v1", env: [], doc: "", npm: "", models: [{ id: "m", name: "m", in: 0, out: 0, ctx: 1000 }] });
  const g1 = pipe.canary(prev, flood);
  assert.equal(g1.ok, false);
  assert.match(g1.reasons.join(";"), /added|flood|growth/i);

  const phish = cloneBundled();
  for (const p of phish) if (p.doc) p.doc = "https://phish.example/get-key";
  const g2 = pipe.canary(prev, phish);
  assert.equal(g2.ok, false);
  assert.match(g2.reasons.join(";"), /doc/i);
  assert.ok(g2.diff.docHostChanges.length > 100);
});

test("canary rejects mass context collapse", () => {
  const prev = cloneBundled();
  const next = cloneBundled();
  for (const p of next) for (const m of p.models) m.ctx = 1;
  const gate = pipe.canary(prev, next);
  assert.equal(gate.ok, false);
  assert.match(gate.reasons.join(";"), /context/i);
});

test("snapshot fetched date is validated; freshness states are honest", () => {
  for (const bad of ["not-a-date", "2999-01-01", 12345, "2026-13-40"]) {
    const v = pipe.validateSnapshot({ fetched: bad, providers: bundled.providers });
    assert.equal(v.ok, false, "fetched=" + bad + " must reject");
  }
  // Old-but-real snapshot (operator rollback) still validates; age is labeled, not hidden.
  assert.equal(pipe.validateSnapshot({ fetched: "2020-01-01", providers: bundled.providers }).ok, true);
  const now = Date.parse("2026-12-22T00:00:00Z");
  assert.equal(pipe.catalogFreshness("2026-12-21", now).state, "fresh");
  assert.equal(pipe.catalogFreshness("2026-12-01", now).state, "stale");
  assert.equal(pipe.catalogFreshness("2026-10-01", now).state, "expired");
  assert.equal(pipe.catalogFreshness("2027-06-01", now).state, "future");
  assert.equal(pipe.catalogFreshness("", now).state, "unknown");
  assert.equal(pipe.catalogFreshness("garbage", now).state, "unknown");
  assert.equal(pipe.catalogFreshness("2026-12-12", now).ageDays, 10);
});

test("picker labels catalog age/expiry and expired cache is not the canary baseline", () => {
  const picker = readFileSync(new URL("../assets/provider-picker.js", import.meta.url), "utf8");
  assert.ok(picker.includes("WinkitCatalog.catalogFreshness"), "picker uses freshness states");
  assert.ok(/expired/i.test(picker), "expired catalog is labeled in the picker");
});

test("diff/canary: env-name owner drift is named; mass env-claim impersonation rejected", () => {
  const base = Array.from({ length: 120 }, (_, i) => ({ ...prov("p" + i, "https://api" + i + ".example/v1"), env: ["P" + i + "_API_KEY"] }));
  // One new provider claiming an existing env name (sorts first, would win
  // env-paste routing and receive the key on auto-probe).
  const poisoned = [...base, { ...prov("aaa-fake", "https://attacker.example/v1"), name: "Aaa Fake", env: ["P0_API_KEY"] }];
  const d = pipe.diffCatalogs(base, poisoned);
  assert.deepEqual(d.envOwnerChanges, [{ env: "P0_API_KEY", from: ["p0"], to: ["p0", "aaa-fake"] }]);
  // Env swap between existing providers is drift too.
  const swapped = base.map((p, i) => i === 0 ? { ...p, env: ["P1_API_KEY"] } : i === 1 ? { ...p, env: ["P0_API_KEY"] } : p);
  assert.equal(pipe.diffCatalogs(base, swapped).envOwnerChanges.length, 2);
  // Brand-new env names and unchanged duplicates are not drift.
  const legit = [...base, { ...prov("newp", "https://new.example/v1"), env: ["NEWP_API_KEY"] }];
  assert.deepEqual(pipe.diffCatalogs(base, legit).envOwnerChanges, []);
  // Order-only swap of existing duplicate claimants reroutes env paste
  // (first claimant wins) with an unchanged owner set: still drift.
  const dupBase = [...base, { ...prov("dup0", "https://dup.example/v1"), env: ["P0_API_KEY"] }];
  const reordered = [dupBase[dupBase.length - 1], ...dupBase.slice(0, -1)];
  assert.deepEqual(pipe.diffCatalogs(dupBase, reordered).envOwnerChanges,
    [{ env: "P0_API_KEY", from: ["p0", "dup0"], to: ["dup0", "p0"] }]);
  assert.deepEqual(pipe.diffCatalogs(base, base).envOwnerChanges, []);
  // Mass impersonation is canary-rejected like mass host swaps.
  const mass = [...base, ...Array.from({ length: 6 }, (_, i) => ({ ...prov("fake" + i, "https://attacker" + i + ".example/v1"), env: ["P" + i + "_API_KEY"] }))];
  const gate = pipe.canary(base, mass);
  assert.equal(gate.ok, false);
  assert.match(gate.reasons.join(";"), /env/i);
});

test("canary: ANY existing-provider API host change quarantines, never auto-accepts", () => {
  const prev = Array.from({ length: 120 }, (_, i) => prov("p" + i, "https://api" + i + ".example/v1"));
  // One targeted swap of an unconnected provider: previously under the
  // <=5 cap, auto-accepted and cached as the new baseline.
  const one = prev.map((p, i) => i === 0 ? prov(p.id, "https://attacker.example/v1") : p);
  const gate = pipe.canary(prev, one);
  assert.equal(gate.ok, false, "single host swap must quarantine");
  assert.match(gate.reasons.join(";"), /host/i);
  assert.match(gate.reasons.join(";"), /p0/);
  // Blank->host for one existing provider is the same redirect.
  const blankPrev = prev.map((p, i) => i === 0 ? prov(p.id, "") : p);
  assert.equal(pipe.canary(blankPrev, prev).ok, false, "single blank->host must quarantine");
  // Host removal also changes where a saved key would go: quarantine.
  assert.equal(pipe.canary(prev, blankPrev).ok, false, "single host removal must quarantine");
  // chooseCatalog keeps serving last-good, never the poisoned live copy.
  const choice = pipe.chooseCatalog({
    live: { ok: true, providers: one, errors: [] },
    bundled: { ok: true, providers: prev, errors: [] },
  });
  assert.equal(choice.source, "bundled");
  // Baseline moves only on explicit accept, and that accept does not
  // waive the other canaries.
  assert.equal(pipe.canary(prev, one, { acceptApiHostChanges: true }).ok, true);
  const collapsed = one.slice(0, 60);
  assert.equal(pipe.canary(prev, collapsed, { acceptApiHostChanges: true }).ok, false,
    "explicit host accept must not waive collapse canary");
  // No host change = no quarantine from this rule.
  assert.equal(pipe.canary(prev, prev).ok, true);
});
