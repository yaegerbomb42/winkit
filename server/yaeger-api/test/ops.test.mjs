/* Ops contract: health/readiness, request ids, the deploy smoke gate and
 * graceful shutdown persisting state before exit. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { freePort, stopChild } from "./helpers.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import { runChecks, summarize } from "../../../ops/scripts/check-api.mjs";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForServer(base, child) {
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
}

describe("ops endpoints and deploy gate", { timeout: 30_000 }, () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yaeger-ops-"));
  const stateFile = path.join(tmpDir, "state.json");
  let port;
  let base;
  let child;

  before(async () => {
    port = await freePort();
    base = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, ["server.mjs"], {
      cwd: path.resolve(import.meta.dirname, ".."),
      env: {
        ...process.env,
        PORT: String(port),
        YAEGER_STATE_FILE: stateFile,
        REST_AUTH_MODE: "warn",
        REST_SESSION_SECRET: "ops-test-secret-at-least-16",
        LOG_LEVEL: "error",
        MP_MAX_CONNECTIONS_PER_IP: "200",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    await waitForServer(base, child);
  });

  after(() => {
    if (child && child.exitCode === null) child.kill("SIGKILL");
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("separates liveness from readiness", async () => {
    const live = await fetch(`${base}/healthz`);
    assert.equal(live.status, 200);
    assert.equal((await live.json()).status, "live");

    const ready = await fetch(`${base}/readyz`);
    assert.equal(ready.status, 200);
    const body = await ready.json();
    assert.equal(body.ok, true);
    assert.equal(body.checks.state, "ok");
    assert.equal(body.checks.redis, "off");
  });

  it("echoes a safe request id and generates one otherwise", async () => {
    const echoed = await fetch(`${base}/ping`, { headers: { "x-request-id": "abc-123" } });
    assert.equal(echoed.headers.get("x-request-id"), "abc-123");
    const generated = await fetch(`${base}/ping`);
    assert.match(generated.headers.get("x-request-id"), /^[0-9a-f-]{36}$/);
    const sanitized = await fetch(`${base}/ping`, { headers: { "x-request-id": "bad id!! <script>" } });
    assert.equal(sanitized.headers.get("x-request-id"), "badidscript");
  });

  it("passes the deploy smoke gate", async () => {
    const results = await runChecks({ base });
    const failures = results.filter((r) => r.status === "FAIL");
    assert.deepEqual(failures, []);
    const summary = summarize(results);
    assert.equal(summary.ok, true);
    assert.ok(summary.PASS >= 8, JSON.stringify(results));
  });

  it("persists state and exits cleanly on SIGTERM", async () => {
    const write = await fetch(`${base}/api/games/scores`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ player: "shutdown-check", score: 9 }),
    });
    assert.equal(write.status, 201);

    const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
    child.kill("SIGTERM");
    const result = await Promise.race([exited, delay(5_000).then(() => ({ timeout: true }))]);
    assert.equal(result.timeout, undefined, "server should exit within 5s");
    assert.equal(result.code, 0);

    const saved = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    assert.ok(saved.scores.some((entry) => entry.player === "shutdown-check"), "state flushed before exit");
  });

  after(async () => {
    await stopChild(child);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
