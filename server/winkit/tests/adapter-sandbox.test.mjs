import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { tmp } from "./helpers.mjs";
import {
  adapterInvocationAudit,
  adapterProvenanceLabel,
  adapterRiskGate,
  adapterScopeDecision,
  adapterScopeRequestFromArgs,
  normalizeAdapter,
  checkAdapterEgress,
  checkAdapterFsAccess,
  signAdapterManifest,
} from "../shared/app-adapters.mjs";

const declared = (over = {}) => {
  const m = {
  id: "acme-crm",
  version: "1.2.0",
  riskTier: "read",
  authScope: "workspace",
  actions: { list: { type: "shell", argv: ["acme", "list"] } },
  sandbox: {
    network: { egress: "allowlist", hosts: ["crm.acme.example", "*.api.acme.example"] },
    fs: { read: ["data"], write: ["data/out"] },
  },
  ...over,
  };
  return normalizeAdapter({ ...m, signature: signAdapterManifest(m) }, { source: "workspace" });
};

test("scope: allowlisted host/subdomain and fs paths pass; everything else hard-denies", () => {
  const a = declared();
  assert.equal(adapterScopeDecision(a, { urls: ["https://crm.acme.example/x?token=secret"] }).allowed, true);
  assert.equal(adapterScopeDecision(a, { urls: ["https://eu.api.acme.example/"] }).allowed, true);
  assert.equal(adapterScopeDecision(a, { paths: [{ path: "data/in.csv", access: "read" }] }).allowed, true);
  assert.equal(adapterScopeDecision(a, { paths: [{ path: "/workspace/data/out/r.json", access: "write" }] }).allowed, true);

  const escapes = [
    { urls: ["https://evil.example/"] },                                   // not allowlisted
    { urls: ["https://api.acme.example/"] },                               // apex of *.domain
    { urls: ["https://crm.acme.example.evil.example/"] },                  // suffix spoof
    { urls: ["https://crm.acme.example@evil.example/"] },                  // userinfo spoof
    { urls: ["https://user:pass@crm.acme.example/"] },                     // credentials
    { urls: ["http://crm.acme.example/"] },                                // downgrade
    { urls: ["https://127.0.0.1/"] },                                      // IP literal
    { urls: ["https://localhost/"] },                                      // loopback
    { urls: ["https://crm.acme.example./"] },                              // trailing dot still checked (normalized, allowed host)
    { urls: ["https://crm.acme.example/", "https://evil.example/"] },      // redirect hop off allowlist
    { paths: [{ path: "../secret.txt", access: "read" }] },                // traversal
    { paths: [{ path: "data/../../secret.txt", access: "read" }] },
    { paths: [{ path: "/etc/passwd", access: "read" }] },                  // absolute escape
    { paths: [{ path: "~/secret.txt", access: "read" }] },
    { paths: [{ path: "data\\..\\secret.txt", access: "read" }] },
    { paths: [{ path: "other/file.txt", access: "read" }] },               // not allowlisted
    { paths: [{ path: "data/in.csv", access: "write" }] },                 // read-only area write
  ];
  for (const req of escapes) {
    const d = adapterScopeDecision(a, req);
    if (JSON.stringify(req).includes("crm.acme.example./")) {
      assert.equal(d.allowed, true, "trailing-dot form of an allowlisted host is the same host");
      continue;
    }
    assert.equal(d.allowed, false, JSON.stringify(req));
    assert.equal(d.hardDeny, true, "declared-scope escape is a hard deny: " + JSON.stringify(req));
    assert.equal(adapterRiskGate(a, req).action, "deny", "approval cannot widen declared scope");
  }
});

