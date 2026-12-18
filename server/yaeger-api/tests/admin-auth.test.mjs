// Integration tests for the fail-closed /api/admin/* guard.
// Spawns the real server as a child process on an ephemeral port (no
// dependencies beyond node:test, node:net and the global fetch).
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STARTUP_TIMEOUT_MS = 15000;
const REQUEST_TIMEOUT_MS = 5000;
const TEST_TOKEN = "test token";

const tempDirs = [];

// Every spawned server gets its own state file in a per-run temp dir, so runs
// never share state and never touch /data/state.json.
async function makeDataFile() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "yaeger-api-test-"));
  tempDirs.push(dir);
  return path.join(dir, "state.json");
}

after(async () => {
  await Promise.all(tempDirs.map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

// Bind to port 0, read the assigned port, then release it for the child.
function getFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function stopServer(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return resolve();
    const force = setTimeout(() => child.kill("SIGKILL"), 5000);
    child.once("exit", () => {
      clearTimeout(force);
      resolve();
    });
    child.kill("SIGTERM");
  });
}

async function waitForHealth(baseUrl, child, getLog) {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`server exited before becoming healthy (code=${child.exitCode})\n--- server log ---\n${getLog()}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(1000) });
      await res.body?.cancel();
      if (res.ok) return;
    } catch {
      // Not up yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`server did not become healthy within ${STARTUP_TIMEOUT_MS}ms\n--- server log ---\n${getLog()}`);
}

// adminToken === undefined means the env var is removed entirely.
// dataFile lets a test reuse one state file across server restarts.
async function startServer({ adminToken, dataFile } = {}) {
  const port = await getFreePort();
  const stateFile = dataFile || (await makeDataFile());
  const env = {
    ...process.env,
    PORT: String(port),
    // Unroutable LiteLLM so /api/health fails fast instead of hanging on DNS.
    LITELLM_URL: "http://127.0.0.1:1",
    YAEGER_STATE_FILE: stateFile,
  };
  if (adminToken === undefined) delete env.YAEGER_ADMIN_TOKEN;
  else env.YAEGER_ADMIN_TOKEN = adminToken;

  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: SERVER_DIR,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  const append = (chunk) => {
    log += chunk.toString();
    if (log.length > 20000) log = log.slice(-20000);
  };
  child.stdout.on("data", append);
  child.stderr.on("data", append);
  const getLog = () => log;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await waitForHealth(baseUrl, child, getLog);
  } catch (err) {
    await stopServer(child);
    throw err;
  }
  return { child, baseUrl, port, dataFile: stateFile, getLog };
}

async function request(baseUrl, pathname, { method = "GET", headers = {}, body } = {}) {
  const res = await fetch(baseUrl + pathname, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await res.text();
  let parsed = text;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    // Keep raw text.
  }
  return { status: res.status, headers: res.headers, body: parsed };
}

describe("admin auth with YAEGER_ADMIN_TOKEN unset (fail closed)", () => {
  let srv;
  before(async () => {
    srv = await startServer();
  });
  after(async () => {
    await stopServer(srv?.child);
  });

  it("keeps /api/health public", async () => {
    const res = await request(srv.baseUrl, "/api/health");
    assert.equal(res.status, 200);
    assert.equal(res.body.status, "ok");
  });

  it("keeps GET /api/admin/rooms public", async () => {
    const res = await request(srv.baseUrl, "/api/admin/rooms");
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.rooms));
  });

  for (const [label, pathname, method] of [
    ["GET /api/admin/users", "/api/admin/users", "GET"],
    ["GET /api/admin/revenue", "/api/admin/revenue", "GET"],
    ["POST /api/admin/simulate-purchase", "/api/admin/simulate-purchase", "POST"],
    ["POST /api/admin/posts", "/api/admin/posts", "POST"],
    ["DELETE /api/admin/posts/:id", "/api/admin/posts/post-1", "DELETE"],
  ]) {
    it(`denies ${label} with 403`, async () => {
      const res = await request(srv.baseUrl, pathname, {
        method,
        headers: { "content-type": "application/json" },
        body: method === "POST" ? { email: "denied@example.com" } : undefined,
      });
      assert.equal(res.status, 403);
      assert.equal(res.body.success, false);
    });
  }
});

describe("admin auth with YAEGER_ADMIN_TOKEN set", () => {
  let srv;
  before(async () => {
    srv = await startServer({ adminToken: TEST_TOKEN });
  });
  after(async () => {
    await stopServer(srv?.child);
  });

  it("denies admin/users without a header", async () => {
    const res = await request(srv.baseUrl, "/api/admin/users");
    assert.equal(res.status, 403);
  });

  it("denies admin/users with a wrong token", async () => {
    const res = await request(srv.baseUrl, "/api/admin/users", { headers: { "x-admin-token": "wrong token" } });
    assert.equal(res.status, 403);
  });

  it("denies admin/users with a wrong-length token (timing-safe length check)", async () => {
    const res = await request(srv.baseUrl, "/api/admin/users", { headers: { "x-admin-token": `${TEST_TOKEN} and more` } });
    assert.equal(res.status, 403);
  });

  it("accepts x-admin-token", async () => {
    const res = await request(srv.baseUrl, "/api/admin/users", { headers: { "x-admin-token": TEST_TOKEN } });
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
  });

  it("accepts Authorization: Bearer", async () => {
    const res = await request(srv.baseUrl, "/api/admin/users", { headers: { authorization: `Bearer ${TEST_TOKEN}` } });
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
  });

  it("accepts a lowercase bearer scheme (RFC 7235 case-insensitive)", async () => {
    const res = await request(srv.baseUrl, "/api/admin/users", { headers: { authorization: `bearer ${TEST_TOKEN}` } });
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
  });

  it("denies an empty x-admin-token header", async () => {
    const res = await request(srv.baseUrl, "/api/admin/users", { headers: { "x-admin-token": "" } });
    assert.equal(res.status, 403);
  });

  it("keeps GET /api/admin/rooms public", async () => {
    const res = await request(srv.baseUrl, "/api/admin/rooms");
    assert.equal(res.status, 200);
  });

  it("allows an authorized simulate-purchase", async () => {
    const res = await request(srv.baseUrl, "/api/admin/simulate-purchase", {
      method: "POST",
      headers: { "x-admin-token": TEST_TOKEN, "content-type": "application/json" },
      body: { email: "admin-test@example.com" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
  });

  it("persists state across a server restart via YAEGER_STATE_FILE", async () => {
    const dataFile = await makeDataFile();
    const email = "persist-across-restart@example.com";

    const first = await startServer({ adminToken: TEST_TOKEN, dataFile });
    try {
      const res = await request(first.baseUrl, "/api/admin/simulate-purchase", {
        method: "POST",
        headers: { "x-admin-token": TEST_TOKEN, "content-type": "application/json" },
        body: { email },
      });
      assert.equal(res.status, 200);
    } finally {
      await stopServer(first.child);
    }

    const onDisk = JSON.parse(await fs.readFile(dataFile, "utf8"));
    assert.ok(
      Object.values(onDisk.puckoffUsers || {}).some((u) => u.email === email),
      "purchase was written to the temp state file",
    );

    const second = await startServer({ adminToken: TEST_TOKEN, dataFile });
    try {
      const res = await request(second.baseUrl, "/api/admin/users", { headers: { "x-admin-token": TEST_TOKEN } });
      assert.equal(res.status, 200);
      assert.ok(res.body.users.some((u) => u.email === email), "user survived the restart");
    } finally {
      await stopServer(second.child);
    }
  });

  it("answers CORS preflight for an allowed origin", async () => {
    const res = await request(srv.baseUrl, "/api/admin/users", {
      method: "OPTIONS",
      headers: {
        origin: "https://yaegerbomb42.github.io",
        "access-control-request-method": "GET",
        "access-control-request-headers": "x-admin-token,authorization",
      },
    });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get("access-control-allow-origin"), "https://yaegerbomb42.github.io");
    const allowedHeaders = (res.headers.get("access-control-allow-headers") || "").toLowerCase();
    assert.match(allowedHeaders, /x-admin-token/);
    assert.match(allowedHeaders, /authorization/);
  });

  it("only echoes Access-Control-Allow-Origin for allowed origins", async () => {
    const allowed = await request(srv.baseUrl, "/api/health", { headers: { origin: "https://yaegerbomb42.github.io" } });
    assert.equal(allowed.headers.get("access-control-allow-origin"), "https://yaegerbomb42.github.io");

    const localhost = await request(srv.baseUrl, "/api/health", { headers: { origin: "http://localhost:5173" } });
    assert.equal(localhost.headers.get("access-control-allow-origin"), "http://localhost:5173");

    // For a disallowed origin the server may send a fallback value, but it must
    // never echo that origin back (and never use "*") or the browser would allow it.
    const evil = await request(srv.baseUrl, "/api/health", { headers: { origin: "https://evil.example" } });
    const evilAcao = evil.headers.get("access-control-allow-origin");
    assert.notEqual(evilAcao, "https://evil.example");
    assert.notEqual(evilAcao, "*");
    assert.equal(evil.headers.get("vary"), "Origin");
  });
});
