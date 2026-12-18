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

import {
  adapterSurfaceStats,
  parseAdapterPolicy,
  resolveAdapterSurface,
  validateAdapterPolicy,
} from "../shared/app-adapters.mjs";
import { normalizeRouteOutcome } from "../shared/route-outcomes.mjs";

const outcome = (surface, kind, i) => normalizeRouteOutcome({
  attemptId: "att-" + surface + "-" + kind + "-" + i, model: "m",
  adapterId: "acme-crm", adapterSurface: surface, outcome: kind, at: i,
});
const many = (surface, kind, n) => Array.from({ length: n }, (_, i) => outcome(surface, kind, i));

test("policy validation is fail-closed", () => {
  assert.equal(validateAdapterPolicy({ policyVersion: 1 }), null);
  assert.equal(validateAdapterPolicy({ policyVersion: 1, apps: { "acme-crm": { surfaceOrder: ["dom", "gui"] } }, measured: { minOutcomes: 5 } }), null);
  for (const [bad, re] of [
    [{ policyVersion: 2 }, /policyVersion/],
    [{ policyVersion: 1, bogus: true }, /unknown policy key/],
    [{ policyVersion: 1, defaultSurfaceOrder: ["dom", "dom"] }, /duplicate/],
    [{ policyVersion: 1, defaultSurfaceOrder: ["telepathy"] }, /unknown surface/],
    [{ policyVersion: 1, apps: { x: { pinSurface: "dom", disabledSurfaces: ["dom"] } } }, /pins a disabled/],
    [{ policyVersion: 1, apps: { x: { evil: 1 } } }, /unknown app policy key/],
    [{ policyVersion: 1, measured: { minOutcomes: 0 } }, /minOutcomes/],
    [{ policyVersion: 1, measured: { enabled: "yes" } }, /boolean/],
    ["nope", /must be an object/],
  ]) assert.match(validateAdapterPolicy(bad) || "", re);
  assert.equal(parseAdapterPolicy("{nope").policy, null);
  assert.equal(parseAdapterPolicy(JSON.stringify({ policyVersion: 1 })).error, null);
});

test("surface precedence: pin > policy > measured > default", () => {
  const adapter = normalizeAdapter(base(), { source: "workspace" });
  // default: plugin first
  assert.deepEqual(resolveAdapterSurface(adapter, {}).surface, "plugin");
  assert.equal(resolveAdapterSurface(adapter, {}).source, "default");
  // measured: dom mature+reliable beats plugin mature+flaky
  const outcomes = [...many("dom", "verified-success", 12), ...many("plugin", "verified-failure", 12)];
  const measured = resolveAdapterSurface(adapter, { outcomes });
  assert.equal(measured.surface, "dom");
  assert.equal(measured.source, "measured");
  // policy beats measured
  const policy = { policyVersion: 1, apps: { "acme-crm": { surfaceOrder: ["gui", "dom"] } } };
  const byPolicy = resolveAdapterSurface(adapter, { outcomes, policy });
  assert.equal(byPolicy.surface, "gui");
  assert.equal(byPolicy.source, "policy");
  // explicit pin beats policy
  const pinned = resolveAdapterSurface(adapter, { outcomes, policy, surface: "plugin" });
  assert.equal(pinned.surface, "plugin");
  assert.equal(pinned.source, "pin");
  // policy pinSurface + disabled surfaces
  const pinPolicy = { policyVersion: 1, apps: { "Acme CRM": { pinSurface: "dom", disabledSurfaces: ["plugin"] } } };
  assert.equal(resolveAdapterSurface(adapter, { policy: pinPolicy, app: "acme crm" }).surface, "dom");
  const disabled = { policyVersion: 1, apps: { "acme-crm": { disabledSurfaces: ["plugin", "dom"] } } };
  assert.equal(resolveAdapterSurface(adapter, { policy: disabled }).surface, "gui");
  // pin overrides disabled (human instruction > preference)
  assert.equal(resolveAdapterSurface(adapter, { policy: disabled, surface: "plugin" }).surface, "plugin");
});