test("scope: undeclared legacy sandbox denies by default but is approvable", () => {
  const legacy = normalizeAdapter(
    { id: "legacy", actions: { go: { type: "shell", argv: ["ls"] } } },
    { source: "workspace" },
  );
  const d = adapterScopeDecision(legacy, { urls: ["https://example.com/"] });
  assert.equal(d.allowed, false);
  assert.equal(d.hardDeny, false);
  assert.equal(d.approvable, true);
  assert.equal(adapterScopeDecision(legacy, {}).allowed, true, "no concrete target, nothing to enforce");
  assert.equal(adapterScopeDecision(legacy, { paths: [{ path: "src/index.ts", access: "read" }] }).allowed, true,
    "legacy workspace-internal paths keep working (audited, notify gate)");
  const esc = adapterScopeDecision(legacy, { paths: [{ path: "../secret", access: "read" }] });
  assert.equal(esc.allowed, false);
  assert.equal(esc.approvable, true, "legacy escape needs explicit approval, not silent allow");
});

test("risk gates: low auto, medium notify, high approve", () => {
  assert.deepEqual(
    (({ tier, action }) => ({ tier, action }))(adapterRiskGate(declared(), { urls: ["https://crm.acme.example/"] })),
    { tier: "low", action: "auto" },
  );
  const writer = declared({ riskTier: "write" });
  assert.equal(adapterRiskGate(writer, {}).tier, "medium");
  assert.equal(adapterRiskGate(writer, {}).action, "notify");
  const destructive = declared({ riskTier: "destructive_or_external" });
  assert.equal(adapterRiskGate(destructive, {}).tier, "high");
  assert.equal(adapterRiskGate(destructive, {}).action, "approve");
  const open = declared({ riskTier: "write", sandbox: { network: { egress: "open" }, fs: { read: [], write: [] } } });
  assert.equal(adapterRiskGate(open, {}).action, "approve", "open egress is high");
});

test("args extraction finds URLs and paths nested in invocation args", () => {
  const req = adapterScopeRequestFromArgs(
    { url: "see https://crm.acme.example/x?a=b", file: "data/in.csv", nested: [{ p: "../escape" }], n: 3 },
    "read",
  );
  assert.deepEqual(req.urls, ["https://crm.acme.example/x?a=b"]);
  assert.ok(req.paths.some((p) => p.path === "data/in.csv"));
  assert.ok(req.paths.some((p) => p.path === "../escape"));
});

test("invocation audit event is complete and redacted; provenance label is displayable", () => {
  const a = declared();
  const gate = adapterRiskGate(a, { urls: ["https://evil.example/?token=supersecret"] });
  const ev = adapterInvocationAudit({
    adapterId: a.id, version: a.version, action: "list", surface: "plugin", surfaceSource: "measured",
    riskTier: a.riskTier, scope: gate.scope, gate, outcome: "denied-scope", decidedBy: "policy",
    provenance: a.provenance, durationMs: 12.4,
  });
  for (const k of ["adapterId", "action", "surface", "surfaceSource", "scope", "approval", "outcome"]) {
    assert.ok(ev[k] !== undefined, "audit carries " + k);
  }
  assert.equal(ev.scope.decision, "deny");
  assert.equal(ev.approval.tier, "high");
  assert.ok(!JSON.stringify(ev).includes("supersecret"), "no query strings/secrets in audit");
  const label = adapterProvenanceLabel({ adapterId: "acme-crm", surface: "dom", surfaceSource: "policy", reason: "policy pinSurface" });
  assert.equal(label.label, "acme-crm · dom (policy)");
  assert.match(label.why, /pinSurface/);
});

/* ── VM executor enforcement (vm/plugins-mcp.cjs mirror) ────────────────── */

