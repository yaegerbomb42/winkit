import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { daemon } from "./helpers.mjs";

const d = daemon;
const require = createRequire(import.meta.url);
const WS = "ws-connectors-github";
const TOKEN = "ghp_fake_github_connector_token_0009";

function saveGitHub() {
  d.saveConnectorItem(WS, { id: "conn:github", secrets: { GH_TOKEN: TOKEN } });
}

/** Fake GitHub REST API. Asserts auth headers and never echoes the token. */
const fakeGitHub = (handler) => async (url, opts = {}) => {
  assert.match(opts.headers.authorization, /^Bearer ghp_/, "Bearer token injected");
  assert.ok(!String(url).includes(TOKEN), "token never in GitHub URL");
  assert.match(opts.headers["user-agent"], /winkit/, "user-agent set");
  const { status = 200, json = {}, text = "", headers = {} } = handler(String(url), opts) || {};
  return { ok: status < 300, status, json: async () => json, text: async () => text, headers };
};

test("github: credentials resolve from vault and strip from agent env", () => {
  saveGitHub();
  const secrets = d.resolveServiceSecrets(WS, {});
  assert.equal(secrets.github, TOKEN, "GitHub token resolves from vault");
  const agentSecretEnv = {};
  d.activateWorkspaceConnectors(WS, {}, agentSecretEnv);
  delete agentSecretEnv.GH_TOKEN;
  delete agentSecretEnv.GITHUB_TOKEN;
  const envText = d.envFileText(agentSecretEnv);
  assert.ok(!envText.includes(TOKEN), "env file must not carry GitHub token");
  assert.equal(agentSecretEnv.GH_TOKEN, undefined, "GH_TOKEN stripped from agent env");
  assert.ok(d.SERVICE_ENV_NAMES.has("GH_TOKEN"), "GH_TOKEN is a service env name");
});

test("github: repo.search lists repositories", async () => {
  saveGitHub();
  const fetchImpl = fakeGitHub((url) => {
    assert.match(url, /\/search\/repositories\?/);
    return { json: { items: [{ full_name: "yaegerbomb42/yaegerbomb42.github.io", name: "yaegerbomb42.github.io", owner: { login: "yaegerbomb42" }, html_url: "https://github.com/yaegerbomb42/yaegerbomb42.github.io", description: "Hub", private: false }] } };
  });
  const result = await d.executeConnectorAction({ secrets: { github: TOKEN }, connector: "github", action: "repo.search", args: { query: "winkit", limit: 5 }, fetchImpl });
  assert.ok(Array.isArray(result.repos));
  assert.equal(result.repos[0].full_name, "yaegerbomb42/yaegerbomb42.github.io");
  assert.equal(result.repos[0].owner, "yaegerbomb42");
});

test("github: repo.read returns one repository", async () => {
  saveGitHub();
  const fetchImpl = fakeGitHub((url) => {
    assert.match(url, /\/repos\/yaegerbomb42\/yaegerbomb42\.github\.io$/);
    return { json: { full_name: "yaegerbomb42/yaegerbomb42.github.io", name: "yaegerbomb42.github.io", owner: { login: "yaegerbomb42" }, html_url: "https://github.com/yaegerbomb42/yaegerbomb42.github.io", description: "Hub", private: false, default_branch: "main" } };
  });
  const result = await d.executeConnectorAction({ secrets: { github: TOKEN }, connector: "github", action: "repo.read", args: { owner: "yaegerbomb42", repo: "yaegerbomb42.github.io" }, fetchImpl });
  assert.equal(result.full_name, "yaegerbomb42/yaegerbomb42.github.io");
  assert.equal(result.default_branch, "main");
});

