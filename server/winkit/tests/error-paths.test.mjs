/**
 * Error-path regression tests: provider 429/402 handling, queue restart
 * recovery, pairing failures and daemon bind/startup failures.
 *
 * Each fix here is a root cause, not a symptom:
 *  - a 402/429 route must cool down and fail over, and Retry-After (seconds or
 *    HTTP-date) must survive to the caller;
 *  - a restarted queue must not resurrect a dead run's identity or leave
 *    unprunable "finished" items, and a full queue must not consume a one-off;
 *  - a malformed pairing request must not burn the one-time code, and an
 *    unreachable daemon must not be reported as a successful pairing;
 *  - a second daemon that loses the port must not delete the live daemon's
 *    auto-pair secret.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { tmp } from "./helpers.mjs";

const daemon = await import("../public/winkit.mjs");
const client = await import("../src/lib/daemon.ts");
const { MAX_PENDING_QUEUE } = await import("../daemon/runs/scheduler.mjs");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ───────────────────────── provider 429 / 402 ───────────────────────── */

test("Retry-After accepts delta-seconds and HTTP-date, never NaN", () => {
  assert.equal(daemon.parseRetryAfterMs("120"), 120_000);
  assert.equal(daemon.parseRetryAfterMs("0"), 0);
  assert.equal(daemon.parseRetryAfterMs(""), 0);
  assert.equal(daemon.parseRetryAfterMs(null), 0);
  assert.equal(daemon.parseRetryAfterMs("not-a-date"), 0);
  const now = Date.parse("2026-01-01T00:00:00Z");
  assert.equal(daemon.parseRetryAfterMs("Thu, 01 Jan 2026 00:01:30 GMT", now), 90_000);
  assert.equal(daemon.parseRetryAfterMs("Thu, 01 Jan 2020 00:00:00 GMT", now), 0, "past dates clamp to 0");
});

test("route health: 429 honours Retry-After, 402 gets an account-level cooldown", () => {
  const now = 1_000_000;
  let health = daemon.recordRouteOutcome({}, "p1::m", { ok: false, status: 429, retryAfterMs: 7_000, now });
  assert.equal(health["p1::m"].cooldownUntil, now + 7_000);
  assert.equal(health["p1::m"].lastStatus, 429);
  health = daemon.recordRouteOutcome({}, "p2::m", { ok: false, status: 402, now });
  assert.equal(health["p2::m"].cooldownUntil, now + 300_000); // Astra provider-health: 402 account cooldown 5m
  assert.equal(health["p2::m"].lastStatus, 402);
});

