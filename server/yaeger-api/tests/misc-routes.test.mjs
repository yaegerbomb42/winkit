// Remaining surface: adaptive/dashboard/progress, director projects, sugar
// tracker, WhatIsBest, funnel, Aria RPC, OurAI riddle, assorted stubs.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer } from "./helpers/server.mjs";

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });

// --- AdaptiveLearn: progress/dashboard/learner -------------------------------

test("progress nodes: PUT stores a node, GET lists values, has-catalog flips", async () => {
  const empty = await srv.req("/api/progress/nodes");
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.json, []);
  assert.deepEqual((await srv.req("/api/progress/nodes/has-catalog")).json, { hasCatalog: false });

  const put = await srv.req("/api/progress/nodes/node-1", {
    method: "PUT",
    body: { progress: 40 },
  });
  assert.equal(put.status, 200);
  assert.equal(put.json.nodeId, "node-1");
  assert.equal(put.json.progress, 40);

  const list = await srv.req("/api/progress/nodes");
  assert.equal(list.json.length, 1);

  assert.deepEqual((await srv.req("/api/progress/nodes/has-catalog")).json, { hasCatalog: true });

  const seeded = await srv.req("/api/progress/nodes/seed-catalog", { method: "POST", body: {} });
  assert.deepEqual(seeded.json, { ok: true, seeded: true });

  const reset = await srv.req("/api/progress/nodes/reset", { method: "POST", body: {} });
  assert.deepEqual(reset.json, { ok: true });
  assert.deepEqual((await srv.req("/api/progress/nodes")).json, []);
});

test("progress sessions: POST creates a sess-* record (201), GET lists it", async () => {
  assert.deepEqual((await srv.req("/api/progress/sessions")).json, []);
  const created = await srv.req("/api/progress/sessions", { method: "POST", body: { minutes: 25 } });
  assert.equal(created.status, 201);
  assert.match(created.json.id, /^sess-/);
  assert.equal(created.json.minutes, 25);
  const list = await srv.req("/api/progress/sessions");
  assert.equal(list.json.length, 1);
});

test("dashboard stats/analytics: GET seeds, PUT merges; achievements POST prepends", async () => {
  const stats = await srv.req("/api/dashboard/stats");
  assert.equal(stats.status, 200);
  assert.deepEqual(stats.json, { streak: 3, xp: 420, lessonsCompleted: 5, hoursLearned: 2.5 });

  const merged = await srv.req("/api/dashboard/stats", { method: "PUT", body: { xp: 500 } });
  assert.equal(merged.json.xp, 500);
  assert.equal(merged.json.streak, 3);

  const analytics = await srv.req("/api/dashboard/analytics");
  assert.deepEqual(analytics.json, { weeklyMinutes: [20, 35, 15, 45, 30, 50, 25] });
  const analyticsMerged = await srv.req("/api/dashboard/analytics", { method: "PUT", body: { weeklyMinutes: [1] } });
  assert.deepEqual(analyticsMerged.json.weeklyMinutes, [1]);

  const achievements = await srv.req("/api/dashboard/achievements");
  assert.equal(achievements.json.length, 1);
  const added = await srv.req("/api/dashboard/achievements", { method: "POST", body: { id: "ach-2", title: "New" } });
  assert.equal(added.status, 200);
  assert.equal(added.json.length, 2);
  assert.equal(added.json[0].id, "ach-2");
});

test("learner context/style, AI settings/status, curriculum and adaptive stubs", async () => {
  const context = await srv.req("/api/learner/context");
  assert.equal(context.json.learningStyle, "visual");
  assert.ok(context.json.recentTopics.includes("TypeScript"));

  assert.deepEqual((await srv.req("/api/learner/style")).json, { ok: true });
  assert.deepEqual((await srv.req("/api/ai/settings")).json, { provider: "vps-litellm", model: "smart-reasoning" });
  assert.deepEqual((await srv.req("/api/ai/status")).json, {
    online: true,
    provider: "vps-litellm",
    localLlm: { available: false, configured: false },
  });

  const lesson = await srv.req("/api/curriculum/lessons/algebra-101");
  assert.equal(lesson.status, 200);
  assert.equal(lesson.json.nodeId, "algebra-101");
  assert.match(lesson.json.title, /algebra-101/);
  assert.equal(lesson.json.sections[0].id, "s1");

  const recs = await srv.req("/api/adaptive/recommendations");
  assert.equal(recs.json.recommendations[0].id, "rec-1");

  const analyzed = await srv.req("/api/adaptive/analyze", { method: "POST", body: { q: "2+2" } });
  assert.equal(analyzed.status, 200);
  assert.equal(analyzed.json.score, 88);
  assert.deepEqual(analyzed.json.input, { q: "2+2" });
});

