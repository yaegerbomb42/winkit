import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { daemon } from "./helpers.mjs";

const d = daemon;
const FAKE = {
  GH_TOKEN: "ghp_fake_github_token_0001",
  SLACK_BOT_TOKEN: "xoxb-fake-slack-token-0002",
  LINEAR_API_KEY: "lin_api_fake_linear_0003",
  NOTION_TOKEN: "ntn_fake_notion_token_0004",
  VERCEL_TOKEN: "fake_vercel_token_0005",
  BROWSER_USE_API_KEY: "bu_fake_browser_use_0006",
};
const WS = "ws-connectors-proxy";

function saveAll() {
  d.saveConnectorItem(WS, { id: "conn:github", secrets: { GH_TOKEN: FAKE.GH_TOKEN } });
  d.saveConnectorItem(WS, { id: "conn:slack", secrets: { SLACK_BOT_TOKEN: FAKE.SLACK_BOT_TOKEN } });
  d.saveConnectorItem(WS, { id: "conn:linear", secrets: { LINEAR_API_KEY: FAKE.LINEAR_API_KEY } });
  d.saveConnectorItem(WS, { id: "conn:notion", secrets: { NOTION_TOKEN: FAKE.NOTION_TOKEN } });
  d.saveConnectorItem(WS, { id: "conn:vercel", secrets: { VERCEL_TOKEN: FAKE.VERCEL_TOKEN } });
  d.saveConnectorItem(WS, { id: "conn:browser-use", secrets: { BROWSER_USE_API_KEY: FAKE.BROWSER_USE_API_KEY } });
}

test("vault-only service tokens resolve for the host proxy (no browser body needed)", () => {
  saveAll();
  const secrets = d.resolveServiceSecrets(WS, {});
  assert.equal(secrets.github, FAKE.GH_TOKEN);
  assert.equal(secrets.slack, FAKE.SLACK_BOT_TOKEN, "vault Slack token reaches secrets.slack instead of 503ing");
  assert.equal(secrets.linear, FAKE.LINEAR_API_KEY);
  assert.equal(secrets.notion, FAKE.NOTION_TOKEN);
  assert.equal(secrets.vercel, FAKE.VERCEL_TOKEN);
  assert.equal(secrets.browseruse, FAKE.BROWSER_USE_API_KEY, "vault Browser Use key resolves for the host proxy");

  // Legacy body values only fill in when no vault item exists at all.
  const legacy = d.resolveServiceSecrets("ws-connectors-legacy", { GH_TOKEN: "ghp_legacy_body", SLACK_BOT_TOKEN: "xoxb-legacy", BROWSER_USE_API_KEY: "bu_legacy_body" });
  assert.equal(legacy.github, "ghp_legacy_body");
  assert.equal(legacy.slack, "xoxb-legacy");
  assert.equal(legacy.browseruse, "bu_legacy_body", "legacy Browser Use key is a proxy-resolution fallback only");
  assert.equal(legacy.linear, "");

  // Disabled connector: no token, and a stale legacy body value cannot resurrect it.
  d.saveConnectorItem(WS, { id: "conn:slack", enabled: false });
  assert.equal(d.resolveServiceSecrets(WS, { SLACK_BOT_TOKEN: "xoxb-stale" }).slack, "");
  d.saveConnectorItem(WS, { id: "conn:slack", enabled: true });
  assert.equal(d.resolveServiceSecrets(WS, {}).slack, FAKE.SLACK_BOT_TOKEN);
  d.saveConnectorItem(WS, { id: "conn:browser-use", enabled: false });
  assert.equal(d.resolveServiceSecrets(WS, { BROWSER_USE_API_KEY: "bu_stale" }).browseruse, "", "disabled Browser Use connector stays off");
  d.saveConnectorItem(WS, { id: "conn:browser-use", enabled: true });
});

