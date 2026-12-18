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