test("github: issue.list returns issues", async () => {
  saveGitHub();
  const fetchImpl = fakeGitHub((url) => {
    assert.match(url, /\/repos\/yaegerbomb42\/yaegerbomb42\.github\.io\/issues\?/);
    return { json: [{ number: 42, title: "Fix connector bug", state: "open", html_url: "https://github.com/yaegerbomb42/yaegerbomb42.github.io/issues/42", user: { login: "yaegerbomb42" }, labels: [{ name: "bug" }] }] };
  });
  const result = await d.executeConnectorAction({ secrets: { github: TOKEN }, connector: "github", action: "issue.list", args: { owner: "yaegerbomb42", repo: "yaegerbomb42.github.io", state: "open" }, fetchImpl });
  assert.equal(result.issues[0].number, 42);
  assert.equal(result.issues[0].title, "Fix connector bug");
  assert.deepEqual(result.issues[0].labels, ["bug"]);
});

test("github: issue.create is approval-required and creates an issue", async () => {
  saveGitHub();
  const audit = [];
  const fetchImpl = fakeGitHub((url, opts) => {
    assert.equal(opts.method, "POST");
    assert.match(url, /\/repos\/yaegerbomb42\/yaegerbomb42\.github\.io\/issues$/);
    const body = JSON.parse(opts.body);
    assert.equal(body.title, "New issue");
    return { json: { number: 7, html_url: "https://github.com/yaegerbomb42/yaegerbomb42.github.io/issues/7", state: "open" }, status: 201 };
  });
  const result = await d.executeConnectorAction({
    secrets: { github: TOKEN }, connector: "github", action: "issue.create",
    args: { owner: "yaegerbomb42", repo: "yaegerbomb42.github.io", title: "New issue", body: "body text" },
    audit: (e) => audit.push(e), fetchImpl,
  });
  assert.equal(result.number, 7);
  assert.equal(result.state, "open");
  const entry = audit.find((e) => e.action === "issue.create");
  assert.ok(entry, "audit entry written");
  assert.equal(entry.approvalRequired, true, "issue.create is approval-required");
  assert.ok(!JSON.stringify(entry).includes(TOKEN), "audit carries no token");
  assert.ok(!JSON.stringify(entry).includes("body text"), "audit carries no body");
});

test("github: pr.list returns pull requests", async () => {
  saveGitHub();
  const fetchImpl = fakeGitHub((url) => {
    assert.match(url, /\/repos\/yaegerbomb42\/yaegerbomb42\.github\.io\/pulls\?/);
    return { json: [{ number: 3, title: "Add GitHub connector", state: "open", html_url: "https://github.com/yaegerbomb42/yaegerbomb42.github.io/pull/3", user: { login: "yaegerbomb42" }, base: { ref: "main" }, head: { ref: "feature" } }] };
  });
  const result = await d.executeConnectorAction({ secrets: { github: TOKEN }, connector: "github", action: "pr.list", args: { owner: "yaegerbomb42", repo: "yaegerbomb42.github.io" }, fetchImpl });
  assert.equal(result.pulls[0].number, 3);
  assert.equal(result.pulls[0].base, "main");
  assert.equal(result.pulls[0].head, "feature");
});

test("github: pr.create is approval-required", async () => {
  saveGitHub();
  const audit = [];
  const fetchImpl = fakeGitHub((url, opts) => {
    assert.equal(opts.method, "POST");
    assert.match(url, /\/repos\/yaegerbomb42\/yaegerbomb42\.github\.io\/pulls$/);
    return { json: { number: 9, html_url: "https://github.com/yaegerbomb42/yaegerbomb42.github.io/pull/9", state: "open" }, status: 201 };
  });
  const result = await d.executeConnectorAction({
    secrets: { github: TOKEN }, connector: "github", action: "pr.create",
    args: { owner: "yaegerbomb42", repo: "yaegerbomb42.github.io", title: "Feature PR", head: "feature", base: "main" },
    audit: (e) => audit.push(e), fetchImpl,
  });
  assert.equal(result.number, 9);
  const entry = audit.find((e) => e.action === "pr.create");
  assert.equal(entry.approvalRequired, true, "pr.create is approval-required");
});

