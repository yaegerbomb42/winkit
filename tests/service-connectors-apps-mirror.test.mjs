// Apps (local daemon) service-connector parity: the apps UI
// (src/lib/connectors.ts) offers conn:browser-use / conn:web /
// conn:gmail / conn:gcal / conn:gdrive / conn:imap / conn:caldav and
// saves their credentials to the host vault, but apps
// public/winkit.mjs SERVICE_CONNECTORS had none of the seven — so
// GOOGLE_* / IMAP_* / SMTP_* / CALDAV_* / BRAVE_SEARCH_API_KEY /
// BROWSER_USE_API_KEY were not in SERVICE_ENV_NAMES (not stripped
// from the agent env), serviceForConnectorId returned null (verify
// dead), SECRET_SERVICES had no browseruse/gmail/gcal/gdrive proxy
// routes, resolveServiceSecrets never assembled the multi-field
// bundles, and there was no googleAccessToken minting, verifyPim
// branch, or browseruse verify spec. A local install accepted the
// credentials and then could not use or verify them. Port is
// byte-identical to server; delta: noop catches in the ported
// surface are logCatch in BOTH mirrors (apps catchgate).
// NOT in scope: executeConnectorAction host-side action execution
// (email/calendar/drive/web/repo tools) — queued next.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-svc-apps-home-"));
const daemon = await import("../../../apps/winkit/public/winkit.mjs");

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.join(here, "..");
const appsRoot = path.join(here, "..", "..", "..", "apps", "winkit");

function sliceBetween(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  assert.notEqual(start, -1, `start marker present: ${startMarker.slice(0, 60)}`);
  const end = text.indexOf(endMarker, start);
  assert.notEqual(end, -1, `end marker present: ${endMarker.slice(0, 60)}`);
  return text.slice(start, end);
}