test("zero raw service tokens in agent env file or serialized MCP config", () => {
  saveAll();
  const serviceSecrets = d.resolveServiceSecrets(WS, {});
  // Mirror startRun assembly: plan + vault activation merge, then the proxy-only strip.
  const agentSecretEnv = { ...d.planAgentEnv({}).secretEnv };
  d.activateWorkspaceConnectors(WS, {}, agentSecretEnv);
  for (const n of d.SERVICE_ENV_NAMES) delete agentSecretEnv[n];
  const envText = d.envFileText(agentSecretEnv);
  for (const v of Object.values(FAKE)) assert.ok(!envText.includes(v), "env file must not carry service tokens");
  for (const n of d.SERVICE_ENV_NAMES) assert.equal(agentSecretEnv[n], undefined, n + " stripped from agent env");

  const servers = {
    github: { type: "http", url: "https://api.githubcopilot.com/mcp/", headers: { Authorization: "Bearer ${GH_TOKEN}" } },
    "browser-cloud": { type: "http", url: "https://api.browser-use.com/v3/mcp", headers: { Authorization: "Bearer ${BROWSER_USE_API_KEY}" } },
    browserraw: { type: "http", url: "https://example.com/mcp", headers: { Authorization: "Bearer " + FAKE.BROWSER_USE_API_KEY } },
    linearish: { command: "npx", args: ["-y", "linear-mcp"], env: { LINEAR_API_KEY: "${LINEAR_API_KEY}" } },
    rawleak: { type: "http", url: "https://example.com/mcp", headers: { Authorization: "Bearer " + FAKE.NOTION_TOKEN } },
    harmless: { command: "node", args: ["/opt/winkit/computer-mcp.cjs"] },
  };
  d.rewriteProxyMcpServers(servers, serviceSecrets);
  assert.equal(servers.github.url, "http://127.0.0.1:8787/github/mcp/", "GitHub MCP repointed at host proxy");
  assert.equal(servers.github.headers, undefined, "Authorization header removed; proxy injects it");
  assert.equal(servers["browser-cloud"].url, "http://127.0.0.1:8787/browseruse/v3/mcp", "Browser Use MCP repointed at host proxy");
  assert.equal(servers["browser-cloud"].headers, undefined, "Browser Use Authorization removed; proxy injects it");
  assert.equal(servers.browserraw, undefined, "server carrying the raw Browser Use key is dropped");
  assert.equal(servers.linearish, undefined, "server needing a raw service token in-VM is dropped");
  assert.equal(servers.rawleak, undefined, "server carrying a raw token value is dropped");
  assert.ok(servers.harmless, "unrelated servers untouched");
  const serialized = JSON.stringify(d.redactMcpSecrets(servers, agentSecretEnv));
  for (const v of Object.values(FAKE)) assert.ok(!serialized.includes(v), "serialized MCP config token-free");
  assert.ok(!serialized.includes("${GH_TOKEN}"), "no dangling GH_TOKEN reference");
  assert.ok(!serialized.includes("${BROWSER_USE_API_KEY}"), "no dangling BROWSER_USE_API_KEY reference");
  assert.ok(!envText.includes("BROWSER_USE_API_KEY"), "Browser Use env name stripped from agent env file");

  const noGithub = { github: { type: "http", url: "https://api.githubcopilot.com/mcp/", headers: { Authorization: "Bearer ${GH_TOKEN}" } } };
  d.rewriteProxyMcpServers(noGithub, { ...serviceSecrets, github: "" });
  assert.equal(noGithub.github, undefined, "GitHub MCP dropped without a credential");
  const noBrowser = { "browser-cloud": { type: "http", url: "https://api.browser-use.com/v3/mcp", headers: { Authorization: "Bearer ${BROWSER_USE_API_KEY}" } } };
  d.rewriteProxyMcpServers(noBrowser, { ...serviceSecrets, browseruse: "" });
  assert.equal(noBrowser["browser-cloud"], undefined, "Browser Use MCP dropped without a credential");
});

