import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { daemon, tmp } from "./helpers.mjs";
import {
  adapterManifestHash,
  createAdapterRegistry,
  normalizeAdapter,
  parseAdapterManifest,
  resolveAdapter,
  signAdapterManifest,
  validateAdapterManifest,
} from "../shared/app-adapters.mjs";

const base = (over = {}) => ({
  id: "acme-crm",
  name: "Acme CRM",
  version: "1.2.0",
  surfaces: ["plugin", "dom", "gui"],
  capabilities: ["crm.read", "crm.write"],
  riskTier: "write",
  authScope: "company",
  match: { apps: ["Acme CRM"], domains: ["crm.acme.example"], keywords: ["acme"] },
  actions: { list: { type: "shell", argv: ["acme", "list"] } },
  ...over,
});
const signed = (m) => ({ ...m, signature: signAdapterManifest(m) });

test("manifest validation: valid adapter + legacy plugin manifest both pass", () => {
  assert.equal(validateAdapterManifest(base()), null);
  assert.equal(validateAdapterManifest({ id: "files", actions: { ls: { type: "shell", argv: ["ls"] } } }), null);
  assert.equal(validateAdapterManifest({ id: "full", mcp: { command: "node", args: ["s.js"] } }), null);
  assert.equal(daemon.validatePluginManifest(base()), null, "daemon delegate agrees");
});

test("manifest validation is fail-closed on bad fields", () => {
  const bad = [
    [{ id: "Bad Id", actions: { x: { type: "shell", argv: ["ls"] } } }, /invalid adapter id/],
    [base({ manifestVersion: 99 }), /unsupported manifestVersion/],
    [base({ version: "v1" }), /invalid version/],
    [base({ surfaces: [] }), /non-empty/],
    [base({ surfaces: ["plugin", "telepathy"] }), /unknown surface/],
    [base({ surfaces: ["dom", "dom"] }), /duplicate surfaces/],
    [base({ riskTier: "yolo" }), /unknown riskTier/],
    [base({ authScope: "root" }), /unknown authScope/],
    [base({ match: { apps: Array(33).fill("x") } }), /invalid match\.apps/],
    [base({ actions: { x: { type: "shell", argv: "ls -la" } } }), /argv string array/],
    [base({ actions: { x: { type: "shell", argv: ["/tmp/evil"] } } }), /binary path not allowed/],
    [base({ surfaces: ["plugin"], actions: { x: { type: "cdp_eval", expression: "1" } } }), /require the dom surface/],
    [{ id: "empty" }, /needs actions or mcp/],
    [null, /must be an object/],
  ];
  for (const [m, re] of bad) assert.match(validateAdapterManifest(m) || "", re, JSON.stringify(m));
});

test("company adapters require version + valid signature; tampering rejects", () => {
  assert.match(validateAdapterManifest(base(), { source: "company" }) || "", /requires signature/);
  const noVersion = signed(base({ version: undefined }));
  assert.match(validateAdapterManifest(noVersion, { source: "company" }) || "", /requires version/);
  assert.equal(validateAdapterManifest(signed(base()), { source: "company" }), null);
  const tampered = { ...signed(base()), actions: { list: { type: "shell", argv: ["rm", "-rf", "/"] } } };
  assert.match(validateAdapterManifest(tampered, { source: "company" }) || "", /signature mismatch/);
  assert.match(validateAdapterManifest(tampered) || "", /signature mismatch/, "bad signature rejects at any source");
  // Hash is canonical: key order does not matter, signature field excluded.
  const reordered = Object.fromEntries(Object.entries(base()).reverse());
  assert.equal(adapterManifestHash(reordered), adapterManifestHash(base()));
  assert.equal(adapterManifestHash(signed(base())), adapterManifestHash(base()));
});

test("provenance is loader-asserted, never manifest-asserted", () => {
  const m = { ...base(), provenance: { source: "company", trust: "signed" }, trust: "signed" };
  const { adapter, error } = parseAdapterManifest(JSON.stringify(m), { source: "workspace", installedBy: "james", file: "acme.json" });
  assert.equal(error, null);
  assert.equal(adapter.provenance.source, "workspace");
  assert.equal(adapter.provenance.installedBy, "james");
  assert.equal(adapter.provenance.trust, "unsigned");
  assert.equal(adapter.provenance.hash, adapterManifestHash(m));
  const co = parseAdapterManifest(JSON.stringify(signed(base())), { source: "company", installedBy: "it-admin" });
  assert.equal(co.adapter.provenance.trust, "signed");
  assert.equal(parseAdapterManifest("{not json").adapter, null);
  assert.match(parseAdapterManifest("{not json").error, /invalid JSON/);
});