test("surface resolution: undeclared pins and fully-disabled policies are reported, never silently skipped", () => {
  const adapter = normalizeAdapter(base(), { source: "workspace" }); // surfaces: plugin, dom, gui
  // A pin to a surface the adapter does not declare is ignored — and says so.
  const undeclared = resolveAdapterSurface(adapter, { surface: "code" });
  assert.equal(undeclared.source, "default");
  assert.equal(undeclared.surface, "plugin");
  assert.match(undeclared.reason, /pin 'code' not declared by adapter — ignored/);
  // A policy disabling every declared surface fails safe (never dead-ends) — and says so.
  const allDisabled = { policyVersion: 1, apps: { "acme-crm": { disabledSurfaces: ["plugin", "dom", "gui"] } } };
  assert.equal(validateAdapterPolicy(allDisabled), null, "disabling every surface is valid policy");
  const fallback = resolveAdapterSurface(adapter, { policy: allDisabled });
  assert.equal(fallback.surface, "plugin", "fail-safe: declared order, never a dead end");
  assert.match(fallback.reason, /all declared surfaces policy-disabled — declared order used as fail-safe/);
  // A declared pin still wins over everything, notes included nowhere.
  const pinned = resolveAdapterSurface(adapter, { policy: allDisabled, surface: "dom" });
  assert.equal(pinned.source, "pin");
  assert.equal(pinned.surface, "dom");
});

test("measured: immature buckets and non-competence outcomes never move resolution", () => {
  const adapter = normalizeAdapter(base(), { source: "workspace" });
  const few = [...many("dom", "verified-success", 3), ...many("plugin", "verified-failure", 3)];
  assert.equal(resolveAdapterSurface(adapter, { outcomes: few }).source, "default", "below maturity");
  const outages = [...many("dom", "verified-success", 12), ...many("plugin", "provider-outage", 20)];
  const stats = adapterSurfaceStats(outages, "acme-crm");
  assert.equal(stats.plugin.comparable, 0, "outages are not competence evidence");
  assert.equal(resolveAdapterSurface(adapter, { outcomes: outages }).surface, "dom");
  // measured disabled by policy
  const off = { policyVersion: 1, measured: { enabled: false } };
  const outcomes = [...many("dom", "verified-success", 12), ...many("plugin", "verified-failure", 12)];
  assert.equal(resolveAdapterSurface(adapter, { outcomes, policy: off }).surface, "plugin");
  // custom minOutcomes
  const low = { policyVersion: 1, measured: { minOutcomes: 3 } };
  assert.equal(resolveAdapterSurface(adapter, { outcomes: few, policy: low }).surface, "dom");
});

test("resolveAdapter carries policy/measured surface + source", () => {
  const reg = createAdapterRegistry([normalizeAdapter(base(), { source: "workspace" })]);
  const policy = { policyVersion: 1, defaultSurfaceOrder: ["gui", "dom", "plugin"] };
  const r = resolveAdapter(reg, { app: "Acme CRM", policy });
  assert.equal(r.surface, "gui");
  assert.equal(r.surfaceSource, "policy");
  assert.match(r.reason, /surface: policy/);
});

test("daemon loads adapter-policy.json fail-closed", () => {
  const work = tmp("adapter-policy-");
  fs.mkdirSync(path.join(work, ".winkit"), { recursive: true });
  fs.writeFileSync(path.join(work, ".winkit", "adapter-policy.json"),
    JSON.stringify({ policyVersion: 1, apps: { "acme-crm": { surfaceOrder: ["dom"] } } }));
  const loaded = daemon.loadWorkspacePlugins(work);
  assert.equal(loaded.policy.apps["acme-crm"].surfaceOrder[0], "dom");
  fs.writeFileSync(path.join(work, ".winkit", "adapter-policy.json"), JSON.stringify({ policyVersion: 9 }));
  const bad = daemon.loadWorkspacePlugins(work);
  assert.equal(bad.policy, null, "invalid policy ignored, defaults keep working");
  assert.ok(bad.errors.some((e) => e.includes("adapter-policy.json")));
});

import {
  adapterApprovalGate,
  adapterAuditEvent,
  normalizeAdapterSandbox,
  validateAdapterSandbox,
} from "../shared/app-adapters.mjs";

const sandboxed = (over = {}) => base({
  sandbox: {
    network: { egress: "allowlist", hosts: ["crm.acme.example", "*.acme.example"] },
    fs: { read: ["data"], write: ["/workspace/out"] },
  },
  ...over,
});