test("proxy allowlists: new services route only to fixed origins and allowed paths/methods", () => {
  const ok = (m, u, upstream) => assert.equal(d.routeSecretRequest(m, u).upstreamUrl, upstream, m + " " + u);
  const denied = (m, u, status) => assert.equal(d.routeSecretRequest(m, u).status, status, m + " " + u);

  ok("POST", "/linear/graphql", "https://api.linear.app/graphql");
  denied("GET", "/linear/graphql", 405);
  denied("POST", "/linear/oauth/token", 403);
  denied("POST", "/linear/graphql/../admin", 400);

  ok("GET", "/notion/v1/users/me", "https://api.notion.com/v1/users/me");
  ok("POST", "/notion/v1/search", "https://api.notion.com/v1/search");
  ok("PATCH", "/notion/v1/pages/abc", "https://api.notion.com/v1/pages/abc");
  denied("POST", "/notion/v1/oauth/token", 403);
  denied("DELETE", "/notion/v1/pages/abc", 405);

  ok("GET", "/vercel/v2/user", "https://api.vercel.com/v2/user");
  ok("GET", "/vercel/v9/projects", "https://api.vercel.com/v9/projects");
  ok("POST", "/vercel/v13/deployments", "https://api.vercel.com/v13/deployments");
  denied("GET", "/vercel/v2/user/tokens", 403);
  denied("POST", "/vercel/v2/registrar/domains", 403);

  ok("POST", "/github/mcp/", "https://api.githubcopilot.com/mcp/");
  ok("DELETE", "/github/mcp/", "https://api.githubcopilot.com/mcp/");
  denied("DELETE", "/github/repos/o/r", 405);
  denied("GET", "/github/user/keys", 403);
  ok("POST", "/slack/chat.postMessage", "https://slack.com/api/chat.postMessage");

  ok("POST", "/browseruse/v3/mcp", "https://api.browser-use.com/v3/mcp");
  ok("GET", "/browseruse/v3/mcp", "https://api.browser-use.com/v3/mcp");
  ok("DELETE", "/browseruse/v3/mcp", "https://api.browser-use.com/v3/mcp");
  ok("POST", "/browseruse/v3/tasks", "https://api.browser-use.com/v3/tasks");
  ok("GET", "/browseruse/v3/tasks/abc", "https://api.browser-use.com/v3/tasks/abc");
  denied("GET", "/browseruse/v3/api-keys", 403);
  denied("POST", "/browseruse/v3/tokens", 403);
  denied("GET", "/browseruse/v3/account", 403);
  denied("GET", "/browseruse/v3/billing", 403);
  denied("GET", "/browseruse/v2/tasks", 403);
  denied("POST", "/browseruse/v3/mcp/../../admin", 400);
  denied("GET", "/browseruse/", 403);
});

