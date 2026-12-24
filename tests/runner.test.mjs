import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { daemon } from "./helpers.mjs";

const {
  runnerConfig,
  computeModeFor,
  runnerCapabilities,
  runnerHostCwd,
  runnerMcpServers,
  normalizeSchedulerStore,
  claimNextQueueItem,
  finishQueueItem,
  queueCapsExceeded,
  queueUsageToday,
  runnerStatusSnapshot,
  enqueueManualRun,
  pauseQueuedRun,
  resumeQueuedRun,
  cancelQueuedRun,
  setQueuePausedAll,
  SCHEDULER_FILE,
} = daemon;

test("runner config: env opt-in, caps clamped, VM attach separate", () => {
  assert.equal(runnerConfig({}).enabled, false);
  assert.equal(runnerConfig({ WINKIT_RUNNER: "1" }).enabled, true);
  assert.equal(runnerConfig({ WINKIT_COMPUTE_MODE: "runner" }).enabled, true);
  assert.equal(runnerConfig({ WINKIT_RUNNER: "1" }).vmAttach, false);
  assert.equal(runnerConfig({ WINKIT_RUNNER: "1", WINKIT_RUNNER_VM_ATTACH: "1" }).vmAttach, true);
  assert.equal(runnerConfig({ WINKIT_RUNNER_MAX_CONCURRENT: "99" }).maxConcurrentJobs, 16);
  assert.equal(runnerConfig({ WINKIT_RUNNER_DAILY_TOKEN_CAP: "5000" }).dailyTokenCap, 5000);
});

test("compute mode: body request wins, daemon default otherwise, VM untouched by default", () => {
  assert.equal(computeModeFor({}, {}), "vm");
  assert.equal(computeModeFor({}, { WINKIT_RUNNER: "1" }), "runner");
  assert.equal(computeModeFor({ compute: { mode: "runner" } }, {}), "runner");
  assert.equal(computeModeFor({ runner: true }, {}), "runner");
  assert.equal(computeModeFor({ compute: { mode: "vm" } }, { WINKIT_RUNNER: "1" }), "vm");
  assert.equal(computeModeFor({ runner: false }, { WINKIT_RUNNER: "1" }), "vm");
});

test("capabilities: computer-use only with VM, honest headless flags", () => {
  const headless = runnerCapabilities("runner", false);
  assert.equal(headless.headless, true);
  assert.equal(headless.shell, true);
  assert.equal(headless.browserViaProxy, true);
  assert.equal(headless.computerUse, false);
  assert.equal(headless.liveView, false);
  // H4: attachment/mode alone never advertises computer-use; only a mounted
  // computer tool or validated desktop transport does.
  assert.equal(runnerCapabilities("runner", true).computerUse, false);
  assert.equal(runnerCapabilities("runner", true).liveView, true);
  assert.equal(runnerCapabilities("vm", false).computerUse, false);
  assert.equal(runnerCapabilities("vm", { vmAttached: true, computerTransport: true }).computerUse, true);
  assert.equal(runnerCapabilities("runner", { vmAttached: true, mountedTools: ["computer"] }).computerUse, true);
});

test("runner host cwd maps /workspace into the host workspace and cannot escape", () => {
  const w = { work: "/tmp/ws/work" };
  assert.equal(runnerHostCwd(w, { cwd: "/workspace" }), "/tmp/ws/work");
  assert.equal(runnerHostCwd(w, { cwd: "/workspace/.winkit/swarm/r/lane" }), "/tmp/ws/work/.winkit/swarm/r/lane");
  assert.equal(runnerHostCwd(w, { cwd: "/etc" }), "/tmp/ws/work");
  assert.equal(runnerHostCwd(w, { cwd: "/workspace/../../etc" }), "/tmp/ws/work");
});

