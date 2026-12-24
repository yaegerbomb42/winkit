import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { tmp, freePort, daemon } from "./helpers.mjs";
import {
  parseProviderKeyBulk,
  extractProviderKeysFromPrompt,
  redactRunEventForJournal,
  providerImportCard,
  createImportRateLimiter,
} from "../daemon/provider-onboarding.mjs";

const require = createRequire(import.meta.url);

test("bulk parser: env duplicates kept, identical deduped, prefixes, ambiguity honest", () => {
  const text = [
    "GROQ_API_KEY=gsk_dummyone1111111111111111",
    "GROQ_API_KEY_2=gsk_dummytwo2222222222222222",
    "GROQ_API_KEY_3=gsk_dummyone1111111111111111",
    "OPENROUTER_API_KEY=sk-or-dummy333333333333",
    "GEMINI_API_KEY=AIzaDummy4444444444444444444",
    "CLOUDFLARE_API_TOKEN=cf-dummy-token-5555",
    "CLOUDFLARE_ACCOUNT_ID=acct-dummy",
    "NEWSAPI_API_KEY=news-dummy-6666",
    "MYSTERY_API_KEY=mystery-dummy-7777",
    "sk-ambiguousdummy888888888888",
    "gsk_baredummy9999999999999999",
  ].join("\n");
  const parsed = parseProviderKeyBulk(text);
  assert.equal(parsed.entries.filter((e) => e.providerId === "groq").length, 3, "two env + one bare groq");
  assert.equal(parsed.duplicates, 1);
  assert.equal(parsed.entries.find((e) => e.providerId === "cloudflare").accountId, "acct-dummy");
  assert.equal(parsed.entries.find((e) => e.providerId === "newsapi").kind, "connector");
  assert.deepEqual(parsed.unknown, ["MYSTERY_API_KEY"]);
  assert.equal(parsed.ambiguous.length, 1);
  assert.ok(parsed.ambiguous[0].candidates.length > 1);
  assert.ok(!JSON.stringify(parsed.ambiguous).includes("ambiguousdummy"), "ambiguity report never echoes the key");
  for (const e of parsed.entries) assert.equal(e.masked, "••••••••");
});

test("bulk parser: JSON and CSV shapes", () => {
  const json = parseProviderKeyBulk(JSON.stringify({
    groq: ["gsk_jsonone11111111111111111", "gsk_jsontwo22222222222222222"],
    providers: [{ provider: "openrouter", apiKey: "sk-or-json333333333333" }],
    GEMINI_API_KEY: "AIzaJson44444444444444444444",
  }));
  assert.equal(json.entries.filter((e) => e.providerId === "groq").length, 2);
  assert.equal(json.entries.filter((e) => e.providerId === "openrouter").length, 1);
  assert.equal(json.entries.filter((e) => e.providerId === "gemini").length, 1);

  const csv = parseProviderKeyBulk("provider,key\ngroq,gsk_csvone111111111111111111\nopenrouter,sk-or-csv2222222222222\n");
  assert.equal(csv.entries.length, 2);
  const csv2 = parseProviderKeyBulk("GROQ_API_KEY,gsk_csvthree33333333333333\n");
  assert.equal(csv2.entries[0].providerId, "groq");
});

