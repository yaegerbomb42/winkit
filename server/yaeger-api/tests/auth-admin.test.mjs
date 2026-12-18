// Auth bridge (/api/auth/*), key pools/models/roles, entitlement stubs, puckoff admin.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer } from "./helpers/server.mjs";

// Admin routes are fail-closed behind YAEGER_ADMIN_TOKEN (x-admin-token header).
const ADMIN_TOKEN = "yaeger-api-test-admin-token";
const admin = { "x-admin-token": ADMIN_TOKEN };
let srv;
before(async () => { srv = await startServer({ env: { YAEGER_ADMIN_TOKEN: ADMIN_TOKEN } }); });
after(async () => { await srv.stop(); });

// --- Auth --------------------------------------------------------------------

test("GET /api/auth/me returns the demo admin user and an empty key pool", async () => {
  const r = await srv.req("/api/auth/me");
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.success, true);
  assert.equal(r.json.user.id, "u-demo");
  assert.equal(r.json.user.email, "yaeger@local");
  assert.equal(r.json.user.name, "Yaeger");
  assert.equal(r.json.user.role, "admin");
  // Merged puck-off profile rides along on the same object.
  assert.match(r.json.user.uid, /^puck_/);
  assert.equal(r.json.user.zoins, 1500);
  // Helper empties every provider key, so the live pool inventory is empty.
  assert.equal(r.json.poolCount, 0);
  assert.deepEqual(r.json.apiKeys, []);
});

