#!/usr/bin/env node
// PERMANENT drain regression pack for daemon shutdown semantics (BUILDER-87).
// Designed to land verbatim as tests/daemon-drain.test.mjs:
//   landed as tests/daemon-drain.test.mjs (from the sprint drain pack)
//   node --test tests/daemon-drain.test.mjs
// Works from BOTH locations: the daemon path is resolved relative to THIS
// file (sprint/../public and tests/../public are the same app-root public/),
// with ./public and cwd fallbacks, plus a $WINKIT_DAEMON_PATH override.
// Node builtins only. Boots the real daemon per scenario on an ephemeral
// port with a temp WINKIT_HOME; pairs via the stdout pairing code.
//
//   node tests/daemon-drain.test.mjs                  # run the pack (node:test)
//   node tests/daemon-drain.test.mjs --selftest-broken
//       # sensitivity proof: neuter the SSE-end block in a TEMP COPY of the
//       # daemon and verify R2's assertions FAIL there (exit 0 = detected)

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SELFTEST_BROKEN = process.argv.includes("--selftest-broken");
const APP_ORIGIN = "http://localhost:3000";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const spawnedPids = [];

export function resolveDaemonPath() {
  const candidates = [
    process.env.WINKIT_DAEMON_PATH,
    path.join(HERE, "..", "public", "winkit.mjs"), // sprint/ and tests/ layouts
    path.join(HERE, "public", "winkit.mjs"),
    path.join(process.cwd(), "public", "winkit.mjs"),
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      const p = path.resolve(c);
      if (fs.existsSync(p)) return p;
    } catch {}
  }
  throw new Error(`cannot locate public/winkit.mjs (tried: ${candidates.join(", ")})`);
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === "EPERM";
  }
}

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

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex").slice(0, 16);