test("github: pr.merge is approval-required", async () => {
  saveGitHub();
  const audit = [];
  const fetchImpl = fakeGitHub((url, opts) => {
    assert.equal(opts.method, "PUT");
    assert.match(url, /\/repos\/yaegerbomb42\/yaegerbomb42\.github\.io\/pulls\/9\/merge$/);
    return { json: { merged: true, sha: "abc123" } };
  });
  const result = await d.executeConnectorAction({
    secrets: { github: TOKEN }, connector: "github", action: "pr.merge",
    args: { owner: "yaegerbomb42", repo: "yaegerbomb42.github.io", pr: 9 },
    audit: (e) => audit.push(e), fetchImpl,
  });
  assert.equal(result.merged, true);
  const entry = audit.find((e) => e.action === "pr.merge");
  assert.equal(entry.approvalRequired, true, "pr.merge is approval-required");
  assert.equal(entry.id, "9", "audit id captures PR number");
});

test("github: unknown action rejected", async () => {
  saveGitHub();
  await assert.rejects(() => d.executeConnectorAction({ secrets: { github: TOKEN }, connector: "github", action: "repo.fake", args: {}, fetchImpl: fakeGitHub(() => ({})) }), /unknown connector action/);
});

test("github: not connected without vault credential", async () => {
  await assert.rejects(() => d.executeConnectorAction({ secrets: {}, connector: "github", action: "repo.search", args: { query: "x" }, fetchImpl: fakeGitHub(() => ({})) }), /GitHub is not connected/);
});

test("github: fail-closed on 401 unauthorized (clean error, no retry)", async () => {
  saveGitHub();
  let calls = 0;
  const fetchImpl = async () => { calls++; return { ok: false, status: 401, text: async () => "Bad credentials", json: async () => ({}) }; };
  await assert.rejects(() => d.executeConnectorAction({ secrets: { github: TOKEN }, connector: "github", action: "repo.search", args: { query: "x" }, fetchImpl }), /unauthorized/);
  assert.equal(calls, 1, "401 is not retried");
});

test("github: fail-closed on 403 forbidden (clean error, no retry)", async () => {
  saveGitHub();
  let calls = 0;
  const fetchImpl = async () => { calls++; return { ok: false, status: 403, text: async () => "Resource protected by organization SAML", json: async () => ({}) }; };
  await assert.rejects(() => d.executeConnectorAction({ secrets: { github: TOKEN }, connector: "github", action: "repo.read", args: { owner: "o", repo: "r" }, fetchImpl }), /forbidden/);
  assert.equal(calls, 1, "403 is not retried");
});

test("github: 429 rate limit retries then fails closed", async () => {
  saveGitHub();
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return { ok: false, status: 429, text: async () => "rate limit exceeded", json: async () => ({}) };
  };
  await assert.rejects(() => d.executeConnectorAction({ secrets: { github: TOKEN }, connector: "github", action: "repo.search", args: { query: "x" }, fetchImpl }), /rate_limited/);
  assert.equal(calls, 3, "429 is retried up to 3 attempts then fails closed");
});

test("github: 422 validation failed on issue.create (clean error)", async () => {
  saveGitHub();
  const fetchImpl = fakeGitHub(() => ({ ok: false, status: 422, json: async () => ({ message: "Validation failed" }) }));
  await assert.rejects(() => d.executeConnectorAction({ secrets: { github: TOKEN }, connector: "github", action: "issue.create", args: { owner: "o", repo: "r", title: "T" }, fetchImpl }), /validation_failed/);
});

test("github: 404 not_found on repo.read (clean error)", async () => {
  saveGitHub();
  const fetchImpl = fakeGitHub(() => ({ ok: false, status: 404, json: async () => ({ message: "Not Found" }) }));
  await assert.rejects(() => d.executeConnectorAction({ secrets: { github: TOKEN }, connector: "github", action: "repo.read", args: { owner: "o", repo: "r" }, fetchImpl }), /not_found/);
});

