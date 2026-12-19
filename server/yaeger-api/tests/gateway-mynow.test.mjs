// Gateway board CRUD, MyNow tally, /api/stats + /api/report, dashboard posts/metrics.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer } from "./helpers/server.mjs";

// /api/admin/posts write/delete are fail-closed behind YAEGER_ADMIN_TOKEN.
const ADMIN_TOKEN = "yaeger-api-test-admin-token";
const admin = { "x-admin-token": ADMIN_TOKEN };
let srv;
before(async () => { srv = await startServer({ env: { YAEGER_ADMIN_TOKEN: ADMIN_TOKEN } }); });
after(async () => { await srv.stop(); });

// --- Gateway board -------------------------------------------------------------

test("GET /api/gateway/board is seeded with the boot task", async () => {
  const r = await srv.req("/api/gateway/board");
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.json.tasks));
  const boot = r.json.tasks.find((t) => t.id === "task-boot-1");
  assert.ok(boot);
  assert.equal(boot.status, "done");
  assert.equal(boot.agent, "orchestrator");
});

test("POST /api/gateway/board creates a task (201) with defaults and truncation", async () => {
  const r = await srv.req("/api/gateway/board", {
    method: "POST",
    body: { title: "T".repeat(200), description: "D".repeat(1500) },
  });
  assert.equal(r.status, 201);
  assert.match(r.json.task.id, /^task-/);
  assert.equal(r.json.task.title.length, 140);
  assert.equal(r.json.task.description.length, 1000);
  assert.equal(r.json.task.status, "open");
  assert.equal(r.json.task.agent, "unassigned");
  assert.equal(r.json.task.priority, "medium");
  assert.equal(r.json.task.result, "");

  const list = await srv.req("/api/gateway/board");
  assert.equal(list.json.tasks[0].id, r.json.task.id);
});

test("POST /api/gateway/board keeps explicit fields; empty body gets Untitled Task", async () => {
  const r = await srv.req("/api/gateway/board", {
    method: "POST",
    body: { title: "Ship it", status: "doing", agent: "coder", priority: "high", result: "wip" },
  });
  assert.equal(r.json.task.status, "doing");
  assert.equal(r.json.task.agent, "coder");
  assert.equal(r.json.task.priority, "high");
  assert.equal(r.json.task.result, "wip");

  const empty = await srv.req("/api/gateway/board", { method: "POST", body: {} });
  assert.equal(empty.json.task.title, "Untitled Task");
});

test("PATCH /api/gateway/board/:id merges and preserves id; unknown id is 404 Task not found", async () => {
  const created = await srv.req("/api/gateway/board", { method: "POST", body: { title: "patch me" } });
  const id = created.json.task.id;
  const patched = await srv.req(`/api/gateway/board/${id}`, {
    method: "PATCH",
    body: { status: "done", result: "shipped", id: "must-not-stick" },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.task.id, id);
  assert.equal(patched.json.task.status, "done");
  assert.equal(patched.json.task.result, "shipped");
  assert.equal(patched.json.task.title, "patch me");

  const missing = await srv.req("/api/gateway/board/task-nope", { method: "PATCH", body: { status: "x" } });
  assert.equal(missing.status, 404);
  assert.deepEqual(missing.json, { error: "Task not found" });
});

test("DELETE /api/gateway/board/:id removes the task; unknown ids still answer {ok:true}", async () => {
  const created = await srv.req("/api/gateway/board", { method: "POST", body: { title: "delete me" } });
  const id = created.json.task.id;
  const del = await srv.req(`/api/gateway/board/${id}`, { method: "DELETE" });
  assert.equal(del.status, 200);
  assert.deepEqual(del.json, { ok: true });

  const list = await srv.req("/api/gateway/board");
  assert.ok(!list.json.tasks.some((t) => t.id === id));

  const delAgain = await srv.req(`/api/gateway/board/${id}`, { method: "DELETE" });
  assert.equal(delAgain.status, 200);
  assert.deepEqual(delAgain.json, { ok: true });
});

test("POST /api/gateway/decompose without a goal is a 400 before any LLM call", async () => {
  const r = await srv.req("/api/gateway/decompose", { method: "POST", body: {} });
  assert.equal(r.status, 400);
  assert.deepEqual(r.json, { error: "goal is required" });
});

// --- MyNow tally -------------------------------------------------------------

test("GET /api/mynow/tally returns the four seeded tallies and notes", async () => {
  const r = await srv.req("/api/mynow/tally");
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.tallies.map((t) => t.id), ["focus", "build", "explore", "chill"]);
  assert.deepEqual(r.json.tallies.map((t) => t.count), [12, 19, 8, 5]);
  assert.ok(Array.isArray(r.json.notes));
});