const fakeRes = () => ({
  status: 0, body: "", headers: {},
  on() {}, removeListener() {},
  writeHead(s, h) { this.status = s; this.headers = h || {}; },
  write(c) { this.body += typeof c === "string" ? c : Buffer.from(c).toString(); },
  end(b) { if (b) this.body += b; },
});
const cand = (profileId, model) => ({ profileId, providerId: "openai", protocol: "openai-chat", baseUrl: "https://provider.example/v1", apiKey: "k", model, label: profileId });
const okJson = { id: "chatcmpl-1", choices: [{ message: { content: "done" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 2 } };
const upstreamResp = (status, headers = {}) => ({
  ok: status < 300, status,
  headers: { get: (k) => headers[String(k).toLowerCase()] ?? null, forEach() {} },
  text: async () => JSON.stringify(okJson),
  json: async () => okJson,
  body: null,
});

async function runGateway({ candidates, handler, maxAttempts = 5 }) {
  const work = tmp("winkit-gw-err-");
  const w = { id: "ws-gw", work, runtimePlan: null, run: null };
  const upstream = {
    protocol: "openai-chat", baseUrl: "https://provider.example/v1", apiKey: "k", model: candidates[0].model, maxTokens: 1000,
    routing: { strategy: "fallback", candidates, health: {}, maxAttempts },
  };
  const res = fakeRes();
  const real = globalThis.fetch;
  let n = 0;
  globalThis.fetch = async () => handler(++n);
  try {
    await daemon.gatewayMessages({}, res, { model: "claude-sonnet-4", max_tokens: 100, messages: [{ role: "user", content: "hi" }] }, upstream, w);
  } finally {
    globalThis.fetch = real;
  }
  return { res, w };
}

test("402 fails over to the next provider and is recorded as a provider outage", async () => {
  const { w, res } = await runGateway({
    candidates: [cand("p1", "gpt-4o"), cand("p2", "deepseek-chat")],
    handler: (n) => (n === 1 ? upstreamResp(402) : upstreamResp(200)),
  });
  assert.equal(res.status, 200);
  const outcomes = w.routeOutcomes || [];
  assert.equal(outcomes.length, 2);
  assert.equal(outcomes[0].status, 402);
  assert.equal(outcomes[0].outcome, "provider-outage");
  assert.equal(outcomes[1].outcome, "unknown");
});

test("exhausted 429 keeps upstream Retry-After on the final error response", async () => {
  const { res } = await runGateway({
    candidates: [cand("p1", "gpt-4o")],
    maxAttempts: 1,
    handler: () => upstreamResp(429, { "retry-after": "2" }),
  });
  assert.equal(res.status, 429);
  assert.equal(res.headers["retry-after"], "2");
});

test("gatewayOutcomeKind treats billing (402) as an availability failure", () => {
  assert.equal(daemon.gatewayOutcomeKind(402), "provider-outage");
  assert.equal(daemon.gatewayOutcomeKind(429), "provider-outage");
  assert.equal(daemon.gatewayOutcomeKind(404), "model-failure");
});

/* ───────────────────────── queue restart & persistence ───────────────────────── */

const queued = (id, over = {}) => ({
  id, workspaceId: "default", scheduleId: null, watcherId: null, trigger: "manual", kind: "run",
  priority: 0, prompt: "hi", profileId: null, model: "", runtimePlan: null, status: "queued",
  runId: null, pid: null, attempts: 0, retryAt: null, error: null, enqueuedAt: 1, startedAt: null, finishedAt: null,
  ...over,
});

test("a requeued job never inherits the dead run's identity", () => {
  const store = { version: 1, schedules: [], pausedAll: false, queue: [queued("q-abc12345", { runId: "run-old", error: "old failure", attempts: 1 })] };
  const claimed = daemon.claimNextQueueItem(store, "default", 2_000, process.pid);
  assert.equal(claimed.runId, null, "cancel must target the new run, not the dead one");
  assert.equal(claimed.error, null);
  assert.equal(claimed.finishedAt, null);
});

test("a clean finish clears a stale error from an earlier attempt", () => {
  const store = { version: 1, schedules: [], pausedAll: false, queue: [queued("q-fin00001", { status: "running", error: "stale" })] };
  daemon.finishQueueItem(store, "q-fin00001", { status: "done" }, 1_000);
  assert.equal(store.queue[0].error, null);
  const failed = { version: 1, schedules: [], pausedAll: false, queue: [queued("q-fin00002", { status: "running" })] };
  daemon.finishQueueItem(failed, "q-fin00002", { status: "error", error: "boom" }, 1_000);
  assert.equal(failed.queue[0].error, "boom");
});

test("journal-terminal crash reconciliation stamps finishedAt so the item can be pruned", () => {
  const now = Date.now();
  const store = daemon.normalizeSchedulerStore(
    { queue: [queued("q-done0001", { status: "running", pid: 999_999, attempts: 1, runId: "run-1" })] },
    now, process.pid, { journalStatus: () => "done" },
  );
  const item = store.queue[0];
  assert.equal(item.status, "done");
  assert.equal(item.finishedAt, now);
  assert.equal(daemon.pruneSchedulerQueue(store, now + 25 * 3_600_000, 24 * 3_600_000), true);
  assert.equal(store.queue.length, 0);
});

test("a full queue does not consume a one-off schedule", () => {
  const now = Date.now();
  const schedule = { id: "s-abcdef12", workspaceId: "default", prompt: "once", runAt: now + 1_000, enabled: true, nextRunAt: now + 1_000 };
  const store = {
    schedules: [schedule],
    queue: Array.from({ length: MAX_PENDING_QUEUE }, (_, i) => queued("q-" + String(i).padStart(8, "0"), { enqueuedAt: i })),
  };
  assert.equal(daemon.enqueueScheduleRun(store, schedule, now), null);
  assert.equal(schedule.enabled, true, "one-off stays armed until it is actually enqueued");
  assert.equal(schedule.nextRunAt, now + 1_000);
  assert.equal(store.queue.length, MAX_PENDING_QUEUE);
});

test("a past-due one-off fires once instead of spinning on a null nextRunAt", () => {
  const now = Date.now();
  const store = { schedules: [], queue: [] };
  const schedule = { id: "s-abcdef12", workspaceId: "default", prompt: "late", runAt: now - 1_000, enabled: true, nextRunAt: null };
  assert.equal(daemon.advanceDueSchedule(store, schedule, now), true);
  assert.equal(store.queue.length, 1);
  assert.equal(store.queue[0].scheduleId, schedule.id);
  assert.equal(schedule.enabled, false, "one-off is disabled after firing");
  assert.equal(daemon.advanceDueSchedule(store, schedule, now + 1), false);
  assert.equal(store.queue.length, 1);
});

test("proactive enqueue respects the pending cap and is never implicitly repeat-safe", () => {
  const full = { queue: Array.from({ length: MAX_PENDING_QUEUE }, () => ({ workspaceId: "default", status: "queued" })) };
  assert.equal(daemon.enqueueProactiveRun(full, "default", { prompt: "p", trigger: "watcher" }), null);
  const item = daemon.enqueueProactiveRun({ queue: [] }, "default", { prompt: "p", trigger: "watcher" });
  assert.ok(item);
  assert.equal(item.repeatSafe, false, "a crashed proactive run pauses for review, never auto-retries");
});

/* ───────────────────────── pairing client failures ───────────────────────── */

test("pairDaemon: unreachable daemon errors instead of returning a fake token", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("ECONNREFUSED"); };
  try {
    await assert.rejects(() => client.pairDaemon("http://127.0.0.1:1/", "some-pairing-code"), /unreachable/);
  } finally {
    globalThis.fetch = real;
  }
});