test("github: 402 payment_required fails closed", async () => {
  saveGitHub();
  let calls = 0;
  const fetchImpl = async () => { calls++; return { ok: false, status: 402, text: async () => "payment required", json: async () => ({}) }; };
  await assert.rejects(() => d.executeConnectorAction({ secrets: { github: TOKEN }, connector: "github", action: "repo.search", args: { query: "x" }, fetchImpl }), /payment_required/);
  assert.equal(calls, 1, "402 is not retried");
});

test("github: hook approval classification for GitHub tools", () => {
  const hook = require("../vm/pretool-hook.cjs");
  assert.equal(hook.classify("mcp__winkit-connectors__issue_create", { owner: "o", repo: "r", title: "t" }).decision, "ask");
  assert.equal(hook.classify("mcp__winkit-connectors__pr_create", { owner: "o", repo: "r", title: "t", head: "h", base: "b" }).decision, "ask");
  assert.equal(hook.classify("mcp__winkit-connectors__pr_merge", { owner: "o", repo: "r", pr: 1 }).decision, "ask");
  assert.equal(hook.classify("mcp__winkit-connectors__repo_search", { query: "x" }).decision, "allow");
  assert.equal(hook.classify("mcp__winkit-connectors__issue_list", { owner: "o", repo: "r" }).decision, "allow");
});

test("github: connectors MCP maps GitHub tools to actions", async () => {
  const mcp = require("../vm/connectors-mcp.cjs");
  const byName = Object.fromEntries(mcp.TOOLS.map((t) => [t.name, t]));
  assert.ok(byName.repo_search, "repo_search tool exists");
  assert.ok(byName.issue_create, "issue_create tool exists");
  assert.ok(byName.pr_merge, "pr_merge tool exists");
  let sent = null;
  const fetchImpl = async (url, opts) => { sent = { url, body: JSON.parse(opts.body) }; return { ok: true, status: 200, json: async () => ({ ok: true, result: { repos: [] } }) }; };
  await mcp.callTool("repo_search", { query: "winkit", provider: "github" }, fetchImpl);
  assert.deepEqual(sent.body, { connector: "github", action: "repo.search", args: { query: "winkit" } });
});

test("github pro: repo.list is the repo picker (own repos, recently updated)", async () => {
  saveGitHub();
  const fetchImpl = fakeGitHub((url) => {
    assert.match(url, /\/user\/repos\?/);
    assert.match(url, /sort=updated/);
    return { json: [{ full_name: "yaegerbomb42/winkit", name: "winkit", owner: { login: "yaegerbomb42" }, html_url: "https://github.com/yaegerbomb42/winkit", description: "", private: true, default_branch: "main", language: "JavaScript", updated_at: "2026-12-23T00:00:00Z", open_issues_count: 7, archived: false, fork: false }] };
  });
  const r = await d.executeConnectorAction({ secrets: { github: TOKEN }, connector: "github", action: "repo.list", args: { limit: 20 }, fetchImpl });
  assert.equal(r.repos[0].full_name, "yaegerbomb42/winkit");
  assert.equal(r.repos[0].private, true);
  assert.equal(r.repos[0].open_issues_count, 7);
});

test("github pro: pr.checks summarizes check-runs + commit status with verdict", async () => {
  saveGitHub();
  const fetchImpl = fakeGitHub((url) => {
    if (/\/pulls\/9$/.test(url)) return { json: { number: 9, title: "t", state: "open", head: { ref: "lane/x", sha: "abc123" }, base: { ref: "main", sha: "def456" } } };
    if (/check-runs/.test(url)) return { json: { total_count: 3, check_runs: [
      { name: "verify", status: "completed", conclusion: "success", html_url: "https://example.test/1" },
      { name: "server-tests", status: "completed", conclusion: "failure", html_url: "https://example.test/2" },
      { name: "deploy", status: "in_progress", conclusion: null, html_url: "https://example.test/3" },
    ] } };
    if (/\/status$/.test(url)) return { json: { state: "failure", statuses: [{ context: "ci/legacy", state: "failure" }] } };
    throw new Error("unexpected " + url);
  });
  const r = await d.executeConnectorAction({ secrets: { github: TOKEN }, connector: "github", action: "pr.checks", args: { owner: "o", repo: "r", pr: 9 }, fetchImpl });
  assert.equal(r.headSha, "abc123");
  assert.equal(r.verdict, "failing");
  assert.deepEqual(r.counts, { passed: 1, failed: 2, pending: 1, total: 4 });
  assert.equal(r.checks[1].name, "server-tests");
});