test("runner MCP set drops computer-use, rewrites built-ins and proxy URLs", () => {
  // runnerMcpServers drops servers whose script is absent on the host, so the
  // rewritten contexts script must exist under vmDir for it to survive.
  const vmDir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-runner-vm-"));
  fs.writeFileSync(path.join(vmDir, "contexts-mcp.cjs"), "// test stub\n");
  const out = runnerMcpServers(
    {
      computer: { command: "node", args: ["/opt/winkit/computer-mcp.cjs"], env: { DISPLAY: ":1" } },
      playwright: { command: "playwright-mcp", args: ["--cdp-endpoint", "http://127.0.0.1:9222"] },
      "browser-local": { command: "node", args: ["/opt/winkit/browser-mcp.cjs"] },
      "winkit-contexts": { command: "node", args: ["/opt/winkit/contexts-mcp.cjs"], env: { WINKIT_WORKSPACE: "/workspace" } },
      "browser-cloud": { type: "http", url: "http://127.0.0.1:8787/browseruse/v3/mcp" },
      custom: { command: "npx", args: ["some-mcp"] },
    },
    { workspaceDir: "/tmp/ws/work", proxyPort: 49152, vmDir },
  );
  assert.equal(out.computer, undefined);
  assert.equal(out.playwright, undefined);
  assert.equal(out["browser-local"], undefined);
  assert.deepEqual(out["winkit-contexts"].args, [path.join(vmDir, "contexts-mcp.cjs")]);
  assert.equal(out["winkit-contexts"].env.WINKIT_WORKSPACE, "/tmp/ws/work");
  assert.equal(out["browser-cloud"].url, "http://127.0.0.1:49152/browseruse/v3/mcp");
  assert.deepEqual(out.custom, { command: "npx", args: ["some-mcp"] });
});

const job = (id, over = {}) => ({
  id, workspaceId: "default", scheduleId: null, trigger: "manual", kind: "run", priority: 0,
  prompt: "hi", profileId: null, model: "", runtimePlan: null, status: "queued", runId: null,
  pid: null, attempts: 0, retryAt: null, error: null, enqueuedAt: 1000, startedAt: null, finishedAt: null,
  ...over,
});

test("job queue: priority order, paused never claims, pause-all kill switch", () => {
  const store = { version: 1, schedules: [], pausedAll: false, queue: [
    job("q-low00001", { priority: -1, enqueuedAt: 1000 }),
    job("q-high0001", { priority: 5, enqueuedAt: 2000 }),
    job("q-paused01", { priority: 9, status: "paused", enqueuedAt: 500 }),
  ] };
  const claimed = claimNextQueueItem(store, "default", 3000, 4242);
  assert.equal(claimed.id, "q-high0001");
  store.pausedAll = true;
  assert.equal(claimNextQueueItem(store, "default", 3000, 4242), null);
});

test("job queue: daily caps block claiming, usage counts finished today only", () => {
  const now = Date.now();
  const store = { version: 1, schedules: [], pausedAll: false, queue: [
    job("q-done0001", { status: "done", finishedAt: now, tokensUsed: 900, costUsd: 1.5 }),
    job("q-old00001", { status: "done", finishedAt: now - 3 * 24 * 3600_000, tokensUsed: 99999, costUsd: 99 }),
    job("q-next0001", {}),
  ] };
  assert.deepEqual(queueUsageToday(store, "default", now), { tokens: 900, costUsd: 1.5, cacheTokens: 0, unknownCostJobs: 0 });
  assert.match(queueCapsExceeded(store, "default", { dailyTokenCap: 900 }, now), /token cap/);
  assert.match(queueCapsExceeded(store, "default", { dailySpendCapUsd: 1.5 }, now), /spend cap/);
  assert.equal(queueCapsExceeded(store, "default", { dailyTokenCap: 1000 }, now), null);
  assert.equal(claimNextQueueItem(store, "default", now, 4242, { dailyTokenCap: 900 }), null);
});

test("job queue: finish records usage for caps", () => {
  const store = { version: 1, schedules: [], pausedAll: false, queue: [job("q-run00001", { status: "running", pid: 4242 })] };
  const done = finishQueueItem(store, "q-run00001", { status: "done", runId: "r1", tokensUsed: 123, costUsd: 0.25 }, Date.now());
  assert.equal(done.tokensUsed, 123);
  assert.equal(done.costUsd, 0.25);
});

