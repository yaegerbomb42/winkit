// Registry permissions: versioned permission manifests, scope-grant subset
// enforcement at connect time, and approval enqueue validation against the
// registry (unknown connector/action default-denied, risk recorded).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CONNECTOR_REGISTRY,
  connectorPermissionManifest,
  validateGrantedScopes,
  validateConnectRequest,
  authorizeConnectorAction,
} from "../shared/connector-registry.mjs";
import { createPlatformRoutes } from "../daemon/platform/routes.mjs";

test("every connector carries a version and a permission manifest", () => {
  for (const c of CONNECTOR_REGISTRY) {
    assert.match(c.version, /^\d+\.\d+\.\d+$/, c.id + " version");
    const m = connectorPermissionManifest(c.id);
    assert.equal(m.id, c.id);
    assert.equal(m.version, c.version);
    assert.deepEqual(m.scopes.map((s) => s.id), c.scopes.map((s) => s.id));
    assert.ok(m.scopes.every((s) => ["none", "required"].includes(s.approval)));
  }
  assert.equal(connectorPermissionManifest("nope"), null);
});

test("granted scopes must be a subset of the manifest (no escalation)", () => {
  assert.deepEqual(validateGrantedScopes("gmail", ["gmail.readonly"]), {
    ok: true, granted: ["gmail.readonly"], unknown: [], approvalScopes: [],
  });
  const esc = validateGrantedScopes("gmail", ["gmail.readonly", "gmail.admin", "drive.delete"]);
  assert.equal(esc.ok, false);
  assert.deepEqual(esc.unknown.sort(), ["drive.delete", "gmail.admin"]);
  assert.deepEqual(esc.granted, ["gmail.readonly"]);
  // Duplicates collapse; non-strings and non-arrays are rejected, not ignored.
  assert.deepEqual(validateGrantedScopes("gmail", ["gmail.send", "gmail.send"]).granted, ["gmail.send"]);
  assert.deepEqual(validateGrantedScopes("gmail", ["gmail.send"]).approvalScopes, ["gmail.send"]);
  assert.equal(validateGrantedScopes("gmail", "gmail.readonly").ok, false);
  assert.equal(validateGrantedScopes("gmail", [42]).ok, false);
  assert.equal(validateGrantedScopes("nope", []).ok, false);
});

test("connect request validates requested scopes and reports the grant", () => {
  const base = { refreshToken: "1//0a", clientId: "id", clientSecret: "s" };
  const ok = validateConnectRequest("gmail", { ...base, scopes: ["gmail.readonly"] });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.grantedScopes, ["gmail.readonly"]);
  const esc = validateConnectRequest("gmail", { ...base, scopes: ["gmail.readonly", "admin.all"] });
  assert.equal(esc.ok, false);
  assert.deepEqual(esc.unknownScopes, ["admin.all"]);
  // Omitted scopes = full manifest grant (back-compat), stated explicitly.
  const full = validateConnectRequest("github", { token: "ghp_" + "x".repeat(20) });
  assert.equal(full.ok, true);
  assert.ok(full.grantedScopes.includes("repo:read"));
});

test("authorize: unknown connector/action denied; approval actions need an approval scope granted", () => {
  assert.equal(authorizeConnectorAction("nope", "email.send", ["gmail.send"]).allowed, false);
  assert.equal(authorizeConnectorAction("gmail", "totally_new_action", ["gmail.send"]).allowed, false);
  assert.equal(authorizeConnectorAction("gmail", "email.send", ["gmail.readonly"]).allowed, false,
    "read-only grant cannot send even with approval queue");
  assert.equal(authorizeConnectorAction("gmail", "email.send", ["gmail.readonly", "gmail.send"]).allowed, true);
  assert.equal(authorizeConnectorAction("gmail", "email.search", ["gmail.readonly"]).allowed, true);
  assert.equal(authorizeConnectorAction("gmail", "email.search", []).allowed, false, "empty grant denies all");
  const r = authorizeConnectorAction("gmail", "email.send", ["gmail.readonly"]);
  assert.equal(r.risk, "approval");
  assert.match(r.reason, /gmail\.send|approval/);
});

