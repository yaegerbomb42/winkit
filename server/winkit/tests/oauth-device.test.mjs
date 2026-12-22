import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Isolate auth storage before importing the route chain (resolveOwner reads it).
process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-oauth-"));
delete process.env.DATABASE_URL;
delete process.env.WINKIT_REQUIRE_LOGIN;
delete process.env.WINKIT_GITHUB_OAUTH_CLIENT_ID;

const oauth = await import("../src/lib/server/oauth-device.ts");

const jsonResponse = (status, body) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** Mock fetch replaying a queue of responses; records every call. */
function mockFetch(queue) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    const next = queue.shift();
    if (!next) throw new Error("mock fetch queue exhausted");
    if (next instanceof Error) throw next;
    return next;
  };
  return { fetchImpl, calls };
}

const START_OK = {
  device_code: "device-code-abc123",
  user_code: "WDJB-MJHT",
  verification_uri: "https://github.com/login/device",
  verification_uri_complete: "https://github.com/login/device?user_code=WDJB-MJHT",
  expires_in: 900,
  interval: 5,
};

test("start: posts client_id + minimal default scope to GitHub device endpoint", async () => {
  const { fetchImpl, calls } = mockFetch([jsonResponse(200, START_OK)]);
  const r = await oauth.startGitHubDeviceFlow({ clientId: "Iv1.testclient", fetchImpl });
  assert.equal(r.status, "started");
  assert.equal(r.userCode, "WDJB-MJHT");
  assert.equal(r.verificationUri, "https://github.com/login/device");
  assert.equal(r.expiresInSec, 900);
  assert.equal(r.intervalSec, 5);
  assert.deepEqual(r.scopes, ["read:user"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://github.com/login/device/code");
  assert.equal(calls[0].init.method, "POST");
  const sent = new URLSearchParams(calls[0].init.body);
  assert.equal(sent.get("client_id"), "Iv1.testclient");
  assert.equal(sent.get("scope"), "read:user");
  assert.equal(calls[0].init.headers.accept, "application/json");
});

test("start: unconfigured (no client id anywhere) is honest, never fakes success", async () => {
  const { fetchImpl, calls } = mockFetch([]);
  const r = await oauth.startGitHubDeviceFlow({ env: {}, fetchImpl });
  assert.equal(r.status, "unconfigured");
  assert.equal(r.missingEnv, "WINKIT_GITHUB_OAUTH_CLIENT_ID");
  assert.match(r.error, /WINKIT_GITHUB_OAUTH_CLIENT_ID/);
  assert.match(r.fallback, /paste/i);
  assert.equal(calls.length, 0, "no upstream call when unconfigured");
  assert.equal(oauth.githubOAuthConfigured({}), false);
  assert.equal(oauth.githubOAuthConfigured({ WINKIT_GITHUB_OAUTH_CLIENT_ID: " x " }), true);
});

test("scopes: allowlist enforced, broad/unknown scopes rejected before any fetch", async () => {
  for (const bad of [["delete_repo"], ["admin:org"], ["repo"], ["read:user", "workflow"], ["READ:USER"], ["read:user read:org"], [42], ""]) {
    const v = oauth.validateGitHubScopes(bad);
    assert.equal(v.ok, false, JSON.stringify(bad));
  }
  assert.deepEqual(oauth.validateGitHubScopes(undefined), { ok: true, scopes: ["read:user"] });
  assert.deepEqual(oauth.validateGitHubScopes(["read:user", "user:email", "read:user"]), {
    ok: true,
    scopes: ["read:user", "user:email"],
  });
  const { fetchImpl, calls } = mockFetch([]);
  const r = await oauth.startGitHubDeviceFlow({ clientId: "Iv1.x", scopes: ["delete_repo"], fetchImpl });
  assert.equal(r.status, "invalid_scope");
  assert.equal(calls.length, 0);
});

test("poll loop: authorization_pending then success returns the token once", async () => {
  const { fetchImpl, calls } = mockFetch([
    jsonResponse(200, { error: "authorization_pending" }),
    jsonResponse(200, { error: "authorization_pending" }),
    jsonResponse(200, { access_token: "gho_testtoken1234567890", token_type: "bearer", scope: "read:user" }),
  ]);
  const sleeps = [];
  let now = 1_000_000;
  const r = await oauth.pollGitHubDeviceFlow({
    clientId: "Iv1.x",
    deviceCode: "device-code-abc123",
    intervalSec: 5,
    expiresInSec: 900,
    fetchImpl,
    sleep: async (ms) => { sleeps.push(ms); now += ms; },
    now: () => now,
  });
  assert.equal(r.status, "authorized");
  assert.equal(r.accessToken, "gho_testtoken1234567890");
  assert.equal(r.tokenType, "bearer");
  assert.deepEqual(r.scopes, ["read:user"]);
  assert.equal(calls.length, 3);
  assert.deepEqual(sleeps, [5000, 5000, 5000], "waits the server interval before each poll");
  const sent = new URLSearchParams(calls[0].init.body);
  assert.equal(calls[0].url, "https://github.com/login/oauth/access_token");
  assert.equal(sent.get("grant_type"), "urn:ietf:params:oauth:grant-type:device_code");
  assert.equal(sent.get("device_code"), "device-code-abc123");
  assert.equal(sent.get("client_id"), "Iv1.x");
});

test("poll loop: slow_down increases the interval by 5s (RFC 8628)", async () => {
  const { fetchImpl } = mockFetch([
    jsonResponse(200, { error: "slow_down" }),
    jsonResponse(200, { error: "authorization_pending" }),
    jsonResponse(200, { access_token: "gho_testtoken1234567890", token_type: "bearer", scope: "" }),
  ]);
  const sleeps = [];
  let now = 0;
  const r = await oauth.pollGitHubDeviceFlow({
    clientId: "Iv1.x", deviceCode: "device-code-abc123", intervalSec: 5, expiresInSec: 900, fetchImpl,
    sleep: async (ms) => { sleeps.push(ms); now += ms; }, now: () => now,
  });
  assert.equal(r.status, "authorized");
  assert.deepEqual(sleeps, [5000, 10000, 10000], "interval grows after slow_down and stays grown");
});

test("poll: expired_token, access_denied, incorrect_device_code are terminal and distinct", async () => {
  for (const [upstream, status] of [
    ["expired_token", "expired"],
    ["access_denied", "denied"],
    ["incorrect_device_code", "incorrect_device_code"],
  ]) {
    const { fetchImpl, calls } = mockFetch([jsonResponse(400, { error: upstream, error_description: "nope" })]);
    const r = await oauth.pollGitHubDeviceFlowOnce({ clientId: "Iv1.x", deviceCode: "device-code-abc123", fetchImpl });
    assert.equal(r.status, status, upstream);
    assert.equal(calls.length, 1);
    assert.ok(!("accessToken" in r));
  }
});

test("poll loop: bounded by expires_in — gives up expired instead of polling forever", async () => {
  const queue = Array.from({ length: 50 }, () => jsonResponse(200, { error: "authorization_pending" }));
  const { fetchImpl, calls } = mockFetch(queue);
  let now = 0;
  const r = await oauth.pollGitHubDeviceFlow({
    clientId: "Iv1.x", deviceCode: "device-code-abc123", intervalSec: 5, expiresInSec: 12, fetchImpl,
    sleep: async (ms) => { now += ms; }, now: () => now,
  });
  assert.equal(r.status, "expired");
  assert.ok(calls.length <= 3, "polls stop at the deadline, got " + calls.length);
});

test("poll loop: hard poll cap even if the clock never advances", async () => {
  const queue = Array.from({ length: 500 }, () => jsonResponse(200, { error: "authorization_pending" }));
  const { fetchImpl, calls } = mockFetch(queue);
  const r = await oauth.pollGitHubDeviceFlow({
    clientId: "Iv1.x", deviceCode: "device-code-abc123", intervalSec: 1, expiresInSec: 900, fetchImpl,
    sleep: async () => {}, now: () => 0,
  });
  assert.equal(r.status, "expired");
  assert.ok(calls.length <= oauth.MAX_DEVICE_POLLS, "capped at " + oauth.MAX_DEVICE_POLLS + ", got " + calls.length);
});

test("upstream body cap: oversized response is refused, not buffered whole", async () => {
  const huge = JSON.stringify({ access_token: "gho_" + "x".repeat(200_000), token_type: "bearer" });
  const { fetchImpl } = mockFetch([jsonResponse(200, huge)]);
  const r = await oauth.pollGitHubDeviceFlowOnce({ clientId: "Iv1.x", deviceCode: "device-code-abc123", fetchImpl });
  assert.equal(r.status, "error");
  assert.equal(r.code, "response_too_large");
  assert.ok(!JSON.stringify(r).includes("gho_xxxx"), "oversized body never surfaces");
});

test("token never appears in error strings (upstream text is not echoed)", async () => {
  const secret = "gho_supersecrettokenvalue";
  const { fetchImpl } = mockFetch([
    jsonResponse(500, { error: "server_error", error_description: "boom " + secret, access_token: secret }),
  ]);
  const r = await oauth.pollGitHubDeviceFlowOnce({ clientId: "Iv1.x", deviceCode: "device-code-abc123", fetchImpl });
  assert.equal(r.status, "error");
  assert.ok(!JSON.stringify(r).includes(secret), JSON.stringify(r));

  const net = mockFetch([new Error("connect failed with " + secret)]);
  const r2 = await oauth.pollGitHubDeviceFlowOnce({ clientId: "Iv1.x", deviceCode: "device-code-abc123", fetchImpl: net.fetchImpl });
  assert.equal(r2.status, "error");
  assert.ok(!JSON.stringify(r2).includes(secret));
});

test("granted scopes beyond the allowlist are refused, token discarded", async () => {
  const { fetchImpl } = mockFetch([
    jsonResponse(200, { access_token: "gho_testtoken1234567890", token_type: "bearer", scope: "read:user,delete_repo" }),
  ]);
  const r = await oauth.pollGitHubDeviceFlowOnce({ clientId: "Iv1.x", deviceCode: "device-code-abc123", fetchImpl });
  assert.equal(r.status, "error");
  assert.equal(r.code, "scope_exceeded");
  assert.ok(!JSON.stringify(r).includes("gho_testtoken"));
});

test("start: malformed upstream payloads and off-GitHub verification URIs are refused", async () => {
  for (const body of [
    { user_code: "WDJB-MJHT" },
    { ...START_OK, verification_uri: "https://evil.example/login/device" },
    { ...START_OK, verification_uri: "http://github.com/login/device" },
    { ...START_OK, expires_in: "soon" },
    { ...START_OK, interval: -3 },
  ]) {
    const { fetchImpl } = mockFetch([jsonResponse(200, body)]);
    const r = await oauth.startGitHubDeviceFlow({ clientId: "Iv1.x", fetchImpl });
    assert.equal(r.status, "error", JSON.stringify(body));
    assert.ok(!JSON.stringify(r).includes("device-code-abc123"));
  }
});

test("form-encoded upstream replies parse too (GitHub default without Accept)", async () => {
  const form = new Response("error=authorization_pending", { status: 200, headers: { "content-type": "application/x-www-form-urlencoded" } });
  const { fetchImpl } = mockFetch([form]);
  const r = await oauth.pollGitHubDeviceFlowOnce({ clientId: "Iv1.x", deviceCode: "device-code-abc123", fetchImpl, intervalSec: 7 });
  assert.equal(r.status, "pending");
  assert.equal(r.intervalSec, 7);
});

test("routes: unconfigured start/poll return honest 501 naming the env var + fallback", async () => {
  const start = await import("../src/app/api/oauth/github/start/route.ts");
  const poll = await import("../src/app/api/oauth/github/poll/route.ts");
  delete process.env.WINKIT_GITHUB_OAUTH_CLIENT_ID;
  for (const [route, body] of [
    [start, {}],
    [poll, { deviceCode: "device-code-abc123" }],
  ]) {
    const res = await route.POST(new Request("http://localhost/api/oauth/github", {
      method: "POST",
      headers: { "content-type": "application/json", host: "localhost" },
      body: JSON.stringify(body),
    }));
    assert.equal(res.status, 501);
    const j = await res.json();
    assert.equal(j.code, "oauth_not_configured");
    assert.equal(j.missingEnv, "WINKIT_GITHUB_OAUTH_CLIENT_ID");
    assert.match(j.fallback, /paste/i);
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
});

test("routes: bad scope and malformed device code are 400 before any upstream call", async () => {
  const start = await import("../src/app/api/oauth/github/start/route.ts");
  const poll = await import("../src/app/api/oauth/github/poll/route.ts");
  process.env.WINKIT_GITHUB_OAUTH_CLIENT_ID = "Iv1.route-test";
  try {
    const badScope = await start.POST(new Request("http://localhost/api/oauth/github/start", {
      method: "POST", headers: { "content-type": "application/json", host: "localhost" },
      body: JSON.stringify({ scopes: ["delete_repo"] }),
    }));
    assert.equal(badScope.status, 400);
    const badCode = await poll.POST(new Request("http://localhost/api/oauth/github/poll", {
      method: "POST", headers: { "content-type": "application/json", host: "localhost" },
      body: JSON.stringify({ deviceCode: "has spaces and is way too short?" }),
    }));
    assert.equal(badCode.status, 400);
    const crossSite = await start.POST(new Request("http://localhost/api/oauth/github/start", {
      method: "POST",
      headers: { "content-type": "application/json", host: "localhost", origin: "https://evil.example" },
      body: "{}",
    }));
    assert.equal(crossSite.status, 403, "cross-site POST blocked by resolveOwner");
  } finally {
    delete process.env.WINKIT_GITHUB_OAUTH_CLIENT_ID;
  }
});

test("owner binding: another owner cannot redeem the device code (CEO1 audit)", async () => {
  const start = mockFetch([jsonResponse(200, START_OK)]);
  const r = await oauth.startGitHubDeviceFlow({ clientId: "Iv1.x", owner: "owner-a", fetchImpl: start.fetchImpl });
  assert.equal(r.status, "started");
  const poll = mockFetch([jsonResponse(200, { access_token: "gho_testtoken123", token_type: "bearer", scope: "read:user" })]);
  const bad = await oauth.pollGitHubDeviceFlowOnce({ clientId: "Iv1.x", deviceCode: r.deviceCode, owner: "owner-b", fetchImpl: poll.fetchImpl });
  assert.equal(bad.status, "incorrect_device_code");
  assert.equal(poll.calls.length, 0, "cross-owner poll never reaches GitHub");
  const goodPoll = await oauth.pollGitHubDeviceFlowOnce({ clientId: "Iv1.x", deviceCode: r.deviceCode, owner: "owner-a", fetchImpl: poll.fetchImpl });
  assert.equal(goodPoll.status, "authorized");
});
