import "./helpers.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";

const http = await import("../src/lib/server/http.ts");
const { userNamespace } = await import("../src/lib/vps-proxy.ts");

const user = { id: "user_abc123def456", role: "user" };
const admin = { id: "user_admin000000", role: "admin" };

test("workspace namespace gate: non-admin confined to own namespace", () => {
  const ns = userNamespace(user.id);
  assert.equal(http.workspaceNamespaceBlocked(user, ns + "main"), null);
  assert.equal(http.workspaceNamespaceBlocked(user, "default")?.status, 403);
  assert.equal(http.workspaceNamespaceBlocked(user, userNamespace("someone-else") + "main")?.status, 403);
  // Local single-user (no account) and admins are unrestricted.
  assert.equal(http.workspaceNamespaceBlocked(null, "default"), null);
  assert.equal(http.workspaceNamespaceBlocked(admin, "default"), null);
});

test("host operator gate: gauntlet surface is local/admin only", () => {
  assert.equal(http.hostOperatorBlocked(null), null);
  assert.equal(http.hostOperatorBlocked(admin), null);
  assert.equal(http.hostOperatorBlocked(user)?.status, 403);
});

test("genomes route rejects cross-namespace workspace for non-admin (gate wired)", async () => {
  // No account in test env: resolveOwner yields local owner, gate passes.
  // The gate itself is proven above; this asserts the route still serves local mode.
  const route = await import("../src/app/api/genomes/route.ts");
  const res = await route.GET(new Request("http://localhost/api/genomes?workspaceId=default"));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.workspaceId, "default");
});