test("adaptive session-complete increments lessonsCompleted and xp by 50", async () => {
  const statsBefore = (await srv.req("/api/dashboard/stats")).json;
  const r = await srv.req("/api/adaptive/session-complete", { method: "POST", body: { nodeId: "x" } });
  assert.equal(r.status, 200);
  assert.equal(r.json.stats.lessonsCompleted, statsBefore.lessonsCompleted + 1);
  assert.equal(r.json.stats.xp, statsBefore.xp + 50);
  assert.deepEqual(r.json.newAchievements, []);
});

// --- Director ------------------------------------------------------------------

test("director stubs: needs-you, telemetry, projects and sub-paths", async () => {
  assert.deepEqual((await srv.req("/api/needs-you")).json, { items: [], count: 0 });
  assert.deepEqual((await srv.req("/api/telemetry/sessions")).json, { sessions: [] });

  const telemetry = await srv.req("/api/telemetry/comparison");
  assert.equal(telemetry.json.models.length, 4);
  assert.deepEqual(telemetry.json.runs, []);

  const projects = await srv.req("/api/projects");
  assert.equal(projects.json.projects[0].id, "yaeger-hub");
  assert.equal(projects.json.projects[0].status, "ready");

  assert.deepEqual((await srv.req("/api/projects/abc/directives")).json, { directives: [] });
  assert.deepEqual((await srv.req("/api/projects/abc/cycles")).json, { cycles: [] });
  const current = await srv.req("/api/projects/abc/cycles/current");
  assert.equal(current.status, 200);
  assert.equal(current.json, null);
  const settings = await srv.req("/api/projects/abc/settings");
  assert.equal(settings.json, null);
  assert.deepEqual((await srv.req("/api/projects/abc/comparison")).json, { runs: [] });
});

// --- Sugar tracker -------------------------------------------------------------

