// Step 62 connector runtime gates: the scope grant validated at connect time
// must be persisted and enforced at approval enqueue + dispatch (not dropped),
// disable/uninstall must revoke dispatch, and health/enable must not claim
// ready without the credential. Measured before the fix: readonly gmail grant
// still dispatched email.send, a disabled github still dispatched pr.merge,
// and installed+enabled with connected:false reported health "ready".
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createPlatformRoutes } from "../daemon/platform/routes.mjs";
import { ExtensionStore, extensionHealth, buildExtensionCatalog } from "../daemon/platform/extensions.mjs";

function setup() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-conn62-"));
  let dispatched = 0;
  const routes = createPlatformRoutes({
    home,
    connectConnector: async () => ({ ok: true }),
    dispatchAction: async () => { dispatched++; return { ok: true }; },
  });
  const call = (method, pathname, body, userId = "alice") =>
    routes.handle({ method, pathname, userId, body });
  return { home, routes, call, dispatched: () => dispatched };
}

const gmailCreds = { refreshToken: "1//0a", clientId: "id", clientSecret: "s" };

test("connect persists the exact granted scopes; reconnect narrowing replaces the grant", async () => {
  const { routes, call } = setup();
  let r = await call("POST", "/platform/connectors/gmail/connect", { ...gmailCreds, scopes: ["gmail.readonly", "gmail.send"] });
  assert.equal(r.status, 200);
  let record = routes.extensionStore.read("alice").entries.gmail;
  assert.deepEqual(record.grantedScopes, ["gmail.readonly", "gmail.send"]);
  assert.match(record.manifestVersion, /^\d+\.\d+\.\d+$/);
  r = await call("POST", "/platform/connectors/gmail/connect", { ...gmailCreds, scopes: ["gmail.readonly"] });
  assert.equal(r.status, 200);
  record = routes.extensionStore.read("alice").entries.gmail;
  assert.deepEqual(record.grantedScopes, ["gmail.readonly"], "narrowed grant replaces, never unions");
});

test("readonly grant cannot enqueue or dispatch a send; covered actions still flow", async () => {
  const { call, dispatched } = setup();
  await call("POST", "/platform/connectors/gmail/connect", { ...gmailCreds, scopes: ["gmail.readonly"] });
  let r = await call("POST", "/platform/approvals", { idempotencyKey: "s1", action: "email.send", connector: "gmail", title: "Send" });
  assert.equal(r.status, 403, "send outside the grant is refused at enqueue");
  assert.equal(r.body.code, "scope_not_granted");
  assert.equal(r.body.requiredScope, "gmail.send");
  r = await call("POST", "/platform/approvals", { idempotencyKey: "s2", action: "email.search", connector: "gmail", title: "Search" });
  assert.equal(r.status, 201, "granted read still enqueues");
  assert.equal(dispatched(), 0);
});

test("grant narrowed after approval blocks dispatch, keeps approval, restore re-allows", async () => {
  const { call, dispatched } = setup();
  await call("POST", "/platform/connectors/gmail/connect", { ...gmailCreds, scopes: ["gmail.readonly", "gmail.send"] });
  let r = await call("POST", "/platform/approvals", { idempotencyKey: "n1", action: "email.send", connector: "gmail", title: "Send" });
  assert.equal(r.status, 201);
  const id = r.body.approval.id;
  await call("POST", `/platform/approvals/${id}/resolve`, { decision: "approve" });
  // User narrows the grant before dispatch: the approved send must not run.
  await call("POST", "/platform/connectors/gmail/connect", { ...gmailCreds, scopes: ["gmail.readonly"] });
  r = await call("POST", `/platform/approvals/${id}/dispatch`, {});
  assert.equal(r.status, 403);
  assert.equal(r.body.code, "scope_not_granted");
  assert.equal(dispatched(), 0, "executor never called");
  r = await call("GET", `/platform/approvals/${id}`, {});
  assert.equal(r.body.approval.status, "approved", "approval not consumed by the refusal");
  // Restoring the scope lets the same approval dispatch exactly once.
  await call("POST", "/platform/connectors/gmail/connect", { ...gmailCreds, scopes: ["gmail.send"] });
  r = await call("POST", `/platform/approvals/${id}/dispatch`, {});
  assert.equal(r.status, 200);
  assert.equal(dispatched(), 1);
});

