import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-oauth-google-"));
delete process.env.WINKIT_GOOGLE_OAUTH_CLIENT_ID;
delete process.env.WINKIT_GOOGLE_OAUTH_CLIENT_SECRET;

const oauth = await import("../src/lib/server/oauth-device.ts");
const CFG = { clientId: "google-client-id", clientSecret: "google-client-secret-value" };
const json = (status, body) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
function mock(queue) {
  const calls = [];
  return { calls, fetchImpl: async (url, init) => { calls.push({ url: String(url), init }); const n = queue.shift(); if (!n) throw new Error("queue exhausted"); if (n instanceof Error) throw n; return n; } };
}
const START_OK = { device_code: "google-device-code-123", user_code: "ABCD-EFGH", verification_url: "https://www.google.com/device", expires_in: 1800, interval: 5 };

test("google start: posts client_id + minimal scope to Google device endpoint, no secret sent", async () => {
  const { fetchImpl, calls } = mock([json(200, START_OK)]);
  const r = await oauth.startGoogleDeviceFlow({ ...CFG, fetchImpl, owner: "owner-a" });
  assert.equal(r.status, "started");
  assert.equal(r.verificationUri, "https://www.google.com/device");
  assert.deepEqual(r.scopes, ["openid", "email"]);
  assert.equal(calls[0].url, "https://oauth2.googleapis.com/device/code");
  const sent = new URLSearchParams(calls[0].init.body);
  assert.equal(sent.get("client_id"), CFG.clientId);
  assert.equal(sent.get("scope"), "openid email");
  assert.equal(sent.get("client_secret"), null);
});

test("google unconfigured: names both missing vars, zero upstream calls", async () => {
  const { fetchImpl, calls } = mock([]);
  for (const env of [{}, { WINKIT_GOOGLE_OAUTH_CLIENT_ID: "x" }, { WINKIT_GOOGLE_OAUTH_CLIENT_SECRET: "y" }]) {
    const r = await oauth.startGoogleDeviceFlow({ env, fetchImpl });
    assert.equal(r.status, "unconfigured");
    assert.match(r.error, /WINKIT_GOOGLE_OAUTH_CLIENT_ID/);
    assert.match(r.error, /WINKIT_GOOGLE_OAUTH_CLIENT_SECRET/);
    assert.match(r.fallback, /paste/i);
  }
  assert.equal(calls.length, 0);
  assert.equal(oauth.googleOAuthConfigured({ WINKIT_GOOGLE_OAUTH_CLIENT_ID: "x", WINKIT_GOOGLE_OAUTH_CLIENT_SECRET: "y" }), true);
});

test("google scopes: identity-only allowlist, gmail/drive scopes rejected pre-fetch", async () => {
  for (const bad of [["https://www.googleapis.com/auth/gmail.readonly"], ["https://www.googleapis.com/auth/drive"], ["openid email"], [42], ""]) {
    assert.equal(oauth.validateGoogleScopes(bad).ok, false, JSON.stringify(bad));
  }
  assert.deepEqual(oauth.validateGoogleScopes(["profile", "openid", "profile"]), { ok: true, scopes: ["profile", "openid"] });
});

test("google poll: pending/slow_down/denied/expired map honestly, secret in token POST only", async () => {
  const { fetchImpl, calls } = mock([
    json(428, { error: "authorization_pending" }),
    json(400, { error: "slow_down" }),
    json(400, { error: "access_denied" }),
    json(400, { error: "expired_token" }),
  ]);
  const base = { ...CFG, fetchImpl, deviceCode: START_OK.device_code, intervalSec: 5 };
  assert.equal((await oauth.pollGoogleDeviceFlowOnce(base)).status, "pending");
  const slow = await oauth.pollGoogleDeviceFlowOnce(base);
  assert.equal(slow.status, "slow_down"); assert.equal(slow.intervalSec, 10);
  assert.equal((await oauth.pollGoogleDeviceFlowOnce(base)).status, "denied");
  assert.equal((await oauth.pollGoogleDeviceFlowOnce(base)).status, "expired");
  assert.equal(calls[0].url, "https://oauth2.googleapis.com/token");
  const sent = new URLSearchParams(calls[0].init.body);
  assert.equal(sent.get("grant_type"), "urn:ietf:params:oauth:grant-type:device_code");
  assert.equal(sent.get("client_secret"), CFG.clientSecret);
});