test("sugar login/logout/presence and entries CRUD with numeric coercion", async () => {
  const login = await srv.req("/api/login", { method: "POST", body: { name: " Alex " } });
  assert.equal(login.status, 200);
  assert.equal(login.json.user, "alex");
  assert.equal(login.json.token, "sugar-vps-alex");

  const fallback = await srv.req("/api/login", { method: "POST", body: {} });
  assert.equal(fallback.json.user, "alex");

  assert.deepEqual((await srv.req("/api/logout", { method: "POST", body: {} })).json, { ok: true });
  assert.deepEqual((await srv.req("/api/presence/heartbeat")).json, {
    ok: true, user: "alex", online_users: ["alex"],
  });

  assert.deepEqual((await srv.req("/api/entries")).json, { entries: [] });

  const created = await srv.req("/api/entries", {
    method: "POST",
    body: { food_item: "Soda", sugar_grams: "12", calories: 150 },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.entry.food_item, "Soda");
  assert.equal(created.json.entry.sugar_grams, 12);
  assert.equal(created.json.entry.carbs_grams, 18); // default
  assert.equal(typeof created.json.entry.id, "number");

  const defaulted = await srv.req("/api/entries", { method: "POST", body: {} });
  assert.equal(defaulted.json.entry.food_item, "Snack");
  assert.equal(defaulted.json.entry.sugar_grams, 6);

  const list = await srv.req("/api/entries");
  assert.equal(list.json.entries.length, 2);

  const del = await srv.req(`/api/entries/${created.json.entry.id}`, { method: "DELETE" });
  assert.equal(del.status, 200);
  assert.deepEqual(del.json, { deleted: created.json.entry.id });
  assert.equal((await srv.req("/api/entries")).json.entries.length, 1);
});

test("sugar leaderboard/me/weeks/feedback reflect the entry totals", async () => {
  // One default entry remains from the previous test (sugar 6g) on this
  // server instance; post a known entry and read totals relative to it.
  await srv.req("/api/entries", { method: "POST", body: { food_item: "Cake", sugar_grams: 10, calories: 300 } });

  const board = await srv.req("/api/leaderboard");
  assert.equal(board.status, 200);
  // This shape (sugar tracker) wins over the shadowed WhatIsBest
  // ?category/&limit branch further down the handler chain.
  assert.equal(board.json.me, "alex");
  assert.deepEqual(board.json.inactive, []);
  assert.equal(board.json.active[0].user, "alex");
  assert.equal(board.json.active[0].total, 16); // 6 (default entry) + 10
  assert.equal(board.json.active[0].streak, 3);

  assert.deepEqual((await srv.req("/api/leaderboard/chart")).json, { series: [], users: ["alex"] });

  const me = await srv.req("/api/me");
  assert.deepEqual(me.json.user, { id: "u-yaeger", email: "yaeger@local", name: "Yaeger", role: "admin" });
  assert.equal(me.json.today_added_total, 16);
  assert.equal(me.json.today_calories, 300 + 140);
  assert.deepEqual(me.json.targets, { added: 36, carbs: 250, protein: 140, caffeine: 300, ounces: 64, calories: 2200 });

  const sugarMe = await srv.req("/api/me", { headers: { Authorization: "Bearer sugar-vps-bob" } });
  assert.equal(sugarMe.json.user, "bob");
  assert.equal(sugarMe.json.today_added_total, 16);

  const weeks = await srv.req("/api/weeks/list");
  assert.equal(weeks.json.weeks.length, 1);
  const week = await srv.req("/api/weeks/2026-W01");
  assert.equal(week.json.entries.length, 2);
  assert.deepEqual(week.json.days, []);

  const feedbackEmpty = await srv.req("/api/feedback");
  assert.deepEqual(feedbackEmpty.json, { items: [] });
  const feedbackPost = await srv.req("/api/feedback", { method: "POST", body: { kind: "bug", body: "hi" } });
  assert.equal(feedbackPost.status, 200);
  assert.equal(feedbackPost.json.items[0].kind, "bug");
  assert.equal(feedbackPost.json.items[0].user, "alex");

  assert.deepEqual((await srv.req("/api/metrics/adjust", { method: "POST", body: {} })).json, { ok: true });

  const estimate = await srv.req("/api/estimate", { method: "POST", body: { query: "apple" } });
  assert.equal(estimate.status, 200);
  assert.deepEqual(estimate.json, {
    food_item: "apple", sugar_grams: 12, carbs_grams: 22, protein_grams: 2, caffeine_mg: 0, calories: 95,
  });
});

// --- WhatIsBest ------------------------------------------------------------------

test("whatisbest: random + by-id comparisons carry pcts that sum to ~100", async () => {
  const random = await srv.req("/api/comparison/random");
  assert.equal(random.status, 200);
  assert.ok(random.json.id);
  assert.ok(random.json.left_pct + random.json.right_pct >= 99);
  assert.ok(random.json.left_pct + random.json.right_pct <= 101);

  const byId = await srv.req(`/api/comparison/${random.json.id}`);
  assert.equal(byId.status, 200);
  assert.equal(byId.json.id, random.json.id);
  assert.equal(byId.json.pair.length, 2);

  // Unknown id falls back to the first stored comparison.
  const unknown = await srv.req("/api/comparison/nope-id");
  assert.equal(unknown.status, 200);
  assert.ok(unknown.json.left_text);
});

test("whatisbest: vote increments the chosen side; categories/seo/requests round-trip", async () => {
  const beforeRes = await srv.req("/api/categories");
  assert.ok(Array.isArray(beforeRes.json));
  const totalBefore = beforeRes.json.reduce((a, c) => a + c.total_votes, 0);

  const random = await srv.req("/api/comparison/random");
  const voted = await srv.req("/api/vote", {
    method: "POST",
    body: { comparison_id: random.json.id, side: "right" },
  });
  assert.equal(voted.status, 200);
  assert.equal(voted.json.success, true);
  assert.deepEqual(voted.json.player, { xp: 40, level: 2, streak: 2 });
  // Right votes went up by one relative to the pre-vote snapshot.
  const afterById = await srv.req(`/api/comparison/${random.json.id}`);
  assert.equal(afterById.json.right_votes, random.json.right_votes + 1);
  assert.equal(afterById.json.total_votes, random.json.total_votes + 1);

  const categoriesAfter = await srv.req("/api/categories");
  assert.equal(categoriesAfter.json.reduce((a, c) => a + c.total_votes, 0), totalBefore + 1);

  const seo = await srv.req("/api/seo-stats");
  assert.equal(seo.json.totalComparisons, 3);
  assert.equal(seo.json.categories, 3);

  const roundRobin = await srv.req("/api/round-robin/anything");
  assert.equal(roundRobin.json.items.length, 3);

  assert.deepEqual((await srv.req("/api/requests")).json, { requests: [] });
  const requested = await srv.req("/api/request", {
    method: "POST",
    body: { classification: "Board Games", description: "fun" },
  });
  assert.equal(requested.status, 200);
  assert.equal(requested.json.success, true);
  assert.equal(requested.json.comparisons[0].left_text, "Board Games Champion");
  assert.equal(requested.json.category, "Board Games");

  const requests = await srv.req("/api/requests");
  assert.equal(requests.json.requests.length, 1);
  assert.equal(requests.json.requests[0].status, "completed");

  const player = await srv.req("/api/player/someone");
  assert.deepEqual(player.json, { id: "someone", name: "Challenger", elo: 1200, wins: 3, votes: 14 });
});

// --- Funnel / subscribe ----------------------------------------------------------

test("funnel: track-visit increments, funnel GET aggregates, subscribe validates + dedupes", async () => {
  const tracked = await srv.req("/api/track-visit", {
    method: "POST",
    body: { utm_source: "twitter", app: "stickshot" },
  });
  assert.equal(tracked.status, 200);
  assert.deepEqual(tracked.json, { ok: true, totalVisits: 1 });

  await srv.req("/api/track-visit", { method: "POST", body: {} });
  const funnel = await srv.req("/api/funnel");
  assert.equal(funnel.json.totalVisits, 2);
  assert.equal(funnel.json.bySource.twitter, 1);
  assert.equal(funnel.json.bySource.direct, 1);
  assert.equal(funnel.json.byApp.stickshot, 1);
  assert.equal(funnel.json.subscribersCount, 0);

  const bad = await srv.req("/api/subscribe", { method: "POST", body: { email: "not-an-email" } });
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.json, { error: "Valid email required" });

  const okSub = await srv.req("/api/subscribe", { method: "POST", body: { email: "a@b.co" } });
  assert.equal(okSub.status, 201);
  assert.deepEqual(okSub.json, { ok: true, count: 1 });

  const dupe = await srv.req("/api/subscribe", { method: "POST", body: { email: "a@b.co" } });
  assert.equal(dupe.status, 201);
  assert.equal(dupe.json.count, 1);
});