test("POST /api/mynow/tally increments the matching tally by exactly 1", async () => {
  const beforeRes = await srv.req("/api/mynow/tally");
  const beforeCount = beforeRes.json.tallies.find((t) => t.id === "focus").count;

  const r = await srv.req("/api/mynow/tally", { method: "POST", body: { id: "focus" } });
  assert.equal(r.status, 200);
  assert.equal(r.json.tallies.find((t) => t.id === "focus").count, beforeCount + 1);
  // Other tallies untouched.
  assert.equal(r.json.tallies.find((t) => t.id === "build").count, 19);
});

test("POST /api/mynow/tally with an unknown id increments nothing but still succeeds", async () => {
  const beforeRes = await srv.req("/api/mynow/tally");
  const countsBefore = beforeRes.json.tallies.map((t) => t.count);
  const r = await srv.req("/api/mynow/tally", { method: "POST", body: { id: "nope" } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.tallies.map((t) => t.count), countsBefore);
});

test("POST /api/mynow/tally attaches a note (tag defaults to focus, text capped at 200)", async () => {
  const r = await srv.req("/api/mynow/tally", {
    method: "POST",
    body: { note: "n".repeat(300) },
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.notes[0].text.length, 200);
  assert.equal(r.json.notes[0].tag, "focus");

  const tagged = await srv.req("/api/mynow/tally", { method: "POST", body: { id: "build", note: "shipped" } });
  assert.equal(tagged.json.notes[0].tag, "build");
  assert.equal(tagged.json.notes[0].text, "shipped");
});

// --- MyNow original stats ----------------------------------------------------

test("GET /api/stats returns 48 half-hour buckets whose sums match totals", async () => {
  const r = await srv.req("/api/stats");
  assert.equal(r.status, 200);
  assert.equal(r.json.buckets.length, 48);
  assert.equal(r.json.windowEnd, r.json.generatedAt);
  assert.equal(r.json.windowEnd - r.json.windowStart, 24 * 60 * 60 * 1000);
  const sumYes = r.json.buckets.reduce((a, b) => a + b.yes, 0);
  const sumNo = r.json.buckets.reduce((a, b) => a + b.no, 0);
  assert.equal(r.json.totals.yes, sumYes);
  assert.equal(r.json.totals.no, sumNo);
  assert.equal(r.json.totals.total, sumYes + sumNo);
  assert.equal(r.json.totals.yesPct + r.json.totals.noPct, 100);
  for (const bucket of r.json.buckets) {
    assert.equal(bucket.total, bucket.yes + bucket.no);
    assert.ok(bucket.yesPct >= 0 && bucket.yesPct <= 100);
  }
  assert.ok(Array.isArray(r.json.recent));
});

test("POST /api/report records a tally report (201) and it shows up in recent", async () => {
  const r = await srv.req("/api/report", { method: "POST", body: { hasTasks: false } });
  assert.equal(r.status, 201);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.report.hasTasks, false);
  assert.equal(typeof r.json.report.id, "number");
  assert.equal(typeof r.json.report.createdAt, "number");

  const stats = await srv.req("/api/stats");
  assert.equal(stats.json.recent[0].id, r.json.report.id);
  assert.equal(stats.json.lastHour.no, 1);
});

test("POST /api/report defaults hasTasks to true when omitted", async () => {
  const r = await srv.req("/api/report", { method: "POST", body: {} });
  assert.equal(r.status, 201);
  assert.equal(r.json.report.hasTasks, true);
});

// --- Manifest dashboard ------------------------------------------------------

test("GET /api/metrics returns manifest projects and the fixed system summary", async () => {
  const r = await srv.req("/api/metrics");
  assert.equal(r.status, 200);
  assert.equal(r.json.projects.length, 6);
  assert.equal(r.json.system.name, "YAEGER INFRA");
  assert.ok(!Number.isNaN(Date.parse(r.json.last_updated)));
});

test("posts: GET is a bare array; POST /api/admin/posts adds (201); DELETE removes", async () => {
  const seed = await srv.req("/api/posts");
  assert.equal(seed.status, 200);
  assert.ok(Array.isArray(seed.json));
  assert.equal(seed.json[0].id, "post-1");

  const unauth = await srv.req("/api/admin/posts", { method: "POST", body: { title: "nope" } });
  assert.equal(unauth.status, 403);
  assert.equal(unauth.json.error, "admin authorization required");

  const created = await srv.req("/api/admin/posts", {
    method: "POST",
    headers: admin,
    body: { title: "Hello", category: "News", content: "body" },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.success, true);
  assert.equal(created.json.posts[0].title, "Hello");
  assert.match(created.json.posts[0].id, /^post-/);

  const id = created.json.posts[0].id;
  const del = await srv.req(`/api/admin/posts/${id}`, { method: "DELETE", headers: admin });
  assert.equal(del.status, 200);
  assert.equal(del.json.success, true);
  assert.ok(!del.json.posts.some((p) => p.id === id));

  const defaults = await srv.req("/api/admin/posts", { method: "POST", headers: admin, body: {} });
  assert.equal(defaults.json.posts[0].title, "Note");
  assert.equal(defaults.json.posts[0].category, "Thoughts");
});