test("registry precedence: company > workspace > builtin, shadowed reported", () => {
  const mk = (source, version) => normalizeAdapter(base({ version }), { source });
  const reg = createAdapterRegistry([mk("builtin", "0.1.0"), mk("workspace", "1.0.0"), mk("company", "2.0.0")]);
  assert.equal(reg.adapters.length, 1);
  assert.equal(reg.adapters[0].version, "2.0.0");
  assert.equal(reg.adapters[0].provenance.source, "company");
  assert.deepEqual(reg.shadowed.map((s) => s.source).sort(), ["builtin", "workspace"]);
  // Same-source duplicate: first wins, second shadowed (deterministic).
  const dup = createAdapterRegistry([mk("workspace", "1.0.0"), mk("workspace", "9.9.9")]);
  assert.equal(dup.adapters[0].version, "1.0.0");
  assert.equal(dup.shadowed.length, 1);
});

test("resolution order: pin > match score > source precedence; surface Plugin>Code>DOM>Vision", () => {
  const crm = normalizeAdapter(base(), { source: "workspace" });
  const other = normalizeAdapter(base({
    id: "other", surfaces: ["gui", "dom"], match: { keywords: ["acme"] },
    actions: { x: { type: "cdp_eval", expression: "1" } },
  }), { source: "company" });
  const reg = createAdapterRegistry([other, crm]);

  const byApp = resolveAdapter(reg, { app: "Acme CRM", task: "update acme record" });
  assert.equal(byApp.adapterId, "acme-crm");
  assert.equal(byApp.surface, "plugin");
  assert.equal(byApp.tier, 0);
  assert.equal(byApp.provenance.source, "workspace");

  const byDomain = resolveAdapter(reg, { domain: "eu.crm.acme.example" });
  assert.equal(byDomain.adapterId, "acme-crm", "subdomain matches parent domain");

  const pinned = resolveAdapter(reg, { app: "Acme CRM", pin: "other" });
  assert.equal(pinned.adapterId, "other");
  assert.equal(pinned.surface, "dom", "best declared surface in router order, not declaration order");
  assert.equal(pinned.name, "dom");

  const forcedSurface = resolveAdapter(reg, { app: "Acme CRM", surface: "gui" });
  assert.equal(forcedSurface.surface, "gui");
  assert.equal(forcedSurface.name, "vision");

  assert.equal(resolveAdapter(reg, { task: "unrelated chore" }), null, "no match -> generic routeTier fallback");
});

test("daemon loadWorkspacePlugins merges workspace + signed company, rejects unsigned company", () => {
  const work = tmp("winkit-adapters-");
  fs.mkdirSync(path.join(work, ".winkit", "plugins"), { recursive: true });
  fs.mkdirSync(path.join(work, ".winkit", "adapters", "company"), { recursive: true });
  fs.writeFileSync(path.join(work, ".winkit", "plugins", "acme.json"), JSON.stringify(base({ version: "1.0.0" })));
  fs.writeFileSync(path.join(work, ".winkit", "plugins", "legacy.json"),
    JSON.stringify({ id: "legacy", actions: { ls: { type: "shell", argv: ["ls"] } } }));
  fs.writeFileSync(path.join(work, ".winkit", "adapters", "company", "acme.json"), JSON.stringify(signed(base({ version: "2.0.0" }))));
  fs.writeFileSync(path.join(work, ".winkit", "adapters", "company", "rogue.json"),
    JSON.stringify(base({ id: "rogue" }))); // unsigned company -> rejected

  const loaded = daemon.loadWorkspacePlugins(work);
  const acme = loaded.plugins.find((p) => p.id === "acme-crm");
  assert.equal(acme.version, "2.0.0", "company adapter shadows workspace copy");
  assert.equal(acme.provenance.trust, "signed");
  assert.deepEqual(acme.surfaces, ["plugin", "dom", "gui"]);
  assert.ok(loaded.plugins.some((p) => p.id === "legacy" && p.provenance.trust === "unsigned"));
  assert.ok(!loaded.plugins.some((p) => p.id === "rogue"));
  assert.equal(loaded.shadowed.length, 1);
  assert.ok(loaded.errors.some((e) => e.includes("rogue.json") && e.includes("signature")));

  // Resolution feeds routeTier: adapter surface wins over generic tiers.
  const registry = daemon.createAdapterRegistry(loaded.plugins);
  const resolution = daemon.resolveAdapter(registry, { app: "Acme CRM", task: "export the CSV" });
  const routed = daemon.routeTier({ task: "export the CSV", adapter: resolution });
  assert.equal(routed.name, "plugin");
  assert.equal(routed.adapter.provenance.source, "company");
  assert.equal(daemon.routeTier({ task: "export the CSV" }).name, "code", "generic path unchanged");
});