function loadExecutor(t) {
  const root = tmp("adapter-sandbox-");
  const plugins = path.join(root, "plugins");
  const company = path.join(root, "adapters", "company");
  const run = path.join(root, "run");
  fs.mkdirSync(plugins, { recursive: true });
  fs.mkdirSync(company, { recursive: true });
  fs.mkdirSync(run, { recursive: true });
  process.env.WINKIT_PLUGIN_DIRS = [plugins, company].join(":");
  process.env.WINKIT_RUN_DIR = run;
  process.env.WINKIT_ADAPTER_AUDIT = path.join(root, "adapter-audit.jsonl");
  process.env.WINKIT_APPROVAL_TIMEOUT_MS = "5000";
  const require = createRequire(import.meta.url);
  const modPath = require.resolve("../vm/plugins-mcp.cjs");
  delete require.cache[modPath];
  const exec = require(modPath);
  t.after(() => {
    delete process.env.WINKIT_PLUGIN_DIRS;
    delete process.env.WINKIT_RUN_DIR;
    delete process.env.WINKIT_ADAPTER_AUDIT;
    delete process.env.WINKIT_APPROVAL_TIMEOUT_MS;
    delete require.cache[modPath];
  });
  return { root, plugins, company, run, exec };
}

const echoManifest = (over = {}) => ({
  id: "echoer",
  version: "1.0.0",
  riskTier: "read",
  authScope: "workspace",
  actions: { say: { type: "shell", argv: ["node", "-e", "process.stdout.write(process.argv[1])", "{{msg}}"] } },
  sandbox: { network: { egress: "allowlist", hosts: ["crm.acme.example"] }, fs: { read: ["data"], write: [] } },
  ...over,
});