test("authorize: grant must cover the action's own scope, not just any scope", () => {
  // Wrong-scope grants: an approval scope for one action must not
  // authorize a different approval/write/read action.
  const denied = [
    ["gmail", "email.send", ["gmail.delete"], "gmail.send"],
    ["gmail", "email.delete", ["gmail.send"], "gmail.delete"],
    ["gmail", "email.search", ["gmail.send"], "gmail.readonly"],
    ["gmail", "draft.create", ["gmail.readonly"], "gmail.compose"],
    ["github", "pr.merge", ["issues:write"], "pull_requests:write"],
    ["github", "issue.create", ["pull_requests:write"], "issues:write"],
    ["github", "repo.list", ["issues:write"], "repo:read"],
    ["drive", "file.upload", ["drive.delete"], "drive.file"],
    ["drive", "file.delete", ["drive.file"], "drive.delete"],
    ["calendar", "event.create", ["calendar.delete"], "calendar.events"],
    ["calendar", "event.delete", ["calendar.events"], "calendar.delete"],
    ["slack", "channel.list", ["chat:write"], "channels:read"],
    ["slack", "chat.postMessage", ["channels:read"], "chat:write"],
    ["search", "web.fetch", ["web.search"], "web.fetch"],
    ["search", "web.search", ["web.fetch"], "web.search"],
    ["media", "image.generate", ["media:transcribe"], "media:generate"],
    ["media", "audio.transcribe", ["media:generate"], "media:transcribe"],
  ];
  for (const [id, action, grant, needed] of denied) {
    const r = authorizeConnectorAction(id, action, grant);
    assert.equal(r.allowed, false, `${id} ${action} with ${grant} must deny`);
    assert.equal(r.requiredScope, needed, `${id} ${action} names its scope`);
    assert.match(r.reason, new RegExp(needed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
  // Exact-scope grants still authorize.
  const allowed = [
    ["gmail", "email.send", ["gmail.send"]],
    ["gmail", "draft.create", ["gmail.compose"]],
    ["github", "pr.merge", ["pull_requests:write"]],
    ["github", "issue.create", ["issues:write"]],
    ["drive", "file.upload", ["drive.file"]],
    ["calendar", "event.create", ["calendar.events"]],
    ["slack", "chat.postMessage", ["chat:write"]],
    ["search", "web.fetch", ["web.fetch"]],
    ["media", "audio.transcribe", ["media:transcribe"]],
  ];
  for (const [id, action, grant] of allowed) {
    assert.equal(authorizeConnectorAction(id, action, grant).allowed, true, `${id} ${action} with ${grant}`);
  }
  // Unmappable mutation on a registry connector default-denies even with a
  // full grant (no scope can be proven to cover it).
  const full = ["repo:read", "issues:write", "pull_requests:write"];
  assert.equal(authorizeConnectorAction("github", "repo.create", full).allowed, false);
  assert.equal(authorizeConnectorAction("calendar", "event.publish",
    ["calendar.readonly", "calendar.events", "calendar.delete"]).allowed, false);
  assert.equal(authorizeConnectorAction("drive", "file.publish",
    ["drive.readonly", "drive.file", "drive.delete"]).allowed, false);
});

test("routes: connect rejects scope escalation; approvals default-deny unknown registry actions and record risk", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-regperm-"));
  const connected = [];
  const routes = createPlatformRoutes({
    home: base,
    connectConnector: async (req) => { connected.push(req); return { ok: true }; },
  });
  const call = (method, pathname, body) =>
    routes.handle({ method, pathname, userId: "alice", body });

  let r = await call("POST", "/platform/connectors/gmail/connect", {
    refreshToken: "1//0a", clientId: "id", clientSecret: "s", scopes: ["gmail.readonly", "admin.all"],
  });
  assert.equal(r.status, 400);
  assert.deepEqual(r.body.unknownScopes, ["admin.all"]);
  assert.equal(connected.length, 0, "escalated connect never reaches credential storage");

  r = await call("POST", "/platform/connectors/gmail/connect", {
    refreshToken: "1//0a", clientId: "id", clientSecret: "s", scopes: ["gmail.readonly"],
  });
  assert.equal(r.status, 200);
  assert.deepEqual(connected[0].grantedScopes, ["gmail.readonly"]);
  assert.deepEqual(r.body.grantedScopes, ["gmail.readonly"]);
  assert.match(r.body.manifestVersion, /^\d+\.\d+\.\d+$/);

  r = await call("POST", "/platform/approvals", { idempotencyKey: "k1", action: "email.send", connector: "custom-mcp-thing" });
  assert.equal(r.status, 201, "custom connectors keep the generic approval path");
  assert.equal(r.body.approval.risk, "unknown", "custom connector risk honestly unknown");
  r = await call("POST", "/platform/approvals", { idempotencyKey: "k2", action: "totally_new_action", connector: "gmail" });
  assert.equal(r.status, 400, "unknown action on a registry connector is default-denied");
  // The readonly grant persisted at connect now gates enqueue: a send the
  // user never granted is refused before approval is even requested.
  r = await call("POST", "/platform/approvals", { idempotencyKey: "k3", action: "email.send", connector: "gmail", title: "Send" });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, "scope_not_granted");
  assert.equal(r.body.requiredScope, "gmail.send");
  r = await call("POST", "/platform/approvals", { idempotencyKey: "k3b", action: "email.search", connector: "gmail", title: "Search" });
  assert.equal(r.status, 201);
  assert.equal(r.body.approval.risk, "read", "risk recorded on the approval entry");
  // Generic (connector-less) approvals still work.
  r = await call("POST", "/platform/approvals", { idempotencyKey: "k4", action: "shell.exec", title: "Run" });
  assert.equal(r.status, 201);
  fs.rmSync(base, { recursive: true, force: true });
});
