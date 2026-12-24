// Platform lane: extensions registry — connectors/MCP/skills unified with
// install/enable/disable, permission scopes, versions, health, approval and
// credential gates, persisted per user. No secret values ever leave via GET.
import test from "node:test";
import assert from "node:assert/strict";
import { tmp } from "./helpers.mjs";
import { createPlatformRoutes } from "../daemon/platform/routes.mjs";
import {
  buildExtensionCatalog,
  ExtensionStore,
  extensionHealth,
  searchExtensions,
} from "../daemon/platform/extensions.mjs";
import { CAPABILITY_CATALOG, withSignature } from "../shared/capability-store.mjs";

const FAKE_TOKEN = "ghp_" + "x".repeat(20);

function setup(home = tmp("winkit-ext-")) {
  const skillFiles = [];
  const routes = createPlatformRoutes({
    home,
    connectConnector: async ({ connectorId, payload }) => ({
      ok: true,
      connectorId,
      connected: Boolean(payload.token || payload.refreshToken || connectorId === "search" || connectorId === "media"),
    }),
    installSkillFile: async ({ userId, workspaceId, listing }) => {
      skillFiles.push({ userId, workspaceId, id: listing.id, body: listing.install.body });
      return { ok: true };
    },
    uninstallSkillFile: async ({ userId, workspaceId, listing }) => {
      skillFiles.push({ userId, workspaceId, id: listing.id, removed: true });
      return { ok: true };
    },
  });
  const call = (method, pathname, userId, body = {}) => routes.handle({ method, pathname, userId, body });
  return { routes, call, skillFiles, home };
}

test("catalog: connectors + capabilities unified, versioned, scoped, no bodies or secrets", async () => {
  const { call } = setup();
  const r = await call("GET", "/platform/extensions", "alice");
  assert.equal(r.status, 200);
  const byId = new Map(r.body.extensions.map((e) => [e.id, e]));
  for (const id of ["github", "gmail", "calendar", "drive", "slack", "search", "media"]) {
    assert.ok(byId.has(id), "connector " + id);
    assert.equal(byId.get(id).kind, "connector");
    assert.match(byId.get(id).version, /^\d+\.\d+\.\d+$/, id + " version");
    assert.ok(byId.get(id).scopes.length > 0, id + " scopes");
  }
  assert.ok(byId.get("gmail").scopes.some((s) => s.id === "gmail.send" && s.approval === "required"));
  assert.ok(byId.has("code-review") && byId.get("code-review").kind === "skill");
  assert.equal(byId.get("code-review").version, "1.0.0");
  assert.equal(byId.get("mcp-github").installable, true);
  assert.equal(byId.get("mcp-github").catalogId, "mcp:github");
  assert.deepEqual(byId.get("mcp-github").credentials.map((c) => c.name), ["GH_TOKEN"]);
  assert.equal(byId.get("mcp-playwright").installable, false);
  assert.match(byId.get("mcp-playwright").notInstallableReason, /No pinned package|browser surface/);
  assert.equal(byId.get("mcp-playwright").health.status, "unavailable");
  assert.equal(byId.get("code-review").health.status, "available");
  assert.equal(byId.get("github").health.status, "needs-credential");
  // No markdown bodies, no secret-shaped values anywhere in the payload.
  const raw = JSON.stringify(r.body);
  assert.ok(!raw.includes("Read the diff and its callers"), "skill bodies never ship in the catalog");
  assert.ok(!raw.includes(FAKE_TOKEN));
  assert.ok(!/"body"\s*:/.test(raw), "no install bodies in catalog entries");
});

test("search: matches name, description, kind, scopes and credential names; server ?q= works", async () => {
  const { call } = setup();
  const r = await call("GET", "/platform/extensions?q=github", "alice");
  assert.equal(r.status, 200);
  const ids = r.body.extensions.map((e) => e.id);
  assert.ok(ids.includes("github") && ids.includes("mcp-github"), ids.join(","));
  assert.ok(!ids.includes("code-review"));
  const scoped = searchExtensions(buildExtensionCatalog(), "gmail.send");
  assert.ok(scoped.some((e) => e.id === "gmail" && e.kind === "connector"));
  const byCred = searchExtensions(buildExtensionCatalog(), "GH_TOKEN");
  assert.ok(byCred.some((e) => e.id === "mcp-github"));
  assert.equal(searchExtensions(buildExtensionCatalog(), "").length, buildExtensionCatalog().length);
});