// --- Aria RPC --------------------------------------------------------------------

test("Aria RPC: user/tasks lifecycle over /api/rpc fn dispatch", async () => {
  const me = await srv.req("/api/rpc", { method: "POST", body: { fn: "getCurrentUser", args: [] } });
  assert.equal(me.status, 200);
  assert.equal(me.json.result.handle, "yaeger");
  assert.equal(me.json.result.multiplier, 1.5);

  const tasks = await srv.req("/api/rpc", { method: "POST", body: { fn: "fetchUserTasks", args: [] } });
  assert.equal(tasks.json.result.length, 2);
  assert.equal(tasks.json.result[0].id, "aria-1");

  const created = await srv.req("/api/rpc", {
    method: "POST",
    body: { fn: "createUserTasks", args: [[{ title: "New task", priority: "high" }]] },
  });
  assert.equal(created.json.result[0].title, "New task");
  assert.match(created.json.result[0].id, /^aria-/);
  assert.equal(created.json.result[0].durationMin, 20);

  const id = created.json.result[0].id;
  const toggled = await srv.req("/api/rpc", { method: "POST", body: { fn: "toggleUserTask", args: [id] } });
  assert.equal(toggled.json.result.find((t) => t.id === id).completed, true);

  const login = await srv.req("/api/rpc", {
    method: "POST",
    body: { fn: "loginUser", args: [{ passphrase: "bob" }] },
  });
  assert.equal(login.json.result.handle, "bob");
  // ARIA_SESSION_TOKEN is empty in the helper env, so a random demo token is minted.
  assert.match(login.json.token, /^aria-/);

  const decreased = await srv.req("/api/rpc", { method: "POST", body: { fn: "decreaseMultiplier", args: [] } });
  assert.equal(decreased.json.result.multiplier, 1.4);

  const cleared = await srv.req("/api/rpc", { method: "POST", body: { fn: "clearAllUserTasks", args: [] } });
  assert.deepEqual(cleared.json.result, []);
  const archived = await srv.req("/api/rpc", { method: "POST", body: { fn: "fetchArchivedTasks", args: [] } });
  assert.equal(archived.json.result.length, 3);

  assert.deepEqual((await srv.req("/api/rpc", { method: "POST", body: { fn: "logoutUser", args: [] } })).json, {
    result: true, cleared: true,
  });
  assert.deepEqual((await srv.req("/api/rpc", { method: "POST", body: { fn: "noSuchFn", args: [] } })).json, { result: [] });

  const curated = await srv.req("/api/rpc", { method: "POST", body: { fn: "curateTasksWithAI", args: ["plan an hour"] } });
  assert.equal(curated.status, 200);
  assert.equal(curated.json.result.length, 1);
  assert.match(curated.json.result[0].title, /Break down core goal/);
});

