/* Tests for REST validation + rate limiting and the operational endpoints.
 *
 * The integration section boots a real server.mjs with an isolated state file
 * and a random port, so it exercises the same code path the VPS runs.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import {
  REST_LIMITS,
  createRestGuard,
  isKvKey,
  isSlug,
  validateKvWrite,
} from "../rest-guard.mjs";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe("rest guard units", () => {
  it("caps KV values, namespaces and keys", () => {
    assert.equal(isSlug("my-app_2"), true);
    assert.equal(isSlug("Bad Namespace!"), false);
    assert.equal(isKvKey("profile:1.a_b"), true);
    assert.equal(isKvKey("bad key"), false);
    assert.equal(validateKvWrite({ body: { ok: 1 } }).ok, true);
    assert.equal(validateKvWrite({ body: "x".repeat(REST_LIMITS.maxKvValueBytes + 10) }).ok, false);
  });

  it("enforces a token bucket per key", () => {
    let clock = 0;
    const guard = createRestGuard({ now: () => clock });
    const policy = { capacity: 2, refillPerSec: 1 };
    assert.equal(guard.allow("k", policy), true);
    assert.equal(guard.allow("k", policy), true);
    assert.equal(guard.allow("k", policy), false);
    assert.equal(guard.allow("other", policy), true);
    clock += 1_000;
    assert.equal(guard.allow("k", policy), true);
  });
});

describe("REST integration (real server)", { timeout: 30_000 }, () => {
  const token = "test-metrics-token";
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yaeger-rest-"));
  const stateFile = path.join(tmpDir, "state.json");
  const port = 39_000 + Math.floor(Math.random() * 800);
  const base = `http://127.0.0.1:${port}`;
  let child;

  before(async () => {
    child = spawn(process.execPath, ["server.mjs"], {
      cwd: path.resolve(import.meta.dirname, ".."),
      env: {
        ...process.env,
        PORT: String(port),
        YAEGER_STATE_FILE: stateFile,
        METRICS_TOKEN: token,
        LOG_LEVEL: "error",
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
        if (res.ok) return;
      } catch {}
      await delay(100);
    }
    throw new Error("server did not start");
  });

  after(async () => {
    if (child && child.exitCode === null) {
      child.kill("SIGTERM");
      await delay(150);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const post = (route, body) =>
    fetch(`${base}${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  it("validates KV namespaces, keys and value sizes", async () => {
    const badNs = await fetch(`${base}/api/kv/Bad%20NS/key`, { method: "PUT", body: JSON.stringify({ a: 1 }) });
    assert.equal(badNs.status, 400);

    const ok = await fetch(`${base}/api/kv/smoke/one`, { method: "PUT", body: JSON.stringify({ a: 1 }) });
    assert.equal(ok.status, 200);
    const read = await (await fetch(`${base}/api/kv/smoke/one`)).json();
    assert.deepEqual(read.value, { a: 1 });

    const huge = await fetch(`${base}/api/kv/smoke/big`, {
      method: "PUT",
      body: JSON.stringify({ blob: "x".repeat(REST_LIMITS.maxKvValueBytes + 100) }),
    });
    assert.equal(huge.status, 413);
  });

  it("guards progress writes", async () => {
    const bad = await fetch(`${base}/api/progress/nodes/bad%20id`, { method: "PUT", body: JSON.stringify({ a: 1 }) });
    assert.equal(bad.status, 400);
    const ok = await fetch(`${base}/api/progress/nodes/algebra-1`, {
      method: "PUT",
      body: JSON.stringify({ mastery: 0.4 }),
    });
    assert.equal(ok.status, 200);
  });

  it("rate limits KV write floods per client", async () => {
    const results = await Promise.all(
      Array.from({ length: 160 }, (_, i) =>
        fetch(`${base}/api/kv/flood/k${i}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ value: i }),
        }).then((r) => r.status),
      ),
    );
    assert.ok(results.includes(429), `expected a 429 in ${JSON.stringify(results.slice(0, 5))}...`);
    assert.ok(results.includes(200));
  });

  it("serves Prometheus metrics with counters and gauges behind the token", async () => {
    await fetch(`${base}/api/kv/metrics/probe`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ value: 3 }),
    });
    const denied = await fetch(`${base}/api/system/metrics`);
    assert.equal(denied.status, 401);
    const res = await fetch(`${base}/api/system/metrics`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /text\/plain/);
    const text = await res.text();
    assert.match(text, /http_requests_total/);
    assert.match(text, /state_users/);
    assert.match(text, /state_kv_namespaces/);
    assert.match(text, /process_uptime_seconds/);
    assert.match(text, /rest_rate_limited_total/);
  });

});
