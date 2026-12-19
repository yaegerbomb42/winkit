import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.mjs";

const HOME = tmp("winkit-cap-home-");
process.env.WINKIT_HOME = HOME;
process.env.WINKIT_CATALOG_OFFLINE = "1";

const store = await import("../shared/capability-store.mjs");
const executor = await import("../src/lib/server/capabilities-store.ts");
const route = await import("../src/app/api/capabilities/route.ts");
const cardRoute = await import("../src/app/.well-known/agent-card.json/route.ts");

const {
  CAPABILITY_CATALOG, validateCatalog, validateCapability, planAutoInstall,
  applyCapabilityInstall, applyCapabilityUninstall, capabilityProvenance,
  emptyCapabilityContext, publishCapability, scanForSecrets, withSignature,
  isInstallable,
} = store;
const byId = (id) => CAPABILITY_CATALOG.find((l) => l.id === id);

test("catalog: every listing validates, deps resolve, install state is honest", () => {
  assert.deepEqual(validateCatalog(), []);
  const kinds = new Set(CAPABILITY_CATALOG.map((l) => l.kind));
  for (const k of ["mcp", "skill", "workflow", "persona", "memory", "bundle", "knowledge", "security", "evaluation", "tool", "sandbox", "agent"]) {
    assert.ok(kinds.has(k), "kind present: " + k);
  }
  for (const l of CAPABILITY_CATALOG) {
    if (isInstallable(l)) {
      assert.match(l.version, /^\d+\.\d+\.\d+/, l.id + " exact version");
      assert.ok(l.signature?.startsWith("sha256:"), l.id + " signed");
      assert.ok(l.sandbox, l.id + " declared sandbox");
    } else {
      assert.ok(l.install.reason.length >= 8, l.id + " says why it cannot install");
    }
  }
  // Reference-only entries never plan as installs.
  const plan = planAutoInstall("use playwright mcp and ripgrep", {
    catalog: CAPABILITY_CATALOG.map((l) => ({ ...l, triggers: [l.id] })),
  });
  for (const d of plan.decisions.filter((x) => ["mcp-playwright", "tool-ripgrep"].includes(x.id))) {
    assert.equal(d.action, "reference-only", d.id);
  }
});

test("validation is fail-closed: tamper, unsigned, floating version, bad sandbox", () => {
  const good = byId("code-review");
  assert.equal(validateCapability(good), null);
  assert.match(validateCapability({ ...good, description: "tampered" }), /signature mismatch/);
  const { signature, ...unsigned } = good;
  assert.match(validateCapability(unsigned), /requires signature/);
  assert.match(validateCapability(withSignature({ ...good, version: "latest" })), /exact version/);
  assert.match(
    validateCapability(withSignature({ ...good, sandbox: { network: { egress: "allowlist", hosts: ["*.com"] } } })),
    /sandbox host/,
  );
  assert.match(validateCapability(withSignature({ ...good, kind: "nope" })), /unknown kind/);
  assert.match(
    validateCapability({ ...byId("mcp-playwright"), install: { type: "none", reason: "" } }),
    /must say why/,
  );
});

test("auto-install trigger: task need installs skill, journal records reason", () => {
  const plan = planAutoInstall("Please do a code review of this diff", {});
  assert.deepEqual(plan.prompts, [], "no credential needed -> no user prompt");
  const d = plan.decisions.find((x) => x.id === "code-review");
  assert.equal(d.action, "install");
  assert.match(d.reason, /trigger "code review"/);

  let ctx = emptyCapabilityContext("ctx1");
  ctx = applyCapabilityInstall(ctx, byId("code-review"), { reason: d.reason });
  const prov = capabilityProvenance(ctx);
  assert.equal(prov.length, 1);
  assert.equal(prov[0].id, "code-review");
  assert.equal(prov[0].signed, true);
  assert.equal(prov[0].installedBy, "agent");
  assert.match(prov[0].reason, /code review/);
  assert.equal(ctx.journal.at(-1).event, "capability-installed");
  assert.match(ctx.journal.at(-1).reason, /trigger/);

  // Already installed -> no reinstall; uninstall is recorded and removable.
  const again = planAutoInstall("code review please", { installed: ctx.capabilities });
  assert.equal(again.decisions.find((x) => x.id === "code-review").action, "already-installed");
  ctx = applyCapabilityUninstall(ctx, "code-review");
  assert.deepEqual(capabilityProvenance(ctx), []);
  assert.equal(ctx.journal.at(-1).event, "capability-uninstalled");
  assert.throws(() => applyCapabilityUninstall(ctx, "code-review"), /not installed/);
  assert.throws(() => applyCapabilityInstall(ctx, byId("mcp-playwright")), /cannot install/);
});