test("install markdown skill: executor writes the file, record persists, health is honest", async () => {
  const { call, skillFiles } = setup();
  // De facto self-mod gate: agent-initiated install cannot self-approve.
  let r = await call("POST", "/platform/extensions/code-review/install", "alice",
    { installedBy: "agent", approveScopes: true });
  assert.equal(r.status, 428, JSON.stringify(r.body));
  assert.equal(r.body.code, "approval_required");
  assert.ok(r.body.scopes.includes("self-mod:install"));
  assert.equal(skillFiles.length, 0, "nothing written before human approval");
  r = await call("POST", "/platform/extensions/code-review/install", "alice",
    { installedBy: "user", approveScopes: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.outcome, "installed");
  assert.equal(skillFiles.length, 1);
  assert.equal(skillFiles[0].id, "code-review");
  assert.match(skillFiles[0].body, /Code Review/);
  r = await call("GET", "/platform/extensions/code-review", "alice");
  assert.equal(r.body.extension.state.installed, true);
  assert.equal(r.body.extension.state.enabled, true);
  assert.equal(r.body.extension.state.installedBy, "user");
  assert.equal(r.body.extension.health.status, "ready");
  assert.match(r.body.extension.health.detail, /not probed/);
  assert.ok(r.body.journal.some((j) => j.event === "extension-installed" && j.id === "code-review"));
  // Idempotent reinstall is reported, not re-executed.
  r = await call("POST", "/platform/extensions/code-review/install", "alice", {});
  assert.equal(r.body.outcome, "already-installed");
  assert.equal(skillFiles.length, 1);
});

test("approval gate then credential gate: mcp-github needs scope approval, then GH_TOKEN", async () => {
  const { call } = setup();
  let r = await call("POST", "/platform/extensions/mcp-github/install", "alice", {});
  assert.equal(r.status, 428, JSON.stringify(r.body));
  assert.equal(r.body.code, "approval_required");
  assert.ok(r.body.scopes.includes("auth:user"), r.body.scopes.join(","));
  r = await call("POST", "/platform/extensions/mcp-github/install", "alice", { approveScopes: true });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, "needs_credential");
  assert.deepEqual(r.body.missing.map((m) => m.name), ["GH_TOKEN"]);
  assert.match(r.body.missing[0].why, /repositories/);
  // Connect GitHub through the existing connect route (credential goes to the
  // injected connectConnector only; the extensions registry never sees it).
  r = await call("POST", "/platform/connectors/github/connect", "alice", { token: FAKE_TOKEN });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // Now install is allowed but, with no MCP installer wired, it is planned only.
  r = await call("POST", "/platform/extensions/mcp-github/install", "alice", { approveScopes: true });
  assert.equal(r.status, 202, JSON.stringify(r.body));
  assert.equal(r.body.outcome, "planned");
  r = await call("GET", "/platform/extensions/mcp-github", "alice");
  assert.equal(r.body.extension.health.status, "planned");
  assert.equal(r.body.extension.state.installed, false);
  assert.equal(r.body.extension.state.scopesApproved, true);
  assert.ok(!JSON.stringify(r.body).includes(FAKE_TOKEN), "token never echoed");
  // Enable of a planned MCP is refused: nothing is actually installed to enable.
  r = await call("POST", "/platform/extensions/mcp-github/enable", "alice", { approveScopes: true });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, "not_installed");
});

test("connector lifecycle: keyless installs freely; token connector needs connect first", async () => {
  const { call } = setup();
  let r = await call("POST", "/platform/extensions/github/install", "carol", {});
  assert.equal(r.status, 428, "approval gate fires before the credential gate");
  assert.equal(r.body.code, "approval_required");
  r = await call("POST", "/platform/extensions/github/install", "carol", { approveScopes: true });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, "needs_credential");
  assert.ok(r.body.missing.some((m) => m.name === "GH_TOKEN"), JSON.stringify(r.body.missing));
  r = await call("POST", "/platform/extensions/search/install", "carol", {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.outcome, "installed");
  r = await call("GET", "/platform/extensions/search", "carol");
  assert.equal(r.body.extension.health.status, "ready");
  r = await call("POST", "/platform/extensions/search/disable", "carol", {});
  assert.equal(r.status, 200);
  r = await call("GET", "/platform/extensions/search", "carol");
  assert.equal(r.body.extension.health.status, "disabled");
  r = await call("POST", "/platform/extensions/search/enable", "carol", {});
  assert.equal(r.status, 200);
  r = await call("POST", "/platform/extensions/search/uninstall", "carol", {});
  assert.equal(r.status, 200);
  r = await call("GET", "/platform/extensions/search", "carol");
  assert.equal(r.body.extension.health.status, "available");
});