test("pairDaemon: legacy 404 falls back to token only after daemon+token verification; 429 carries retry info", async () => {
  const real = globalThis.fetch;
  try {
    // Verified legacy daemon: /auth/pair 404s, health has the Winkit shape,
    // and the value authenticates against /state.
    globalThis.fetch = async (url, opts) => {
      const u = String(url);
      if (u.endsWith("/auth/pair")) return new Response("", { status: 404 });
      if (u.endsWith("/health")) return new Response(JSON.stringify({ ok: true, version: "0.2.0", mode: "runner" }), { status: 200 });
      if (u.endsWith("/state")) {
        assert.equal(opts.headers.authorization, "Bearer legacy-code");
        return new Response(JSON.stringify({}), { status: 200 });
      }
      throw new Error("unexpected fetch " + u);
    };
    assert.equal(await client.pairDaemon("http://legacy.example", "legacy-code"), "legacy-code");
    // 404 from a non-Winkit service (static host / wrong port): never paired.
    globalThis.fetch = async (url) => String(url).endsWith("/health")
      ? new Response("<html>hello</html>", { status: 200 })
      : new Response("", { status: 404 });
    await assert.rejects(() => client.pairDaemon("http://static.example", "some-code"), /not a Winkit daemon/);
    // Winkit health shape but the value does not authenticate: never paired.
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith("/health")) return new Response(JSON.stringify({ ok: true, version: "0.2.0", mode: "runner" }), { status: 200 });
      if (u.endsWith("/state")) return new Response("", { status: 401 });
      return new Response("", { status: 404 });
    };
    await assert.rejects(() => client.pairDaemon("http://legacy.example", "wrong-code"), /not a Winkit daemon/);
    globalThis.fetch = async () => new Response(JSON.stringify({ error: "too many pairing attempts" }), { status: 429, headers: { "retry-after": "42" } });
    await assert.rejects(() => client.pairDaemon("http://busy.example", "code"), /too many pairing attempts.*42/);
  } finally {
    globalThis.fetch = real;
  }
});

/* ───────────────────────── daemon startup / pairing integration ───────────────────────── */

const PORT = 20_000 + Math.floor(Math.random() * 800);
const BASE = "http://127.0.0.1:" + PORT;
const HOME = tmp("winkit-error-paths-home-");
const daemonEnv = () => ({ ...process.env, WINKIT_HOME: HOME, WINKIT_PORT: String(PORT), WINKIT_NO_AUTO_DOCKER: "1", WINKIT_DISABLE_SCHEDULER: "1" });
const spawnDaemon = () => {
  const child = spawn(process.execPath, ["public/winkit.mjs", "http://localhost:3000", "--no-open"], { env: daemonEnv(), stdio: ["ignore", "pipe", "pipe"] });
  child.stdoutText = "";
  child.stderrText = "";
  child.stdout.on("data", (d) => { child.stdoutText += d; });
  child.stderr.on("data", (d) => { child.stderrText += d; });
  return child;
};
const pairCodeFrom = (text) => {
  const m = String(text).match(/pair=([A-Za-z0-9_-]+)/g);
  return m ? m[m.length - 1].slice(5) : "";
};

test("daemon startup: failed bind keeps the live instance's secret and pairing", async (t) => {
  const first = spawnDaemon();
  t.after(() => first.kill("SIGTERM"));
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(BASE + "/ping")).ok) break; } catch {}
    await sleep(100);
  }
  for (let i = 0; i < 100 && !pairCodeFrom(first.stdoutText); i++) await sleep(50);
  assert.ok(pairCodeFrom(first.stdoutText), "daemon printed a pairing code");

  const secretFile = path.join(HOME, "local-pair");
  const secretBefore = fs.readFileSync(secretFile, "utf8");

  // A second instance on the same port must fail loudly and leave no trace.
  const second = spawnDaemon();
  const exitCode = await new Promise((resolve) => second.on("exit", (code) => resolve(code)));
  assert.notEqual(exitCode, 0);
  assert.match(second.stderrText, /already in use/);
  assert.equal(fs.readFileSync(secretFile, "utf8"), secretBefore, "failed instance must not delete the live auto-pair secret");

  const local = await fetch(BASE + "/auth/local-pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ secret: secretBefore.trim() }) });
  assert.equal(local.status, 200, "live daemon still accepts its secret");

  // A valid one-time code is not burned by a malformed request.
  const code = pairCodeFrom(first.stdoutText);
  const pair = (body) => fetch(BASE + "/auth/pair", { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000" }, body: JSON.stringify(body) });
  assert.equal((await pair({ code, workspaceId: "../evil" })).status, 400);
  assert.equal((await pair({ code })).status, 200, "same code still pairs after the 400");
});
