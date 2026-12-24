// Platform lane: connector registry (GitHub/Gmail/Calendar/Drive/Slack/search/media)
// with scopes, connect flows and action risk classification feeding the approval queue.
import test from "node:test";
import assert from "node:assert/strict";
import {
  CONNECTOR_REGISTRY,
  connectorById,
  connectorConnectPlan,
  connectorScopeSummary,
  connectorActionRisk,
  validateConnectRequest,
} from "../shared/connector-registry.mjs";

test("registry: required connectors are present with scopes and connect flows", () => {
  const ids = CONNECTOR_REGISTRY.map((c) => c.id);
  for (const id of ["github", "gmail", "calendar", "drive", "slack", "search", "media"]) {
    assert.ok(ids.includes(id), "missing connector " + id);
  }
  for (const c of CONNECTOR_REGISTRY) {
    assert.ok(Array.isArray(c.scopes) && c.scopes.length > 0, c.id + " has scopes");
    assert.ok(["oauth", "token", "keyless", "local"].includes(c.connect.kind), c.id + " connect kind");
    assert.ok(c.name && c.description);
  }
  // Required scopes are read-mostly; write/send scopes are marked as needing approval.
  const gmail = connectorById("gmail");
  assert.ok(gmail.scopes.some((s) => s.id === "gmail.send" && s.approval === "required"));
  assert.ok(gmail.scopes.some((s) => s.id === "gmail.readonly" && s.approval === "none"));
  const slack = connectorById("slack");
  assert.ok(slack.scopes.some((s) => s.id === "chat:write" && s.approval === "required"));
  assert.ok(connectorById("unknown") === null);
});

test("connect plans: honest, dependency-free instructions with no secret values", () => {
  const gh = connectorConnectPlan("github");
  assert.equal(gh.connectorId, "github");
  assert.equal(gh.kind, "token");
  assert.ok(gh.steps.length >= 2);
  assert.ok(gh.envVars.includes("GH_TOKEN"));
  assert.ok(!JSON.stringify(gh).includes("ghp_"), "no credential material in plan");

  const gmail = connectorConnectPlan("gmail");
  assert.equal(gmail.kind, "oauth");
  assert.ok(gmail.scopes.includes("gmail.readonly"));
  assert.equal(connectorConnectPlan("nope"), null);

  // Validation: a request must name the connector and its required non-secret fields.
  assert.equal(validateConnectRequest("github", { token: "ghp_" + "x".repeat(20) }).ok, true);
  assert.equal(validateConnectRequest("github", {}).ok, false);
  assert.equal(validateConnectRequest("gmail", { refreshToken: "1//0a" }).ok, false, "gmail needs client id/secret too");
  assert.equal(validateConnectRequest("gmail", { refreshToken: "1//0a", clientId: "id", clientSecret: "s" }).ok, true);
  assert.equal(validateConnectRequest("search", {}).ok, true, "search is keyless");
  assert.equal(validateConnectRequest("nope", {}).ok, false);
});

test("scope summary lists granted vs approval-gated scopes", () => {
  const summary = connectorScopeSummary();
  assert.ok(summary.totalConnectors >= 7);
  assert.ok(summary.approvalRequiredScopes.includes("gmail.send"));
  assert.ok(summary.readOnlyScopes.includes("gmail.readonly"));
  assert.ok(summary.byConnector.gmail.approvalRequired.includes("gmail.send"));
});

test("action risk: send/delete/merge/post require approval; reads do not", () => {
  assert.equal(connectorActionRisk("gmail", "email.send"), "approval");
  assert.equal(connectorActionRisk("gmail", "email.search"), "read");
  assert.equal(connectorActionRisk("gmail", "email.delete"), "approval");
  assert.equal(connectorActionRisk("github", "pr.merge"), "approval");
  assert.equal(connectorActionRisk("github", "issue.create"), "approval");
  assert.equal(connectorActionRisk("github", "open_pr"), "approval");
  assert.equal(connectorActionRisk("github", "search"), "read");
  assert.equal(connectorActionRisk("slack", "chat.postMessage"), "approval");
  assert.equal(connectorActionRisk("calendar", "event.create"), "write");
  assert.equal(connectorActionRisk("drive", "file.upload"), "write");
  assert.equal(connectorActionRisk("search", "web.search"), "read");
  assert.equal(connectorActionRisk("media", "image.generate"), "write");
  assert.equal(connectorActionRisk("unknown", "x"), "unknown");
  // Default-deny for unrecognized actions on gated connectors (never silently read).
  assert.equal(connectorActionRisk("github", "totally_new_action"), "unknown");
});

test("action risk: generic github/slack writes are approval-gated per registry scopes", () => {
  assert.equal(connectorActionRisk("github", "pulls.create"), "approval");
  assert.equal(connectorActionRisk("github", "repos.create"), "approval");
  assert.equal(connectorActionRisk("github", "pulls.update"), "approval");
  assert.equal(connectorActionRisk("slack", "chat.update"), "approval");
  assert.equal(connectorActionRisk("calendar", "event.create"), "write", "calendar create stays write");
  assert.equal(connectorActionRisk("drive", "file.update"), "write", "drive update stays write");
  assert.equal(connectorActionRisk("gmail", "draft.create"), "write", "gmail draft compose stays write");
});