test("chat-paste extraction removes keys before model context", () => {
  const prompt = "here are my keys\nGROQ_API_KEY=gsk_chatdummy11111111111111\nand use groq please, also sk-or-chatdummy222222222";
  const out = extractProviderKeysFromPrompt(prompt);
  assert.equal(out.found, true);
  assert.equal(out.entries.length, 2);
  assert.ok(!out.text.includes("chatdummy"), "clean prompt carries no key material");
  assert.match(out.text, /\[provider key saved to vault: (Groq|OpenRouter)/);
  assert.match(out.text, /use groq please/);
  const clean = extractProviderKeysFromPrompt("just a normal task about groq models");
  assert.equal(clean.found, false);
  assert.equal(clean.text, "just a normal task about groq models");
});

test("journal redaction: provider tool inputs never persist key material", () => {
  const ev = {
    type: "assistant",
    message: { content: [{ type: "tool_use", name: "mcp__winkit-models__import_provider_keys",
      input: { envText: "GROQ_API_KEY=gsk_journaldummy1111111111", apiKey: "sk-or-journaldummy222222", providerId: "groq" } }] },
  };
  const red = redactRunEventForJournal(ev);
  const raw = JSON.stringify(red);
  assert.ok(!raw.includes("journaldummy"), raw);
  assert.match(raw, /groq/);
  assert.ok(JSON.stringify(ev).includes("journaldummy"), "input event not mutated");
});

test("import card + rate limiter", () => {
  const card = providerImportCard();
  assert.equal(card.kind, "provider-import");
  assert.match(card.title, /Set up providers and keys/);
  assert.deepEqual(card.bootstrap.map((b) => b.providerId), ["gemini", "openrouter"]);
  assert.ok(card.accepts.includes("file"));
  assert.deepEqual(card.ways, ["catalog-get-key", "secure-file-import", "agent-paste-all", "manual-per-provider"]);
  const gem = card.catalog.find((r) => r.providerId === "gemini");
  assert.equal(gem.keyUrl, "https://aistudio.google.com/apikey");
  assert.equal(card.catalog.find((r) => r.providerId === "openrouter").keyUrl, "https://openrouter.ai/settings/keys");
  assert.equal(card.catalog.find((r) => r.providerId === "litellm-pool").keyUrl, null);
  for (const r of card.catalog) if (r.keyUrl) assert.match(r.keyUrl, /^https:\/\//);
  assert.match(card.copy, /never (see|sees|enter)/i);
  const rl = createImportRateLimiter({ limit: 2, windowMs: 60_000, now: () => 1000 });
  assert.equal(rl.hit("acct-a").ok, true);
  assert.equal(rl.hit("acct-a").ok, true);
  assert.equal(rl.hit("acct-a").ok, false);
  assert.equal(rl.hit("acct-b").ok, true, "per-account buckets");
});

test("MCP tools: add/import/card/file tools exist, results masked", () => {
  const mcp = require("../vm/models-mcp.cjs");
  const names = mcp.TOOLS.map((t) => t.name);
  for (const n of ["add_provider_key", "import_provider_keys", "import_provider_file", "request_provider_import_card"]) {
    assert.ok(names.includes(n), n);
  }
  const card = mcp.requestProviderImportCard({});
  assert.equal(card.card.kind, "provider-import");
  assert.ok(!JSON.stringify(card).includes("gsk_"));
});

/* ── HTTP: upload -> agent-triggered import -> grouped masked report ── */
const PORT = await freePort();
const BASE = "http://127.0.0.1:" + PORT;
const HOME = tmp("winkit-onboarding-http-");
let child;
test.before(async () => {
  child = spawn(process.execPath, ["public/winkit.mjs", "http://localhost:3000", "--no-open"], {
    env: {
      ...process.env, WINKIT_HOME: HOME, WINKIT_PORT: String(PORT), WINKIT_NO_AUTO_DOCKER: "1", WINKIT_RUNNER: "1",
      WINKIT_ADMIN_EMAIL: "admin@example.com", WINKIT_ADMIN_PASSWORD: "correct horse battery",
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

test("HTTP secure upload import: grouped active/backup/invalid, temp deleted, cross-account denied", async () => {
  const login = await post("/admin/login", { email: "admin@example.com", password: "correct horse battery" });
  assert.equal(login.status, 200);
  const auth = { cookie: login.headers.get("set-cookie").split(";")[0] };

  const cardRes = await fetch(BASE + "/providers/import-card", { headers: auth });
  assert.equal(cardRes.status, 200);
  assert.equal((await cardRes.json()).card.kind, "provider-import");

  const content = [
    "GEMINI_API_KEY=AIzaBootDummy111111111111111111",
    "GROQ_API_KEY=gsk_bulkone1111111111111111111",
    "GROQ_API_KEY_2=gsk_bulktwo2222222222222222222",
    "GROQ_API_KEY_3=gsk_bulkone1111111111111111111",
    "OPENROUTER_API_KEY=sk-or-bulk333333333333333",
    "NEWSAPI_API_KEY=news-bulk-4444",
    "MYSTERY_API_KEY=mystery-bulk-5555",
  ].join("\n");
  const up = await post("/providers/import-upload", { filename: "keys.env", content }, auth);
  assert.equal(up.status, 201, await up.clone().text());
  const upBody = await up.json();
  assert.ok(upBody.uploadId);
  assert.ok(!JSON.stringify(upBody).includes("bulkone"), "upload response masked");
  assert.equal(upBody.preview.total, 5);
  assert.equal(upBody.preview.duplicates, 1);

  // A bound tenant session cannot import another account's upload.
  const secret = fs.readFileSync(path.join(HOME, "local-pair"), "utf8").trim();
  const pair = await post("/auth/local-pair", { secret }, { "x-winkit-workspace": "proj-a" });
  const tenant = { authorization: "Bearer " + (await pair.json()).token };
  const denied = await post("/providers/import-upload/" + upBody.uploadId + "/import", { validate: false }, tenant);
  assert.equal(denied.status, 404, "cross-account upload is invisible");

  const imp = await post("/providers/import-upload/" + upBody.uploadId + "/import", { validate: false }, auth);
  assert.equal(imp.status, 200, await imp.clone().text());
  const report = await imp.json();
  assert.ok(!JSON.stringify(report).includes("bulkone"), "report masked");
  const groq = report.groups.find((g) => g.providerId === "groq");
  assert.deepEqual({ active: groq.active, backup: groq.backup, invalid: groq.invalid }, { active: 1, backup: 1, invalid: 0 });
  assert.equal(report.groups.find((g) => g.providerId === "gemini").active, 1);
  assert.deepEqual(report.unknown, ["MYSTERY_API_KEY"]);
  assert.equal(report.tempDeleted, true);

  // Temp upload is gone: second import 404s.
  const again = await post("/providers/import-upload/" + upBody.uploadId + "/import", { validate: false }, auth);
  assert.equal(again.status, 404);

  // Admin settings reflect active + backup counts, no values.
  const catalog = await (await fetch(BASE + "/admin/providers", { headers: auth })).json();
  const settings = await (await fetch(BASE + "/providers/settings", { headers: auth })).json();
  const groqSet = settings.catalog.find((r) => r.providerId === "groq");
  assert.equal(groqSet.configured, true, "saved key shows active, not backup-only");
  assert.ok(groqSet.mainModel, "main model named");
  assert.ok(settings.mainProfileId, "a main profile is set");
  const profs = await (await fetch(BASE + "/api/providers/profiles", { headers: auth })).json();
  assert.ok(profs.profiles.some((x) => x.providerId === "groq"), "routing profiles include saved provider");
  assert.equal(profs.activeProfileId, settings.mainProfileId);
  const act = await post("/providers/settings/activate", { providerId: "groq" }, auth);
  assert.equal(act.status, 200);
  assert.equal((await act.json()).providerId, "groq");
  const groqRow = catalog.providers.find((p) => p.id === "groq");
  assert.equal(groqRow.configured, true);
  assert.equal(groqRow.backupCount, 1);
  assert.ok(!JSON.stringify(catalog).includes("bulktwo"));

  const profilesRaw = fs.readFileSync(path.join(HOME, "providers.json"), "utf8");
  assert.ok(!profilesRaw.includes("bulk"), "no key material in providers.json");
  const vaultRaw = fs.readFileSync(path.join(HOME, "vault.enc"), "utf8");
  assert.ok(!vaultRaw.includes("bulk"), "keys encrypted at rest");

  // Bootstrap single-key add (explicit) via account endpoint.
  const boot = await post("/providers/import", { text: "OPENROUTER_API_KEY=sk-or-bootdummy9999999999", validate: false }, auth);
  assert.equal(boot.status, 200, await boot.clone().text());
  const bootBody = await boot.json();
  assert.equal(bootBody.groups.find((g) => g.providerId === "openrouter").backup, 1,
    "existing active kept; later key is inactive backup, never rotated in");
});

test("James file shape: 76 numbered ENV lines group to providers, first active rest backups", async () => {
  const counts = [["GROQ", 7], ["MISTRAL", 13], ["NVIDIA", 10], ["OPENROUTER", 6], ["GEMINI", 8], ["ZAI", 5], ["SILICONFLOW", 6], ["CLOUDFLARE", 4], ["BEDROCK", 3], ["CRUSOE", 4], ["RADIUM", 4], ["NEWSAPI", 3], ["LITELLM", 3]];
  assert.equal(counts.reduce((n, [, c]) => n + c, 0), 76);
  const lines = [];
  for (const [name, n] of counts)
    for (let i = 1; i <= n; i++)
      lines.push(name + "_API_KEY" + (i === 1 ? "" : "_" + i) + "=fake-" + name.toLowerCase() + "-key-" + i + "-0123456789abcdef");
  const parsed = parseProviderKeyBulk(lines.join("\n"));
  assert.equal(parsed.entries.length, 76);
  assert.deepEqual(parsed.unknown, []);
  const byProvider = {};
  for (const e of parsed.entries) byProvider[e.providerId] = (byProvider[e.providerId] || 0) + 1;
  assert.equal(byProvider.groq, 7);
  assert.equal(byProvider.mistral, 13);
  assert.equal(byProvider.nvidia, 10);
  // Import with validation stubbed valid: first per provider active,
  // remaining 76-13=63 inactive backups, masked grouped report.
  const home = tmp("winkit-onboard-76-");
  const report = await daemon.importProviderText({ owner: "local", text: lines.join("\n"), validate: false }, { home });
  assert.equal(report.groups.length, 13);
  assert.equal(report.groups.reduce((n, g) => n + g.active, 0), 12, JSON.stringify(report.groups)); // cloudflare pending account id
  assert.equal(report.groups.reduce((n, g) => n + g.backup, 0), 64, JSON.stringify(report.groups));
  assert.equal(report.groups.reduce((n, g) => n + g.invalid, 0), 0);
  assert.ok(!JSON.stringify(report).includes("fake-groq-key-1"));
  const backups = daemon.providerBackupCounts("local", home);
  assert.equal(backups.groq, 6);
  assert.equal(backups.mistral, 12);
});

test("server LiteLLM pool: daemon env -> vault, masked, admin-only, missing honest", async () => {
  const home = tmp("winkit-pool-");
  const fake = "sk-pool-fake-0123456789abcdef0123456789";
  const r = await daemon.configureServerPool({ owner: "local", validate: false }, { home, env: { LITELLM_API_KEY: fake } });
  assert.equal(r.ok, true);
  assert.equal(r.configured, true);
  assert.equal(r.source, "env:LITELLM_API_KEY");
  assert.ok(!JSON.stringify(r).includes(fake));
  assert.ok(!fs.readFileSync(path.join(home, "providers.json"), "utf8").includes(fake));
  const missing = await daemon.configureServerPool({ owner: "local", validate: false }, { home: tmp("winkit-pool-none-"), env: {} });
  assert.equal(missing.configured, false);
  assert.match(missing.note, /never print/);
  await assert.rejects(() => daemon.configureServerPool({ owner: "tenant-x", validate: false }, { home, env: { LITELLM_API_KEY: fake } }), /admin-only/);
});

test("server pool reveal: admin confirm only, audited without value, vault fallback, missing honest", async () => {
  const home = tmp("winkit-pool-reveal-");
  const fake = "sk-fake-pool-reveal-0123456789";
  assert.throws(() => daemon.revealServerPoolKey({ owner: "local", confirm: "" }, { home, env: { LITELLM_API_KEY: fake } }), /confirm/);
  assert.throws(() => daemon.revealServerPoolKey({ owner: "tenant-x", confirm: "reveal" }, { home, env: { LITELLM_API_KEY: fake } }), /admin-only/);
  const r = daemon.revealServerPoolKey({ owner: "local", confirm: "reveal" }, { home, env: { LITELLM_API_KEY: fake } });
  assert.equal(r.ok, true);
  assert.equal(r.apiKey, fake);
  assert.equal(r.source, "env:LITELLM_API_KEY");
  assert.equal(r.endpoint, "https://litellm.winkit.live/v1");
  assert.equal(r.model, "pool");
  const audit = fs.readFileSync(path.join(home, "provider-import-audit.jsonl"), "utf8");
  assert.match(audit, /server-pool-reveal/);
  assert.ok(!audit.includes(fake), "audit never contains the value");
  // Vault fallback: key vaulted by configure, env since removed.
  const home2 = tmp("winkit-pool-reveal-vault-");
  await daemon.configureServerPool({ owner: "local", validate: false }, { home: home2, env: { LITELLM_API_KEY: fake } });
  const v = daemon.revealServerPoolKey({ owner: "local", confirm: "reveal" }, { home: home2, env: {} });
  assert.equal(v.ok, true);
  assert.equal(v.source, "vault:litellm-pool");
  assert.equal(v.apiKey, fake);
  const missing = daemon.revealServerPoolKey({ owner: "local", confirm: "reveal" }, { home: tmp("winkit-pool-reveal-none-"), env: {} });
  assert.equal(missing.configured, false);
  assert.ok(!("apiKey" in missing));
});

test("live shape: GOOGLE_API_KEY_N + numbered suffixes recognized, cloudflare hint", async () => {
  const text = [
    "GOOGLE_API_KEY=fake-google-1-0123456789abcdef",
    "GOOGLE_API_KEY_2=fake-google-2-0123456789abcdef",
    "NVIDIA_API_KEY_23=fake-nvidia-23-0123456789abcdef",
    "CLOUDFLARE_API_KEY=fake-cf-1-0123456789abcdef",
    "CLOUDFLARE_API_KEY_2=fake-cf-2-0123456789abcdef",
  ].join("\n");
  const parsed = parseProviderKeyBulk(text);
  assert.deepEqual(parsed.unknown, []);
  assert.equal(parsed.entries.filter((e) => e.providerId === "gemini").length, 2);
  const home = tmp("winkit-live-shape-");
  const report = await daemon.importProviderText({ owner: "local", text, validate: false }, { home });
  assert.deepEqual(report.unknown, []);
  assert.equal(report.groups.find((g) => g.providerId === "gemini").backup, 1, JSON.stringify(report.results));
  assert.equal(report.groups.find((g) => g.providerId === "cloudflare").backup, 2, JSON.stringify(report.results));
  assert.match(report.hints.join(" "), /CLOUDFLARE_ACCOUNT_ID/);
});
