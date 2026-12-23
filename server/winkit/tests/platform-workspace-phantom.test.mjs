import test from "node:test";
import assert from "node:assert/strict";
import { platformUserId } from "../daemon/platform/routes.mjs";
import { platformWorkspaceFor } from "../public/winkit.mjs";

// SubQ P2: hosted proxy shape — operator token (namespace null) +
// x-winkit-workspace: uabc-default. platformUserId returns the namespace
// prefix "uabc-"; the hint must be accepted as same-family and the
// fallback must be uabc-default, never the phantom workspace "uabc-"
// (connectors/extensions saved there are invisible to runs).
test("proxy-shaped header resolves to the tenant workspace, not the phantom prefix", () => {
  const userId = platformUserId({ namespace: null }, { "x-winkit-workspace": "uabc-default" });
  assert.equal(userId, "uabc-");
  assert.equal(platformWorkspaceFor(userId, "uabc-default"), "uabc-default");
  assert.equal(platformWorkspaceFor(userId, null), "uabc-default");
  assert.equal(platformWorkspaceFor(userId, "uabc-other"), "uabc-other");
});

test("foreign-family hint is refused and falls back inside the caller's family", () => {
  assert.equal(platformWorkspaceFor("uabc-", "uxyz-default"), "uabc-default");
  assert.equal(platformWorkspaceFor("uabc-", "../etc"), "uabc-default");
});

test("operator and exact-namespace behavior unchanged", () => {
  assert.equal(platformWorkspaceFor("operator", null), "default");
  assert.equal(platformWorkspaceFor("operator", "uabc-default"), "default");
  assert.equal(platformWorkspaceFor("default", "default"), "default");
  assert.equal(platformWorkspaceFor("uabc-*", "uabc-default"), "uabc-default");
  assert.equal(platformWorkspaceFor("uabc-*", null), "uabc-default");
});
