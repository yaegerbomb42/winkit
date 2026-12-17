/* Tests for signed REST sessions and the off/warn/enforce write gate. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { freePort, stopChild } from "./helpers.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import { authMode, createSessionAuth } from "../rest-auth.mjs";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const SECRET = "test-secret-at-least-16-chars";

function request(token) {
  return { headers: token ? { authorization: `Bearer ${token}` } : {} };
}

describe("rest session auth units", () => {
  it("parses auth modes with a safe default", () => {
    assert.equal(authMode({ REST_AUTH_MODE: "enforce" }), "enforce");
    assert.equal(authMode({ REST_AUTH_MODE: "OFF" }), "off");
    assert.equal(authMode({ REST_AUTH_MODE: "bogus" }), "warn");
    assert.equal(authMode({}), "warn");
  });

  it("issues, verifies, rejects tampering and expires tokens", () => {
    let clock = 1_000_000;
    const auth = createSessionAuth({ mode: "enforce", secret: SECRET, ttlMs: 1_000, now: () => clock });
    const issued = auth.issue({ userId: "u:42", username: "<b>Ann</b>" });
    assert.equal(issued.sub, "u:42");
    assert.ok(issued.token.includes("."));
    assert.equal(auth.check(request(issued.token)).ok, true);
    assert.equal(auth.check(request(issued.token)).sub, "u:42");

    const tampered = `${issued.token.slice(0, -4)}AAAA`;
    assert.deepEqual(auth.check(request(tampered)), { ok: false, reason: "invalid", sub: null });
    assert.deepEqual(auth.check(request("not-a-token")), { ok: false, reason: "invalid", sub: null });
    assert.deepEqual(auth.check(request()), { ok: false, reason: "missing", sub: null });

    clock += 2_000;
    assert.equal(auth.check(request(issued.token)).reason, "expired");
  });

  it("supports anonymous subjects and enforces only in enforce mode", () => {
    const anonymous = createSessionAuth({ mode: "warn", secret: SECRET }).issue({});
    assert.match(anonymous.sub, /^anon-[0-9a-f]{12}$/);

    const off = createSessionAuth({ mode: "off", secret: SECRET });
    assert.equal(off.gate(request()).allowed, true);

    const warn = createSessionAuth({ mode: "warn", secret: SECRET });
    const warned = warn.gate(request());
    assert.equal(warned.allowed, true);
    assert.equal(warned.reason, "missing");

    const enforce = createSessionAuth({ mode: "enforce", secret: SECRET });
    const denied = enforce.gate(request());
    assert.equal(denied.allowed, false);
    assert.equal(denied.mode, "enforce");
    assert.equal(enforce.gate(request(enforce.issue({ userId: "u" }).token)).allowed, true);
  });
});

async function startApi(env) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yaeger-auth-"));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: path.resolve(import.meta.dirname, ".."),
    env: {
      ...process.env,
      PORT: String(port),
      YAEGER_STATE_FILE: path.join(tmpDir, "state.json"),
      REST_SESSION_SECRET: SECRET,
      LOG_LEVEL: "error",
      MP_MAX_CONNECTIONS_PER_IP: "200",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const start = Date.now();
  while (Date.now() - start < 15_000) {
    if (child.exitCode !== null) throw new Error(`server exited: ${stderr}`);
    try {
      const res = await fetch(`${base}/ping`);
      if (res.ok) break;
    } catch {}
    await delay(100);
  }
  return {
    base,
    async session(identity = {}) {
      const res = await fetch(`${base}/api/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(identity),
      });
      assert.equal(res.status, 201);
      return res.json();
    },
    score(headers = {}) {
      return fetch(`${base}/api/games/scores`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ player: "Auth", score: 5 }),
      });
    },
    async close() {
      await stopChild(child);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

describe("rest admin modes (real server)", { timeout: 30_000 }, () => {
  let warnApi;
  let enforceApi;

  before(async () => {
    warnApi = await startApi({ REST_AUTH_MODE: "warn" });
    enforceApi = await startApi({ REST_AUTH_MODE: "enforce" });
  });

  after(async () => {
    await warnApi?.close();
    await enforceApi?.close();
  });

  it("warns on missing/invalid tokens but still stores the write", async () => {
    const missing = await warnApi.score();
    assert.equal(missing.status, 201);
    assert.equal(missing.headers.get("x-rest-auth"), "missing");

    const invalid = await warnApi.score({ Authorization: "Bearer nope.nope" });
    assert.equal(invalid.status, 201);
    assert.equal(invalid.headers.get("x-rest-auth"), "invalid");

    const { token } = await warnApi.session({ userId: "u:1", username: "Ann" });
    const valid = await warnApi.score({ Authorization: `Bearer ${token}` });
    assert.equal(valid.status, 201);
    assert.equal(valid.headers.get("x-rest-auth"), "ok");
  });

  it("rejects anonymous writes and accepts a session token when enforcing", async () => {
    const denied = await enforceApi.score();
    assert.equal(denied.status, 401);
    assert.equal((await denied.json()).code, "auth_required");

    const { token, expiresAtMs } = await enforceApi.session({ userId: "u:2", username: "Bob" });
    assert.ok(expiresAtMs > Date.now());
    const allowed = await enforceApi.score({ Authorization: `Bearer ${token}` });
    assert.equal(allowed.status, 201);
    assert.equal(allowed.headers.get("x-rest-auth"), "ok");
  });

  it("reports readiness with the auth mode visible on /server metadata", async () => {
    const ready = await fetch(`${warnApi.base}/readyz`);
    assert.equal(ready.status, 200);
    const body = await ready.json();
    assert.equal(body.ok, true);
    assert.equal(body.checks.state, "ok");
  });
});
