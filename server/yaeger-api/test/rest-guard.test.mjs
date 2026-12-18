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
import { io as ioClient } from "socket.io-client";

import {
  REST_LIMITS,
  createRestGuard,
  isKvKey,
  isSlug,
  validateScore,
  validateKvWrite,
} from "../rest-guard.mjs";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe("rest guard units", () => {
  it("validates and sanitizes score submissions", () => {
    assert.equal(validateScore(null).ok, false);
    assert.equal(validateScore({ player: "A", score: -1 }).ok, false);
    assert.equal(validateScore({ player: "A", score: "NaN" }).ok, false);
    assert.equal(validateScore({ player: "", score: 1 }).ok, false);
    const ok = validateScore({ player: "<b>Alice</b>", score: "12.9", game: "Puck Off!", meta: "x".repeat(80) });
    assert.equal(ok.ok, true);
    assert.equal(ok.entry.player, "bAlice/b");
    assert.equal(ok.entry.score, 12);
    assert.equal(ok.entry.game, "puckoff");
    assert.equal(ok.entry.meta.length, 40);
    assert.equal(validateScore({ player: "A", score: 6_000_000, game: "Star Rider" }).ok, false);
    assert.equal(validateScore({ player: "A", score: 4_000_000, game: "star-rider" }).ok, true);
    assert.equal(validateScore({ player: "A", score: 4_000_000, game: "unknown-game" }).ok, true);
  });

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
        MP_MAX_CONNECTIONS_PER_IP: "1",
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

  it("rejects invalid scores and stores sanitized ones", async () => {
    const bad = await post("/api/games/scores", { player: "", score: -5 });
    assert.equal(bad.status, 400);

    const ok = await post("/api/games/scores", { player: "<i>Bob</i>", score: 42, game: "Puck Off!" });
    assert.equal(ok.status, 201);
    const { entry } = await ok.json();
    assert.equal(entry.player, "iBob/i");
    assert.equal(entry.game, "puckoff");
    assert.equal(entry.score, 42);
  });

  it("rate limits score floods per client", async () => {
    let limited = false;
    for (let i = 0; i < 70; i++) {
      const res = await post("/api/games/scores", { player: "Flood", score: i });
      if (res.status === 429) { limited = true; break; }
    }
    assert.equal(limited, true);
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

  it("serves Prometheus metrics with counters and gauges behind the token", async () => {
    await fetch(`${base}/api/games/scores`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ player: "Metric", score: 3 }),
    });
    const denied = await fetch(`${base}/api/system/metrics`);
    assert.equal(denied.status, 401);
    const res = await fetch(`${base}/api/system/metrics`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /text\/plain/);
    const text = await res.text();
    assert.match(text, /http_requests_total/);
    assert.match(text, /mp_rooms/);
    assert.match(text, /puck_players/);
    assert.match(text, /process_uptime_seconds/);
    assert.match(text, /rest_rate_limited_total/);
  });

  it("enforces the per-IP socket connection budget", async () => {
    const first = ioClient(`${base}/mp`, { transports: ["websocket"], reconnection: false, forceNew: true, timeout: 3000 });
    await new Promise((resolve, reject) => {
      first.once("connect", resolve);
      first.once("connect_error", reject);
    });
    const second = ioClient(`${base}/puckoff`, { transports: ["websocket"], reconnection: false, forceNew: true, timeout: 3000 });
    const error = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("second connection was not rejected")), 4000);
      second.once("connect", () => { clearTimeout(timer); resolve(null); });
      second.once("connect_error", (err) => { clearTimeout(timer); resolve(err); });
    });
    first.disconnect();
    second.disconnect();
    assert.ok(error, "second connection should be rejected");
    const metrics = await fetch(`${base}/api/system/metrics`, { headers: { Authorization: `Bearer ${token}` } });
    const text = await metrics.text();
    assert.match(text, /socket_rejected_total\{reason="ip_cap"\} 1/);
  });
});