test("apps SERVICE_CONNECTORS carries all seven missing services, env names stripped", () => {
  for (const svc of ["browseruse", "web", "gmail", "gcal", "gdrive", "imap", "caldav"]) {
    assert.ok(Object.hasOwn(daemon.SERVICE_CONNECTORS, svc), `SERVICE_CONNECTORS.${svc}`);
  }
  for (const name of ["BROWSER_USE_API_KEY", "BRAVE_SEARCH_API_KEY", "GOOGLE_REFRESH_TOKEN", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_ACCESS_TOKEN", "IMAP_PASSWORD", "SMTP_PASSWORD", "CALDAV_PASSWORD"]) {
    assert.ok(daemon.SERVICE_ENV_NAMES.has(name), `SERVICE_ENV_NAMES strips ${name}`);
  }
  assert.equal(daemon.serviceForConnectorId("conn:gmail"), "gmail");
  assert.equal(daemon.serviceForConnectorId("conn:gcal"), "gmail", "shared Google bundle: gmail lists conn:gcal, first match wins (server-identical)");
  assert.equal(daemon.serviceForConnectorId("conn:browser-use"), "browseruse");
  assert.equal(daemon.serviceForConnectorId("conn:web"), "web");
  assert.equal(daemon.serviceForConnectorId("conn:imap"), "imap");
  assert.equal(daemon.serviceForConnectorId("conn:caldav"), "caldav");
});

test("apps SECRET_SERVICES proxy routes: google deny-by-default, permanent delete blocked", () => {
  assert.equal(daemon.SECRET_SERVICES.gmail.google, true);
  assert.equal(daemon.SECRET_SERVICES.gcal.google, true);
  assert.equal(daemon.SECRET_SERVICES.gdrive.google, true);
  assert.equal(daemon.routeSecretRequest("GET", "/gmail/gmail/v1/users/me/profile").ok, true);
  assert.equal(daemon.routeSecretRequest("POST", "/gmail/gmail/v1/users/me/messages/abc/delete").ok, false, "permanent delete blocked");
  assert.equal(daemon.routeSecretRequest("GET", "/gmail/gmail/v1/users/me/settings").ok, false, "settings blocked");
  assert.equal(daemon.routeSecretRequest("DELETE", "/gmail/gmail/v1/users/me/messages/abc").ok, false, "DELETE method not allowed for gmail");
  assert.equal(daemon.routeSecretRequest("GET", "/gdrive/drive/v3/files").ok, true);
  assert.equal(daemon.routeSecretRequest("POST", "/gdrive/drive/v3/files/abc/permissions").ok, false, "permissions blocked");
  assert.equal(daemon.routeSecretRequest("POST", "/browseruse/v3/tasks").ok, true);
  assert.equal(daemon.routeSecretRequest("GET", "/browseruse/v3/api-keys").ok, false, "api-key management blocked");
  assert.equal(daemon.routeSecretRequest("GET", "/browseruse/v3/account").ok, false, "account blocked");
});

test("apps googleAccessToken: bare access token passthrough, refresh exchange + cache", async () => {
  assert.equal(typeof daemon.googleAccessToken, "function");
  assert.equal(await daemon.googleAccessToken(JSON.stringify({ GOOGLE_ACCESS_TOKEN: "ya29.bare" })), "ya29.bare");
  let calls = 0;
  const fetchImpl = async (url, init) => {
    calls++;
    assert.equal(String(url), "https://oauth2.googleapis.com/token");
    assert.equal(init.redirect, "manual");
    return { ok: true, status: 200, json: async () => ({ access_token: "ya29.minted", expires_in: 3600 }), text: async () => "" };
  };
  const bundle = JSON.stringify({ GOOGLE_REFRESH_TOKEN: "rt-1", GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csecret" });
  assert.equal(await daemon.googleAccessToken(bundle, { fetchImpl }), "ya29.minted");
  assert.equal(await daemon.googleAccessToken(bundle, { fetchImpl }), "ya29.minted");
  assert.equal(calls, 1, "second call served from cache");
  await assert.rejects(() => daemon.googleAccessToken(JSON.stringify({}), { fetchImpl }), /refresh token/);
});

test("apps caldavUrlOk: https ok, http localhost only, metadata refused", () => {
  assert.equal(typeof daemon.caldavUrlOk, "function");
  assert.equal(daemon.caldavUrlOk("https://cal.example.com/dav"), true);
  assert.equal(daemon.caldavUrlOk("http://localhost:5232/dav"), true);
  assert.equal(daemon.caldavUrlOk("http://cal.example.com/dav"), false);
  assert.equal(daemon.caldavUrlOk("https://169.254.169.254/latest"), false);
  assert.equal(daemon.caldavUrlOk("https://metadata.google.internal/"), false);
  assert.equal(daemon.caldavUrlOk("not a url"), false);
});

test("apps ported blocks byte-identical to server", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const server = fs.readFileSync(path.join(serverRoot, "public/winkit.mjs"), "utf8");
  const apps = fs.readFileSync(path.join(appsRoot, "public/winkit.mjs"), "utf8");
  const blocks = [
    ["SECRET_SERVICES browseruse+google entries", "  // Browser Use Cloud:", "  vercel: {"],
    ["SERVICE_CONNECTORS vercel..telegram", '  vercel: { label: "Vercel"', "export const SERVICE_ENV_NAMES"],
    ["resolveServiceSecrets", "export function resolveServiceSecrets", "/** Connector id"],
    ["SERVICE_VERIFY vercel+browseruse", '  vercel: { method: "GET", url: "https://api.vercel.com/v2/user"', "\n};\n"],
    ["verifyPim + verifyServiceConnector", "/** Identity ping for email/calendar/files connectors", "\n\n\n/* ─"],
    ["parseBundle..googleAccessToken", "const parseBundle = (raw) => {", "const b64url"],
    ["tlsLines..caldavUrlOk", "/** Minimal TLS line protocol client", "async function caldavAction"],
  ];
  for (const [label, start, end] of blocks) {
    const block = sliceBetween(server, start, end);
    assert.ok(apps.includes(block), `apps ${label} byte-identical to server`);
    assert.ok(!/catch \{\}/.test(block), `${label} carries no noop catch (apps catchgate)`);
  }
  for (const marker of [
    'import tls from "node:tls";',
    "if (SECRET_SERVICES[route.service].google) {",
    "try { SECRET_SERVICES[route.service].inject(await googleAccessToken(secret), headers); }",
    'if (service === "web") return { service, status: "unchecked", detail: "not verified live; web tools report errors when used", checkedAt };',
  ]) {
    assert.ok(server.includes(marker), `server marker present: ${marker.slice(0, 60)}`);
    assert.ok(apps.includes(marker), `apps marker present: ${marker.slice(0, 60)}`);
  }
});
