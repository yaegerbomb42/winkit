import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";
import { daemon } from "./helpers.mjs";

const d = daemon;
const require = createRequire(import.meta.url);
const WS = "ws-connectors-pim";
const BUNDLE = {
  GOOGLE_REFRESH_TOKEN: "1//fake-refresh-token-value",
  GOOGLE_CLIENT_ID: "fake-client.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "GOCSPX-fake-secret-value",
};

test("google/imap/caldav credentials resolve as vault bundles and strip from agent env", () => {
  d.saveConnectorItem(WS, { id: "conn:gmail", secrets: BUNDLE });
  d.saveConnectorItem(WS, { id: "conn:imap", secrets: { IMAP_HOST: "imap.example.com", IMAP_USER: "u@example.com", IMAP_PASSWORD: "imap-pw-value", SMTP_HOST: "smtp.example.com" } });
  d.saveConnectorItem(WS, { id: "conn:caldav", secrets: { CALDAV_URL: "https://caldav.example.com/cal/", CALDAV_USER: "u", CALDAV_PASSWORD: "caldav-pw-value" } });
  const secrets = d.resolveServiceSecrets(WS, {});
  // One Google bundle serves all three Google connectors.
  for (const svc of ["gmail", "gcal", "gdrive"]) assert.equal(JSON.parse(secrets[svc]).GOOGLE_REFRESH_TOKEN, BUNDLE.GOOGLE_REFRESH_TOKEN, svc);
  assert.equal(JSON.parse(secrets.imap).IMAP_PASSWORD, "imap-pw-value");
  assert.equal(JSON.parse(secrets.caldav).CALDAV_PASSWORD, "caldav-pw-value");

  const agentSecretEnv = {};
  d.activateWorkspaceConnectors(WS, {}, agentSecretEnv);
  for (const n of d.SERVICE_ENV_NAMES) delete agentSecretEnv[n];
  const envText = d.envFileText(agentSecretEnv);
  for (const v of [BUNDLE.GOOGLE_REFRESH_TOKEN, BUNDLE.GOOGLE_CLIENT_SECRET, "imap-pw-value", "caldav-pw-value"]) {
    assert.ok(!envText.includes(v), "env file must not carry connector credentials");
  }
  for (const n of ["GOOGLE_REFRESH_TOKEN", "GOOGLE_CLIENT_SECRET", "IMAP_PASSWORD", "CALDAV_PASSWORD"]) {
    assert.equal(agentSecretEnv[n], undefined, n + " stripped");
    assert.ok(d.SERVICE_ENV_NAMES.has(n), n + " is a service env name");
  }
});

test("proxy routing: google paths allowlisted, permanent delete + settings blocked, imap not proxied", () => {
  assert.equal(d.routeSecretRequest("GET", "/gmail/gmail/v1/users/me/messages?q=x").ok, true);
  assert.equal(d.routeSecretRequest("POST", "/gmail/gmail/v1/users/me/messages/send").ok, true);
  assert.equal(d.routeSecretRequest("DELETE", "/gmail/gmail/v1/users/me/messages/abc").ok, false, "no DELETE method on gmail");
  assert.equal(d.routeSecretRequest("POST", "/gmail/gmail/v1/users/me/messages/batchDelete").ok, false);
  assert.equal(d.routeSecretRequest("GET", "/gmail/gmail/v1/users/me/settings/filters").ok, false);
  assert.equal(d.routeSecretRequest("GET", "/gcal/calendar/v3/calendars/primary/events").ok, true);
  assert.equal(d.routeSecretRequest("GET", "/gcal/calendar/v3/calendars/primary/acl").ok, false);
  assert.equal(d.routeSecretRequest("GET", "/gdrive/drive/v3/files").ok, true);
  assert.equal(d.routeSecretRequest("POST", "/gdrive/drive/v3/files/abc/permissions").ok, false);
  assert.equal(d.routeSecretRequest("GET", "/imap/anything").ok, false, "imap has no HTTP proxy route");
  assert.equal(d.routeSecretRequest("GET", "/gmail/%2e%2e/settings").ok, false, "traversal refused");
});

