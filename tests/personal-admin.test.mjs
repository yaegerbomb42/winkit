import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { tmp, freePort } from "./helpers.mjs";
import {
  ADMIN_PROVIDER_DEFAULTS,
  adminStatus,
  authenticateAdmin,
  buildAdminProviderProfile,
  ADMIN_CONNECTOR_DEFAULTS,
  hashAdminPassword,
  parseAdminEnvImport,
  validateNewsApiKey,
  seedAdminFromEnv,
  setupAdmin,
} from "../daemon/admin-auth.mjs";

test("admin defaults cover verified providers with pool first", () => {
  const ids = ADMIN_PROVIDER_DEFAULTS.map((p) => p.id);
  assert.equal(ids[0], "litellm-pool");
  for (const id of ["groq", "mistral", "nvidia", "openrouter", "gemini", "zai", "siliconflow", "cloudflare", "bedrock", "crusoe", "radium"]) {
    assert.ok(ids.includes(id), id);
  }
  const pool = ADMIN_PROVIDER_DEFAULTS[0];
  assert.equal(pool.baseUrl, "https://litellm.winkit.live/v1");
  assert.equal(pool.defaultModel, "pool");
  assert.equal(buildAdminProviderProfile("litellm-pool", {}).id, "admin-litellm-pool");
  assert.throws(() => buildAdminProviderProfile("groq", { baseUrl: "https://evil.example/v1" }), /base URL/);
  assert.throws(() => buildAdminProviderProfile("cloudflare", {}), /account id/);
});

test("env seed + setup token + authenticate, hash only at rest", () => {
  const home = tmp("winkit-admin-unit-");
  const env = { WINKIT_ADMIN_EMAIL: "Admin@Example.com", WINKIT_ADMIN_SETUP_TOKEN: "setup-token-123456" };
  assert.deepEqual(
    (({ configured, setupRequired, setupAvailable }) => ({ configured, setupRequired, setupAvailable }))(adminStatus({ home, env })),
    { configured: false, setupRequired: true, setupAvailable: true },
  );
  assert.throws(() => setupAdmin({ home, env, email: "admin@example.com", password: "correct horse battery", setupToken: "wrong" }), /setup token/);
  const user = setupAdmin({ home, env, email: "admin@example.com", password: "correct horse battery", setupToken: "setup-token-123456" });
  assert.equal(user.role, "admin");
  assert.equal(user.passwordHash, undefined);
  assert.equal(authenticateAdmin({ home, email: "admin@example.com", password: "wrong password" }), null);
  assert.equal(authenticateAdmin({ home, email: "admin@example.com", password: "correct horse battery" }).email, "admin@example.com");
  const raw = fs.readFileSync(path.join(home, "auth.json"), "utf8");
  assert.ok(!raw.includes("correct horse battery"));
  assert.match(raw, /scrypt\$/);
  assert.throws(() => setupAdmin({ home, env, email: "admin@example.com", password: "another password", setupToken: "setup-token-123456" }), /already configured/);

  const home2 = tmp("winkit-admin-seed-");
  const seeded = seedAdminFromEnv({ home: home2, env: { WINKIT_ADMIN_EMAIL: "admin@example.com", WINKIT_ADMIN_PASSWORD_HASH: hashAdminPassword("seeded password 1") } });
  assert.equal(seeded.seeded, true);
  assert.equal(authenticateAdmin({ home: home2, email: "admin@example.com", password: "seeded password 1" }).role, "admin");
});