test("sandbox declaration validates fail-closed", () => {
  assert.equal(validateAdapterManifest(sandboxed()), null);
  assert.equal(validateAdapterManifest(base({ sandbox: {} })), null, "declared empty = restrictive defaults");
  assert.equal(validateAdapterManifest(base({ sandbox: { network: { egress: "open" } } })), null);
  const bad = [
    [{ sandbox: "yes" }, /sandbox must be an object/],
    [{ sandbox: { env: ["HOME"] } }, /unknown sandbox key/],
    [{ sandbox: { network: { egress: "sometimes" } } }, /unknown sandbox egress/],
    [{ sandbox: { network: { egress: "allowlist" } } }, /requires sandbox\.network\.hosts/],
    [{ sandbox: { network: { egress: "allowlist", hosts: [] } } }, /requires sandbox\.network\.hosts/],
    [{ sandbox: { network: { egress: "none", hosts: ["a.example"] } } }, /only allowed with allowlist/],
    [{ sandbox: { network: { egress: "allowlist", hosts: ["*"] } } }, /wildcard must be/],
    [{ sandbox: { network: { egress: "allowlist", hosts: ["https://a.example"] } } }, /bare DNS name/],
    [{ sandbox: { network: { egress: "allowlist", hosts: ["10.0.0.1"] } } }, /not IP literals/],
    [{ sandbox: { network: { egress: "allowlist", hosts: ["db.internal"] } } }, /private\/loopback/],
    [{ sandbox: { network: { egress: "allowlist", hosts: ["a.example", "a.example"] } } }, /duplicate/],
    [{ sandbox: { fs: { write: ["../escape"] } } }, /escapes the workspace/],
    [{ sandbox: { fs: { read: ["/etc/passwd"] } } }, /escapes the workspace/],
    [{ sandbox: { fs: { read: ["~/secrets"] } } }, /must not use ~/],
    [{ sandbox: { fs: { exec: ["bin"] } } }, /unknown sandbox\.fs key/],
    [{ riskTier: "read", sandbox: { fs: { write: ["out"] } } }, /riskTier above read/],
    [{ riskTier: "read", sandbox: { network: { egress: "open" } } }, /riskTier above read/],
  ];
  for (const [over, re] of bad) assert.match(validateAdapterManifest(base(over)) || "", re, JSON.stringify(over));
  assert.equal(validateAdapterSandbox({}), null, "absent sandbox stays valid (legacy)");
  // Sandbox is inside the signed content: widening scope breaks the signature.
  const widened = { ...signed(sandboxed()), sandbox: { network: { egress: "open" } } };
  assert.match(validateAdapterManifest(widened, { source: "company" }) || "", /signature mismatch/);
});

test("sandbox normalization: declared defaults restrictive, legacy stays undeclared", () => {
  assert.deepEqual(normalizeAdapterSandbox({ sandbox: {} }),
    { declared: true, network: { egress: "none", hosts: [] }, fs: { read: [], write: [] } });
  const legacy = normalizeAdapter({ id: "legacy", actions: { ls: { type: "shell", argv: ["ls"] } } }, { source: "workspace" });
  assert.equal(legacy.sandbox.declared, false);
  assert.equal(legacy.sandbox.network.egress, "undeclared", "never dressed up as sandboxed");
  const declared = normalizeAdapter(sandboxed(), { source: "workspace" });
  assert.deepEqual(declared.sandbox.network.hosts, ["crm.acme.example", "*.acme.example"]);
  assert.deepEqual(declared.sandbox.fs.write, ["/workspace/out"]);
});

