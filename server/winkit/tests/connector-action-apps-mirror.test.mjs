import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Mirror audit 2026-12-23 (CEO1 cycle 13:45, queued after #830/#836): the
// server daemon executes host-side connector actions (email/calendar/drive/
// web/repo tools) via POST /connectors/action on the secret proxy, with
// vault credentials, an approval-grant gate on mutations, and a redacted
// audit entry. The apps (local) daemon — James's own compute — had none of
// it: no CONNECTOR_ACTIONS, no executeConnectorAction, and
// createSecretProxyHandler had no /connectors/action route, so every
// winkit-connectors MCP tool call on the local daemon 404s at the proxy
// bridge even though the UI offers the connectors and saves credentials
// (#830). Port is byte-identical server blocks (action sets, google/github/
// caldav/web action bodies, audit entry) spliced around the segments apps
// already carries byte-identical (parseBundle..googleAccessToken,
// tlsLines..imapAction, caldavUrlOk), plus the proxy route + secretHandlerFor
// wiring. DELTA: HonestyLedger/pillar wiring (daemon/runs/wiring.mjs +
// pillar1.mjs) is not in apps yet, so connectorLedgerFor returns null and a
// caller-supplied ledger fails closed instead of dispatching unledgered;
// approval gate + audit are unchanged. Ledger port stays queued.
process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-connector-action-home-"));
const daemon = await import("../../../apps/winkit/public/winkit.mjs");

const TOKEN = "ghp_testtoken_testtoken_testtoken_1234";

function fakeGitHub(handler) {
  return async (url, opts = {}) => {
    assert.match(String(opts.headers && opts.headers.authorization), /^Bearer /, "Bearer token injected host-side");
    assert.ok(!String(url).includes(TOKEN), "token never in GitHub URL");
    const { status = 200, json = {} } = handler(String(url), opts) || {};
    return { ok: status < 300, status, json: async () => json, text: async () => JSON.stringify(json), headers: {} };
  };
}

test("apps connector actions: action sets match server contract", () => {
  assert.ok(daemon.CONNECTOR_ACTIONS.has("email.send"));
  assert.ok(daemon.CONNECTOR_ACTIONS.has("web.fetch"));
  assert.ok(daemon.CONNECTOR_ACTIONS.has("pr.merge"));
  assert.ok(daemon.CONNECTOR_APPROVAL_ACTIONS.has("email.send"));
  assert.ok(daemon.CONNECTOR_APPROVAL_ACTIONS.has("pr.merge"));
  assert.ok(!daemon.CONNECTOR_APPROVAL_ACTIONS.has("web.fetch"), "read-only web tools are not approval-gated");
  assert.ok(!daemon.CONNECTOR_APPROVAL_ACTIONS.has("repo.search"));
});

test("apps connector actions: github repo.search executes host-side with redacted audit", async () => {
  const audits = [];
  const fetchImpl = fakeGitHub((url) => {
    assert.match(url, /\/search\/repositories\?/);
    return { json: { items: [{ full_name: "yaegerbomb42/winkit", name: "winkit", owner: { login: "yaegerbomb42" }, html_url: "https://github.com/yaegerbomb42/winkit", description: "agent", private: false }] } };
  });
  const result = await daemon.executeConnectorAction({
    secrets: { github: TOKEN }, connector: "github", action: "repo.search",
    args: { query: "winkit", limit: 5 }, fetchImpl, audit: (e) => audits.push(e),
  });
  assert.equal(result.repos[0].full_name, "yaegerbomb42/winkit");
  assert.equal(audits.length, 1);
  assert.equal(audits[0].ok, true);
  assert.equal(audits[0].count, 1);
  assert.ok(!JSON.stringify(audits[0]).includes(TOKEN), "audit entry carries no credential");
});

test("apps connector actions: unknown action and unconnected connector fail closed, audited", async () => {
  const audits = [];
  await assert.rejects(
    () => daemon.executeConnectorAction({ secrets: { github: TOKEN }, connector: "github", action: "repo.fake", args: {}, fetchImpl: fakeGitHub(() => ({})), audit: (e) => audits.push(e) }),
    /unknown connector action/);
  await assert.rejects(
    () => daemon.executeConnectorAction({ secrets: {}, connector: "github", action: "repo.search", args: { query: "x" }, fetchImpl: fakeGitHub(() => ({})) }),
    /GitHub is not connected/);
  assert.equal(audits.length, 1);
  assert.equal(audits[0].ok, false);
});

test("apps connector actions: web.search without a saved key fails closed; buildRfc822 header-injection safe", async () => {
  await assert.rejects(
    () => daemon.executeConnectorAction({ secrets: {}, connector: "web", action: "web.search", args: { query: "winkit" }, fetchImpl: async () => { throw new Error("must not fetch"); } }),
    /web search is not configured/);
  const raw = daemon.buildRfc822({ from: "a@example.com", to: "b@example.com\r\nBcc: evil@example.com", subject: "hi", body: "body" });
  assert.ok(!/^Bcc:/m.test(raw), "CRLF in header value cannot inject a header");
});

test("apps connector actions: caller-supplied ledger fails closed (pillar ledger not ported yet)", async () => {
  assert.equal(daemon.connectorLedgerFor("/tmp/whatever"), null);
  await assert.rejects(
    () => daemon.executeConnectorAction({
      secrets: { github: TOKEN }, connector: "github", action: "issue.create",
      args: { owner: "yaegerbomb42", repo: "winkit", title: "x" },
      fetchImpl: fakeGitHub(() => ({})), ledger: { fake: true },
    }),
    /ledger/);
});

test("apps secret proxy: /connectors/action requires proxy token, gates mutations, dispatches reads", async () => {
  const calls = [];
  const handler = daemon.createSecretProxyHandler({
    getSecrets: () => ({ proxyToken: "tok", github: TOKEN }),
    translator: null,
    approvalGate: () => false,
    connectorAction: async (payload) => { calls.push(payload); return { repos: [] }; },
  });
  async function call(headers, payload) {
    const body = Buffer.from(JSON.stringify(payload));
    const req = {
      method: "POST", url: "/connectors/action", headers,
      [Symbol.asyncIterator]: async function* () { yield body; },
      on() {},
    };
    let status = 0; let text = "";
    const res = { headersSent: false, writeHead(s) { status = s; this.headersSent = true; }, end(t) { text = String(t || ""); }, on() {} };
    await handler(req, res);
    return { status, text };
  }
  const noTok = await call({}, { connector: "github", action: "repo.search", args: { query: "x" } });
  assert.equal(noTok.status, 401, "no proxy token, no dispatch");
  const gated = await call({ "x-winkit-proxy-token": "tok" }, { connector: "github", action: "pr.merge", args: { owner: "o", repo: "r", pr: 1 } });
  assert.equal(gated.status, 403, "mutation without approval grant is refused before dispatch");
  assert.match(gated.text, /approval required: pr\.merge/);
  assert.equal(calls.length, 0, "gated/unauthenticated calls never reach the executor");
  const read = await call({ "x-winkit-proxy-token": "tok" }, { connector: "github", action: "repo.search", args: { query: "x" } });
  assert.equal(read.status, 200);
  assert.equal(JSON.parse(read.text).ok, true);
  assert.equal(calls.length, 1);
});
