// /ping, health aliases, /api/status, CORS policy, 404s, wrong methods.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer } from "./helpers/server.mjs";

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });

const TIERS = ["smart-fast", "smart-code", "smart-reasoning", "smart-creative"];

test("GET /ping returns plain-text pong", async () => {
  const r = await srv.req("/ping");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type") ?? "", /text\/plain/);
  assert.equal(r.text, "pong");
});

for (const path of ["/api/health", "/health"]) {
  test(`GET ${path} reports ok/service/tiers/rooms with litellm:false (dead upstream)`, async () => {
    const r = await srv.req(path);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type") ?? "", /application\/json/);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.status, "ok");
    assert.equal(r.json.service, "yaeger-api");
    // Helper points LITELLM_URL at a closed port, so liveliness fails fast.
    assert.equal(r.json.litellm, false);
    assert.deepEqual([...r.json.tiers].sort(), [...TIERS].sort());
    assert.equal(r.json.rooms, 0);
    // Static pool headline counts baked into the health handler.
    assert.deepEqual(r.json.providers, { groq: 15, mistral: 14, nvidia: 8 });
    assert.ok(!Number.isNaN(Date.parse(r.json.timestamp)));
  });
}

test("GET /healthz is the liveness-only endpoint", async () => {
  const r = await srv.req("/healthz");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type") ?? "", /application\/json/);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.status, "live");
  assert.equal(typeof r.json.uptime, "number");
});

test("GET /readyz reports state/redis readiness", async () => {
  const r = await srv.req("/readyz");
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.status, "ready");
  assert.ok(["ok", "read-only"].includes(r.json.checks.state), `state check: ${r.json.checks.state}`);
  assert.equal(r.json.checks.redis, "off", "no REDIS_URL in tests -> redis off");
});

test("GET /api/status reports online unified service", async () => {
  const r = await srv.req("/api/status");
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.status, "online");
  assert.equal(r.json.service, "yaeger-api-unified");
  assert.equal(r.json.activeMatches, 0);
  assert.deepEqual(r.json.queueStatus, { waiting: 0 });
  // Unlike /api/health, /api/status hard-codes litellm:true.
  assert.equal(r.json.litellm, true);
  assert.ok(!Number.isNaN(Date.parse(r.json.timestamp)));
});

test("GET /api/healthcheck is a minimal {status:'ok'} alias", async () => {
  const r = await srv.req("/api/healthcheck");
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { status: "ok" });
});

test("CORS: allowed GitHub Pages origin is reflected", async () => {
  const r = await srv.raw("/api/health", { headers: { Origin: "https://yaegerbomb42.github.io" } });
  assert.equal(r.status, 200);
  assert.equal(r.headers["access-control-allow-origin"], "https://yaegerbomb42.github.io");
  assert.equal(r.headers.vary, "Origin");
});

test("CORS: localhost / 127.0.0.1 on any port are reflected", async () => {
  for (const origin of ["http://localhost:5173", "http://localhost:9999", "http://127.0.0.1:4173", "http://127.0.0.1:18421", "http://127.0.0.1:55555"]) {
    const r = await srv.raw("/api/health", { headers: { Origin: origin } });
    assert.equal(r.status, 200, origin);
    assert.equal(r.headers["access-control-allow-origin"], origin, origin);
    assert.equal(r.headers.vary, "Origin", origin);
  }
});

test("CORS: disallowed or absent origin falls back to the GitHub Pages origin (not an error)", async () => {
  for (const headers of [{ Origin: "https://evil.example.com" }, { Origin: "https://yaegerbomb42.github.io.evil.com" }, {}]) {
    const r = await srv.raw("/api/health", { headers });
    assert.equal(r.status, 200);
    assert.equal(r.headers["access-control-allow-origin"], "https://yaegerbomb42.github.io");
    assert.equal(r.headers.vary, "Origin");
  }
});

test("CORS: allow-methods, allow-headers and max-age are always present", async () => {
  const r = await srv.raw("/ping", { headers: { Origin: "https://yaegerbomb42.github.io" } });
  assert.equal(r.headers["access-control-allow-methods"], "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  const allowed = r.headers["access-control-allow-headers"];
  for (const h of ["Content-Type", "Authorization", "x-api-key", "anthropic-version"]) {
    assert.ok(allowed.includes(h), `allow-headers should include ${h}`);
  }
  assert.equal(r.headers["access-control-max-age"], "86400");
});

test("CORS: OPTIONS preflight is 204 with an empty body, on known and unknown paths", async () => {
  for (const path of ["/api/health", "/api/does-not-exist", "/ping"]) {
    const r = await srv.raw(path, { method: "OPTIONS", headers: { Origin: "http://localhost:3000" } });
    assert.equal(r.status, 204, path);
    assert.equal(r.text, "", path);
    assert.equal(r.headers["access-control-allow-origin"], "http://localhost:3000", path);
    assert.equal(r.headers.vary, "Origin", path);
  }
  const evil = await srv.raw("/api/health", { method: "OPTIONS", headers: { Origin: "https://evil.example.com" } });
  assert.equal(evil.status, 204);
  assert.equal(evil.headers["access-control-allow-origin"], "https://yaegerbomb42.github.io");
});

test("unknown routes return 404 {error:'Not found'} as JSON", async () => {
  for (const path of ["/", "/nope", "/api/nope", "/api/games/unknown", "/apps"]) {
    const r = await srv.req(path);
    assert.equal(r.status, 404, path);
    assert.deepEqual(r.json, { error: "Not found" }, path);
    assert.match(r.headers.get("content-type") ?? "", /application\/json/, path);
  }
});

test("wrong methods fall through to the same 404 JSON shape (no 405s in this API)", async () => {
  const cases = [
    ["POST", "/ping"],
    ["PUT", "/api/health"],
    ["DELETE", "/api/status"],
    ["GET", "/api/llm/chat"],
    ["DELETE", "/api/games/scores"],
    ["PUT", "/api/notes"],
    ["GET", "/api/auth/login"],
  ];
  for (const [method, path] of cases) {
    const r = await srv.req(path, { method, body: method === "GET" ? undefined : {} });
    assert.equal(r.status, 404, `${method} ${path}`);
    assert.deepEqual(r.json, { error: "Not found" }, `${method} ${path}`);
  }
});

test("no route in a broad safe-list hangs (helper enforces the 5s timeout)", async () => {
  const paths = [
    "/ping", "/api/health", "/healthz", "/api/status", "/api/healthcheck",
    "/api/games/scores", "/api/mp/rooms", "/api/notes", "/api/bucket",
    "/api/swarm/board", "/api/mynow/tally", "/api/auth/me", "/api/models",
    "/api/roles", "/api/keys", "/api/providers", "/api/v1/status",
    "/api/entitlement", "/api/storage", "/api/files", "/api/apps",
    "/api/metrics", "/api/posts", "/api/computers", "/api/alexa/metrics",
  ];
  for (const path of paths) {
    const r = await srv.req(path);
    assert.equal(r.status, 200, `${path} -> ${r.status}: ${r.text.slice(0, 200)}`);
  }
});