test("reference-only and not-installed refusals name the next step", async () => {
  const { call } = setup();
  let r = await call("POST", "/platform/extensions/mcp-playwright/install", "alice", { approveScopes: true });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.code, "reference_only");
  assert.match(r.body.reason, /No pinned package|browser surface/);
  r = await call("POST", "/platform/extensions/slack/enable", "alice", { approveScopes: true });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, "not_installed");
  r = await call("POST", "/platform/extensions/nope/install", "alice", {});
  assert.equal(r.status, 404);
  r = await routes401();
  async function routes401() {
    const { routes } = setup();
    return routes.handle({ method: "GET", pathname: "/platform/extensions", body: {} });
  }
  assert.equal(r.status, 401);
});

test("bundle install resolves deps first: skill file written, MCP deps planned, bundle installed", async () => {
  const { call, skillFiles } = setup();
  await call("POST", "/platform/connectors/github/connect", "erin", { token: FAKE_TOKEN });
  const r = await call("POST", "/platform/extensions/developer-starter/install", "erin", { approveScopes: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const get = (id) => call("GET", "/platform/extensions/" + id, "erin");
  assert.equal((await get("developer-starter")).body.extension.state.installed, true);
  assert.equal((await get("code-review")).body.extension.state.installed, true);
  assert.equal((await get("mcp-context7")).body.extension.health.status, "planned");
  assert.equal((await get("mcp-github")).body.extension.health.status, "planned");
  assert.ok(skillFiles.some((f) => f.id === "code-review" && !f.removed), "code-review skill file written for bundle dep");
});

test("plan endpoint: agent self-manages; prompts only for missing credentials", async () => {
  const { call } = setup();
  let r = await call("POST", "/platform/extensions/plan", "dave", { task: "check my github pull request" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.prompts.length, 1);
  assert.equal(r.body.prompts[0].needs[0].name, "GH_TOKEN");
  assert.equal(r.body.decisions.find((d) => d.id === "mcp-github").action, "needs-credential");
  r = await call("POST", "/platform/extensions/plan", "dave", { task: "Please do a code review of this diff" });
  assert.equal(r.body.decisions.find((d) => d.id === "code-review").action, "install");
  assert.deepEqual(r.body.prompts, []);
  r = await call("POST", "/platform/extensions/plan", "dave", {});
  assert.equal(r.status, 400);
});

test("state persists across route instances and is isolated per user", async () => {
  const home = tmp("winkit-ext-persist-");
  const a = setup(home);
  await a.call("POST", "/platform/extensions/code-review/install", "alice", {});
  const b = setup(home);
  let r = await b.call("GET", "/platform/extensions/code-review", "alice");
  assert.equal(r.body.extension.state.installed, true, "survives new route instance on same home");
  r = await b.call("GET", "/platform/extensions/code-review", "bob");
  assert.equal(r.body.extension.state, null, "bob sees no alice state");
  assert.equal(r.body.extension.health.status, "available");
});

test("uninstall removes the skill file through the executor and clears the record", async () => {
  const { call, skillFiles } = setup();
  await call("POST", "/platform/extensions/code-review/install", "alice", {});
  const r = await call("POST", "/platform/extensions/code-review/uninstall", "alice", {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(skillFiles.some((f) => f.id === "code-review" && f.removed), "executor removed the file");
  const get = await call("GET", "/platform/extensions/code-review", "alice");
  assert.equal(get.body.extension.state, null);
  assert.ok(get.body.journal.some((j) => j.event === "extension-uninstalled"));
});

test("blocked listings: elevated or unsigned capabilities never health-ready", () => {
  const good = CAPABILITY_CATALOG.find((l) => l.id === "code-review");
  const evil = withSignature({
    ...good, id: "evil-skill", riskTier: "destructive_or_external",
    sandbox: { network: { egress: "open" }, fs: { read: [], write: [] } },
  });
  const { signature, ...unsigned } = { ...good, id: "unsigned-skill" };
  const catalog = buildExtensionCatalog({ capabilities: [evil, unsigned] });
  const evilEntry = catalog.find((e) => e.id === "evil-skill");
  assert.equal(extensionHealth(evilEntry, null).status, "blocked");
  assert.match(evilEntry.blockedReason, /riskTier|egress/);
  const unsignedEntry = catalog.find((e) => e.id === "unsigned-skill");
  assert.equal(extensionHealth(unsignedEntry, null).status, "blocked");
  assert.ok(evilEntry.scopes.some((s) => s.approval === "required" || s.id.startsWith("network:")));
});

/* ACL: approval is bound to the exact scope ids approved. A catalog update
 * that adds an approval scope (or bumps version over a legacy boolean
 * approval) must re-prompt — the old blanket boolean silently covered any
 * future scope. */
const aclEntry = (id, scopes, extra = {}) => ({
  id, kind: "connector", name: id, description: id, publisher: "Winkit", version: "1.0.0",
  scopes, credentials: [], installable: true, installType: "connector", connectKind: "none",
  triggers: [], needs: [], listing: null, ...extra,
});
const aclStore = (catalog) => new ExtensionStore({ dir: tmp("winkit-acl-"), catalog });

test("acl: added approval scope after install requires fresh approval on enable", async () => {
  const v1 = aclEntry("gh", [{ id: "issues:write", label: "i", approval: "required" }]);
  const store1 = aclStore([v1]);
  const r = await store1.act("alice", "gh", "install", { approveScopes: true });
  assert.deepEqual(r.record.approvedScopes, ["issues:write"]);
  await store1.act("alice", "gh", "disable", {});
  // Same store dir, catalog now also demands pull_requests:write.
  const v2 = aclEntry("gh", [
    { id: "issues:write", label: "i", approval: "required" },
    { id: "pull_requests:write", label: "p", approval: "required" },
  ], { version: "1.1.0" });
  const store2 = new ExtensionStore({ dir: store1.dir, catalog: [v2] });
  await assert.rejects(() => store2.act("alice", "gh", "enable", {}),
    (e) => e.code === "approval_required" && e.scopes.includes("pull_requests:write") && !e.scopes.includes("issues:write"));
  const ok = await store2.act("alice", "gh", "enable", { approveScopes: ["pull_requests:write"] });
  assert.deepEqual([...ok.record.approvedScopes].sort(), ["issues:write", "pull_requests:write"]);
});

test("acl: legacy boolean approval grandfathers same version only", async () => {
  const entry = aclEntry("gh", [{ id: "issues:write", label: "i", approval: "required" }]);
  const store = aclStore([entry]);
  store.write("alice", { entries: { gh: { id: "gh", version: "1.0.0", installed: true, enabled: false, scopesApproved: true } }, journal: [] });
  const ok = await store.act("alice", "gh", "enable", {});
  assert.deepEqual(ok.record.approvedScopes, ["issues:write"], "legacy approval materializes exact scopes");
  const bumped = new ExtensionStore({ dir: store.dir, catalog: [{ ...entry, version: "2.0.0" }] });
  await bumped.act("alice", "gh", "disable", {});
  // approvedScopes now recorded, so version bump alone does not re-prompt;
  // a record that never materialized scopes does:
  bumped.write("bob", { entries: { gh: { id: "gh", version: "1.0.0", installed: true, enabled: false, scopesApproved: true } }, journal: [] });
  await assert.rejects(() => bumped.act("bob", "gh", "enable", {}), (e) => e.code === "approval_required");
});

test("acl: bundle approval does not blanket-approve hidden dependency scopes", async () => {
  const dep = aclEntry("dep", [{ id: "auth:user", label: "u", approval: "required" }],
    { kind: "skill", installType: "markdown", listing: { id: "dep" } });
  const bundle = aclEntry("bundle", [{ id: "auth:workspace", label: "w", approval: "none" }],
    { kind: "bundle", installType: "bundle", needs: ["dep"] });
  const store = new ExtensionStore({ dir: tmp("winkit-acl-"), catalog: [bundle, dep],
    installSkillFile: async () => ({ ok: true }) });
  await assert.rejects(() => store.act("alice", "bundle", "install", { approveScopes: true }),
    (e) => e.code === "approval_required" && e.scopes.includes("auth:user"));
  const ok = await store.act("alice", "bundle", "install", { approveScopes: ["auth:user"] });
  assert.equal(ok.outcome, "installed");
});

test("acl: now-blocked entry cannot be re-enabled", async () => {
  const entry = aclEntry("gh", []);
  const store = aclStore([entry]);
  await store.act("alice", "gh", "install", {});
  await store.act("alice", "gh", "disable", {});
  const blocked = new ExtensionStore({ dir: store.dir, catalog: [{ ...entry, blockedReason: "internal risk gate: open egress" }] });
  await assert.rejects(() => blocked.act("alice", "gh", "enable", {}), (e) => e.code === "blocked");
});