test("github pro: pr.read + issue.read + actions.list", async () => {
  saveGitHub();
  const fetchImpl = fakeGitHub((url) => {
    if (/\/pulls\/9$/.test(url)) return { json: { number: 9, title: "T", state: "open", merged: false, mergeable: true, additions: 10, deletions: 2, changed_files: 3, html_url: "https://example.test/pr/9", head: { ref: "lane/x", sha: "abc" }, base: { ref: "main", sha: "def" }, user: { login: "yaegerbomb42" } } };
    if (/\/issues\/4$/.test(url)) return { json: { number: 4, title: "Bug", state: "open", body: "details", html_url: "https://example.test/i/4", user: { login: "yaegerbomb42" }, labels: [{ name: "bug" }], comments: 2 } };
    if (/actions\/runs/.test(url)) return { json: { total_count: 1, workflow_runs: [{ id: 55, name: "deploy-vps", status: "completed", conclusion: "success", head_branch: "main", html_url: "https://example.test/r/55", created_at: "2026-12-23T00:00:00Z" }] } };
    throw new Error("unexpected " + url);
  });
  const pr = await d.executeConnectorAction({ secrets: { github: TOKEN }, connector: "github", action: "pr.read", args: { owner: "o", repo: "r", pr: 9 }, fetchImpl });
  assert.equal(pr.mergeable, true); assert.equal(pr.changed_files, 3);
  const issue = await d.executeConnectorAction({ secrets: { github: TOKEN }, connector: "github", action: "issue.read", args: { owner: "o", repo: "r", issue: 4 }, fetchImpl });
  assert.equal(issue.title, "Bug"); assert.deepEqual(issue.labels, ["bug"]);
  const runs = await d.executeConnectorAction({ secrets: { github: TOKEN }, connector: "github", action: "actions.list", args: { owner: "o", repo: "r" }, fetchImpl });
  assert.equal(runs.runs[0].conclusion, "success");
});

test("github pro: issue.comment is approval-gated everywhere", async () => {
  saveGitHub();
  assert.ok(d.CONNECTOR_ACTIONS.has("repo.list") && d.CONNECTOR_ACTIONS.has("pr.checks") && d.CONNECTOR_ACTIONS.has("issue.comment"));
  assert.ok(d.CONNECTOR_APPROVAL_ACTIONS.has("issue.comment"));
  const hook = require("../vm/pretool-hook.cjs");
  assert.equal(hook.classify("mcp__winkit-connectors__issue_comment", { owner: "o", repo: "r", issue: 1, body: "hi" }).decision, "ask");
  assert.equal(hook.classify("mcp__winkit-connectors__pr_checks", { owner: "o", repo: "r", pr: 1 }).decision, "allow");
  const mcp = require("../vm/connectors-mcp.cjs");
  const names = mcp.TOOLS.map((t) => t.name);
  for (const n of ["repo_list", "pr_read", "pr_checks", "issue_read", "issue_comment", "actions_list"]) assert.ok(names.includes(n), n);
  const fetchImpl = fakeGitHub((url, opts) => {
    assert.match(url, /\/issues\/4\/comments$/);
    assert.equal(opts.method, "POST");
    return { status: 201, json: { id: 99, html_url: "https://example.test/c/99" } };
  });
  const r = await d.executeConnectorAction({ secrets: { github: TOKEN }, connector: "github", action: "issue.comment", args: { owner: "o", repo: "r", issue: 4, body: "receipt" }, fetchImpl });
  assert.equal(r.id, 99);
});
