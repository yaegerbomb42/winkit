import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { freePort } from "./helpers.mjs";
import { tmp } from "./helpers.mjs";

const daemon = await import("../public/winkit.mjs");
const {
  parseCron, nextCronRun, normalizeScheduleInput, nextRunAt, normalizeSchedulerStore,
  enqueueScheduleRun, claimNextQueueItem, finishQueueItem, jobCapsExceeded,
  normalizeProactiveSettings, inQuietHours, normalizeWatcherInput, evaluateWatcher,
  applyWatcherObservation, scoreboardObservation, buildBrief, recordBrief,
  followThroughDue, proactiveSnapshot, createWatcher, updateProactiveSettings, observeWatcher,
  generateBriefNow, ackBrief,
} = daemon;

const emptyStore = () => normalizeSchedulerStore(null);

test("cron parser: fields, steps, ranges, lists, dow 7, invalid rejected", () => {
  assert.ok(parseCron("0 9 * * 1-5"));
  assert.ok(parseCron("*/15 0-6,22 * * 0"));
  assert.ok(parseCron("30 4 1,15 * 7"));
  assert.equal(parseCron("61 * * * *"), null);
  assert.equal(parseCron("* * * *"), null);
  assert.equal(parseCron("a b c d e"), null);
  assert.equal(parseCron("*/0 * * * *"), null);
  assert.equal(parseCron("5-2 * * * *"), null);
});

test("nextCronRun: weekday mornings, steps, dom/dow OR semantics", () => {
  // Wed 2026-01-14 10:00 local -> next weekday 09:00 is Thu 15th.
  const wed = new Date(2026, 0, 14, 10, 0, 0).getTime();
  const next = new Date(nextCronRun("0 9 * * 1-5", wed));
  assert.equal(next.getDate(), 15);
  assert.equal(next.getHours(), 9);
  // Fri 2026-01-16 10:00 -> Mon 19th.
  const fri = new Date(2026, 0, 16, 10, 0, 0).getTime();
  assert.equal(new Date(nextCronRun("0 9 * * 1-5", fri)).getDate(), 19);
  // Every 15 minutes.
  assert.equal(nextCronRun("*/15 * * * *", wed + 60_000), wed + 15 * 60_000);
  // dom OR dow: 1st of month OR Monday.
  const sat = new Date(2026, 0, 17, 12, 0, 0).getTime(); // Sat Jan 17
  const orNext = new Date(nextCronRun("0 0 1 * 1", sat));
  assert.equal(orNext.getDate(), 19); // Monday before Feb 1
  assert.equal(nextCronRun("bogus", wed), null);
});

test("schedule input: cron + one-off modes, grunt default tier, caps, exclusivity", () => {
  const cron = normalizeScheduleInput({ prompt: "standup notes", cron: "0  9 * * 1-5", name: "standup", spendCapUsd: 2 });
  assert.equal(cron.cron, "0 9 * * 1-5");
  assert.equal(cron.tier, "grunt");
  assert.equal(cron.name, "standup");
  assert.equal(cron.spendCapUsd, 2);
  const once = normalizeScheduleInput({ prompt: "later", runAt: Date.now() + 60_000, tier: "pro" });
  assert.equal(once.tier, "pro");
  assert.throws(() => normalizeScheduleInput({ prompt: "x", cron: "nope" }), /cron/);
  assert.throws(() => normalizeScheduleInput({ prompt: "x", cron: "0 9 * * *", dailyAt: "09:00" }), /exactly one/);
  assert.throws(() => normalizeScheduleInput({ prompt: "x", runAt: -5 }), /runAt/);
  const from = new Date(2026, 0, 14, 10, 0).getTime();
  assert.equal(nextRunAt({ runAt: from + 5000 }, from), from + 5000);
  assert.equal(nextRunAt({ runAt: from - 5000 }, from), null);
});

