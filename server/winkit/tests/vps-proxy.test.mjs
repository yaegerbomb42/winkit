import test from "node:test";
import assert from "node:assert/strict";
import "./helpers.mjs";

const route = await import("../src/lib/vps-proxy.ts");
const daemon = await import("../public/winkit.mjs");

test("buildUpstreamPath encodes once and rejects traversal", () => {
  assert.equal(route.buildUpstreamPath(["workspaces", "u123-default", "state"]), "/workspaces/u123-default/state");
  assert.equal(route.buildUpstreamPath(["runs", "run 1", "status"]), "/runs/run%201/status");
  for (const bad of [[".."], ["."], ["a", "..", "b"], ["a/b"], ["a\\b"], ["a%2e%2e"], ["a%2f"], ["a%5c"], ["a%00"], [""], []]) {
    assert.equal(route.buildUpstreamPath(bad), null, JSON.stringify(bad));
  }
});

test("proxyPathAllowed enforces the route allowlist and workspace ownership", () => {
  assert.equal(route.proxyPathAllowed("/state"), true);
  assert.equal(route.proxyPathAllowed("/workspaces/u123-default/state", "u123-"), true);
  assert.equal(route.proxyPathAllowed("/workspaces/u999-default/state", "u123-"), false);
  assert.equal(route.proxyPathAllowed("/workspaces/u123-default/vnc/ticket", "u123-"), true);
  assert.equal(route.proxyPathAllowed("/workspaces/u123-default/../../token", "u123-"), false);
  assert.equal(route.proxyPathAllowed("/not-a-route"), false);
  assert.equal(route.proxyPathAllowed("/workspaces/%zz/state", "u123-"), false, "malformed encoding");
});

test("platform routes are proxied; relay and public shares never are", () => {
  for (const ok of [
    "/platform/telemetry",
    "/platform/telemetry/toggle",
    "/platform/telemetry/replay",
    "/platform/telemetry/shares",
    "/platform/telemetry/shares/abc_DEF-123",
    "/platform/telemetry/share",
    "/platform/approvals",
    "/platform/approvals/0123456789abcdef",
    "/platform/approvals/0123456789abcdef/resolve",
    "/platform/approvals/0123456789abcdef/dispatch",
    "/platform/approvals/0123456789abcdef/reauthorize",
    "/platform/connectors",
    "/platform/connectors/github",
    "/platform/connectors/gmail/connect-plan",
    "/platform/connectors/gmail/connect",
    "/platform/connectors/gmail/risk",
  ]) {
    assert.equal(route.proxyPathAllowed(ok), true, ok);
  }
  for (const no of [
    "/platform/relay/users",
    "/platform/relay/sessions",
    "/platform/shared/wkt_" + "a".repeat(43),
    "/platform/approvals/not-an-id/resolve",
    "/platform/approvals/0123456789abcdef/other",
    "/platform/telemetry/../../state",
  ]) {
    assert.equal(route.proxyPathAllowed(no), false, no);
  }
});

test("foreign workspace ids in query/body are detected for two tenants", () => {
  const alice = route.userNamespace("alice");
  const bob = route.userNamespace("bob");
  assert.equal(route.foreignWorkspaceId(alice + "default", alice), false);
  assert.equal(route.foreignWorkspaceId(bob + "default", alice), true);
  assert.equal(route.foreignWorkspaceId("default", alice), true, "bare ids would escape the namespace");
  assert.equal(route.foreignWorkspaceId(undefined, alice), false);
  assert.equal(route.foreignWorkspaceId("anything", null), false, "operator sessions are unrestricted");
});

test("two tenants never share workspaces", () => {
  const alice = route.userNamespace("alice");
  const bob = route.userNamespace("bob");
  assert.notEqual(alice, bob);
  assert.equal(route.proxyPathAllowed("/workspaces/" + alice + "default/state", alice), true);
  assert.equal(route.proxyPathAllowed("/workspaces/" + bob + "default/state", alice), false);
});

test("portless HTTPS Host is validated with the forwarded port", () => {
  const target = new URL("https://vps.example.com");
  const headers = route.forwardedHostHeaders(target);
  assert.equal(headers["x-forwarded-proto"], "https");
  assert.equal(headers["x-forwarded-port"], "443");
  const policy = daemon.createSecurityPolicy({ port: 7777, appOrigin: "http://localhost:3000", extraHosts: ["vps.example.com"] });
  assert.equal(policy.checkHost("vps.example.com"), false, "direct portless Host stays rejected");
  assert.equal(policy.checkHost("vps.example.com", headers), true);
});