test("approval gate derives from risk/auth/trust/sandbox", () => {
  const gate = (m, source = "workspace") => normalizeAdapter(m, { source }).approval;
  // Signed company, declared allowlist sandbox, write tier: no gate.
  assert.deepEqual(gate(signed(sandboxed()), "company"), { required: false, level: "none", reasons: [] });
  // Same manifest unsigned: company authScope + fs write both flag, elevated wins.
  const unsigned = gate(sandboxed());
  assert.equal(unsigned.required, true);
  assert.equal(unsigned.level, "elevated");
  assert.ok(unsigned.reasons.some((r) => r.includes("authScope")));
  assert.ok(unsigned.reasons.some((r) => r.includes("filesystem write")));
  // Legacy undeclared execute plugin: standard gate, honest reason.
  const legacy = gate({ id: "legacy", actions: { ls: { type: "shell", argv: ["ls"] } } });
  assert.deepEqual(legacy, { required: true, level: "standard", reasons: ["no declared sandbox scope"] });
  // Read-only declared adapter: no gate even unsigned.
  assert.equal(gate(base({ riskTier: "read", authScope: "none", sandbox: { network: { egress: "none" }, fs: { read: ["data"] } } })).required, false);
  // Open egress and destructive tier are elevated even when signed.
  assert.equal(gate(signed(base({ sandbox: { network: { egress: "open" } } })), "company").level, "elevated");
  assert.equal(gate(signed(sandboxed({ riskTier: "destructive_or_external" })), "company").level, "elevated");
  // Gate is recomputable from the normalized entry alone.
  const entry = normalizeAdapter(sandboxed(), { source: "workspace" });
  assert.deepEqual(adapterApprovalGate(entry), entry.approval);
});

test("resolution carries sandbox + approval and emits a redacted audit event", () => {
  const reg = createAdapterRegistry([normalizeAdapter(sandboxed(), { source: "workspace" })]);
  const events = [];
  const r = resolveAdapter(reg, { app: "Acme CRM", task: "export secret customer list", audit: (e) => events.push(e) });
  assert.equal(r.sandbox.network.egress, "allowlist");
  assert.equal(r.approval.level, "elevated");
  assert.equal(r.riskTier, "write");
  assert.equal(events.length, 1);
  const ev = events[0];
  assert.equal(ev.event, "adapter-resolved");
  assert.equal(ev.adapterId, "acme-crm");
  assert.equal(ev.sandbox.fsWrite, 1);
  assert.equal(ev.provenance.trust, "unsigned");
  assert.ok(ev.provenance.hash);
  assert.ok(!JSON.stringify(ev).includes("secret customer"), "task text never enters the audit event");
  // Unresolved also emits (opt-in via ctx.audit); a throwing sink cannot break routing.
  const miss = [];
  assert.equal(resolveAdapter(reg, { task: "unrelated", audit: (e) => miss.push(e) }), null);
  assert.equal(miss[0].event, "adapter-unresolved");
  assert.ok(resolveAdapter(reg, { app: "Acme CRM", audit: () => { throw new Error("sink down"); } }));
  assert.equal(adapterAuditEvent("adapter-loaded", normalizeAdapter(sandboxed(), {})).event, "adapter-loaded");
});

test("daemon resolveWorkspaceAdapter audits load/resolve to adapter-audit.jsonl", () => {
  const work = tmp("winkit-adapter-audit-");
  fs.mkdirSync(path.join(work, ".winkit", "plugins"), { recursive: true });
  fs.writeFileSync(path.join(work, ".winkit", "plugins", "acme.json"), JSON.stringify(sandboxed()));
  fs.writeFileSync(path.join(work, ".winkit", "plugins", "bad.json"),
    JSON.stringify(base({ id: "bad", sandbox: { network: { egress: "allowlist", hosts: ["localhost"] } } })));

  const loadEvents = [];
  const loaded = daemon.loadWorkspacePlugins(work, { audit: (e) => loadEvents.push(e) });
  assert.equal(loaded.plugins.length, 1);
  assert.equal(loaded.plugins[0].sandbox.declared, true);
  assert.equal(loaded.plugins[0].approval.required, true);
  assert.deepEqual(loadEvents.map((e) => e.event).sort(), ["adapter-loaded", "adapter-rejected"]);
  assert.ok(loadEvents.find((e) => e.event === "adapter-rejected").reason.includes("localhost"));

  const { resolution, route, errors } = daemon.resolveWorkspaceAdapter(work, { app: "Acme CRM", task: "export" });
  assert.equal(resolution.adapterId, "acme-crm");
  assert.equal(route.name, "plugin");
  assert.equal(errors.length, 1);
  const auditFile = path.join(work, ".winkit", "adapter-audit.jsonl");
  const lines = fs.readFileSync(auditFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].event, "adapter-resolved");
  assert.equal(lines[0].approval.level, "elevated");
  assert.equal(fs.statSync(auditFile).mode & 0o777, 0o600);
});