test("one-off schedule disables after enqueue; history recorded on finish", () => {
  const now = Date.now();
  const store = emptyStore();
  const schedule = {
    id: "s-abcdef12", workspaceId: "default", name: "once", prompt: "do it", tier: "grunt",
    runAt: now + 1000, nextRunAt: now + 1000, enabled: true, history: [],
  };
  store.schedules.push(schedule);
  const item = enqueueScheduleRun(store, schedule, now + 1000);
  assert.ok(item);
  assert.equal(item.tier, "grunt");
  assert.equal(item.trigger, "schedule");
  assert.equal(schedule.enabled, false);
  assert.equal(schedule.nextRunAt, null);
  assert.throws(() => finishQueueItem(store, item.id), /illegal lifecycle transition queued -> done/);
  assert.equal(claimNextQueueItem(store, "default", now + 1500).id, item.id);
  finishQueueItem(store, item.id, { status: "done", runId: "run-9", tokensUsed: 120, costUsd: 0.01 }, now + 2000);
  assert.equal(schedule.history.length, 1);
  assert.equal(schedule.history[0].runId, "run-9");
  assert.equal(schedule.history[0].trajectory, "/runs/run-9/stream");
  assert.equal(store.activity.default.lastRunId, "run-9");
});

test("per-job daily caps block claiming", () => {
  const now = Date.now();
  const store = emptyStore();
  store.queue.push(
    { id: "q-aaaaaa", workspaceId: "default", scheduleId: "s-abcdef12", status: "done", finishedAt: now, tokensUsed: 900, costUsd: 1.5, enqueuedAt: now - 1000 },
    { id: "q-bbbbbb", workspaceId: "default", scheduleId: "s-abcdef12", status: "queued", priority: 0, enqueuedAt: now, tokenCap: 1000, spendCapUsd: 1 },
    { id: "q-cccccc", workspaceId: "default", scheduleId: "s-other999", status: "queued", priority: 0, enqueuedAt: now + 1 },
  );
  assert.match(jobCapsExceeded(store, store.queue[1], now), /spend cap/);
  const claimed = claimNextQueueItem(store, "default", now + 2);
  assert.equal(claimed.id, "q-cccccc"); // capped job skipped, other job claims
});

test("quiet hours wrap midnight; settings normalize", () => {
  const s = normalizeProactiveSettings({ quietStart: "22:00", quietEnd: "07:00" });
  assert.equal(inQuietHours(s, new Date(2026, 0, 14, 23, 30).getTime()), true);
  assert.equal(inQuietHours(s, new Date(2026, 0, 14, 6, 30).getTime()), true);
  assert.equal(inQuietHours(s, new Date(2026, 0, 14, 12, 0).getTime()), false);
  assert.equal(normalizeProactiveSettings({}).followThroughEnabled, false);
  assert.equal(normalizeProactiveSettings({ defaultTier: "bogus" }).defaultTier, "grunt");
});

test("watcher input validation: traversal, metadata URL, kinds", () => {
  assert.throws(() => normalizeWatcherInput({ kind: "file", target: "../etc/passwd", prompt: "x" }), /workspace-relative/);
  assert.throws(() => normalizeWatcherInput({ kind: "file", target: "/etc/passwd", prompt: "x" }), /workspace-relative/);
  assert.throws(() => normalizeWatcherInput({ kind: "url", target: "http://169.254.169.254/latest", prompt: "x" }), /blocked/);
  assert.throws(() => normalizeWatcherInput({ kind: "url", target: "ftp://x", prompt: "x" }), /http/);
  assert.throws(() => normalizeWatcherInput({ kind: "nope", target: "x", prompt: "x" }), /kind/);
  const ok = normalizeWatcherInput({ kind: "file", target: "docs/plan.md", prompt: "summarize the change" });
  assert.equal(ok.tier, "grunt");
  assert.equal(ok.cooldownMinutes, 60);
});