const PORT = await freePort();
const BASE = "http://127.0.0.1:" + PORT;
const HOME = tmp("winkit-admin-http-");
let child;
test.before(async () => {
  child = spawn(process.execPath, ["public/winkit.mjs", "http://localhost:3000", "--no-open"], {
    env: {
      ...process.env, WINKIT_HOME: HOME, WINKIT_PORT: String(PORT), WINKIT_NO_AUTO_DOCKER: "1", WINKIT_RUNNER: "1",
      WINKIT_ADMIN_EMAIL: "admin@example.com", WINKIT_ADMIN_PASSWORD: "correct horse battery",
      OPENROUTER_API_KEY: "", GROQ_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(BASE + "/ping")).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("daemon did not start");
});
test.after(() => child?.kill("SIGTERM"));

const post = (p, body, headers = {}) => fetch(BASE + p, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

test("HTTP admin login, provider vault configure, run preflight, persistent status", async () => {
  const status = await (await fetch(BASE + "/admin/status")).json();
  assert.equal(status.configured, true);
  assert.equal(status.setupRequired, false);
  assert.equal(status.email, undefined, "status never leaks the admin email");

  assert.equal((await post("/admin/login", { email: "admin@example.com", password: "wrong password" })).status, 401);
  const login = await post("/admin/login", { email: "admin@example.com", password: "correct horse battery" });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie");
  assert.match(cookie, /winkit_session=/);
  assert.match(cookie, /HttpOnly/);
  const auth = { cookie: cookie.split(";")[0] };
  const me = await (await fetch(BASE + "/admin/me", { headers: auth })).json();
  assert.equal(me.user.email, "admin@example.com");
  assert.equal(me.user.role, "admin");

  const catalog = await (await fetch(BASE + "/admin/providers", { headers: auth })).json();
  assert.equal(catalog.providers[0].id, "litellm-pool");
  assert.equal(catalog.providers[0].configured, false);

  const cfg = await post("/admin/providers/configure", { providerId: "litellm-pool", apiKey: "sk-test-pool-key", validate: false }, auth);
  assert.equal(cfg.status, 200, await cfg.clone().text());
  const cfgBody = await cfg.json();
  assert.equal(cfgBody.profile.id, "admin-litellm-pool");
  assert.equal(cfgBody.profile.model, "pool");
  const profilesRaw = fs.readFileSync(path.join(HOME, "providers.json"), "utf8");
  assert.ok(!profilesRaw.includes("sk-test-pool-key"), "key never in providers.json");
  const vaultRaw = fs.readFileSync(path.join(HOME, "vault.enc"), "utf8");
  assert.ok(!vaultRaw.includes("sk-test-pool-key"), "key encrypted in vault");

  const after = await (await fetch(BASE + "/admin/providers", { headers: auth })).json();
  assert.equal(after.providers[0].configured, true);
  assert.ok(after.providers[0].fingerprint);

  // Bound tenant session cannot use admin surfaces.
  const secret = fs.readFileSync(path.join(HOME, "local-pair"), "utf8").trim();
  const pair = await post("/auth/local-pair", { secret }, { "x-winkit-workspace": "proj-a" });
  const tenant = { authorization: "Bearer " + (await pair.json()).token };
  assert.equal((await fetch(BASE + "/admin/providers", { headers: tenant })).status, 403);
  assert.equal((await post("/admin/providers/configure", { providerId: "groq", apiKey: "x", validate: false }, tenant)).status, 403);

  // Admin run route reaches detached-run preflight (unknown profile -> 422, not 401/404).
  const run = await post("/admin/runs", { prompt: "say hi", providerId: "groq" }, auth);
  assert.equal(run.status, 422, await run.clone().text());

  const persistent = await fetch(BASE + "/admin/persistent", { headers: auth });
  assert.equal(persistent.status, 200);
  assert.equal((await persistent.json()).enabled, false);
});

test("admin page is a real login/provider/run surface with no committed email", () => {
  const html = fs.readFileSync(path.join(process.cwd(), "..", "..", "admin", "index.html"), "utf8");
  const js = fs.readFileSync(path.join(process.cwd(), "..", "..", "assets", "admin.js"), "utf8");
  for (const needle of ["admin-login", "admin-providers", "admin-task", "admin-persistent", "admin-bulk-import", "bulk-env"]) assert.ok(html.includes(needle), needle);
  for (const needle of ["/admin/login", "/admin/providers/configure", "/admin/runs", "/admin/persistent/start", "untilDone", "/admin/providers/import"]) assert.ok(js.includes(needle), needle);
  assert.ok(!/@[a-z0-9.-]+\.[a-z]{2,}/i.test(html + js), "no email address committed in admin UI");
});

test("bulk .env import parser maps all 13 providers, masked, unknown kept honest", async () => {
  const text = [
    "# comment", "export LITELLM_API_KEY='pool-dummy'", 'GROQ_API_KEY="groq-dummy"',
    "MISTRAL_API_KEY=mistral-dummy", "NVIDIA_API_KEY=nvidia-dummy", "OPENROUTER_API_KEY=or-dummy",
    "GOOGLE_API_KEY=gemini-dummy", "ZAI_API_KEY=zai-dummy", "SILICONFLOW_API_KEY=sf-dummy",
    "CLOUDFLARE_API_TOKEN=cf-dummy", "CLOUDFLARE_ACCOUNT_ID=acct-dummy", "BEDROCK_API_KEY=bedrock-dummy",
    "CRUSOE_API_KEY=crusoe-dummy", "RADIUM_API_KEY=radium-dummy", "NEWSAPI_API_KEY=news-dummy",
    "SOMETHING_ELSE=ignore-me", "GROQ_API_KEY=groq-second",
  ].join("\n");
  const parsed = parseAdminEnvImport(text);
  assert.equal(parsed.entries.length, 13);
  assert.equal(parsed.entries[0].providerId, "litellm-pool");
  assert.equal(parsed.entries.find((e) => e.providerId === "gemini").envName, "GOOGLE_API_KEY");
  assert.equal(parsed.entries.find((e) => e.providerId === "cloudflare").accountId, "acct-dummy");
  assert.equal(parsed.entries.find((e) => e.providerId === "newsapi").kind, "connector");
  assert.equal(parsed.entries.find((e) => e.providerId === "groq").apiKey, "groq-second", "last duplicate wins");
  assert.deepEqual(parsed.unknown, ["SOMETHING_ELSE"]);
  for (const e of parsed.entries) assert.ok(!e.masked.includes("dummy"), "masked preview never shows key material");
  assert.equal(ADMIN_CONNECTOR_DEFAULTS[0].id, "newsapi");
  assert.equal(ADMIN_CONNECTOR_DEFAULTS[0].chat, false);
  let seen = null;
  const ok = await validateNewsApiKey("news-dummy", { fetch: async (url, opts) => { seen = { url, opts }; return { ok: true, status: 200, text: async () => JSON.stringify({ status: "ok", articles: [] }) }; } });
  assert.equal(ok.ok, true);
  assert.ok(!seen.url.includes("news-dummy"), "key never in URL");
  assert.equal(seen.opts.headers["x-api-key"], "news-dummy");
});

test("HTTP bulk import configures chat + NewsAPI connector, pool stays active, secrets vault-only", async () => {
  const login = await post("/admin/login", { email: "admin@example.com", password: "correct horse battery" });
  const auth = { cookie: login.headers.get("set-cookie").split(";")[0] };
  const envText = "GROQ_API_KEY=groq-bulk-dummy\nLITELLM_API_KEY=pool-bulk-dummy\nNEWSAPI_API_KEY=news-bulk-dummy\nUNKNOWN_X=1";
  const r = await post("/admin/providers/import", { envText, validate: false }, auth);
  assert.equal(r.status, 200, await r.clone().text());
  const body = await r.json();
  assert.equal(body.results.filter((x) => x.ok).length, 3);
  assert.deepEqual(body.unknown, ["UNKNOWN_X"]);
  assert.ok(!JSON.stringify(body).includes("bulk-dummy"), "results never echo secrets");
  const catalog = await (await fetch(BASE + "/admin/providers", { headers: auth })).json();
  assert.equal(catalog.providers.find((p) => p.id === "groq").configured, true);
  assert.equal(catalog.connectors.find((c) => c.id === "newsapi").configured, true);
  assert.equal(catalog.connectors.find((c) => c.id === "newsapi").chat, false);
  const profilesRaw = fs.readFileSync(path.join(HOME, "providers.json"), "utf8");
  assert.ok(!profilesRaw.includes("bulk-dummy"));
  assert.equal(JSON.parse(profilesRaw).active.local, "admin-litellm-pool", "pool remains default route after bulk import");
  const vaultRaw = fs.readFileSync(path.join(HOME, "vault.enc"), "utf8");
  assert.ok(!vaultRaw.includes("bulk-dummy"));
});
