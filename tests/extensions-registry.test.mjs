/* Extensions registry (Tools · MCP · Skills + Connectors panes): embedded
   catalog mirrors the daemon shared registries, local state is real
   localStorage, approval gates fail closed, daemon sync is honest about
   what a browser cannot do. Run: node tests/extensions-registry.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");

const studio = read("assets/studio.js");
const studioCss = read("assets/studio.css");
const html = read("landing/index.html");
const sw = read("sw.js");

function extract(src, name) {
  const start = src.indexOf("function " + name + "(");
  assert.ok(start >= 0, name + " exists in studio.js");
  let depth = 0;
  for (let i = src.indexOf("{", start); i < src.length; i++) {
    if (src[i] === "{") depth++;
    if (src[i] === "}" && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error("unbalanced " + name);
}

/* Embedded catalog: parse the JSON block and prove it mirrors the single
   sources of truth in server/winkit/shared/. */
const m = studio.match(/\/\*EXT-LOCAL-CATALOG-START\*\/(\[[\s\S]*?\])\/\*EXT-LOCAL-CATALOG-END\*\//);
assert.ok(m, "embedded local catalog markers present");
const localCatalog = JSON.parse(m[1]);
assert.ok(localCatalog.length >= 25, "catalog covers connectors + capabilities, got " + localCatalog.length);
const localById = new Map(localCatalog.map((e) => [e.id, e]));

const capStore = await import(new URL("server/winkit/shared/capability-store.mjs", root));
for (const l of capStore.CAPABILITY_CATALOG) {
  const e = localById.get(l.id);
  assert.ok(e, "local catalog has capability " + l.id);
  assert.equal(e.kind, l.kind, l.id + " kind mirrors capability-store");
  assert.equal(e.version, l.version, l.id + " version mirrors capability-store");
  assert.equal(e.installable, capStore.isInstallable(l), l.id + " installable mirrors");
  if (l.install.type === "markdown") assert.equal(e.body, l.install.body, l.id + " body mirrors");
  if (l.install.type === "mcp-catalog") assert.equal(e.catalogId, l.install.catalogId, l.id + " catalogId");
  assert.deepEqual((e.credentials || []).map((c) => c.name), (l.credentials || []).map((c) => c.name), l.id + " credential names");
}
const connReg = await import(new URL("server/winkit/shared/connector-registry.mjs", root));
for (const c of connReg.CONNECTOR_REGISTRY) {
  const e = localById.get(c.id);
  assert.ok(e, "local catalog has connector " + c.id);
  assert.equal(e.kind, "connector");
  assert.ok(e.version, c.id + " connector version present");
  assert.deepEqual(e.scopes, c.scopes.map((s) => ({ id: s.id, label: s.label, approval: s.approval })), c.id + " scopes mirror registry");
}

/* Pure helpers extracted from studio.js, behaviour-tested. */
const fns = eval("(() => { " + [
  "extensionScopesOf", "approvalScopesOf", "extensionSearch", "localExtensionAct",
  "extensionHealthLocal", "loadExtensionState", "saveExtensionState", "localSkillIds",
].map((n) => extract(studio, n)).join("\n") + "; return { extensionScopesOf, approvalScopesOf, extensionSearch, localExtensionAct, extensionHealthLocal, loadExtensionState, saveExtensionState, localSkillIds }; })()");
const skill = localById.get("code-review");
const mcpGithub = localById.get("mcp-github");
const gh = localById.get("github");
const refOnly = localById.get("mcp-playwright");

/* Search covers name/desc/kind/scopes/credentials. */
assert.ok(fns.extensionSearch(localCatalog, "github").some((e) => e.id === "mcp-github"));
assert.ok(fns.extensionSearch(localCatalog, "github").some((e) => e.id === "github"));
assert.ok(!fns.extensionSearch(localCatalog, "github").some((e) => e.id === "code-review"));
assert.ok(fns.extensionSearch(localCatalog, "gmail.send").some((e) => e.id === "gmail"), "scope search");
assert.ok(fns.extensionSearch(localCatalog, "GH_TOKEN").some((e) => e.id === "mcp-github"), "credential search");
assert.equal(fns.extensionSearch(localCatalog, "").length, localCatalog.length);

/* Approval scopes: daemon registry approval flags + auth:user/company. */
assert.deepEqual(fns.approvalScopesOf(gh), ["issues:write", "pull_requests:write"]);
assert.ok(fns.approvalScopesOf(mcpGithub).includes("auth:user"), fns.approvalScopesOf(mcpGithub).join(","));
assert.deepEqual(fns.approvalScopesOf(skill), []);

/* Local install of a markdown skill is real (browser state + run injection). */
let r = fns.localExtensionAct({}, skill, "install", { now: 1000 });
assert.equal(r.outcome, "installed");
assert.equal(r.state["code-review"].installed, true);
assert.equal(r.state["code-review"].enabled, true);
assert.equal(r.state["code-review"].version, "1.0.0");
r = fns.localExtensionAct(r.state, skill, "disable", { now: 2000 });
assert.equal(r.state["code-review"].enabled, false);
r = fns.localExtensionAct(r.state, skill, "enable", { now: 3000 });
assert.equal(r.state["code-review"].enabled, true);
r = fns.localExtensionAct(r.state, skill, "uninstall", { now: 4000 });
assert.equal(r.state["code-review"], undefined);

/* Approval gate fails closed, then passes with explicit approval. */
r = fns.localExtensionAct({}, mcpGithub, "install", { now: 1000 });
assert.equal(r.error, "approval-required");
assert.ok(r.scopes.includes("auth:user"));
r = fns.localExtensionAct({}, mcpGithub, "install", { now: 1000, approveScopes: true });
assert.equal(r.outcome, "planned", "browser cannot run an MCP server: planned, never fake-installed");
assert.equal(r.state["mcp-github"].installed, false);
assert.equal(r.state["mcp-github"].planned, true);

/* Connectors and reference-only entries refuse local install honestly. */
r = fns.localExtensionAct({}, gh, "install", { now: 1000, approveScopes: true });
assert.equal(r.error, "needs-daemon", "connectors execute on the daemon, not in the tab");
r = fns.localExtensionAct({}, refOnly, "install", { now: 1000, approveScopes: true });
assert.equal(r.error, "reference-only");
assert.match(r.reason, /No pinned package|browser surface/);
r = fns.localExtensionAct({}, skill, "enable", { now: 1000 });
assert.equal(r.error, "not-installed");

/* Bundle needs its deps installed-or-planned locally first. */
const bundle = localById.get("developer-starter");
r = fns.localExtensionAct({}, bundle, "install", { now: 1000, approveScopes: true });
assert.equal(r.error, "dependency-missing");
assert.ok(r.missing.includes("mcp-github"));
let st = {};
st = fns.localExtensionAct(st, skill, "install", { now: 1 }).state;
st = fns.localExtensionAct(st, mcpGithub, "install", { now: 1, approveScopes: true }).state;
st = fns.localExtensionAct(st, localById.get("mcp-context7"), "install", { now: 1, approveScopes: true }).state;
r = fns.localExtensionAct(st, bundle, "install", { now: 2, approveScopes: true });
assert.equal(r.outcome, "installed", JSON.stringify(r));

/* Health (local mode): honest, never claims a probe that did not happen. */
let h = fns.extensionHealthLocal(skill, null);
assert.equal(h.status, "available");
h = fns.extensionHealthLocal(refOnly, null);
assert.equal(h.status, "unavailable");
st = fns.localExtensionAct({}, skill, "install", { now: 5 }).state;
h = fns.extensionHealthLocal(skill, st["code-review"]);
assert.equal(h.status, "ready");
assert.match(h.detail, /this browser/);
h = fns.extensionHealthLocal(mcpGithub, null);
assert.equal(h.status, "available");
assert.match(h.detail, /GH_TOKEN/);

/* Local state persistence round-trips; corrupt data starts empty. */
const backing = new Map();
const store = { get: (k) => (backing.has(k) ? JSON.parse(backing.get(k)) : null), set: (k, v) => backing.set(k, JSON.stringify(v)) };
assert.deepEqual(fns.loadExtensionState(store), {});
assert.equal(fns.saveExtensionState(store, st), true);
assert.deepEqual(fns.loadExtensionState(store), st);
backing.set("extensions", "{corrupt");
assert.deepEqual(fns.loadExtensionState(store), {}, "corrupt local state loads empty, never throws");

/* Enabled local markdown skills feed browser runs (real local effect). */
const enabled = fns.localSkillIds(localCatalog, {
  "code-review": { installed: true, enabled: true },
  "bug-triage": { installed: true, enabled: false },
  "mcp-github": { planned: true },
});
assert.deepEqual(enabled, ["code-review"]);

/* Wiring: search pane, daemon sync, approval confirm, health probe, no
   credential fields in this pane (connect stays in the full UI / vault). */
assert.ok(studio.includes("ext-search-${k}") && studio.includes('put("content-l", extSearchHtml("l"))') && studio.includes('put("content-c", extSearchHtml("c"))'), "search inputs in both panes (runtime ids ext-search-l/c)");
assert.ok(studio.includes("extensionSearch("), "search wired to filter");
assert.ok(studio.includes("/platform/extensions"), "daemon extensions endpoint wired");
assert.ok(studio.includes("/platform/extensions/plan"), "agent plan endpoint wired");
assert.ok(studio.includes('"/connectors/test"'), "legacy connector health probe wired");
assert.ok(studio.includes("dataset.extAction"), "install/enable/disable buttons delegated");
assert.ok(studio.includes("approval-required"), "daemon approval gate handled in UI");
assert.ok(studio.includes("needs_credential") || studio.includes("needs-credential"), "credential gate explained in UI");
assert.ok(studio.includes("/apps/winkit/"), "connect via full UI link present");
assert.ok(!studio.includes("action === \"connect\"") && !/ext-[^"]*type="password"/.test(studio), "no credential entry field in registry pane (names only)");
assert.ok(!/ext-[^"]*\bp(?:assword|aste your token)/.test(studio), "no token fields in extensions UI");
assert.ok(studioCss.includes(".ext-entry") && studioCss.includes(".ext-badge"), "registry styles present");
assert.ok(studio.includes("window.winkitLocalSkills"), "enabled local skills exposed to runs");
assert.ok(html.includes("winkitLocalSkills"), "browser runs inject enabled local skills");
assert.ok(sw.includes("entity-graph"), "service worker cache bumped for graph shell");

console.log("extensions-registry: all checks passed");

/* ACL mirror: approval bound to exact scope ids, same as the daemon store.
 * A scope added after approval re-prompts; legacy boolean grandfathers
 * only the version it approved. */
{
  const v1 = { ...mcpGithub, scopes: [{ id: "auth:user", label: "u", approval: "required" }] };
  let a = fns.localExtensionAct({}, v1, "install", { now: 1, approveScopes: true });
  assert.deepEqual(a.state["mcp-github"].approvedScopes, ["auth:user"]);
  const v2 = { ...v1, version: "1.1.0", scopes: [...v1.scopes, { id: "network:open", label: "n", approval: "required" }] };
  const st2 = { "mcp-github": { ...a.state["mcp-github"], installed: true, enabled: false } };
  a = fns.localExtensionAct(st2, v2, "enable", { now: 2 });
  assert.equal(a.error, "approval-required");
  assert.deepEqual(a.scopes, ["network:open"]);
  a = fns.localExtensionAct(st2, v2, "enable", { now: 3, approveScopes: ["network:open"] });
  assert.equal(a.outcome, "enabled");
  assert.deepEqual([...a.state["mcp-github"].approvedScopes].sort(), ["auth:user", "network:open"]);
  const legacy = { "mcp-github": { id: "mcp-github", installed: true, enabled: false, version: "1.0.0", scopesApproved: true } };
  assert.equal(fns.localExtensionAct(legacy, v1, "enable", { now: 4 }).outcome, "enabled", "legacy same-version");
  assert.equal(fns.localExtensionAct(legacy, { ...v1, version: "2.0.0" }, "enable", { now: 5 }).error, "approval-required", "legacy version bump re-prompts");
}