test("disable revokes dispatch and enqueue; re-enable restores", async () => {
  const { call, dispatched } = setup();
  await call("POST", "/platform/connectors/github/connect", { token: "ghp_x" });
  let r = await call("POST", "/platform/extensions/github/install", { approveScopes: true });
  assert.equal(r.status, 200);
  r = await call("POST", "/platform/approvals", { idempotencyKey: "g1", action: "pr.merge", connector: "github", title: "Merge" });
  const id = r.body.approval.id;
  await call("POST", `/platform/approvals/${id}/resolve`, { decision: "approve" });
  await call("POST", "/platform/extensions/github/disable", {});
  r = await call("POST", `/platform/approvals/${id}/dispatch`, {});
  assert.equal(r.status, 403, "disabled connector does not dispatch");
  assert.equal(r.body.code, "connector_disabled");
  assert.equal(dispatched(), 0);
  r = await call("POST", "/platform/approvals", { idempotencyKey: "g2", action: "pr.merge", connector: "github", title: "Merge 2" });
  assert.equal(r.status, 403, "disabled connector does not enqueue new actions");
  await call("POST", "/platform/extensions/github/enable", {});
  r = await call("POST", `/platform/approvals/${id}/dispatch`, {});
  assert.equal(r.status, 200);
  assert.equal(dispatched(), 1);
});

test("uninstall revokes dispatch but keeps the grant; reinstall needs scope approval, not reconnect", async () => {
  const { call, dispatched } = setup();
  await call("POST", "/platform/connectors/github/connect", { token: "ghp_x" });
  await call("POST", "/platform/extensions/github/install", { approveScopes: true });
  let r = await call("POST", "/platform/approvals", { idempotencyKey: "u1", action: "pr.merge", connector: "github", title: "Merge" });
  const id = r.body.approval.id;
  await call("POST", `/platform/approvals/${id}/resolve`, { decision: "approve" });
  r = await call("POST", "/platform/extensions/github/uninstall", {});
  assert.equal(r.status, 200);
  r = await call("POST", `/platform/approvals/${id}/dispatch`, {});
  assert.equal(r.status, 403, "uninstalled connector does not dispatch");
  assert.equal(dispatched(), 0);
  r = await call("GET", "/platform/extensions/github", {});
  assert.equal(r.body.extension.health.status, "available");
  assert.equal(r.body.extension.state.connected, true, "vault credential fact survives uninstall");
  assert.ok(Array.isArray(r.body.extension.state.grantedScopes), "grant survives uninstall");
  r = await call("POST", "/platform/extensions/github/install", {});
  assert.equal(r.status, 428, "reinstall re-asks approval scopes");
  r = await call("POST", "/platform/extensions/github/install", { approveScopes: true });
  assert.equal(r.status, 200, "reinstall does not demand reconnect");
  r = await call("POST", `/platform/approvals/${id}/dispatch`, {});
  assert.equal(r.status, 200);
  assert.equal(dispatched(), 1);
});

test("enable and health refuse ready without the credential", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-conn62-"));
  const store = new ExtensionStore({ dir: path.join(home, "ext") });
  store.write("bob", {
    entries: { github: { id: "github", installed: true, enabled: false, connected: false, version: "1.0.0", scopesApproved: true } },
    journal: [],
  });
  await assert.rejects(() => store.act("bob", "github", "enable", {}),
    (e) => e.code === "needs_credential");
  const entry = buildExtensionCatalog().find((e) => e.id === "github");
  const health = extensionHealth(entry, { installed: true, enabled: true, connected: false, version: "1.0.0", enabledAt: Date.now() });
  assert.equal(health.status, "needs-credential", "never fake-ready without credential");
  const ok = extensionHealth(entry, { installed: true, enabled: true, connected: true, version: "1.0.0", enabledAt: Date.now() });
  assert.equal(ok.status, "ready");
});

test("legacy connected record without a stored grant keeps full-manifest semantics; no record unchanged", async () => {
  const { routes, call } = setup();
  // Pre-grant-persistence record: connected only. Connect-time default was the
  // full manifest, so authorization must not retroactively narrow it.
  routes.extensionStore.write("alice", {
    entries: { gmail: { id: "gmail", connected: true, updatedAt: 1 } }, journal: [],
  });
  let r = await call("POST", "/platform/approvals", { idempotencyKey: "l1", action: "email.send", connector: "gmail", title: "Send" });
  assert.equal(r.status, 201, "legacy grant = full manifest until reconnect");
  // A user with no record at all keeps the approval+executor gates (compat).
  r = await call("POST", "/platform/approvals", { idempotencyKey: "l2", action: "email.send", connector: "gmail", title: "Send" }, "bob");
  assert.equal(r.status, 201);
});