test("POST /api/auth/login (200) lowercases the email and mints a vps-jwt token", async () => {
  const r = await srv.req("/api/auth/login", {
    method: "POST",
    body: { email: "Foo@Example.COM", name: "Foo" },
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.success, true);
  assert.match(r.json.token, /^vps-jwt-/);
  assert.equal(r.json.user.email, "foo@example.com");
  assert.equal(r.json.user.name, "Foo");
  assert.equal(r.json.user.role, "admin");
  assert.match(r.json.user.uid, /^puck_/);
});

test("POST /api/auth/register is 201; /api/auth/signup behaves like login (200)", async () => {
  const reg = await srv.req("/api/auth/register", {
    method: "POST",
    body: { email: "new@example.com", username: "newbie" },
  });
  assert.equal(reg.status, 201);
  assert.equal(reg.json.user.email, "new@example.com");
  assert.equal(reg.json.user.username, "newbie");

  const signup = await srv.req("/api/auth/signup", {
    method: "POST",
    body: { email: "new@example.com" },
  });
  assert.equal(signup.status, 200);
  // Same user record is reused (stable id across login/register).
  assert.equal(signup.json.user.id, reg.json.user.id);
});

test("POST /api/auth/login with no email falls back to yaeger@yaeger.local", async () => {
  const r = await srv.req("/api/auth/login", { method: "POST", body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.json.user.email, "yaeger@yaeger.local");
});

test("after a login, GET /api/auth/me returns that first registered user", async () => {
  // login/register above populated adaptiveUsers; /me serves the first entry.
  const r = await srv.req("/api/auth/me");
  assert.equal(r.status, 200);
  assert.equal(r.json.user.email, "foo@example.com");
});

test("PATCH /api/auth/profile echoes the demo user merged with the body", async () => {
  const r = await srv.req("/api/auth/profile", { method: "PATCH", body: { name: "Renamed" } });
  assert.equal(r.status, 200);
  assert.equal(r.json.user.id, "u-demo");
  assert.equal(r.json.user.name, "Renamed");
  assert.equal(r.json.user.email, "yaeger@local");
});

test("auth session/gate/_log stubs", async () => {
  const session = await srv.req("/api/auth/session");
  assert.equal(session.status, 200);
  assert.deepEqual(session.json.user, { name: "Yaeger", email: "yaeger@local" });

  const gate = await srv.req("/api/auth/gate");
  assert.deepEqual(gate.json, { ok: true });

  const log = await srv.req("/api/auth/_log", { method: "POST", body: { anything: 1 } });
  assert.equal(log.status, 200);
  assert.deepEqual(log.json, { ok: true });
});

// --- Gateway API keys --------------------------------------------------------

let mintedGatewayKeyId;
test("POST /api/auth/api-keys mints a sk-swarm- key and records it masked (201)", async () => {
  const r = await srv.req("/api/auth/api-keys", { method: "POST", body: { label: "CI key" } });
  assert.equal(r.status, 201);
  assert.equal(r.json.ok, true);
  assert.match(r.json.key, /^sk-swarm-/);
  assert.equal(r.json.record.label, "CI key");
  assert.equal(r.json.record.provider, "swarmconnect");
  mintedGatewayKeyId = r.json.record.id;
  assert.ok(r.json.record.maskedKey.includes("••"));
  assert.ok(!r.json.record.maskedKey.includes(r.json.key));

  const list = await srv.req("/api/auth/api-keys");
  assert.equal(list.status, 200);
  // 1 custom key + 0 pooled provider keys (helper env).
  assert.equal(list.json.totalKeys, 1);
  assert.equal(list.json.keys.length, 1);
  assert.equal(list.json.keys[0].id, r.json.record.id);
});

test("DELETE /api/auth/api-keys/:id removes the record", async () => {
  const created = await srv.req("/api/auth/api-keys", { method: "POST", body: {} });
  assert.equal(created.json.record.label, "SwarmConnect Gateway Key");
  const del = await srv.req(`/api/auth/api-keys/${created.json.record.id}`, { method: "DELETE" });
  assert.equal(del.status, 200);
  assert.equal(del.json.ok, true);
  assert.ok(!del.json.keys.some((k) => k.id === created.json.record.id));
});

// --- Models / keys / roles / providers ---------------------------------------

test("GET /api/models lists the four smart-* tiers", async () => {
  const r = await srv.req("/api/models");
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.models.map((m) => m.id), ["smart-fast", "smart-code", "smart-reasoning", "smart-creative"]);
  for (const model of r.json.models) {
    assert.equal(model.contextLength, 131072);
    assert.ok(model.tier);
    assert.ok(model.provider.includes("+"));
  }
});

test("GET /api/v1/models falls back to the tier list when LiteLLM is unreachable", async () => {
  const r = await srv.req("/api/v1/models");
  assert.equal(r.status, 200);
  assert.equal(r.json.object, "list");
  assert.deepEqual(r.json.data.map((m) => m.id), ["smart-fast", "smart-code", "smart-reasoning", "smart-creative"]);
  assert.ok(r.json.data.every((m) => m.object === "model" && m.owned_by === "swarmconnect-litellm"));
});

test("GET /api/v1/status and /api/providers report zero pooled keys under helper env", async () => {
  const v1 = await srv.req("/api/v1/status");
  assert.equal(v1.status, 200);
  assert.equal(v1.json.ok, true);
  assert.equal(v1.json.status, "online");
  assert.deepEqual(v1.json.providers, { groq: 0, mistral: 0, nvidia: 0 });
  assert.equal(v1.json.totalKeys, 0);
  assert.equal(v1.json.tiers.length, 4);

  const providers = await srv.req("/api/providers");
  assert.equal(providers.status, 200);
  assert.equal(providers.json.totalKeys, 0);
  assert.deepEqual(providers.json.pool, []);
  assert.deepEqual(providers.json.providers.map((p) => p.id), ["groq", "mistral", "nvidia"]);
  assert.ok(providers.json.providers.every((p) => p.keys === 0 && p.status === "healthy"));
});

test("GET /api/keys returns pooled + gateway + director keys (live pool empty under helper env)", async () => {
  const r = await srv.req("/api/keys");
  assert.equal(r.status, 200);
  assert.equal(r.json.totalPoolKeys, 0);
  const seed = r.json.keys.find((k) => k.id === "vps-litellm");
  assert.ok(seed, "seeded director key present");
  assert.equal(seed.maskedKey, "sk-yaeger-****");
  // The gateway key minted earlier in this file is listed alongside it:
  // /api/keys concatenates live pool + swarmconnectKeys + directorKeys.
  assert.ok(r.json.keys.some((k) => k.id === mintedGatewayKeyId));
});

test("POST /api/keys registers a masked custom key (201)", async () => {
  const r = await srv.req("/api/keys", { method: "POST", body: { provider: "groq", label: "Mine" } });
  assert.equal(r.status, 201);
  assert.equal(r.json.key.provider, "groq");
  assert.equal(r.json.key.label, "Mine");
  assert.equal(r.json.key.maskedKey, "****");
  assert.deepEqual(r.json.test, { ok: true, latencyMs: 42 });
});

test("roles: GET returns seeded roles; POST upserts by role name", async () => {
  const list = await srv.req("/api/roles");
  assert.equal(list.status, 200);
  assert.deepEqual(list.json.roles, [
    { role: "planner", model: "smart-reasoning" },
    { role: "coder", model: "smart-code" },
    { role: "fast", model: "smart-fast" },
    { role: "creative", model: "smart-creative" },
  ]);

  const updated = await srv.req("/api/roles", { method: "POST", body: { role: "coder", model: "smart-fast" } });
  assert.equal(updated.status, 200);
  assert.deepEqual(updated.json.role, { role: "coder", model: "smart-fast" });

  const added = await srv.req("/api/roles", { method: "POST", body: { role: "reviewer", model: "smart-reasoning" } });
  assert.equal(added.status, 200);

  const afterList = await srv.req("/api/roles");
  assert.equal(afterList.json.roles.length, 5);
  assert.equal(afterList.json.roles.find((x) => x.role === "coder").model, "smart-fast");

  const autoPick = await srv.req("/api/roles/auto-pick", { method: "POST", body: {} });
  assert.equal(autoPick.status, 200);
  assert.equal(autoPick.json.roles.length, 5);
});

test("router sessions and aliases round-trip", async () => {
  const empty = await srv.req("/api/router/sessions");
  assert.deepEqual(empty.json, { sessions: [] });

  const created = await srv.req("/api/router/sessions", { method: "POST", body: { name: "s1" } });
  assert.equal(created.status, 201);
  assert.match(created.json.session.id, /^rs-/);
  assert.equal(created.json.session.name, "s1");

  // POST /api/router/aliases stores and returns the full alias list (200).
  const aliasRes = await srv.req("/api/router/aliases", { method: "POST", body: { alias: "my-model" } });
  assert.equal(aliasRes.status, 200);
  assert.deepEqual(aliasRes.json.aliases, [{ alias: "my-model" }]);

  const aliases = await srv.req("/api/router/aliases");
  assert.deepEqual(aliases.json.aliases, [{ alias: "my-model" }]);
});

// --- Entitlement / usage stubs ----------------------------------------------

test("entitlement, checkout and usage stubs are static-shaped", async () => {
  for (const path of ["/api/entitlement", "/api/packs", "/api/pack/anything"]) {
    const r = await srv.req(path);
    assert.equal(r.status, 200, path);
    assert.deepEqual(r.json, { ok: true, pro: true, credits: 5000, packs: [] }, path);
  }

  for (const path of ["/api/checkout", "/api/pack/generate", "/api/dev-unlock"]) {
    const r = await srv.req(path, { method: "POST", body: {} });
    assert.equal(r.status, 200, path);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.unlocked, true);
    assert.deepEqual(r.json.entitlement, { pro: true, credits: 5000 });
  }

  const usage = await srv.req("/api/usage");
  assert.equal(usage.status, 200);
  assert.equal(usage.json.ok, true);
  assert.equal(usage.json.credits, "Groq+Mistral+NVIDIA Pool");
  assert.equal(usage.json.tiers.length, 4);

  const limit = await srv.req("/api/limit-status");
  assert.equal(limit.json.limit, 100);
  assert.equal(limit.json.remaining, 99);
  assert.equal(limit.json.isPremium, true);

  const prompts = await srv.req("/api/prompts");
  assert.equal(prompts.json.ok, true);
  assert.ok(Array.isArray(prompts.json.data));

  const user = await srv.req("/api/user");
  assert.deepEqual(user.json.profile, { id: "yaeger-studio", tier: "paid", credit_balance: 5000 });
  assert.ok(Array.isArray(user.json.assets));
});