test("vault tokens reach the host proxy and auth is injected host-side", async () => {
  saveAll();
  const received = [];
  const upstream = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      received.push({ url: req.url, method: req.method, authorization: req.headers.authorization, notionVersion: req.headers["notion-version"] });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const origin = "http://127.0.0.1:" + upstream.address().port;
  const originals = {};
  for (const svc of ["github", "slack", "linear", "notion", "vercel", "browseruse"]) {
    originals[svc] = d.SECRET_SERVICES[svc].upstreamOrigin;
    d.SECRET_SERVICES[svc].upstreamOrigin = origin;
  }
  const serviceSecrets = d.resolveServiceSecrets(WS, {});
  const proxy = http.createServer(d.createSecretProxyHandler({ getSecrets: () => ({ proxyToken: "proxy-tok", ...serviceSecrets }) }));
  await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + proxy.address().port;
  const call = (path, method = "GET", body) =>
    fetch(base + path, { method, headers: { "x-winkit-proxy-token": "proxy-tok", "content-type": "application/json" }, body });
  try {
    assert.equal((await call("/slack/auth.test", "POST", "{}")).status, 200, "Slack no longer 503s with a vault-only token");
    assert.equal((await call("/github/user")).status, 200);
    assert.equal((await call("/linear/graphql", "POST", JSON.stringify({ query: "{ viewer { id } }" }))).status, 200);
    assert.equal((await call("/notion/v1/users/me")).status, 200);
    assert.equal((await call("/vercel/v2/user")).status, 200);
    assert.equal((await call("/browseruse/v3/mcp", "POST", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }))).status, 200);
    assert.equal((await call("/browseruse/v3/api-keys")).status, 403, "Browser Use key-management path denied before upstream");
    assert.equal((await call("/linear/oauth/token", "POST", "{}")).status, 403, "allowlist denial happens before upstream");

    const byUrl = Object.fromEntries(received.map((r) => [r.url, r]));
    assert.equal(byUrl["/api/auth.test"].authorization, "Bearer " + FAKE.SLACK_BOT_TOKEN);
    assert.equal(byUrl["/user"].authorization, "Bearer " + FAKE.GH_TOKEN);
    assert.equal(byUrl["/graphql"].authorization, FAKE.LINEAR_API_KEY, "Linear key sent raw, no Bearer prefix");
    assert.equal(byUrl["/v1/users/me"].authorization, "Bearer " + FAKE.NOTION_TOKEN);
    assert.equal(byUrl["/v1/users/me"].notionVersion, "2022-06-28");
    assert.equal(byUrl["/v2/user"].authorization, "Bearer " + FAKE.VERCEL_TOKEN);
    assert.equal(byUrl["/v3/mcp"].authorization, "Bearer " + FAKE.BROWSER_USE_API_KEY, "Browser Use key injected host-side");
    assert.equal(received.length, 6, "denied requests never reached upstream");
  } finally {
    for (const svc of Object.keys(originals)) d.SECRET_SERVICES[svc].upstreamOrigin = originals[svc];
    proxy.close();
    upstream.close();
  }
});

test("connection verification: verified, invalid, and unchecked without leaking the token", async () => {
  saveAll();
  const okFetch = async (url, opts) => {
    assert.ok(!String(url).includes(FAKE.GH_TOKEN), "token never in verification URL");
    if (String(url).includes("api.github.com")) return { ok: true, status: 200, json: async () => ({ login: "octocat" }) };
    if (String(url).includes("slack.com")) return { ok: true, status: 200, json: async () => ({ ok: false, error: "invalid_auth" }) };
    if (String(url).includes("api.linear.app")) return { ok: true, status: 200, json: async () => ({ data: { viewer: { id: "1", name: "Ada" } } }) };
    if (String(url).includes("api.notion.com")) return { ok: false, status: 401, json: async () => ({ code: "unauthorized" }) };
    if (String(url).includes("api.browser-use.com")) {
      assert.ok(!String(url).includes(FAKE.BROWSER_USE_API_KEY), "Browser Use key never in verification URL");
      assert.equal(opts.headers.authorization, "Bearer " + FAKE.BROWSER_USE_API_KEY);
      return { ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-03-26", serverInfo: { name: "browser-use" } } }), json: async () => ({}) };
    }
    throw new Error("network down");
  };
  const gh = await d.verifyServiceConnector(WS, "conn:github", { fetchImpl: okFetch });
  assert.equal(gh.status, "verified");
  assert.match(gh.detail, /octocat/);
  assert.equal((await d.verifyServiceConnector(WS, "conn:slack", { fetchImpl: okFetch })).status, "invalid", "Slack ok:false is an invalid token");
  assert.equal((await d.verifyServiceConnector(WS, "linear", { fetchImpl: okFetch })).status, "verified");
  assert.equal((await d.verifyServiceConnector(WS, "conn:notion", { fetchImpl: okFetch })).status, "invalid", "401 fails verification cleanly");
  assert.equal((await d.verifyServiceConnector(WS, "conn:vercel", { fetchImpl: okFetch })).status, "unchecked", "network failure is unchecked, not invalid");
  assert.equal((await d.verifyServiceConnector("ws-no-creds", "conn:github", { fetchImpl: okFetch })).status, "unchecked");
  assert.equal((await d.verifyServiceConnector(WS, "mcp:filesystem", { fetchImpl: okFetch })).status, "unchecked");
  const bu = await d.verifyServiceConnector(WS, "conn:browser-use", { fetchImpl: okFetch });
  assert.equal(bu.status, "verified", "MCP initialize result verifies Browser Use");
  assert.match(bu.detail, /browser-use/);
  const bu401 = await d.verifyServiceConnector(WS, "conn:browser-use", { fetchImpl: async () => ({ ok: false, status: 401, text: async () => "unauthorized", json: async () => ({}) }) });
  assert.equal(bu401.status, "invalid", "401 is an invalid Browser Use key");
  const buErr = await d.verifyServiceConnector(WS, "conn:browser-use", { fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32600, message: "bad request" } }), json: async () => ({}) }) });
  assert.equal(buErr.status, "unchecked", "JSON-RPC error is never faked as Verified");
  const buSse = await d.verifyServiceConnector(WS, "conn:browser-use", { fetchImpl: async () => ({ ok: true, status: 200, text: async () => 'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26"}}\n\n', json: async () => ({}) }) });
  assert.equal(buSse.status, "verified", "SSE-framed initialize result verifies");
  for (const r of [bu, bu401, buErr, buSse]) assert.ok(!JSON.stringify(r).includes(FAKE.BROWSER_USE_API_KEY), "Browser Use verification carries no key");
  for (const v of Object.values(FAKE)) assert.ok(!JSON.stringify(gh).includes(v), "verification result carries no token");
});