test("googleAccessToken refreshes once and caches; bare access token passes through", async () => {
  let calls = 0;
  const fetchImpl = async (url, opts) => {
    calls++;
    assert.equal(url, "https://oauth2.googleapis.com/token");
    assert.equal(opts.redirect, "manual");
    assert.match(opts.body, /grant_type=refresh_token/);
    return { ok: true, status: 200, json: async () => ({ access_token: "ya29.fake-access", expires_in: 3600 }) };
  };
  const bundle = JSON.stringify({ ...BUNDLE, GOOGLE_REFRESH_TOKEN: "1//unique-refresh-for-cache-test" });
  assert.equal(await d.googleAccessToken(bundle, { fetchImpl }), "ya29.fake-access");
  assert.equal(await d.googleAccessToken(bundle, { fetchImpl }), "ya29.fake-access");
  assert.equal(calls, 1, "second call served from cache");
  assert.equal(await d.googleAccessToken(JSON.stringify({ GOOGLE_ACCESS_TOKEN: "ya29.bare" }), { fetchImpl }), "ya29.bare");
  await assert.rejects(() => d.googleAccessToken(JSON.stringify({ GOOGLE_REFRESH_TOKEN: "x" }), { fetchImpl }), /client ID/);
});

const fakeGoogle = (handler) => async (url, opts = {}) => {
  if (String(url).includes("oauth2.googleapis.com")) return { ok: true, status: 200, json: async () => ({ access_token: "ya29.fake", expires_in: 3600 }) };
  assert.match(opts.headers.authorization, /^Bearer ya29\./, "only short-lived access token injected");
  assert.equal(opts.redirect, "manual");
  const { status = 200, json = {}, text = "" } = handler(String(url), opts) || {};
  return { ok: status < 300, status, json: async () => json, text: async () => text };
};
const secrets = () => ({ gmail: JSON.stringify(BUNDLE), gcal: JSON.stringify(BUNDLE), gdrive: JSON.stringify(BUNDLE) });

test("gmail actions: search/read/draft/send/trash with redacted audit", async () => {
  const seen = [];
  const fetchImpl = fakeGoogle((url, opts) => {
    seen.push(opts.method + " " + url);
    if (url.includes("/messages?")) return { json: { messages: [{ id: "m1", threadId: "t1" }] } };
    if (url.includes("format=metadata")) return { json: { id: "m1", threadId: "t1", snippet: "hi", payload: { headers: [{ name: "From", value: "a@b.c" }, { name: "Subject", value: "Hello" }] } } };
    if (url.endsWith("/drafts")) return { json: { id: "d1", message: { id: "m2" } } };
    if (url.endsWith("/messages/send")) return { json: { id: "m3", threadId: "t2" } };
    if (url.endsWith("/trash")) return { json: { id: "m1" } };
    return { status: 404, json: { error: { message: "nope" } } };
  });
  const audit = [];
  const run = (action, args) => d.executeConnectorAction({ secrets: secrets(), connector: "gmail", action, args, audit: (e) => audit.push(e), fetchImpl });
  const found = await run("email.search", { query: "hello" });
  assert.equal(found.messages[0].subject, "Hello");
  assert.equal((await run("email.draft", { to: "x@y.z", subject: "S", body: "secret body text" })).draftId, "d1");
  assert.equal((await run("email.send", { to: "x@y.z", subject: "S", body: "secret body text" })).sent, true);
  assert.equal((await run("email.delete", { id: "m1" })).trashed, true);
  assert.ok(seen.some((x) => x.includes("/trash")), "delete trashes, never permanent");
  const auditText = JSON.stringify(audit);
  assert.ok(!auditText.includes("secret body text") && !auditText.includes(BUNDLE.GOOGLE_REFRESH_TOKEN), "audit carries no bodies/secrets");
  assert.equal(audit.find((e) => e.action === "email.send").approvalRequired, true);
  assert.equal(audit.find((e) => e.action === "email.search").approvalRequired, false);
});