test("Aria RPC: multiplier never drops below 1", async () => {
  let last;
  for (let i = 0; i < 8; i++) {
    last = await srv.req("/api/rpc", { method: "POST", body: { fn: "decreaseMultiplier", args: [] } });
  }
  assert.equal(last.json.result.multiplier, 1);
});

// --- OurAI riddle ----------------------------------------------------------------

test("OurAI: /api/state initializes, /api/probe scores guesses and advances on solve", async () => {
  const state = await srv.req("/api/state");
  assert.equal(state.status, 200);
  assert.equal(state.json.current_step, 1);
  assert.equal(state.json.answer, "echo");

  const wrong = await srv.req("/api/probe", { method: "POST", body: { prompt: "banana" } });
  assert.equal(wrong.status, 200);
  assert.equal(wrong.json.stepAdvanced, false);
  assert.equal(wrong.json.nextStep, 1);
  assert.equal(wrong.json.proximity, 24); // length-based fallback when the LLM judge is down
  assert.equal(wrong.json.step_attempts, 1);

  const solved = await srv.req("/api/probe", { method: "POST", body: { prompt: "echo", customUserId: "tester" } });
  assert.equal(solved.json.stepAdvanced, true);
  assert.equal(solved.json.proximity, 100);
  assert.equal(solved.json.nextStep, 2);
  assert.match(solved.json.nextRiddle, /more of me you take/);

  const afterState = await srv.req("/api/state");
  assert.equal(afterState.json.current_step, 2);
  assert.equal(afterState.json.answer, "footsteps");
  assert.equal(afterState.json.ledger.length, 1);
  assert.equal(afterState.json.ledger[0].user_identifier, "tester");

  // POST /api/state merges arbitrary fields into the riddle state.
  const merged = await srv.req("/api/state", { method: "POST", body: { step_attempts: 7 } });
  assert.equal(merged.json.step_attempts, 7);
  assert.equal(merged.json.current_step, 2);
});

test("POST /api/debug/accelerate is a static stub", async () => {
  const r = await srv.req("/api/debug/accelerate", { method: "POST", body: {} });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true, accelerated: true, hint_level: 2 });
});

// --- Assorted small stubs ----------------------------------------------------------

test("assorted stubs: track, send-sms, googleOAuth, virality, i18n, runtime, vm, mcp, computers", async () => {
  assert.deepEqual((await srv.req("/api/track", { method: "POST", body: { ev: "click" } })).json, { ok: true });

  const sms = await srv.req("/api/send-sms", { method: "POST", body: { to: "555" } });
  assert.deepEqual(sms.json, { success: true, mode: "vps-log" });

  const oauth = await srv.req("/api/googleOAuth");
  assert.equal(oauth.json.configured, false);
  assert.equal(oauth.json.mode, "local");

  const virality = await srv.req("/api/virality");
  assert.equal(virality.json.nodes.length, 3);
  assert.equal(virality.json.tracks, 1); // the /api/track POST above

  assert.deepEqual((await srv.req("/api/i18n/locales")).json, { locales: ["en", "es", "fr"] });
  assert.deepEqual((await srv.req("/api/i18n/some-key")).json, {});

  assert.deepEqual((await srv.req("/api/runtime/compute")).json, {
    active: 1, capacity: 4, host: "147-224-158-118.sslip.io",
  });
  assert.deepEqual((await srv.req("/api/runtime/runs")).json, { runs: [] });
  assert.deepEqual((await srv.req("/api/runtime/threads")).json, { threads: [] });
  assert.deepEqual((await srv.req("/api/runtime/anything-else")).json, { ok: true });
  assert.deepEqual((await srv.req("/api/vm/status")).json, { ok: true, status: "ready", mode: "oracle-vps" });

  const mcp = await srv.req("/api/mcp/swarm-board");
  assert.ok(Array.isArray(mcp.json.tasks));

  const computers = await srv.req("/api/computers");
  assert.equal(computers.json.computers.length, 2);
  assert.equal(computers.json.computers[0].id, "oracle-vps-1");
  assert.equal(computers.json.computers[0].status, "online");
});

test("v1 memory: POST stores (201), GET lists newest first", async () => {
  const seed = await srv.req("/api/v1/memory");
  assert.equal(seed.status, 200);
  assert.equal(seed.json.memories[0].id, "mem-1");

  const created = await srv.req("/api/v1/memory", { method: "POST", body: { text: "remember this" } });
  assert.equal(created.status, 201);
  assert.equal(created.json.ok, true);
  assert.match(created.json.item.id, /^mem-/);
  assert.equal(created.json.item.text, "remember this");
  assert.equal(created.json.memories[0].id, created.json.item.id);
});