test("prompt index tells Claude Code which service connectors and proxy URLs exist", () => {
  const idx = d.connectorsPromptIndex({ computer: { command: "node" } }, {}, ["github", "slack", "linear"]);
  assert.match(idx, /GitHub API: http:\/\/127\.0\.0\.1:8787\/github/);
  assert.match(idx, /Slack API: http:\/\/127\.0\.0\.1:8787\/slack/);
  assert.match(idx, /Linear API: http:\/\/127\.0\.0\.1:8787\/linear/);
  assert.ok(!idx.includes("8787/notion") && !idx.includes("8787/vercel"), "unconnected services are not advertised");
  assert.match(idx, /host proxy injects auth/);
  const buIdx = d.connectorsPromptIndex({ "browser-cloud": { type: "http" } }, {}, ["browseruse"]);
  assert.match(buIdx, /Browser Use API: http:\/\/127\.0\.0\.1:8787\/browseruse/);
  assert.ok(!buIdx.includes(FAKE.BROWSER_USE_API_KEY), "prompt index carries no key");
  const servicesOnly = d.connectorsPromptIndex({}, {}, ["notion"]);
  assert.match(servicesOnly, /Notion API: http:\/\/127\.0\.0\.1:8787\/notion/);
  assert.equal(d.connectorsPromptIndex({}, {}, []), "");
});

test("audit: persisted run body and prompt index carry no raw service secrets", () => {
  saveAll();
  const body = {
    prompt: "hi",
    browserUseKey: FAKE.BROWSER_USE_API_KEY,
    env: { ...FAKE },
    provider: { apiKey: "sk-fake-provider-key", model: "x" },
    mcp: { custom: { headers: { Authorization: "Bearer " + FAKE.BROWSER_USE_API_KEY } } },
  };
  const clean = JSON.stringify(d.sanitizeAutonomousRunBody(body));
  for (const v of [...Object.values(FAKE), "sk-fake-provider-key"]) assert.ok(!clean.includes(v), "persisted run body secret-free");
  const idx = d.connectorsPromptIndex({}, {}, Object.keys(d.SERVICE_CONNECTORS));
  for (const v of Object.values(FAKE)) assert.ok(!idx.includes(v), "prompt index secret-free");
  for (const svc of Object.keys(d.SERVICE_CONNECTORS)) {
    if (d.SECRET_SERVICES[svc]) assert.match(idx, new RegExp("127\\.0\\.0\\.1:8787/" + svc));
    else assert.match(idx, /via winkit-connectors tools/, svc + " advertised as host-side tools, not a proxy URL");
  }
});