test("crash resume: interrupted jobs requeue, repeated interruptions give up", () => {
  const now = Date.now();
  const store = normalizeSchedulerStore({ queue: [
    { id: "q-crash001", workspaceId: "default", prompt: "hi", status: "running", pid: 999999, attempts: 1 },
    { id: "q-crash002", workspaceId: "default", prompt: "hi", status: "running", pid: 999999, attempts: 3 },
    { id: "q-paused01", workspaceId: "default", prompt: "hi", status: "paused", priority: 4, kind: "swarm-lane" },
  ] }, now, process.pid);
  const resumed = store.queue.find((q) => q.id === "q-crash001");
  assert.equal(resumed.status, "queued");
  assert.match(resumed.error, /resumed after daemon restart/);
  assert.equal(store.queue.find((q) => q.id === "q-crash002").status, "error");
  const paused = store.queue.find((q) => q.id === "q-paused01");
  assert.equal(paused.status, "paused");
  assert.equal(paused.kind, "swarm-lane");
  assert.equal(paused.priority, 4);
});

test("runner status snapshot: depth, active trajectory, caps", () => {
  const store = { version: 1, schedules: [], pausedAll: true, queue: [
    job("q-a0000001", { status: "queued" }),
    job("q-b0000001", { status: "running", runId: "run-123", startedAt: 2000, kind: "autonomous" }),
  ] };
  const snap = runnerStatusSnapshot(store, "default", { env: { WINKIT_RUNNER: "1" }, now: Date.now() });
  assert.equal(snap.mode, "runner");
  assert.equal(snap.pausedAll, true);
  assert.equal(snap.queueDepth, 1);
  assert.equal(snap.activeJobs[0].trajectory, "/runs/run-123/stream");
  assert.equal(snap.capabilities.computerUse, false);
});

test("job pause/resume/pause-all persist through the store", () => {
  const item = enqueueManualRun("default", { prompt: "runner job", kind: "one-off", priority: 2, mode: "runner" });
  assert.equal(item.kind, "one-off");
  assert.equal(item.mode, "runner");
  assert.equal(pauseQueuedRun("default", item.id).status, "paused");
  assert.equal(resumeQueuedRun("default", item.id).status, "queued");
  const paused = pauseQueuedRun("default", item.id);
  assert.equal(paused.status, "paused");
  const cancelled = cancelQueuedRun({ id: "default" }, paused.id);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(typeof cancelled.finishedAt, "number");
  assert.throws(() => cancelQueuedRun({ id: "default" }, paused.id), /already finished/);
  assert.equal(setQueuePausedAll(true).pausedAll, true);
  assert.equal(setQueuePausedAll(false).pausedAll, false);
  assert.ok(SCHEDULER_FILE.endsWith("scheduler.json"));
});

/* ── pairing polish: client exchange contract, error clarity, legacy + local auto-pair ── */

const pairClient = await import("../src/lib/daemon.ts");

const withFetch = async (mock, fn) => {
  const original = globalThis.fetch;
  globalThis.fetch = mock;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
};

const jsonRes = (status, payload, headers = {}) =>
  new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json", ...headers } });

test("pairDaemon exchanges a one-time code for a scoped token with one request", async () => {
  const calls = [];
  const code = "fixture-one-time-code-0123456789";
  const token = await withFetch(async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return jsonRes(200, { token: "sess-fixture-token", scope: "workspace", expiresAt: 1, method: "code" });
  }, () => pairClient.pairDaemon("http://127.0.0.1:7777///", `  ${code}  `));
  assert.equal(token, "sess-fixture-token");
  assert.equal(calls.length, 1, "no hidden retry that burns rate limit");
  assert.equal(calls[0].url, "http://127.0.0.1:7777/auth/pair");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.credentials, "include");
  assert.deepEqual(JSON.parse(calls[0].init.body), { code });
});