test("calendar create does not notify guests by default; drive delete trashes", async () => {
  const urls = [];
  const fetchImpl = fakeGoogle((url, opts) => {
    urls.push(opts.method + " " + url);
    if (url.includes("/events?")) return { json: { id: "ev1", htmlLink: "https://cal/ev1" } };
    if (opts.method === "PATCH") return { json: { id: "f1", trashed: true } };
    return { json: {} };
  });
  const created = await d.executeConnectorAction({ secrets: secrets(), connector: "gcal", action: "calendar.create", args: { summary: "Meet", start: "2026-12-16T10:00:00Z", end: "2026-12-16T11:00:00Z", attendees: ["g@example.com"] }, fetchImpl });
  assert.equal(created.notifiedGuests, false);
  assert.match(urls[0], /sendUpdates=none/);
  const notified = await d.executeConnectorAction({ secrets: secrets(), connector: "gcal", action: "calendar.create", args: { summary: "Meet", start: "2026-12-16T10:00:00Z", end: "2026-12-16T11:00:00Z", attendees: ["g@example.com"], notifyGuests: true }, fetchImpl });
  assert.equal(notified.notifiedGuests, true);
  assert.match(urls[1], /sendUpdates=all/);
  assert.equal((await d.executeConnectorAction({ secrets: secrets(), connector: "gdrive", action: "drive.delete", args: { id: "f1" }, fetchImpl })).trashed, true);
  await assert.rejects(() => d.executeConnectorAction({ secrets: {}, connector: "gmail", action: "email.search", args: {}, fetchImpl }), /not connected/);
  await assert.rejects(() => d.executeConnectorAction({ secrets: secrets(), connector: "gmail", action: "email.explode", args: {}, fetchImpl }), /unknown connector action/);
});

test("caldav guard + list/create via REPORT/PUT; verify states", async () => {
  assert.equal(d.caldavUrlOk("https://caldav.example.com/cal/"), true);
  assert.equal(d.caldavUrlOk("http://caldav.example.com/cal/"), false);
  assert.equal(d.caldavUrlOk("http://localhost:5232/cal/"), true);
  assert.equal(d.caldavUrlOk("https://169.254.169.254/latest/"), false);
  const bundle = JSON.stringify({ CALDAV_URL: "https://caldav.example.com/cal/", CALDAV_USER: "u", CALDAV_PASSWORD: "pw" });
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push(opts.method + " " + url);
    assert.match(opts.headers.authorization, /^Basic /);
    if (opts.method === "REPORT") return { ok: true, status: 207, text: async () => "BEGIN:VEVENT\r\nUID:ev9\r\nSUMMARY:Dentist\r\nDTSTART:20261216T100000Z\r\nDTEND:20261216T110000Z\r\nEND:VEVENT" };
    return { ok: true, status: 201, text: async () => "" };
  };
  const listed = await d.executeConnectorAction({ secrets: { caldav: bundle }, connector: "caldav", action: "calendar.list", args: {}, fetchImpl });
  assert.equal(listed.events[0].summary, "Dentist");
  const created = await d.executeConnectorAction({ secrets: { caldav: bundle }, connector: "caldav", action: "calendar.create", args: { summary: "X", start: "2026-12-16T10:00:00Z", end: "2026-12-16T11:00:00Z" }, fetchImpl });
  assert.ok(created.id.startsWith("winkit-"));
  assert.ok(calls.some((c) => c.startsWith("PUT ")));
});