// --- PuckOff admin -----------------------------------------------------------

test("puckoff admin: rooms/users/revenue and inventory endpoints", async () => {
  const rooms = await srv.req("/api/admin/rooms");
  assert.equal(rooms.status, 200);
  assert.equal(rooms.json.rooms[0].id, "arena-1");
  assert.equal(rooms.json.totalRooms, 1);

  const revenue = await srv.req("/api/admin/revenue", { headers: admin });
  assert.deepEqual(revenue.json, { success: true, totalRevenue: "0.00", transactions: [] });

  // Inventory GET lazily creates the puck user for that email.
  const inv = await srv.req("/api/inventory/tester@example.com");
  assert.equal(inv.status, 200);
  assert.equal(inv.json.freePacks, 3);
  assert.equal(inv.json.zoins, 1500);
  assert.equal(inv.json.icons[0].name, "Standard Striker");

  const users = await srv.req("/api/admin/users", { headers: admin });
  assert.equal(users.status, 200);
  assert.ok(users.json.users.some((u) => u.email === "tester@example.com"));

  const profile = await srv.req("/api/user/profile/puck-whatever");
  assert.equal(profile.status, 200);
  assert.equal(profile.json.success, true);
  assert.equal(profile.json.profile.uid, "puck-whatever");

  const search = await srv.req("/api/user/search?q=tester");
  assert.equal(search.status, 200);
  assert.ok(search.json.results.some((u) => u.email === "tester@example.com"));
  const searchNone = await srv.req("/api/user/search?q=zzz-no-match");
  assert.deepEqual(searchNone.json.results, []);

  const friends = await srv.req("/api/user/friends", { method: "POST", body: {} });
  assert.equal(friends.status, 200);
  assert.ok(Array.isArray(friends.json.friends));

  const notifications = await srv.req("/api/user/notifications/puck-whatever");
  assert.deepEqual(notifications.json, { ok: true, success: true, notifications: [] });
});

