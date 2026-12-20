// Catalog drift guard (PR #153 follow-up): the provider catalog lives in
// several copies — server/winkit detect.ts, apps/winkit detect.ts (Pages
// export mirror), settings.ts PROVIDERS, ignition FREE_PATHS,
// shared/free-providers.mjs, scripts/import-provider-keys.mjs, and the root
// index.html PROVIDERS. They drifted once (4 providers disagreed, dead model
// ids shipped). This test fails when copies disagree on free labels or
// default/free model ids, or when a retired id reappears as a default.
import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const read = (p) => fs.readFileSync(path.join(repo, p), "utf8");

const server = await import("../src/lib/providers/detect.ts");
const apps = await import("../../../apps/winkit/src/lib/providers/detect.ts");
const ignition = await import("../src/lib/ignition.ts");
const { FREE_PROVIDERS } = await import("../shared/free-providers.mjs");

// Retired as defaults (checked 2026-12-20, PR #153): Groq free Llama/Qwen
// shut down 2026-08-16; Gemini 2.5 deprecated 2026-12-01; Together Turbo
// removed from serverless 2026-10-22; Cerebras llama-3.3-70b retired.
const DEAD = [
  "llama-3.3-70b-versatile",
  "qwen/qwen3-32b",
  "gemini-2.5-pro",
  "gemini-2.5-flash",
  "meta-llama/Llama-3.3-70B-Instruct-Turbo",
];

const shape = (list) =>
  list.map((p) => [p.id, p.baseUrl, p.model, [...p.models], p.freeTier?.status ?? null, p.freeTier?.card ?? null]);

test("apps/winkit detect.ts catalog is identical to server/winkit", () => {
  assert.deepEqual(shape(apps.PROVIDER_DEFAULTS), shape(server.PROVIDER_DEFAULTS));
  assert.deepEqual(apps.CATALOG_PROVIDER_IDS, server.CATALOG_PROVIDER_IDS);
});

test("no retired model id is a default or listed model in any catalog copy", () => {
  for (const p of server.PROVIDER_DEFAULTS) {
    for (const m of [p.model, ...p.models]) assert.ok(!DEAD.includes(m), `${p.id} lists dead ${m}`);
  }
  for (const p of FREE_PROVIDERS) {
    for (const m of [p.defaultModel, ...p.freeModels]) assert.ok(!DEAD.includes(m), `free-providers ${p.id} lists dead ${m}`);
  }
  for (const file of [
    "server/winkit/scripts/import-provider-keys.mjs",
    "apps/winkit/scripts/import-provider-keys.mjs",
    "server/winkit/src/lib/settings.ts",
    "apps/winkit/src/lib/settings.ts",
  ]) {
    const src = read(file);
    for (const dead of DEAD) assert.ok(!src.includes(`"${dead}"`), `${file} still defaults to dead ${dead}`);
  }
});

test("free labels agree between detect.ts freeTier and shared/free-providers", () => {
  const byId = Object.fromEntries(server.PROVIDER_DEFAULTS.map((p) => [p.id, p]));
  for (const fp of FREE_PROVIDERS) {
    const d = byId[fp.id];
    assert.ok(d, `free-providers ${fp.id} missing from detect.ts`);
    assert.equal(d.freeTier?.status, fp.freeStatus, `${fp.id} free status drift`);
    if (fp.freeStatus === "free") {
      assert.deepEqual([...fp.freeModels].sort(), [...d.models].sort(), `${fp.id} free model list drift`);
      assert.equal(fp.defaultModel, d.model, `${fp.id} default model drift`);
    }
  }
  // Known not-free/trial lanes must never be labeled free anywhere.
  for (const [id, status] of [["cerebras", "trial"], ["mistral", "not-free"], ["together", "not-free"]]) {
    assert.equal(byId[id].freeTier?.status, status, `${id} must stay ${status}`);
    assert.equal(byId[id].freeTier?.card, true, `${id} requires a card`);
  }
});

test("FREE_PATHS only contains genuinely free/no-card lanes", () => {
  const byId = Object.fromEntries(server.PROVIDER_DEFAULTS.map((p) => [p.id, p]));
  for (const f of ignition.FREE_PATHS) {
    const d = byId[f.providerId];
    assert.ok(d, `FREE_PATHS ${f.providerId} not in catalog`);
    assert.ok(["free", "local"].includes(d.freeTier?.status), `FREE_PATHS ${f.providerId} is ${d.freeTier?.status}, not free`);
    assert.equal(d.freeTier?.card, false, `FREE_PATHS ${f.providerId} must not need a card`);
  }
  assert.ok(!ignition.FREE_PATHS.some((f) => f.providerId === "cerebras"), "cerebras trial is not a free path");
});

test("import-provider-keys defaults match detect.ts defaults", () => {
  const byId = Object.fromEntries(server.PROVIDER_DEFAULTS.map((p) => [p.id, p]));
  for (const file of ["server/winkit/scripts/import-provider-keys.mjs", "apps/winkit/scripts/import-provider-keys.mjs"]) {
    const src = read(file);
    for (const m of src.matchAll(/\{ id: "([^"]+)",[^}]*?model: "([^"]+)"/g)) {
      const [, id, model] = m;
      if (byId[id]) assert.equal(model, byId[id].model, `${file} ${id} default drift`);
    }
  }
});

test("root index.html free lanes agree with the catalog", () => {
  const html = read("index.html");
  const byId = Object.fromEntries(server.PROVIDER_DEFAULTS.map((p) => [p.id, p]));
  for (const m of html.matchAll(/^  (\w+): \{\n    name: "[^"]+",\n    tagline: "[^"]+",\n    base: "([^"]+)",/gm)) {
    const [, id] = m;
    if (id === "ollama") continue; // local URL differs by design
    assert.ok(byId[id], `index.html provider ${id} not in catalog`);
  }
  // notFree flags in index.html must match not-free/trial status in detect.ts
  for (const id of ["mistral", "cerebras"]) {
    const block = html.slice(html.indexOf(`  ${id}: {`), html.indexOf("  },", html.indexOf(`  ${id}: {`)));
    assert.match(block, /notFree: true/, `index.html ${id} must carry notFree`);
    assert.notEqual(byId[id].freeTier?.status, "free");
  }
  for (const dead of DEAD) assert.ok(!html.includes(`"${dead}"`), `index.html lists dead ${dead}`);
});
