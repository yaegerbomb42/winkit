// Self-contained test for scripts/supervisor.mjs (pure Node builtins).
//
// Proves, against a real supervisor subprocess:
//   1. a crash-looping fixture child is restarted (with backoff, not instantly),
//   2. a live fixture incarnation is actually killed on graceful SIGTERM stop,
//   3. the lockfile blocks a second supervisor instance,
//   4. GET /health and GET /logs respond on the status port.
// Plus fast unit checks for the backoff math and size-based log rotation.
//
// Run: node --test tests/supervisor.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RotatingLogWriter, computeBackoffDelay, parseArgs } from "../scripts/supervisor.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SUPERVISOR = path.join(HERE, "..", "scripts", "supervisor.mjs");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === "EPERM";
  }
}

async function waitFor(label, fn, { timeoutMs = 10000, intervalMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      lastErr = e;
    }
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label}${lastErr ? ` (last error: ${lastErr.message})` : ""}`);
}

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
}

function spawnSupervisor(env, args) {
  const proc = spawn(process.execPath, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  const captured = { text: "" };
  proc.stdout.setEncoding("utf8");
  proc.stderr.setEncoding("utf8");
  proc.stdout.on("data", (c) => (captured.text += c));
  proc.stderr.on("data", (c) => (captured.text += c));
  const exitPromise = new Promise((resolve) => proc.once("exit", (code, signal) => resolve({ code, signal })));
  return { proc, captured, exitPromise };
}

async function awaitExit(entry, timeoutMs, label) {
  let timer;
  try {
    return await Promise.race([
      entry.exitPromise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`timed out waiting for ${label} to exit.\n--- supervisor output ---\n${entry.captured.text}`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/* ─────────────── unit: backoff ─────────────── */

test("computeBackoffDelay: exponential cap with equal jitter", () => {
  const at = (attempt, random = () => 0, baseMs = 100, maxMs = 10000) =>
    computeBackoffDelay(attempt, { baseMs, maxMs, random });
  assert.equal(at(1), 50); // cap 100, jitter floor = cap/2
  assert.equal(at(1, () => 1), 100); // jitter ceiling = cap
  assert.equal(at(2), 100); // cap 200
  assert.equal(at(3), 200); // cap 400
  assert.equal(at(99), 5000); // capped at maxMs=10000 -> floor 5000
  assert.equal(at(99, () => 1), 10000);
  assert.ok(at(4, () => 0.5) >= at(3, () => 0.5), "backoff grows with attempt");
  assert.equal(computeBackoffDelay(5, { baseMs: 0, maxMs: 0 }), 0);
});

test("parseArgs: --mode / --status-port forms", () => {
  assert.deepEqual(parseArgs(["--mode", "prod", "--status-port", "7801"]), { mode: "prod", statusPort: "7801" });
  assert.deepEqual(parseArgs(["--mode=dev", "--status-port=7799"]), { mode: "dev", statusPort: "7799" });
  assert.throws(() => parseArgs(["--nope"]), /unknown argument/);
});

/* ─────────────── unit: log rotation ─────────────── */

test("RotatingLogWriter: size-based rotation keeps N files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-sup-rotate-"));
  try {
    const file = path.join(dir, "x.log");
    const w = new RotatingLogWriter(file, { maxBytes: 100, keep: 2 });
    w.write("a".repeat(60));
    w.write("b".repeat(60)); // rotate: x.log.1 = a*
    w.write("c".repeat(60)); // rotate: x.log.2 = a*, x.log.1 = b*
    w.write("d".repeat(60)); // rotate: x.log.2 = b*, x.log.1 = c*
    w.close();
    assert.equal(fs.readFileSync(file, "utf8"), "d".repeat(60));
    assert.equal(fs.readFileSync(`${file}.1`, "utf8"), "c".repeat(60));
    assert.equal(fs.readFileSync(`${file}.2`, "utf8"), "b".repeat(60));
    assert.equal(fs.existsSync(`${file}.3`), false, "oldest rotated file must be dropped beyond keep=2");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ─────────────── integration: real supervisor subprocess ─────────────── */

test(
  "supervisor: restarts crash-loop fixture with backoff, lockfile blocks 2nd instance, /health+/logs respond, SIGTERM kills live child",
  { timeout: 60000 },
  async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-supervisor-test-"));
    const counterFile = path.join(tmp, "starts.txt");
    const logDir = path.join(tmp, "logs");
    const lockFile = path.join(tmp, "supervisor.pid");
    const statusPort = await freePort();
    const healthUrl = `http://127.0.0.1:${statusPort}/health`;
    const logsUrl = `http://127.0.0.1:${statusPort}/logs?n=50`;

    // Fixture child: the script a `node -e` crash-loop would run, written to a temp
    // file so the supervisor can spawn it as `node <file>`. It appends its start
    // timestamp to $FIXTURE_COUNTER, crashes (exit 7) on its first 3 starts, then
    // stays alive — so the graceful-stop phase has a real live child to kill.
    const fixturePath = path.join(tmp, "crash-child.mjs");
    fs.writeFileSync(
      fixturePath,
      [
        'import fs from "node:fs";',
        "const counter = process.env.FIXTURE_COUNTER;",
        'fs.appendFileSync(counter, String(Date.now()) + "\\n");',
        'const n = fs.readFileSync(counter, "utf8").trim().split("\\n").filter(Boolean).length;',
        'console.log("fixture start #" + n + " pid=" + process.pid);',
        "if (n <= 3) {",
        '  console.error("fixture crashing");',
        "  process.exit(7);",
        "}",
        'const bye = (sig) => { console.log("fixture got " + sig); process.exit(0); };',
        'process.on("SIGTERM", () => bye("SIGTERM"));',
        'process.on("SIGINT", () => bye("SIGINT"));',
        "setInterval(() => {}, 1000);",
        "",
      ].join("\n"),
    );

    const baseEnv = { ...process.env };
    for (const k of Object.keys(baseEnv)) {
      if (/^SUPERVISOR_|^WINKIT_SUPERVISOR_/.test(k)) delete baseEnv[k];
    }
    delete baseEnv.SUPERVISOR_WEBHOOK_URL;
    const env = {
      ...baseEnv,
      SUPERVISOR_CHILDREN_JSON: JSON.stringify([
        {
          name: "fixture",
          command: process.execPath,
          args: [fixturePath],
          cwd: tmp,
          healthUrl: null,
          env: { FIXTURE_COUNTER: counterFile },
        },
      ]),
      SUPERVISOR_STATUS_PORT: String(statusPort),
      SUPERVISOR_LOCK_FILE: lockFile,
      SUPERVISOR_LOG_DIR: logDir,
      SUPERVISOR_BACKOFF_BASE_MS: "100",
      SUPERVISOR_BACKOFF_MAX_MS: "500",
      SUPERVISOR_MAX_RESTARTS: "100",
      SUPERVISOR_RESTART_WINDOW_MS: "60000",
      SUPERVISOR_HEALTH_INTERVAL_MS: "60000",
      SUPERVISOR_SHUTDOWN_TIMEOUT_MS: "3000",
      SUPERVISOR_LOG_MAX_BYTES: "65536",
      SUPERVISOR_LOG_KEEP: "2",
    };
    const supArgs = [SUPERVISOR, "--mode", "dev", "--status-port", String(statusPort)];

    const sup = spawnSupervisor(env, supArgs);
    let livePid = null;
    try {
      // /health responds with the documented shape.
      const health1 = await waitFor(
        "GET /health to respond",
        async () => {
          const r = await getJson(healthUrl);
          return r.status === 200 && r.body && r.body.version && Array.isArray(r.body.children) ? r : null;
        },
        { timeoutMs: 10000 },
      ).catch((e) => {
        throw new Error(`${e.message}\n--- supervisor output ---\n${sup.captured.text}`);
      });
      assert.equal(typeof health1.body.uptime, "number", "/health must report numeric uptime (seconds)");
      assert.equal(health1.body.children[0].name, "fixture");
      assert.equal(typeof health1.body.children[0].restarts, "number");
      assert.ok("status" in health1.body.children[0], "/health child must report status");

      // Lockfile exists and names the supervisor pid. Poll: the file can
      // exist a beat before its JSON content is flushed (CI flake).
      const lock = await waitFor("lockfile JSON to be readable", async () => {
        try { return JSON.parse(fs.readFileSync(lockFile, "utf8")); } catch { return null; }
      }, { timeoutMs: 10000 });
      assert.equal(lock.pid, sup.proc.pid, "lockfile pid must be the supervisor pid");

      // Restart with backoff actually happens: >=3 starts and >=2 restarts eventually,
      // with a real delay between the first three start timestamps (not an instant spin).
      const starts = await waitFor(
        "fixture to be restarted at least twice",
        async () => {
          const lines = fs.existsSync(counterFile) ? fs.readFileSync(counterFile, "utf8").trim().split("\n").filter(Boolean) : [];
          const h = await getJson(healthUrl).catch(() => null);
          const restarts = h && h.body && h.body.children[0] ? h.body.children[0].restarts : 0;
          return lines.length >= 3 && restarts >= 2 ? lines.map(Number) : null;
        },
        { timeoutMs: 15000 },
      );
      const span12 = starts[2] - starts[0];
      assert.ok(
        span12 >= 150,
        `expected backoff delay between crash-loop starts (first->third start span ${span12}ms, want >=150ms)`,
      );

      // Child stderr was captured to its rotating log file.
      const fixtureLog = path.join(logDir, "fixture.log");
      await waitFor(
        "fixture.log to contain captured stderr",
        () => (fs.existsSync(fixtureLog) && fs.readFileSync(fixtureLog, "utf8").includes("fixture crashing") ? true : null),
        { timeoutMs: 5000 },
      );

      // 4th incarnation stays alive with a stable pid. Require the 4th
      // start (counter >= 4) and 3 recorded restarts: status "running"
      // alone can catch crash incarnation 1-3 before its exit is
      // processed, and the pid then changes under the stability assert
      // (recurring CI flake, 2026-12-20).
      const running = await waitFor(
        "fixture 4th incarnation to be running",
        async () => {
          const lines = fs.existsSync(counterFile) ? fs.readFileSync(counterFile, "utf8").trim().split("\n").filter(Boolean) : [];
          const h = await getJson(healthUrl).catch(() => null);
          const c = h && h.body && h.body.children[0];
          return lines.length >= 4 && c && c.status === "running" && c.pid && c.restarts >= 3 ? c : null;
        },
        { timeoutMs: 15000 },
      );
      livePid = running.pid;
      await sleep(350);
      const hAgain = await getJson(healthUrl);
      assert.equal(hAgain.body.children[0].pid, livePid, "live fixture pid should be stable while it stays up");
      assert.ok(pidAlive(livePid), "fixture child should be alive before shutdown");

      // /logs?n= responds with captured lines.
      const logs = await getJson(logsUrl);
      assert.equal(logs.status, 200);
      assert.ok(Array.isArray(logs.body.lines) && logs.body.lines.length > 0, "/logs must return lines");
      assert.ok(logs.body.lines.some((l) => l.includes("fixture")), "/logs should contain fixture output");

      // Second instance refuses to start (single-instance lockfile).
      const sup2 = spawnSupervisor(env, supArgs);
      const exit2 = await awaitExit(sup2, 10000, "second supervisor instance");
      assert.equal(exit2.code, 1, `second instance must exit 1 (got code=${exit2.code} signal=${exit2.signal})`);
      assert.match(sup2.captured.text, /already running|lockfile/i, "second instance must explain the lockfile refusal");
      // First instance is unaffected.
      const hAfter = await getJson(healthUrl);
      assert.equal(hAfter.status, 200, "first supervisor must still serve /health after second instance was refused");

      // Graceful stop: SIGTERM to the supervisor kills the live child,
      // exits 0, and removes the lockfile.
      sup.proc.kill("SIGTERM");
      const exit1 = await awaitExit(sup, 15000, "supervisor graceful stop");
      assert.equal(exit1.code, 0, `supervisor must exit 0 on SIGTERM (got code=${exit1.code} signal=${exit1.signal})`);
      await waitFor("live fixture child to be killed", () => !pidAlive(livePid), { timeoutMs: 5000 });
      assert.ok(
        fs.readFileSync(fixtureLog, "utf8").includes("fixture got SIGTERM"),
        "fixture log should show the child received SIGTERM from the supervisor's process-group kill",
      );
      assert.equal(fs.existsSync(lockFile), false, "lockfile must be removed on graceful shutdown");
    } finally {
      try {
        if (sup.proc.exitCode === null && !sup.proc.signalCode) {
          try { process.kill(-sup.proc.pid, "SIGKILL"); } catch { try { sup.proc.kill("SIGKILL"); } catch {} }
        }
      } catch {}
      if (livePid && pidAlive(livePid)) {
        try { process.kill(livePid, "SIGKILL"); } catch {}
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
);