test("puckoff packs: claim-packs decrements, simulate-purchase increments", async () => {
  const email = "packs@example.com";
  const beforeInv = await srv.req(`/api/inventory/${email}`);
  assert.equal(beforeInv.json.freePacks, 3);

  const claimed = await srv.req("/api/claim-packs", { method: "POST", body: { email, count: 1 } });
  assert.equal(claimed.status, 200);
  // Math.max(0, (free_packs || 1) - count) — new users start at 3.
  assert.equal(claimed.json.remainingPacks, 2);

  const bought = await srv.req("/api/admin/simulate-purchase", { method: "POST", headers: admin, body: { email } });
  assert.equal(bought.status, 200);
  assert.equal(bought.json.success, true);
  assert.equal(bought.json.user.free_packs, 3);
  assert.equal(bought.json.user.zoins, 2000);
});

test("puckoff user save/reset inventory endpoints mutate the stored user", async () => {
  const email = "saver@example.com";
  const saved = await srv.req("/api/user/saveInventory", {
    method: "POST",
    body: { email, updates: { zoins: 777 } },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.json.user.zoins, 777);

  const reset = await srv.req("/api/user/resetInventory", { method: "POST", body: { email } });
  assert.equal(reset.status, 200);
  assert.equal(reset.json.user.zoins, 0);
  assert.equal(reset.json.user.xp, 0);
  assert.deepEqual(reset.json.user.icons, []);
});