test("url watcher: private/metadata/credential targets refused, observe never fetches them, body capped", async () => {
  // The old check blocked only the literal 169.254.169.254 / metadata.google.internal
  // hostnames: loopback, LAN, IPv6-mapped metadata, trailing-dot metadata, CGNAT
  // metadata and credential-bearing URLs were all accepted (10/12 measured), and
  // observeWatcher then fetched them from the daemon, buffering the whole body
  // (~131MB pulled measured) before slicing to 64KiB.
  const bad = [
    "http://127.0.0.1:8787/admin", "http://localhost:3000/", "http://10.0.0.5/",
    "http://192.168.1.1/", "http://[::1]/", "http://[::ffff:169.254.169.254]/latest/meta-data/",
    "http://metadata.google.internal./", "http://100.100.100.200/latest/meta-data/",
    "https://user:secretpass@example.com/feed", "http://example.com.evil.internal/",
  ];
  for (const target of bad) {
    assert.throws(() => normalizeWatcherInput({ kind: "url", target, prompt: "x" }), /blocked/, target);
  }
  const ok = normalizeWatcherInput({ kind: "url", target: "https://example.com/feed", prompt: "x" });
  assert.equal(ok.target, "https://example.com/feed");
  // A persisted/tampered watcher is re-checked at observe time: no fetch at all.
  let fetches = 0;
  const countingFetch = async () => { fetches++; return new Response("nope", { status: 200 }); };
  const store = emptyStore();
  const refused = await observeWatcher(
    { kind: "url", target: "http://127.0.0.1:8787/admin", workspaceId: "default" },
    store, { fetchImpl: countingFetch },
  );
  assert.equal(fetches, 0);
  assert.equal(refused.fingerprint, null);
  assert.match(refused.error, /blocked/);
  // A public name resolving to a private address is refused before fetching.
  const rebound = await observeWatcher(
    { kind: "url", target: "https://rebind.example/feed", workspaceId: "default" },
    store, { fetchImpl: countingFetch, resolveHost: async () => ["169.254.169.254"] },
  );
  assert.equal(fetches, 0);
  assert.equal(rebound.fingerprint, null);
  assert.match(rebound.error, /blocked/);
  // Body reads stop at the 64KiB fingerprint cap instead of buffering whole.
  let pulled = 0;
  const big = new ReadableStream({
    pull(controller) {
      pulled++;
      if (pulled > 2000) { controller.close(); return; }
      controller.enqueue(new Uint8Array(65_536).fill(97));
    },
  });
  const observed = await observeWatcher(
    { kind: "url", target: "https://example.com/feed", workspaceId: "default" },
    store, { fetchImpl: async () => new Response(big, { status: 200 }) },
  );
  assert.match(observed.fingerprint, /^200:[0-9a-f]{32}$/);
  assert.ok(pulled <= 3, `pulled ${pulled} chunks, cap should stop at ~1`);
});

test("watcher fires only on change, with baseline + cooldown + dedupe", () => {
  const now = Date.now();
  const store = emptyStore();
  const watcher = {
    id: "w-abcdef12", workspaceId: "default", kind: "file", target: "a.md", name: "plan",
    prompt: "react", enabled: true, checkEveryMinutes: 15, cooldownMinutes: 60,
    tier: "grunt", tokenCap: 0, spendCapUsd: 0, profileId: null,
    lastFingerprint: null, lastFiredAt: null, fireCount: 0,
  };
  store.watchers.push(watcher);
  // Baseline never fires.
  assert.equal(applyWatcherObservation(store, watcher, { fingerprint: "aaa", detail: "x" }, now).fired, false);
  // Unchanged never fires.
  assert.equal(applyWatcherObservation(store, watcher, { fingerprint: "aaa" }, now + 1000).fired, false);
  // Change fires and enqueues a grunt watcher job.
  const fired = applyWatcherObservation(store, watcher, { fingerprint: "bbb", detail: "a.md changed" }, now + 2000);
  assert.equal(fired.fired, true);
  assert.equal(fired.item.trigger, "watcher");
  assert.equal(fired.item.tier, "grunt");
  assert.match(fired.item.prompt, /Watcher: plan/);
  // Cooldown blocks the next change.
  assert.equal(applyWatcherObservation(store, watcher, { fingerprint: "ccc" }, now + 3000).reason, "cooldown");
  // After cooldown, dedupe blocks while the first job is still queued.
  const again = applyWatcherObservation(store, watcher, { fingerprint: "ddd" }, now + 61 * 60_000);
  assert.equal(again.fired, false);
  assert.equal(again.reason, "already queued");
  assert.equal(evaluateWatcher({ ...watcher, enabled: false }, { fingerprint: "zzz" }, now).reason, "disabled");
});