test("credential gate: prompt only when vault lacks it, naming what and why", () => {
  const missing = planAutoInstall("check my github pull request", { vaultNames: [] });
  const d = missing.decisions.find((x) => x.id === "mcp-github");
  assert.equal(d.action, "needs-credential");
  assert.equal(missing.prompts.length, 1);
  const p = missing.prompts[0];
  assert.equal(p.type, "credential-approval");
  assert.deepEqual(p.needs.map((n) => n.name), ["GH_TOKEN"]);
  assert.match(p.needs[0].why, /repositories/);
  assert.equal(p.needs[0].source, "vault");
  assert.deepEqual(p.scope.hosts, ["api.githubcopilot.com"]);

  // Vault-first: credential already stored -> installs silently, no prompt.
  const have = planAutoInstall("check my github pull request", { vaultNames: ["GH_TOKEN"] });
  assert.deepEqual(have.prompts, []);
  assert.equal(have.decisions.find((x) => x.id === "mcp-github").action, "install");

  // Bundle dependency closure: deps planned before the bundle.
  const bundle = planAutoInstall("developer starter please", { vaultNames: ["GH_TOKEN"] });
  const ids = bundle.decisions.map((x) => x.id);
  assert.ok(ids.indexOf("mcp-github") < ids.indexOf("developer-starter"), ids.join(","));
  assert.ok(ids.includes("code-review") && ids.includes("mcp-context7"));
});

test("risk/scope gate: elevated or unsigned blocks internally, never prompts", () => {
  const evil = withSignature({
    ...byId("code-review"), id: "evil-skill", triggers: ["evil skill"],
    riskTier: "destructive_or_external",
    sandbox: { network: { egress: "open" }, fs: { read: [], write: [] } },
  });
  const plan = planAutoInstall("evil skill now", { catalog: [evil] });
  assert.equal(plan.decisions[0].action, "blocked");
  assert.match(plan.decisions[0].reason, /internal risk gate/);
  assert.deepEqual(plan.prompts, []);
  assert.throws(() => applyCapabilityInstall(emptyCapabilityContext(), evil), /risk gate/);
});

test("secret scan + publish: secrets block, clean markdown publishes signed", () => {
  const fakeKey = "sk-" + "a".repeat(24);
  const findings = scanForSecrets({ body: "use " + fakeKey });
  assert.deepEqual(findings, [{ rule: "openai-style-key", field: "body" }]);
  assert.ok(!JSON.stringify(findings).includes(fakeKey), "finding never carries the value");
  assert.deepEqual(scanForSecrets({ body: "api_key = ${API_KEY}\npassword: <your-password>" }), []);
  assert.ok(scanForSecrets({ body: "password = hunter2hunter2" }).length >= 1);

  const blocked = publishCapability({
    name: "Leaky Skill", kind: "skill", version: "1.0.0",
    description: "A skill that leaks.", body: "# Leaky\n\nToken: " + fakeKey + " do not share this body text.",
  }, CAPABILITY_CATALOG);
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /secret/);
  assert.ok(blocked.findings.length >= 1);

  const ok = publishCapability({
    name: "Standup Notes", kind: "workflow", version: "1.0.0",
    description: "Turn yesterday/today/blockers into a standup note.",
    body: "# Standup Notes\n\nGroup updates into Yesterday, Today, Blockers. Keep each bullet one line.",
    triggers: ["standup notes"],
  }, CAPABILITY_CATALOG);
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(validateCapability(ok.listing), null);
  const dupe = publishCapability({
    name: "Standup Notes", kind: "workflow", version: "1.0.0",
    description: "Same version again.", body: "# Standup Notes\n\nGroup updates into Yesterday, Today, Blockers please.",
  }, [...CAPABILITY_CATALOG, ok.listing]);
  assert.equal(dupe.ok, false);
  assert.match(dupe.error, /version must be greater/);
  const mcpPublish = publishCapability({ name: "X", kind: "mcp", version: "1.0.0", description: "d", body: "b".repeat(30) }, []);
  assert.equal(mcpPublish.ok, false);
});