test("google poll authorized: returns access+refresh once, expanded identity scopes accepted", async () => {
  const { fetchImpl } = mock([json(200, START_OK), json(200, {
    access_token: "ya29.access-token-value", refresh_token: "1//refresh-token-value", expires_in: 3599,
    token_type: "Bearer", scope: "openid https://www.googleapis.com/auth/userinfo.email",
  })]);
  await oauth.startGoogleDeviceFlow({ ...CFG, fetchImpl, owner: "owner-b" });
  const r = await oauth.pollGoogleDeviceFlowOnce({ ...CFG, fetchImpl, deviceCode: START_OK.device_code, owner: "owner-b" });
  assert.equal(r.status, "authorized");
  assert.equal(r.accessToken, "ya29.access-token-value");
  assert.equal(r.refreshToken, "1//refresh-token-value");
  assert.equal(r.expiresInSec, 3599);
});

test("google poll: other owner cannot redeem; broader granted scope discards tokens", async () => {
  const m1 = mock([json(200, START_OK)]);
  await oauth.startGoogleDeviceFlow({ ...CFG, fetchImpl: m1.fetchImpl, owner: "owner-c" });
  const stolen = await oauth.pollGoogleDeviceFlowOnce({ ...CFG, fetchImpl: m1.fetchImpl, deviceCode: START_OK.device_code, owner: "owner-d" });
  assert.equal(stolen.status, "incorrect_device_code");
  assert.equal(m1.calls.length, 1, "no upstream poll for non-owner");
  const m2 = mock([json(200, { access_token: "ya29.access-token-value", refresh_token: "1//refresh-token-value", expires_in: 3599, token_type: "Bearer", scope: "openid https://www.googleapis.com/auth/gmail.readonly" })]);
  const r = await oauth.pollGoogleDeviceFlowOnce({ ...CFG, fetchImpl: m2.fetchImpl, deviceCode: "google-device-code-999" });
  assert.equal(r.status, "error");
  assert.equal(JSON.stringify(r).includes("ya29"), false);
  assert.equal(JSON.stringify(r).includes("refresh-token"), false);
});

test("google refresh: exchanges refresh token, invalid_grant is honest reauth, no token echo", async () => {
  const ok = mock([json(200, { access_token: "ya29.new-access-value", expires_in: 3599, token_type: "Bearer", scope: "openid email" })]);
  const r = await oauth.refreshGoogleAccessToken({ ...CFG, fetchImpl: ok.fetchImpl, refreshToken: "1//refresh-token-value" });
  assert.equal(r.status, "authorized"); assert.equal(r.accessToken, "ya29.new-access-value"); assert.equal(r.refreshToken, null);
  const sent = new URLSearchParams(ok.calls[0].init.body);
  assert.equal(sent.get("grant_type"), "refresh_token");
  const bad = mock([json(400, { error: "invalid_grant", error_description: "leak 1//refresh-token-value" })]);
  const r2 = await oauth.refreshGoogleAccessToken({ ...CFG, fetchImpl: bad.fetchImpl, refreshToken: "1//refresh-token-value" });
  assert.equal(r2.status, "reauth_required");
  assert.equal(JSON.stringify(r2).includes("refresh-token-value"), false);
});

test("google revoke: posts token to revoke endpoint, empty 200 ok, errors never echo token", async () => {
  const ok = mock([new Response("", { status: 200 })]);
  const r = await oauth.revokeGoogleToken({ ...CFG, fetchImpl: ok.fetchImpl, token: "ya29.access-token-value" });
  assert.equal(r.status, "revoked");
  assert.equal(ok.calls[0].url, "https://oauth2.googleapis.com/revoke");
  assert.equal(new URLSearchParams(ok.calls[0].init.body).get("token"), "ya29.access-token-value");
  const bad = mock([json(400, { error: "invalid_token", error_description: "ya29.access-token-value" })]);
  const r2 = await oauth.revokeGoogleToken({ ...CFG, fetchImpl: bad.fetchImpl, token: "ya29.access-token-value" });
  assert.equal(r2.status, "error");
  assert.equal(JSON.stringify(r2).includes("ya29"), false);
});

test("token leakage scan: no result/error/log surface carries secret or tokens except authorized once", async () => {
  const logs = [];
  const orig = console.log; console.log = (...a) => logs.push(a.join(" "));
  try {
    const m = mock([json(400, { error: "invalid_client", error_description: CFG.clientSecret + " ya29.access-token-value" })]);
    const r = await oauth.pollGoogleDeviceFlowOnce({ ...CFG, fetchImpl: m.fetchImpl, deviceCode: "google-device-code-123" });
    const surface = JSON.stringify(r) + logs.join("\n");
    assert.equal(surface.includes(CFG.clientSecret), false);
    assert.equal(surface.includes("ya29"), false);
  } finally { console.log = orig; }
  const src = fs.readFileSync(new URL("../src/lib/server/oauth-device.ts", import.meta.url), "utf8");
  assert.equal(/console\.(log|error|warn)/.test(src), false, "oauth module must not log");
});