test("scoreboard observation flags movement beyond threshold", () => {
  const hist = [
    JSON.stringify({ values: { tests: 100, latency: 50 } }),
    JSON.stringify({ values: { tests: 90, latency: 50 } }),
  ].join("\n");
  const obs = scoreboardObservation(hist, 1);
  assert.equal(obs.regression, true);
  assert.match(obs.detail, /tests -10\.0%/);
  const calm = scoreboardObservation([hist.split("\n")[0], hist.split("\n")[0]].join("\n"), 1);
  assert.equal(calm.regression, false);
  assert.equal(scoreboardObservation("", 1).fingerprint, null);
});

test("briefs: silence when nothing new, items + fingerprint dedupe", () => {
  const now = Date.now();
  const store = emptyStore();
  assert.equal(buildBrief(store, "default", { kind: "morning", now }), null);
  store.queue.push({
    id: "q-aaaaaa", workspaceId: "default", trigger: "schedule", name: "nightly", status: "error",
    error: "boom", runId: "run-1", finishedAt: now - 60_000, costUsd: 0.02, tokensUsed: 10,
  });
  const brief = buildBrief(store, "default", { kind: "morning", now });
  assert.ok(brief);
  assert.match(brief.title, /Morning brief/);
  assert.ok(brief.items.some((i) => i.kind === "attention" && /boom/.test(i.text)));
  assert.ok(brief.items.some((i) => i.kind === "suggestion"));
  recordBrief(store, brief, now);
  // Same content again -> silence (fingerprint unchanged, watermark advanced).
  assert.equal(buildBrief(store, "default", { kind: "evening", now: now + 1000 }), null);
  const snap = proactiveSnapshot(store, "default", now);
  assert.equal(snap.unreadBriefs, 1);
  assert.equal(snap.briefs[0].id, brief.id);
});

test("follow-through: opt-in only, quiet-gated, once per run", () => {
  const now = new Date(2026, 0, 14, 12, 0).getTime();
  const store = emptyStore();
  store.activity.default = { lastRunAt: now - 5 * 60 * 60_000, lastRunId: "run-7", lastStatus: "done", lastPrompt: "ship it" };
  assert.equal(followThroughDue(store, "default", now), null); // off by default
  store.proactive.default = normalizeProactiveSettings({ followThroughEnabled: true, followThroughQuietMinutes: 240 });
  const due = followThroughDue(store, "default", now);
  assert.ok(due);
  assert.match(due.prompt, /ship it/);
  store.activity.default.followThroughFor = "run-7";
  assert.equal(followThroughDue(store, "default", now), null); // once per run
  store.activity.default.followThroughFor = null;
  store.pausedAll = true;
  assert.equal(followThroughDue(store, "default", now), null); // kill switch
});

test("store round-trip keeps watchers, briefs, settings; drops corrupt", () => {
  const now = Date.now();
  const store = normalizeSchedulerStore({
    watchers: [
      { id: "w-abcdef12", workspaceId: "default", kind: "url", target: "https://example.com", prompt: "check", lastFingerprint: "x" },
      { id: "w-badbad00", workspaceId: "default", kind: "file", target: "../evil", prompt: "x" },
    ],
    briefs: [{ id: "b-abcdef12", workspaceId: "default", kind: "morning", title: "Morning brief", items: [{ kind: "result", text: "done", runId: "run-1" }] }],
    proactive: { default: { followThroughEnabled: true, quietStart: "23:00" } },
    schedules: [{ id: "s-abcdef12", workspaceId: "default", prompt: "p", cron: "0 9 * * 1-5", history: [{ runId: "run-2", status: "done" }] }],
  }, now);
  assert.equal(store.watchers.length, 1);
  assert.equal(store.briefs.length, 1);
  assert.equal(store.briefs[0].items[0].trajectory, "/runs/run-1/stream");
  assert.equal(store.proactive.default.followThroughEnabled, true);
  assert.equal(store.proactive.default.quietStart, "23:00");
  assert.equal(store.schedules[0].cron, "0 9 * * 1-5");
  assert.equal(store.schedules[0].tier, "grunt");
  assert.equal(store.schedules[0].history[0].trajectory, "/runs/run-2/stream");
});