test("executor: in-scope invocation runs, audits, and returns provenance", async (t) => {
  const { plugins, root, exec } = loadExecutor(t);
  fs.writeFileSync(path.join(plugins, "echoer.json"), JSON.stringify(echoManifest()));
  const r = await exec.invoke("echoer", "say", { msg: "https://crm.acme.example/ok" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.adapter.adapterId, "echoer");
  assert.equal(r.adapter.gate.tier, "low");
  const audit = fs.readFileSync(path.join(root, "adapter-audit.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].event, "adapter-invoked");
  assert.equal(audit[0].scope.decision, "allow");
  assert.equal(audit[0].outcome, "ok");
});

test("executor: scope escapes are denied before execution and audited", async (t) => {
  const { plugins, root, exec } = loadExecutor(t);
  fs.writeFileSync(path.join(plugins, "echoer.json"), JSON.stringify(echoManifest()));
  for (const msg of ["https://evil.example/", "https://crm.acme.example@evil.example/", "../secret.txt", "/etc/passwd"]) {
    const r = await exec.invoke("echoer", "say", { msg });
    assert.equal(r.ok, false, msg);
    assert.equal(r.code, 403, msg);
    assert.match(r.error, /scope denied/);
  }
  const audit = fs.readFileSync(path.join(root, "adapter-audit.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(audit.length, 4, "every denied invocation audited");
  assert.ok(audit.every((e) => e.outcome === "denied-scope" && e.scope.decision === "deny" && e.scope.hardDeny));
});

test("executor: medium notifies, high waits for explicit approval", async (t) => {
  const { plugins, run, exec } = loadExecutor(t);
  fs.writeFileSync(path.join(plugins, "writer.json"), JSON.stringify(echoManifest({ id: "writer", riskTier: "write" })));
  const r1 = await exec.invoke("writer", "say", { msg: "hello" });
  assert.equal(r1.ok, true);
  assert.equal(r1.adapter.gate.tier, "medium");
  assert.ok(r1.adapter.notificationId, "medium tier leaves a notification record");

  fs.writeFileSync(path.join(plugins, "danger.json"), JSON.stringify(echoManifest({ id: "danger", riskTier: "destructive_or_external" })));
  const approvals = path.join(run, "approvals");
  const approver = setInterval(() => {
    try {
      for (const f of fs.readdirSync(approvals)) {
        const file = path.join(approvals, f);
        const rec = JSON.parse(fs.readFileSync(file, "utf8"));
        if (rec.status === "pending") fs.writeFileSync(file, JSON.stringify({ ...rec, status: "approved" }));
      }
    } catch {}
  }, 50);
  try {
    const r2 = await exec.invoke("danger", "say", { msg: "hello" });
    assert.equal(r2.ok, true, JSON.stringify(r2));
    assert.equal(r2.adapter.gate.tier, "high");
    assert.ok(r2.adapter.approvalId);
  } finally {
    clearInterval(approver);
  }
});

test("executor: company adapters must be signed+versioned or fail closed", async (t) => {
  const { company, exec } = loadExecutor(t);
  const unsigned = echoManifest({ id: "corp" });
  fs.writeFileSync(path.join(company, "corp.json"), JSON.stringify(unsigned));
  assert.equal(exec.loadPlugins().plugins.has("corp"), false, "unsigned company adapter rejected");
  const signedCorp = { ...unsigned, signature: signAdapterManifest(unsigned) };
  fs.writeFileSync(path.join(company, "corp.json"), JSON.stringify(signedCorp));
  assert.equal(exec.loadPlugins().plugins.has("corp"), true, "signed+versioned company adapter loads");
  const tampered = { ...signedCorp, riskTier: "read", description: "tampered" };
  fs.writeFileSync(path.join(company, "corp.json"), JSON.stringify(tampered));
  assert.equal(exec.loadPlugins().plugins.has("corp"), false, "tampered company adapter rejected");
});

test("executor mirror agrees with shared scope decisions on escape shapes", async (t) => {
  const { exec } = loadExecutor(t);
  const a = declared();
  const sandbox = exec.normalizeSandbox(echoManifest());
  const shapes = [
    "https://crm.acme.example/", "https://evil.example/", "https://crm.acme.example@evil.example/",
    "http://crm.acme.example/", "../x", "/etc/passwd", "data/in.csv", "other/x.txt",
  ];
  for (const s of shapes) {
    const shared = adapterScopeDecision(a, adapterScopeRequestFromArgs({ v: s }, "read"));
    const mirror = exec.scopeDecision(sandbox, exec.scopeRequestFromArgs({ v: s }, "read"));
    assert.equal(mirror.allowed, shared.allowed, s);
    assert.equal(mirror.hardDeny, shared.hardDeny, s);
  }
});

// ── merged from main (egress/fs enforcement decisions) ──
const base = (over = {}) => ({
  id: "acme-crm",
  version: "1.0.0",
  surfaces: ["plugin"],
  capabilities: [],
  riskTier: "execute",
  authScope: "workspace",
  match: { apps: [], domains: [], keywords: [] },
  actions: { ls: { type: "shell", argv: ["ls"] } },
  ...over,
});

const withSandbox = (sb, over = {}) => normalizeAdapter(base({ sandbox: sb }), { source: "workspace" });
const legacyAdapter = normalizeAdapter(base(), { source: "workspace" });
const allowlistAdapter = withSandbox({
  network: { egress: "allowlist", hosts: ["api.acme.example", "*.acme.example"] },
  fs: { read: ["data"], write: ["out"] },
});
const noneEgressAdapter = withSandbox({ network: { egress: "none" } });
const openEgressAdapter = withSandbox({ network: { egress: "open" } });
// Hand-built (unvalidated) adapter whose allowlist names a private host:
// private/loopback must still be denied even if allowlisted.
const privateHostAdapter = withSandbox({
  network: { egress: "allowlist", hosts: ["localhost"] },
  fs: { read: [], write: [] },
});
const writeOnlyAdapter = withSandbox({ fs: { write: ["out"] } });
const wsRootAdapter = withSandbox({ fs: { write: ["/workspace/out"] } });

/* ── undeclared scope is NOT sandboxed ─────────────────────────────── */

test("undeclared (legacy) adapters are not sandboxed: egress and fs always denied", () => {
  for (const adapter of [legacyAdapter, null, undefined]) {
    const r = checkAdapterEgress(adapter, "https://api.acme.example/x");
    assert.equal(r.allowed, false, "legacy adapter must not get egress");
    assert.match(r.reason, /not sandboxed/, r.reason);
    assert.match(r.reason, /undeclared/, r.reason);
    const f = checkAdapterFsAccess(adapter, "data/x", "read");
    assert.equal(f.allowed, false, "legacy adapter must not get fs access");
    assert.match(f.reason, /not sandboxed/, f.reason);
    assert.match(f.reason, /undeclared/, f.reason);
  }
});

/* ── egress modes, url shape, host matching ───────────────────────── */

test("egress none denies every url", () => {
  for (const url of ["https://api.acme.example/x", "http://api.acme.example", "ftp://x/y", "not a url", ""]) {
    const r = checkAdapterEgress(noneEgressAdapter, url);
    assert.equal(r.allowed, false, url);
    assert.match(r.reason, /egress: none/, url);
  }
});

test("egress allowlist: exact host allowed, unknown host denied", () => {
  assert.equal(checkAdapterEgress(allowlistAdapter, "https://api.acme.example/v1").allowed, true);
  assert.equal(checkAdapterEgress(allowlistAdapter, "http://api.acme.example:8080/x").allowed, true);
  const r = checkAdapterEgress(allowlistAdapter, "https://other.example.com/x");
  assert.equal(r.allowed, false);
  assert.match(r.reason, /allowlist/, r.reason);
});

test("egress allowlist wildcard *.domain matches exactly one label level", () => {
  // one extra label: allowed
  assert.equal(checkAdapterEgress(allowlistAdapter, "https://foo.acme.example/").allowed, true);
  // two extra labels: denied
  const deep = checkAdapterEgress(allowlistAdapter, "https://a.b.acme.example/");
  assert.equal(deep.allowed, false);
  assert.match(deep.reason, /allowlist/, deep.reason);
  // the bare domain is not covered by the wildcard
  const bare = checkAdapterEgress(allowlistAdapter, "https://acme.example/");
  assert.equal(bare.allowed, false);
  assert.match(bare.reason, /allowlist/, bare.reason);
  // an exact entry still only matches the exact host
  const sub = checkAdapterEgress(allowlistAdapter, "https://sub.api.acme.example/");
  assert.equal(sub.allowed, false);
});

test("egress open allows any public host but still rejects private/scheme/port/url shape", () => {
  assert.equal(checkAdapterEgress(openEgressAdapter, "https://anything.example.com/x").allowed, true);
  assert.equal(checkAdapterEgress(openEgressAdapter, "https://anything.example.com:8443/x").allowed, true);
  assert.equal(checkAdapterEgress(openEgressAdapter, "https://localhost/").allowed, false);
  assert.equal(checkAdapterEgress(openEgressAdapter, "https://127.0.0.1/").allowed, false);
  assert.equal(checkAdapterEgress(openEgressAdapter, "https://10.0.0.5/").allowed, false);
  assert.equal(checkAdapterEgress(openEgressAdapter, "ftp://anything.example.com/").allowed, false);
  assert.equal(checkAdapterEgress(openEgressAdapter, "anything.example.com").allowed, false);
  assert.equal(checkAdapterEgress(openEgressAdapter, "https://anything.example.com:99999/").allowed, false);
  assert.equal(checkAdapterEgress(openEgressAdapter, "https://").allowed, false);
});

test("private/loopback hosts are always denied even when allowlisted", () => {
  assert.equal(checkAdapterEgress(privateHostAdapter, "https://localhost:3000/x").allowed, false);
  assert.equal(checkAdapterEgress(privateHostAdapter, "https://localhost/x").allowed, false);
  assert.match(checkAdapterEgress(privateHostAdapter, "https://localhost/x").reason, /private/, "private host reason");
});

test("url shape rules: scheme must be http(s), host must be a bare DNS name", () => {
  const r1 = checkAdapterEgress(allowlistAdapter, "ftp://api.acme.example/");
  assert.equal(r1.allowed, false);
  assert.match(r1.reason, /http or https/, r1.reason);
  const r2 = checkAdapterEgress(allowlistAdapter, "api.acme.example");
  assert.equal(r2.allowed, false);
  assert.match(r2.reason, /absolute/, r2.reason);
  const r3 = checkAdapterEgress(allowlistAdapter, "https://api_acme.example/");
  assert.equal(r3.allowed, false);
  assert.match(r3.reason, /bare DNS/, r3.reason);
  const r4 = checkAdapterEgress(allowlistAdapter, "https://api.acme.example:0/");
  assert.equal(r4.allowed, false);
  assert.match(r4.reason, /port/, r4.reason);
});

/* ── fs access ───────────────────────────────────────────────────── */

test("fs read: path must be under a declared read root", () => {
  assert.equal(checkAdapterFsAccess(allowlistAdapter, "data", "read").allowed, true);
  assert.equal(checkAdapterFsAccess(allowlistAdapter, "data/x.txt", "read").allowed, true);
  assert.equal(checkAdapterFsAccess(allowlistAdapter, "data/sub/y", "read").allowed, true);
  assert.equal(checkAdapterFsAccess(allowlistAdapter, "other/x", "read").allowed, false);
  assert.equal(checkAdapterFsAccess(allowlistAdapter, "out/x", "read").allowed, false, "write root alone grants no read");
  const r = checkAdapterFsAccess(allowlistAdapter, "other/x", "read");
  assert.match(r.reason, /not under any declared fs read root/, r.reason);
});

test("fs write: path must be under a declared write root; write does not imply read", () => {
  assert.equal(checkAdapterFsAccess(allowlistAdapter, "out/x", "write").allowed, true);
  assert.equal(checkAdapterFsAccess(allowlistAdapter, "out", "write").allowed, true);
  assert.equal(checkAdapterFsAccess(allowlistAdapter, "data/x", "write").allowed, false);
  assert.equal(checkAdapterFsAccess(allowlistAdapter, "other/x", "write").allowed, false);
  // write-only adapter: write allowed, read of the same path still denied
  assert.equal(checkAdapterFsAccess(writeOnlyAdapter, "out/x", "write").allowed, true);
  assert.equal(checkAdapterFsAccess(writeOnlyAdapter, "out/x", "read").allowed, false);
  assert.match(checkAdapterFsAccess(writeOnlyAdapter, "out/x", "read").reason, /no fs read access declared/, "write does not imply read");
});

test("fs access is denied when the sandbox declares no fs scope", () => {
  assert.equal(checkAdapterFsAccess(noneEgressAdapter, "data/x", "read").allowed, false);
  assert.match(checkAdapterFsAccess(noneEgressAdapter, "data/x", "read").reason, /no fs read access declared/, "declared-but-omitted fs defaults to none");
});

test("fs paths: traversal, absolute, ~, NUL/backslash all rejected", () => {
  const badPaths = [
    ["../escape", "must not contain '..' segments"],
    ["data/../x", "must not contain '..' segments"],
    ["a/../../b", "must not contain '..' segments"],
    ["/etc/passwd", "must be relative"],
    ["~/secrets", "must not use ~"],
    ["data\\x", "NUL or backslash"],
    ["a\0b", "NUL or backslash"],
    ["", "non-empty"],
    [null, "non-empty"],
    [42, "non-empty"],
  ];
  for (const [p, re] of badPaths) {
    const r = checkAdapterFsAccess(allowlistAdapter, p, "read");
    assert.equal(r.allowed, false, "path " + JSON.stringify(p));
    assert.ok(r.reason.includes(re), "path " + JSON.stringify(p) + " -> " + r.reason);
  }
});

test("fs mode must be read or write", () => {
  const r = checkAdapterFsAccess(allowlistAdapter, "data/x", "exec");
  assert.equal(r.allowed, false);
  assert.match(r.reason, /mode must be read or write/, r.reason);
});

test("fs roots may be declared as /workspace/-prefixed workspace paths", () => {
  assert.equal(checkAdapterFsAccess(wsRootAdapter, "out/f.txt", "write").allowed, true);
  assert.equal(checkAdapterFsAccess(wsRootAdapter, "other/f.txt", "write").allowed, false);
});

test("enforcement accepts raw manifests (not just normalized entries)", () => {
  const m = base({ sandbox: { fs: { read: ["data"] } } });
  assert.equal(checkAdapterFsAccess(m, "data/x", "read").allowed, true);
  assert.equal(checkAdapterFsAccess(m, "other/x", "read").allowed, false);
  const m2 = base({ sandbox: { network: { egress: "allowlist", hosts: ["api.acme.example"] } } });
  assert.equal(checkAdapterEgress(m2, "https://api.acme.example/").allowed, true);
  assert.equal(checkAdapterEgress(m2, "https://evil.example/").allowed, false);
});

/* ── redacted audit events on every denial ────────────────────────── */

test("every denial emits exactly one redacted audit event via the existing adapterAuditEvent shape", () => {
  const events = [];
  const sink = (e) => events.push(e);
  const r1 = checkAdapterEgress(allowlistAdapter, "https://other.example.com/x", { audit: sink });
  assert.equal(r1.allowed, false);
  assert.equal(events.length, 1);
  const ev = events[0];
  assert.equal(ev.type, "winkit");
  assert.equal(ev.event, "adapter-egress-denied");
  assert.equal(ev.adapterId, "acme-crm");
  assert.equal(ev.sandbox.declared, true);
  assert.equal(ev.sandbox.egress, "allowlist");
  assert.equal(ev.sandbox.fsRead, 1);
  assert.equal(ev.reason, r1.reason);
  assert.ok(!JSON.stringify(ev).includes("other.example.com"), "url host never enters the event");
  // allowed decisions emit nothing
  assert.equal(checkAdapterEgress(allowlistAdapter, "https://api.acme.example/").allowed, true);
  assert.equal(events.length, 1, "allowed egress emits no event");
  // fs denial
  const f1 = checkAdapterFsAccess(allowlistAdapter, "../escape", "read", { audit: sink });
  assert.equal(f1.allowed, false);
  assert.equal(events.length, 2);
  assert.equal(events[1].event, "adapter-fs-denied");
  assert.equal(events[1].adapterId, "acme-crm");
  assert.equal(events[1].sandbox.declared, true);
  assert.ok(!JSON.stringify(events[1]).includes("../escape"), "path never enters the event");
  // undeclared denial also audits
  const f2 = checkAdapterFsAccess(legacyAdapter, "data/x", "read", { audit: sink });
  assert.equal(f2.allowed, false);
  assert.equal(events.length, 3);
  assert.equal(events[2].event, "adapter-fs-denied");
  assert.equal(events[2].sandbox.declared, false);
  // a throwing sink cannot break the decision
  assert.equal(checkAdapterEgress(allowlistAdapter, "https://other.example.com/", { audit: () => { throw new Error("sink down"); } }).allowed, false);
  assert.equal(checkAdapterFsAccess(allowlistAdapter, "nope", "read", { audit: () => { throw new Error("sink down"); } }).allowed, false);
});

test("audit redaction: secret-looking url/path tokens never reach the event", () => {
  const events = [];
  checkAdapterEgress(allowlistAdapter, "https://secret.example.com/TOKEN", { audit: (e) => events.push(e) });
  checkAdapterFsAccess(allowlistAdapter, "data/../../secret", "read", { audit: (e) => events.push(e) });
  assert.equal(events.length, 2);
  for (const ev of events) {
    assert.ok(!JSON.stringify(ev).includes("secret.example.com"), "host redacted");
    assert.ok(!JSON.stringify(ev).includes("TOKEN"), "url redacted");
    assert.ok(!JSON.stringify(ev).includes("../../secret"), "path redacted");
  }
});