test("executor: markdown auto-install writes a real skill + provenance; uninstall removes", async () => {
  const home = tmp("winkit-cap-exec-");
  const result = await executor.executeAutoInstall("ws1", "do a code review of the patch", { home });
  const d = result.decisions.find((x) => x.id === "code-review");
  assert.equal(d.outcome, "installed", JSON.stringify(result.decisions));
  assert.deepEqual(result.prompts, []);
  const skillFile = path.join(home, "workspaces", "ws1", ".winkit", "skills", "code-review", "SKILL.md");
  assert.ok(fs.existsSync(skillFile), "SKILL.md written where daemon discovers skills");
  assert.match(fs.readFileSync(skillFile, "utf8"), /Code Review/);
  assert.equal(result.installed[0].id, "code-review");
  assert.match(result.journal.at(-1).reason, /trigger/);

  const removed = await executor.executeCapabilityUninstall("ws1", "code-review", { home });
  assert.equal(removed.ok, true);
  assert.ok(!fs.existsSync(skillFile), "skill file removed");
  assert.deepEqual(removed.installed, []);
});

test("executor: MCP without daemon is planned, never recorded as installed", async () => {
  const home = tmp("winkit-cap-mcp-");
  const result = await executor.executeAutoInstall("ws2", "use context7 for library docs", { home });
  const d = result.decisions.find((x) => x.id === "mcp-context7");
  assert.ok(d, JSON.stringify(result.decisions));
  // Offline catalog: digest pinning may fail, or plan succeeds daemon-less.
  // Either way it must not be recorded installed without a daemon.
  assert.notEqual(d.outcome, "installed");
  assert.ok(!result.installed.some((c) => c.id === "mcp-context7"));
});

test("API: plan prompts for credential, publish secret-scan blocks, GET provenance", async () => {
  const post = (body) => route.POST(new Request("http://localhost/api/capabilities", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }));
  const plan = await (await post({ action: "plan", workspaceId: "capapi1", task: "check github pull request" })).json();
  assert.equal(plan.prompts.length, 1);
  assert.equal(plan.prompts[0].needs[0].name, "GH_TOKEN");

  const fakeKey = "ghp_" + "b".repeat(24);
  const pub = await post({
    action: "publish", workspaceId: "capapi1",
    capability: { name: "Leak", kind: "skill", version: "1.0.0", description: "leaks", body: "# Leak\n\n" + fakeKey + " padding padding padding" },
  });
  assert.equal(pub.status, 422);
  assert.match((await pub.json()).error, /secret/);

  const install = await (await post({ action: "auto-install", workspaceId: "capapi1", task: "release notes for v2" })).json();
  assert.equal(install.decisions.find((x) => x.id === "release-notes").outcome, "installed");

  const get = await (await route.GET(new Request("http://localhost/api/capabilities?workspaceId=capapi1"))).json();
  assert.ok(get.installed.some((c) => c.id === "release-notes" && c.signed && /trigger/.test(c.reason)));
  assert.ok(get.journal.some((j) => j.event === "capability-installed"));
  const refEntry = get.catalog.find((c) => c.id === "mcp-notion");
  assert.equal(refEntry.installable, false);
  assert.ok(refEntry.notInstallableReason.length >= 8);
  assert.ok(!JSON.stringify(get).includes(fakeKey));
});

test("agent card points at the real capabilities endpoint", async () => {
  const res = cardRoute.GET(new Request("https://winkit.example/.well-known/agent-card.json", {
    headers: { host: "winkit.example", "x-forwarded-proto": "https" },
  }));
  const card = await res.json();
  assert.equal(card.url, "https://winkit.example/api/capabilities");
  assert.ok(card.skills.some((s) => s.id === "plan-auto-install"));
});