test("pairDaemon surfaces expiry, reuse, revocation, rate limit and malformed responses clearly", async () => {
  const code = "fixture-one-time-code-0123456789";
  const cases = [
    [jsonRes(401, { error: "pairing code expired" }), /pairing code expired/],
    [jsonRes(401, { error: "no active pairing code" }), /no active pairing code/],
    [jsonRes(401, { error: "invalid pairing code" }), /invalid pairing code/],
    [jsonRes(401, { error: "pairing code revoked after too many failures", revoked: true }), /revoked after too many failures/],
    [jsonRes(429, { error: "too many pairing attempts" }, { "retry-after": "12" }), /too many pairing attempts; retry in 12s/],
    [jsonRes(429, { error: "too many pairing attempts" }), /too many pairing attempts$/],
    [jsonRes(200, { scope: "workspace" }), /daemon returned no session token/],
    [new Response("<html>bad gateway</html>", { status: 502, headers: { "content-type": "text/html" } }), /pairing failed \(502\)/],
  ];
  for (const [res, expected] of cases) {
    await withFetch(async () => res.clone(), async () => {
      await assert.rejects(() => pairClient.pairDaemon("http://127.0.0.1:7777", code), expected);
    });
  }
});

test("pairDaemon requires a code, falls back only on 404, and never stores a code when unreachable", async () => {
  let called = 0;
  await withFetch(async () => { called++; return jsonRes(200, { token: "x" }); }, async () => {
    for (const bad of ["", "   ", undefined, null]) {
      await assert.rejects(() => pairClient.pairDaemon("http://127.0.0.1:7777", bad), /pairing code is required/);
    }
  });
  assert.equal(called, 0, "blank codes are rejected before spending a pairing attempt");

  // Pre-Phase-A daemon has no /auth/pair route: the pasted value is the
  // operator token, but only after the address proves it is a Winkit
  // daemon (health shape) and the value authenticates on /state.
  const legacy = await withFetch(async (url) => {
    const u = String(url);
    if (u.endsWith("/auth/pair")) return new Response("not found", { status: 404 });
    if (u.endsWith("/health")) return jsonRes(200, { ok: true, version: "0.3.0", mode: "runner", vmAttach: false });
    if (u.endsWith("/state")) return jsonRes(200, { ok: true });
    return new Response("not found", { status: 404 });
  }, () => pairClient.pairDaemon("http://127.0.0.1:7777", "  fixture-legacy-operator-token  "));
  assert.equal(legacy, "fixture-legacy-operator-token");

  // A 404 from something that is not a Winkit daemon never stores the code.
  await withFetch(async () => new Response("not found", { status: 404 }), async () => {
    await assert.rejects(
      () => pairClient.pairDaemon("http://127.0.0.1:7777", "fixture-not-a-daemon-code"),
      /not a Winkit daemon/,
    );
  });

  // Unreachable is an error, not a silent legacy fallback that saves the code as a token.
  await withFetch(async () => { throw new TypeError("fetch failed"); }, async () => {
    await assert.rejects(() => pairClient.pairDaemon("http://127.0.0.1:7777", "fixture-unreachable-code-0123"), /daemon unreachable/);
  });
});

test("requestLocalAutoPair returns clear availability/reason on success, sign-in, errors and unreachable server", async () => {
  const run = (mock) => withFetch(mock, () => pairClient.requestLocalAutoPair());
  const calls = [];
  const ok = await run(async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return jsonRes(200, { available: true, token: "local-fixture-token" });
  });
  assert.deepEqual(ok, { available: true, token: "local-fixture-token" });
  assert.equal(calls[0].url, "/api/daemon/local-pair");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.credentials, "same-origin");

  const signIn = await run(async () => jsonRes(401, { available: false, signInRequired: true, reason: "sign in to pair with the local daemon" }));
  assert.equal(signIn.available, false);
  assert.equal(signIn.signInRequired, true);
  assert.match(signIn.reason, /sign in to pair/);

  const serverErr = await run(async () => new Response("boom", { status: 500 }));
  assert.equal(serverErr.available, false);
  assert.match(serverErr.reason, /unavailable \(500\)/);

  const noToken = await run(async () => jsonRes(200, { available: true }));
  assert.equal(noToken.available, false);
  assert.match(noToken.reason, /unavailable \(200\)/);

  const offline = await run(async () => { throw new TypeError("fetch failed"); });
  assert.equal(offline.available, false);
  assert.equal(offline.reason, "app server unreachable");
});