test("direct surface resolution ignores an invalid/unvalidated policy fail-closed", () => {
  const adapter = normalizeAdapter(base(), { source: "workspace" });
  const invalid = { policyVersion: 2, defaultSurfaceOrder: ["gui"], apps: { "acme-crm": { pinSurface: "dom", disabledSurfaces: ["plugin"] } } };
  const r = resolveAdapterSurface(adapter, { policy: invalid });
  assert.equal(r.surface, "plugin", "invalid policy never steers surface choice");
  assert.equal(r.source, "default");
  const unknownKey = { policyVersion: 1, defaultSurfaceOrder: ["gui"], bogus: true };
  assert.equal(resolveAdapterSurface(adapter, { policy: unknownKey }).source, "default");
  const reg = createAdapterRegistry([adapter]);
  assert.equal(resolveAdapter(reg, { app: "Acme CRM", policy: invalid }).surface, "plugin");
});

test("manifest/policy parse errors never echo raw JSON content into errors or audit", () => {
  const secret = "sk-live-SUPERSECRET1234567890";
  const realParse = JSON.parse;
  JSON.parse = () => {
    throw new Error('Unexpected token, "' + secret + '" is not valid JSON');
  };
  try {
    const parsed = parseAdapterManifest('{"id":"acme"}', { source: "workspace", file: "acme.json" });
    assert.equal(parsed.adapter, null);
    assert.match(parsed.error, /invalid JSON/);
    assert.ok(!parsed.error.includes(secret), "manifest parse error must not contain the raw payload");
    const policy = parseAdapterPolicy("{}");
    assert.equal(policy.policy, null);
    assert.match(policy.error, /invalid JSON/);
    assert.ok(!policy.error.includes(secret), "policy parse error must not contain the raw payload");
  } finally {
    JSON.parse = realParse;
  }
});

test("loader refuses symlinks, non-regular files and oversized manifests fail-closed", () => {
  const work = tmp("winkit-adapter-files-");
  const dir = path.join(work, ".winkit", "plugins");
  fs.mkdirSync(dir, { recursive: true });
  const outside = path.join(work, "outside.json");
  fs.writeFileSync(outside, JSON.stringify(base({ id: "outside" })));
  fs.symlinkSync(outside, path.join(dir, "link.json"));
  fs.mkdirSync(path.join(dir, "folder.json"));
  fs.writeFileSync(path.join(dir, "huge.json"), " ".repeat(daemon.MAX_ADAPTER_FILE_BYTES + 1));
  fs.writeFileSync(path.join(dir, "ok.json"), JSON.stringify(base({ id: "ok" })));

  const events = [];
  const loaded = daemon.loadWorkspacePlugins(work, { audit: (e) => events.push(e) });
  assert.deepEqual(loaded.plugins.map((p) => p.id), ["ok"], "only the regular manifest loads");
  assert.ok(!loaded.plugins.some((p) => p.id === "outside"), "symlinked manifest never loads");
  assert.ok(loaded.errors.some((e) => e.includes("link.json") && /symlink/.test(e)));
  assert.ok(loaded.errors.some((e) => e.includes("folder.json") && /not a regular file/.test(e)));
  assert.ok(loaded.errors.some((e) => e.includes("huge.json") && /exceeds/.test(e)));
  const rejected = events.filter((e) => e.event === "adapter-rejected");
  assert.equal(rejected.length, 3);
  assert.ok(rejected.every((e) => e.file && e.reason), "rejections carry redacted context");
});

test("loader reports symlinked adapter policy instead of following it", () => {
  const work = tmp("winkit-adapter-policy-link-");
  fs.mkdirSync(path.join(work, ".winkit"), { recursive: true });
  const real = path.join(work, "policy.json");
  fs.writeFileSync(real, JSON.stringify({ policyVersion: 1, defaultSurfaceOrder: ["gui"] }));
  fs.symlinkSync(real, path.join(work, ".winkit", "adapter-policy.json"));
  const loaded = daemon.loadWorkspacePlugins(work);
  assert.equal(loaded.policy, null);
  assert.ok(loaded.errors.some((e) => e.includes("adapter-policy.json") && /symlink/.test(e)));
});