test("verify: gmail verified/invalid, caldav verified, unconnected unchecked", async () => {
  d.saveConnectorItem(WS, { id: "conn:gmail", secrets: BUNDLE });
  const okFetch = fakeGoogle(() => ({ json: { emailAddress: "me@example.com" } }));
  const v = await d.verifyServiceConnector(WS, "conn:gmail", { fetchImpl: okFetch });
  assert.equal(v.status, "verified");
  assert.match(v.detail, /me@example\.com/);
  const badFetch = fakeGoogle(() => ({ status: 401, json: {} }));
  assert.equal((await d.verifyServiceConnector(WS, "gmail", { fetchImpl: badFetch })).status, "invalid");
  const calFetch = async () => ({ ok: true, status: 207, text: async () => "", json: async () => null });
  assert.equal((await d.verifyServiceConnector(WS, "conn:caldav", { fetchImpl: calFetch })).status, "verified");
  assert.equal((await d.verifyServiceConnector("ws-none", "conn:imap", { fetchImpl: calFetch })).status, "unchecked");
});

test("proxy handler: /connectors/action executes host-side; google route injects access token only", async () => {
  const audits = [];
  const handler = d.createSecretProxyHandler({
    getSecrets: () => ({ proxyToken: "proxy-tok", gmail: JSON.stringify({ GOOGLE_ACCESS_TOKEN: "ya29.direct" }) }),
    connectorAction: (payload) => d.executeConnectorAction({
      secrets: { gmail: JSON.stringify({ GOOGLE_ACCESS_TOKEN: "ya29.direct" }) },
      connector: payload.connector, action: payload.action, args: payload.args,
      audit: (e) => audits.push(e),
      fetchImpl: fakeGoogle(() => ({ json: { messages: [] } })),
    }),
  });
  const server = http.createServer((req, res) => handler(req, res).catch(() => { res.writeHead(500); res.end(); }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + server.address().port;
  try {
    const unauth = await fetch(base + "/connectors/action", { method: "POST", body: "{}" });
    assert.equal(unauth.status, 401);
    const res = await fetch(base + "/connectors/action", {
      method: "POST",
      headers: { "x-winkit-proxy-token": "proxy-tok", "content-type": "application/json" },
      body: JSON.stringify({ connector: "gmail", action: "email.search", args: { query: "x" } }),
    });
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).result, { messages: [] });
    assert.equal(audits.length, 1);
  } finally {
    server.close();
  }
});

test("hook approval: connector send/delete tools and proxy bypass ask; reads allow", () => {
  const hook = require("../vm/pretool-hook.cjs");
  assert.equal(hook.classify("mcp__winkit-connectors__email_send", { to: "a@b.c" }).decision, "ask");
  assert.equal(hook.classify("mcp__winkit-connectors__drive_delete", { id: "f1" }).decision, "ask");
  assert.equal(hook.classify("mcp__winkit-connectors__email_search", { query: "x" }).decision, "allow");
  assert.equal(hook.classify("Bash", { command: "curl -X POST http://127.0.0.1:8787/gmail/gmail/v1/users/me/messages/send -d @x" }).decision, "ask");
  assert.equal(hook.classify("Bash", { command: "curl http://127.0.0.1:8787/gmail/gmail/v1/users/me/messages" }).decision, "allow");
});

test("connectors MCP maps tools to actions and strips provider", async () => {
  const mcp = require("../vm/connectors-mcp.cjs");
  assert.equal(mcp.TOOLS.length, 25, "12 email/calendar/drive tools + 13 GitHub tools");
  let sent = null;
  const fetchImpl = async (url, opts) => { sent = { url, body: JSON.parse(opts.body) }; return { ok: true, status: 200, json: async () => ({ ok: true, result: { messages: [] } }) }; };
  await mcp.callTool("email_search", { query: "hi", provider: "imap" }, fetchImpl);
  assert.match(sent.url, /\/connectors\/action$/);
  assert.deepEqual(sent.body, { connector: "imap", action: "email.search", args: { query: "hi" } });
  await assert.rejects(() => mcp.callTool("nope", {}, fetchImpl), /unknown tool/);
});

test("rfc822 header injection is neutralized", () => {
  const raw = d.buildRfc822({ to: "a@b.c\r\nBcc: evil@x.y", subject: "hi\nX-Evil: 1", body: "b" });
  assert.ok(!/^Bcc:/m.test(raw) && !/^X-Evil:/m.test(raw));
});