function spawnDaemon(daemonPath, home, port) {
  const child = spawn(process.execPath, [daemonPath, APP_ORIGIN, "--no-open"], {
    cwd: path.resolve(path.dirname(daemonPath), ".."),
    env: { ...process.env, WINKIT_HOME: home, WINKIT_PORT: String(port), WINKIT_DEFER_DOCKER_START: "1", WINKIT_NO_AUTO_DOCKER: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  spawnedPids.push(child.pid);
  child._lines = [];
  child._buf = "";
  child._pairCode = "";
  const onData = (d) => {
    child._buf += String(d);
    let i;
    while ((i = child._buf.indexOf("\n")) >= 0) {
      const line = child._buf.slice(0, i).trim();
      child._buf = child._buf.slice(i + 1);
      if (line) child._lines.push(line);
      const m = line.match(/pair=([A-Za-z0-9_-]+)/);
      if (m) child._pairCode = m[1];
    }
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  child._exit = new Promise((res) => child.once("exit", (code, signal) => res({ code, signal, at: Date.now() })));
  return child;
}

async function bootPair(daemonPath, existingHome = null) {
  const home = existingHome || fs.mkdtempSync(path.join(os.tmpdir(), "winkit-drainreg-"));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawnDaemon(daemonPath, home, port);
  const t0 = Date.now();
  let up = false;
  while (Date.now() - t0 < 20000) {
    try {
      const r = await fetch(base + "/ping", { signal: AbortSignal.timeout(1000) });
      if (r.ok) {
        up = true;
        break;
      }
    } catch {}
    await sleep(100);
  }
  if (!up) throw new Error(`no /ping on ${port}; tail=${child._lines.slice(-3).join(" | ")}`);
  let code = "";
  const c0 = Date.now();
  while (Date.now() - c0 < 8000 && !code) {
    code = child._pairCode;
    await sleep(50);
  }
  const pr = await (
    await fetch(base + "/auth/pair", { method: "POST", headers: { "content-type": "application/json", origin: APP_ORIGIN }, body: JSON.stringify({ code }) })
  )
    .json()
    .catch(() => ({}));
  if (!pr.token) throw new Error("pairing failed");
  return { child, token: pr.token, base, port, home, daemonPath };
}

async function api(base, p, token, method = "GET", body = null) {
  const headers = { origin: APP_ORIGIN, authorization: "Bearer " + token };
  if (body !== null) headers["content-type"] = "application/json";
  const r = await fetch(base + p, { method, headers, body: body === null ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(5000) });
  return { status: r.status, j: await r.json().catch(() => ({})) };
}

async function signalMeasure(child, sig = "SIGTERM") {
  const t0 = Date.now();
  child.kill(sig);
  let timer;
  const raced = await Promise.race([
    child._exit,
    new Promise((res) => {
      timer = setTimeout(() => res(null), 9000);
    }),
  ]);
  clearTimeout(timer);
  return {
    exit: raced ? (raced.signal ? "signal:" + raced.signal : "code:" + raced.code) : "HANG>9s",
    code: raced ? raced.code : null,
    exitMs: raced ? raced.at - t0 : null,
  };
}

async function awaitExit(child, timeoutMs = 9000) {
  let timer;
  const raced = await Promise.race([
    child._exit,
    new Promise((res) => {
      timer = setTimeout(() => res(null), timeoutMs);
    }),
  ]);
  clearTimeout(timer);
  return raced;
}

async function killQuiet(child) {
  if (child && child.exitCode === null && !child.signalCode) {
    try { child.kill("SIGKILL"); } catch {}
    await child._exit.catch(() => {});
  }
}

function fileHash(p) {
  try {
    return sha256(fs.readFileSync(p));
  } catch {
    return null;
  }
}

/** R2 core (reusable by the test and by --selftest-broken). */
async function runSseDrainScenario(daemonPath) {
  const { child, token, port, home } = await bootPair(daemonPath);
  const ah = { origin: APP_ORIGIN, authorization: "Bearer " + token };
  const sse = { status: null, headersAtMs: null, outcome: "pending", sawShutdownFrame: false };
  const tArm = Date.now();
  const req = http.get({ host: "127.0.0.1", port, path: "/events", headers: ah }, (res) => {
    sse.status = res.statusCode;
    sse.headersAtMs = Date.now() - tArm;
    res.on("data", (d) => {
      if (String(d).includes("event: shutdown")) sse.sawShutdownFrame = true;
    });
    res.on("end", () => (sse.outcome = "clean-end"));
    res.on("aborted", () => (sse.outcome = "aborted"));
  });
  req.on("error", (e) => {
    sse.outcome = "error:" + (e.code || e.message);
  });
  await sleep(500);
  const sessionsBefore = fileHash(path.join(home, "sessions.json"));
  const m = await signalMeasure(child, "SIGTERM");
  await sleep(300);
  const sessionsAfter = fileHash(path.join(home, "sessions.json"));
  await killQuiet(child);
  fs.rmSync(home, { recursive: true, force: true });
  return {
    ...m,
    headersAtMs: sse.headersAtMs,
    sseStatus: sse.status,
    sseOutcome: sse.outcome,
    sawShutdownFrame: sse.sawShutdownFrame,
    sessionsUnchanged: sessionsBefore !== null && sessionsBefore === sessionsAfter,
  };
}

function assertR2(r) {
  assert.ok(r.headersAtMs !== null && r.headersAtMs < 1000, `SSE headers must arrive <1s (flushHeaders regression), got ${r.headersAtMs}ms`);
  assert.equal(r.sseOutcome, "clean-end", `SSE client must get clean end, got ${r.sseOutcome}`);
  assert.equal(r.sawShutdownFrame, true, "SSE client must receive the shutdown frame");
  assert.ok(r.exitMs !== null && r.exitMs < 2000, `drain exit must be <2s (not the 5s force cap), got ${r.exitMs}ms`);
  assert.equal(r.exit, "code:0");
  assert.equal(r.sessionsUnchanged, true, "sessions.json must be unchanged by the drain");
}

/* ─────────────── --selftest-broken (sensitivity proof) ─────────────── */

const SSE_END_BLOCK = [
  "      for (const sseRec of [...liveSseResponses]) {",
  "        if (sseRec.frame !== false) { try { sseRec.res.write('event: shutdown\\ndata: {\"reason\":\"daemon draining\"}\\n\\n'); } catch {} }",
  "        try { sseRec.dispose(); } catch {}",
  "        if (sseRec.endResponse !== false) { try { sseRec.res.end(); } catch {} }",
  "      }",
  "      liveSseResponses.clear();",
].join("\n");

async function selftestBroken() {
  const daemonPath = resolveDaemonPath();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-drainreg-broken-"));
  const appRoot = path.join(tmp, "apps/winkit");
  const copyPath = path.join(appRoot, "public/winkit.mjs");
  fs.mkdirSync(path.dirname(copyPath), { recursive: true });
  fs.cpSync(path.join(path.dirname(daemonPath), "..", "shared"), path.join(appRoot, "shared"), { recursive: true });
  let src = fs.readFileSync(daemonPath, "utf8");
  const n = src.split(SSE_END_BLOCK).length - 1;
  if (n !== 1) {
    console.error(`SENSITIVITY FAILED: neuter anchor occurs ${n} times (expected 1) — daemon shutdown loop changed; update SSE_END_BLOCK`);
    fs.rmSync(tmp, { recursive: true, force: true });
    process.exit(1);
  }
  // Neuter ONLY the temp copy: stop ending tracked SSE responses at shutdown.
  src = src.replace(SSE_END_BLOCK, "      liveSseResponses.clear();");
  fs.writeFileSync(copyPath, src);
  const chk = spawnSync(process.execPath, ["--check", copyPath], { encoding: "utf8" });
  if (chk.status !== 0) {
    console.error(`SENSITIVITY FAILED: neutered copy does not syntax-check: ${chk.stderr}`);
    fs.rmSync(tmp, { recursive: true, force: true });
    process.exit(1);
  }
  let measured;
  try {
    measured = await runSseDrainScenario(copyPath);
  } catch (e) {
    console.error(`SENSITIVITY FAILED: broken-copy scenario crashed instead of measuring: ${e.message}`);
    fs.rmSync(tmp, { recursive: true, force: true });
    process.exit(1);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  let detected = false;
  let failureSummary = "";
  try {
    assertR2(measured);
  } catch (e) {
    detected = true;
    failureSummary = e.message;
  }
  console.log(`[selftest-broken] neutered-copy R2 measurements: ${JSON.stringify(measured)}`);
  if (detected) {
    console.log(`SENSITIVITY OK: R2 assertions detect the broken drain (${failureSummary})`);
    process.exit(0);
  }
  console.error("SENSITIVITY FAILED: R2 PASSED against the neutered daemon — assertions are blind");
  process.exit(1);
}

/* ─────────────── tests (skipped in --selftest-broken mode) ─────────────── */

if (SELFTEST_BROKEN) {
  await selftestBroken();
} else {
  const DAEMON = resolveDaemonPath();

  test("R1 idle SIGTERM: exit 0 fast, drain log line, port freed and rebindable", { timeout: 30000 }, async (t) => {
    const { child, port, home } = await bootPair(DAEMON);
    t.after(async () => {
      await killQuiet(child);
      fs.rmSync(home, { recursive: true, force: true });
    });
    const m = await signalMeasure(child, "SIGTERM");
    assert.equal(m.exit, "code:0", JSON.stringify(m));
    assert.ok(m.exitMs < 2000, `idle drain must exit <2s, got ${m.exitMs}ms`);
    assert.ok(child._lines.some((l) => /SIGTERM received.*draining/.test(l)), `shutdown log line missing: ${child._lines.slice(-3).join(" | ")}`);
    assert.ok(!pidAlive(child.pid), "daemon pid must be gone after exit");
    // Port freed and rebindable.
    await new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.once("error", reject);
      srv.listen(port, "127.0.0.1", () => srv.close(resolve));
    });
  });

  test("R2 SSE drain: headers <1s, clean end + shutdown frame, exit <2s, sessions unchanged", { timeout: 30000 }, async (t) => {
    void t;
    const r = await runSseDrainScenario(DAEMON);
    try {
      assertR2(r);
    } catch (e) {
      e.message += ` measurements=${JSON.stringify(r)}`;
      throw e;
    }
  });

  test("R3 slow POST completes 201 during drain, before exit", { timeout: 30000 }, async (t) => {
    const { child, token, port, home } = await bootPair(DAEMON);
    t.after(async () => {
      await killQuiet(child);
      fs.rmSync(home, { recursive: true, force: true });
    });
    const ah = { origin: APP_ORIGIN, authorization: "Bearer " + token };
    const BODY = JSON.stringify({ prompt: "drainreg-slow", dailyAt: "03:00", enabled: false });
    const slow = { outcome: "pending", status: null, doneAt: null };
    const slowReq = http.request(
      { host: "127.0.0.1", port, path: "/schedules", method: "POST", headers: { ...ah, "content-type": "application/json", "content-length": Buffer.byteLength(BODY) } },
      (res) => {
        slow.status = res.statusCode;
        res.on("data", () => {});
        res.on("end", () => {
          slow.outcome = "completed";
          slow.doneAt = Date.now();
        });
      },
    );
    slowReq.on("error", (e) => {
      slow.outcome = "error:" + (e.code || e.message);
    });
    slowReq.write(BODY.slice(0, 25));
    slowReq.flushHeaders();
    await sleep(300);
    const t0 = Date.now();
    child.kill("SIGTERM");
    await sleep(800);
    slowReq.end(BODY.slice(25));
    const raced = await awaitExit(child);
    assert.ok(raced, "daemon must exit after slow POST completes (no hang)");
    assert.equal(raced.code, 0, JSON.stringify(raced));
    assert.equal(slow.outcome, "completed", `slow POST must complete during drain: ${slow.outcome}`);
    assert.equal(slow.status, 201, `slow POST must answer 201, got ${slow.status}`);
    assert.ok(slow.doneAt !== null && slow.doneAt <= raced.at, `POST must complete before exit (doneAt=${slow.doneAt}, exitAt=${raced.at})`);
    assert.ok(raced.at - t0 < 3000, `exit must follow POST completion promptly, got ${raced.at - t0}ms after signal`);
    const sched = fs.readFileSync(path.join(home, "scheduler.json"), "utf8");
    assert.ok(sched.includes("drainreg-slow"), "slow POST must be persisted");
  });

  test("R4 double-signal: second SIGTERM during drain force-exits 1, no hang", { timeout: 30000 }, async (t) => {
    const { child, token, port, home } = await bootPair(DAEMON);
    let slowReq = null;
    t.after(async () => {
      try { slowReq?.destroy(); } catch {}
      await killQuiet(child);
      fs.rmSync(home, { recursive: true, force: true });
    });
    const ah = { origin: APP_ORIGIN, authorization: "Bearer " + token };
    const BODY = JSON.stringify({ prompt: "drainreg-double", dailyAt: "03:00", enabled: false });
    slowReq = http.request(
      { host: "127.0.0.1", port, path: "/schedules", method: "POST", headers: { ...ah, "content-type": "application/json", "content-length": Buffer.byteLength(BODY) } },
      (res) => res.resume(),
    );
    slowReq.on("error", () => {});
    slowReq.write(BODY.slice(0, 25));
    slowReq.flushHeaders();
    await sleep(300); // let the daemon dispatch the handler (in-flight, not idle-reapable)
    const t0 = Date.now();
    child.kill("SIGTERM");
    await sleep(400);
    assert.equal(child.exitCode, null, "daemon must still be draining at +400ms (slow POST incomplete)");
    child.kill("SIGTERM");
    const raced = await awaitExit(child);
    assert.ok(raced, "second signal must force exit (no hang)");
    assert.equal(raced.code, 1, `double-signal force path must exit 1, got ${raced.code}`);
    assert.ok(raced.at - t0 < 2500, `force exit must be prompt after 2nd signal, got ${raced.at - t0}ms from first`);
  });

  test("R5 SIGHUP behaves like SIGTERM: clean SSE end, exit 0, same drain log", { timeout: 30000 }, async (t) => {
    const { child, token, port, home } = await bootPair(DAEMON);
    t.after(async () => {
      await killQuiet(child);
      fs.rmSync(home, { recursive: true, force: true });
    });
    const ah = { origin: APP_ORIGIN, authorization: "Bearer " + token };
    const sse = { outcome: "pending", sawShutdownFrame: false };
    const req = http.get({ host: "127.0.0.1", port, path: "/events", headers: ah }, (res) => {
      res.on("data", (d) => {
        if (String(d).includes("event: shutdown")) sse.sawShutdownFrame = true;
      });
      res.on("end", () => (sse.outcome = "clean-end"));
      res.on("aborted", () => (sse.outcome = "aborted"));
    });
    req.on("error", (e) => {
      sse.outcome = "error:" + (e.code || e.message);
    });
    await sleep(400);
    const m = await signalMeasure(child, "SIGHUP");
    await sleep(200);
    assert.equal(m.exit, "code:0", JSON.stringify(m));
    assert.ok(m.exitMs < 2000, `SIGHUP drain must exit <2s, got ${m.exitMs}ms`);
    assert.ok(child._lines.some((l) => /SIGHUP received.*draining/.test(l)), `SIGHUP drain log missing: ${child._lines.slice(-3).join(" | ")}`);
    assert.equal(sse.outcome, "clean-end", `SSE must end cleanly on SIGHUP too, got ${sse.outcome}`);
    assert.equal(sse.sawShutdownFrame, true);
  });

  test("R6 state integrity: scheduler/sessions byte-identical across SIGTERM+SIGINT reboots; no orphans", { timeout: 60000 }, async (t) => {
    const first = await bootPair(DAEMON);
    const { token, base, home } = first;
    t.after(async () => {
      await killQuiet(first.child);
      fs.rmSync(home, { recursive: true, force: true });
    });
    const seed = await api(base, "/schedules", token, "POST", { prompt: "drainreg-sentinel", dailyAt: "03:00", enabled: false });
    assert.equal(seed.status, 201, `seed schedule must be created: ${seed.status}`);
    // Proactive briefs (ported to apps daemon) legitimately write brief-slot
    // marks into scheduler.json on boot ticks outside quiet hours; disable
    // briefs so this test isolates the drain invariant (no state corruption
    // across signals) from proactive state evolution, which is covered by
    // proactive-apps-mirror.test.mjs.
    const noBriefs = await api(base, "/proactive/settings", token, "PATCH", { briefsEnabled: false });
    assert.equal(noBriefs.status, 200, `proactive settings seed must succeed: ${noBriefs.status}`);
    const schedBefore = fs.readFileSync(path.join(home, "scheduler.json"));
    const sessBefore = fs.readFileSync(path.join(home, "sessions.json"));

    const m1 = await signalMeasure(first.child, "SIGTERM");
    assert.equal(m1.exit, "code:0", JSON.stringify(m1));
    assert.ok(fs.readFileSync(path.join(home, "scheduler.json")).equals(schedBefore), "scheduler.json must be byte-identical after SIGTERM");
    assert.ok(fs.readFileSync(path.join(home, "sessions.json")).equals(sessBefore), "sessions.json must be byte-identical after SIGTERM");

    const second = await bootPair(DAEMON, home);
    t.after(async () => {
      await killQuiet(second.child);
    });
    const m2 = await signalMeasure(second.child, "SIGINT");
    assert.equal(m2.exit, "code:0", JSON.stringify(m2));
    assert.ok(fs.readFileSync(path.join(home, "scheduler.json")).equals(schedBefore), "scheduler.json must survive the second boot + SIGINT byte-identical");
    assert.ok(second.child._lines.some((l) => /SIGINT received.*draining/.test(l)), "SIGINT drain log missing");

    await sleep(300);
    for (const pid of spawnedPids) {
      assert.ok(!pidAlive(pid), `orphan daemon process still alive: pid ${pid}`);
    }
  });

  test("R7 handler-source assertions: drain registrations cannot silently disappear", () => {
    const src = fs.readFileSync(DAEMON, "utf8");
    const count = (needle) => src.split(needle).length - 1;
    const sliceFrom = (needle, len) => {
      const i = src.indexOf(needle);
      assert.ok(i >= 0, `anchor missing from daemon source: ${needle.slice(0, 70)}`);
      return src.slice(i, i + len);
    };

    assert.ok(src.includes("const liveSseResponses = new Set();"), "liveSseResponses registry declaration missing");
    assert.ok(sliceFrom('"/events"', 900).includes("liveSseResponses.add"), "/events must register its SSE response (63 coverage)");
    assert.ok(sliceFrom("function streamRun", 1800).includes("liveSseResponses.add"), "streamRun must register its SSE response (63 coverage)");

    assert.ok(count("frame: false") >= 2, `provider records must opt out of the shutdown frame (found ${count("frame: false")})`);
    assert.ok(count("reader.cancel()") >= 2, `provider reader loops must cancel on dispose (found ${count("reader.cancel()")})`);
    assert.ok(count("r.body?.cancel()") >= 1, "anthropic passthrough must cancel its body on dispose");
    assert.ok(sliceFrom("const gwRec", 400).includes("endResponse: false"), "gateway record must let the loop end the response itself");

    assert.ok(src.includes("const liveUpgradeSockets = new Set();"), "liveUpgradeSockets registry declaration missing");
    assert.equal(count("liveUpgradeSockets.add(socket)"), 2, "both upgrade sites (VNC + preview) must track their sockets");
    assert.ok(sliceFrom("for (const sock of [...liveUpgradeSockets])", 200).includes("sock.end()"), "shutdown must end tracked upgrade sockets");
    assert.ok(sliceFrom("for (const sseRec of [...liveSseResponses])", 600).includes("sseRec.res.end()"), "shutdown must end tracked SSE responses");
  });
}