test("proactive CRUD persists (watcher, settings, brief ack)", () => {
  const watcher = createWatcher("default", { kind: "file", target: "README.md", prompt: "note the change" });
  assert.match(watcher.id, /^w-/);
  const settings = updateProactiveSettings("default", { followThroughEnabled: true });
  assert.equal(settings.followThroughEnabled, true);
  const brief = generateBriefNow("default");
  assert.equal(brief.kind, "manual");
  const acked = ackBrief("default", brief.id);
  assert.ok(acked.readAt);
});

test("proactive HTTP API: auth, watchers, settings, brief", async (t) => {
  const home = tmp("winkit-proactive-http-");
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let code = "";
  const child = spawn(process.execPath, ["public/winkit.mjs", "http://localhost:3000", "--no-open"], {
    env: { ...process.env, WINKIT_HOME: home, WINKIT_PORT: String(port), WINKIT_NO_AUTO_DOCKER: "1", WINKIT_DISABLE_SCHEDULER: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => child.kill("SIGTERM"));
  child.stdout.on("data", (d) => {
    const m = String(d).match(/pair=([A-Za-z0-9_-]+)/g);
    if (m) code = m[m.length - 1].slice(5);
  });
  for (let i = 0; i < 100 && !code; i++) {
    try { await fetch(base + "/ping"); } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(code, "daemon did not print a pairing code");
  assert.equal((await fetch(base + "/proactive")).status, 401);
  const pair = await fetch(base + "/auth/pair", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3000" },
    body: JSON.stringify({ code }),
  });
  const { token } = await pair.json();
  const h = { authorization: `Bearer ${token}`, "content-type": "application/json", "x-winkit-workspace": "default" };

  const snap = await (await fetch(base + "/workspaces/default/proactive", { headers: h })).json();
  assert.equal(snap.settings.defaultTier, "grunt");
  assert.equal(snap.settings.followThroughEnabled, false);
  assert.deepEqual(snap.watchers, []);

  const bad = await fetch(base + "/workspaces/default/watchers", { method: "POST", headers: h, body: JSON.stringify({ kind: "file", target: "../x", prompt: "y" }) });
  assert.equal(bad.status, 400);

  const created = await (await fetch(base + "/workspaces/default/watchers", {
    method: "POST", headers: h,
    body: JSON.stringify({ kind: "url", target: "https://example.com/status", prompt: "investigate the change" }),
  })).json();
  assert.match(created.id, /^w-/);

  const patched = await (await fetch(base + `/workspaces/default/watchers/${created.id}`, {
    method: "PATCH", headers: h, body: JSON.stringify({ enabled: false }),
  })).json();
  assert.equal(patched.enabled, false);

  const settings = await (await fetch(base + "/workspaces/default/proactive/settings", {
    method: "PATCH", headers: h, body: JSON.stringify({ quietStart: "21:30" }),
  })).json();
  assert.equal(settings.settings.quietStart, "21:30");

  const briefRes = await fetch(base + "/workspaces/default/proactive/brief", { method: "POST", headers: h, body: "{}" });
  assert.equal(briefRes.status, 201);
  const brief = await briefRes.json();
  assert.match(brief.id, /^b-/);
  const acked = await (await fetch(base + `/workspaces/default/proactive/briefs/${brief.id}/ack`, { method: "POST", headers: h, body: "{}" })).json();
  assert.ok(acked.readAt);

  // Cron schedule through the existing route.
  const cronRes = await fetch(base + "/workspaces/default/schedules", {
    method: "POST", headers: h,
    body: JSON.stringify({ prompt: "weekday standup", cron: "0 9 * * 1-5", name: "standup" }),
  });
  assert.equal(cronRes.status, 201);
  const cron = await cronRes.json();
  assert.equal(cron.cron, "0 9 * * 1-5");
  assert.equal(cron.tier, "grunt");
  assert.ok(cron.nextRunAt > Date.now());

  const deleted = await fetch(base + `/workspaces/default/watchers/${created.id}`, { method: "DELETE", headers: h });
  assert.equal(deleted.status, 200);
});
