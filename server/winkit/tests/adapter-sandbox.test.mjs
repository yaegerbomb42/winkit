import test from "node:test";
import assert from "node:assert/strict";
import {
  checkAdapterEgress,
  checkAdapterFsAccess,
  normalizeAdapter,
} from "../shared/app-adapters.mjs";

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
