import test from "node:test";
import assert from "node:assert/strict";

const sh = await import("../src/lib/sessionHistory.ts");
const storage = await import("../src/lib/storage.ts");

/* ── auto-titling ── */

test("autoTitle derives a clean truncated title from the first prompt", () => {
  assert.equal(sh.autoTitle("Fix the login bug"), "Fix the login bug");
  assert.equal(sh.autoTitle("  ## Refactor   the router  \nsecond line"), "Refactor the router");
  assert.equal(sh.autoTitle("```js\nconst x = 1;\n```\nExplain this"), "Explain this");
  assert.equal(sh.autoTitle(""), sh.SESSION_TITLE_DEFAULT);
  assert.equal(sh.autoTitle("   \n "), sh.SESSION_TITLE_DEFAULT);
  const long = sh.autoTitle("word ".repeat(40));
  assert.ok(long.length <= sh.SESSION_TITLE_MAX, "title is capped");
  assert.ok(long.endsWith("…"));
  assert.ok(!long.includes("\n"), "always one line");
});

/* ── relative timestamps ── */

test("relativeTime renders compact ages and handles missing dates", () => {
  const now = Date.parse("2026-12-12T12:00:00Z");
  const ago = (ms) => new Date(now - ms).toISOString();
  assert.equal(sh.relativeTime(ago(10_000), now), "just now");
  assert.equal(sh.relativeTime(ago(5 * 60_000), now), "5m ago");
  assert.equal(sh.relativeTime(ago(3 * 3_600_000), now), "3h ago");
  assert.equal(sh.relativeTime(ago(2 * 86_400_000), now), "2d ago");
  assert.equal(sh.relativeTime(ago(30 * 86_400_000), now), "2026-11-12");
  assert.equal(sh.relativeTime(null, now), "");
  assert.equal(sh.relativeTime("not a date", now), "");
});

/* ── full-text search ── */

test("matchesQuery requires every token, case-insensitively", () => {
  assert.equal(sh.matchesQuery("login bug", ["Fix the login bug"]), true);
  assert.equal(sh.matchesQuery("LOGIN deploy", ["Fix the login bug"]), false);
  assert.equal(sh.matchesQuery("", ["anything"]), true);
  assert.equal(sh.matchesQuery("bug", [null, undefined, "a BUG here"]), true);
});

test("searchBundle matches titles, prompts and activity events", () => {
  const bundle = {
    session: { id: "s1", title: "Checkout flow" },
    runs: [{ id: "r1", prompt: "Fix the cart total" }],
    events: [{ runId: "r1", seq: 1, kind: "tool", payload: { text: "edited payment.ts" } }],
  };
  assert.equal(sh.searchBundle(bundle, "checkout").session.id, "s1");
  assert.match(sh.searchBundle(bundle, "cart total").snippet, /cart total/);
  assert.match(sh.searchBundle(bundle, "payment").snippet, /payment\.ts/);
  assert.equal(sh.searchBundle(bundle, "nonexistent"), null);
  assert.equal(sh.searchBundle(bundle, "").session.id, "s1", "empty query lists everything");
});

/* ── ordering / confirmations ── */

test("sortSessions puts pinned sessions first, then most recent", () => {
  const sorted = sh.sortSessions([
    { id: "a", pinned: false, updatedAt: "2026-01-02" },
    { id: "b", pinned: true, updatedAt: "2026-01-01" },
    { id: "c", pinned: false, updatedAt: "2026-01-03" },
  ]);
  assert.deepEqual(sorted.map((s) => s.id), ["b", "c", "a"]);
});

test("confirmTwice arms a destructive action and expires", () => {
  let state = { id: null, at: 0 };
  let r = sh.confirmTwice(state, "x", 1000);
  state = r.next;
  assert.equal(r.confirmed, false);
  r = sh.confirmTwice(state, "x", 2000);
  state = r.next;
  assert.equal(r.confirmed, true);
  r = sh.confirmTwice(state, "x", 9000);
  assert.equal(r.confirmed, false, "state was consumed and the window expired");
});

/* ── checkpoint branching ── */

test("branchPlan copies history up to the cut and drops later turns", () => {
  const bundle = {
    session: { id: "s1", title: "Build feature", workspaceId: "ws-1", providerProfileId: "prof-1" },
    runs: [
      { id: "r1", prompt: "first" },
      { id: "r2", prompt: "second" },
    ],
    events: [
      { runId: "r1", seq: 1, kind: "user", payload: {} },
      { runId: "r1", seq: 2, kind: "assistant", payload: {} },
      { runId: "r2", seq: 1, kind: "user", payload: {} },
      { runId: "r2", seq: 2, kind: "assistant", payload: {} },
    ],
    contexts: [{ id: "c1", sessionId: "s1", kind: "file", label: "a.ts", source: "agent" }],
    checkpoints: [
      { id: "cp1", sessionId: "s1", runId: "r1", label: "turn 1", gitRef: "abc", createdAt: "2026-01-01" },
      { id: "cp2", sessionId: "s1", runId: "r2", label: "turn 2", gitRef: "def", createdAt: "2026-01-02" },
    ],
  };
  const plan = sh.branchPlan(bundle, { newRunId: "br1", fromRunId: "r1" });
  assert.equal(plan.title, "↳ Build feature");
  assert.equal(plan.events.length, 2);
  assert.ok(plan.events.every((e) => e.runId === "br1"), "events are re-homed onto the branch run");
  assert.equal(plan.dropped, 2);
  assert.equal(plan.contexts.length, 1);
  assert.deepEqual(plan.checkpoints.map((c) => c.label), ["turn 1"]);
  assert.match(plan.run.prompt, /Branched from Build feature/);
  assert.equal(plan.workspaceId, "ws-1");
  assert.equal(plan.providerProfileId, "prof-1");

  const fromSeq = sh.branchPlan(bundle, { newRunId: "br2", fromRunId: "r2", fromSeq: 1 });
  assert.equal(fromSeq.events.length, 3, "cut respects the seq inside the run");
  assert.equal(fromSeq.dropped, 1);
});

/* ── IndexedDB fallback parity ── */

/**
 * In-memory stand-in for the IndexedDB store with the same semantics as
 * localStore, so the offline path can be tested in Node (no indexedDB).
 */
function fakeLocalStore() {
  const sessions = new Map();
  const runs = new Map();
  const events = [];
  const contexts = [];
  const checkpoints = [];
  const api = {
    sessions,
    runs,
    events,
    contexts,
    checkpoints,
    async putSession(s) {
      sessions.set(s.id, { ...s });
    },
    async getSession(id) {
      return sessions.get(id) ?? null;
    },
    async listSessions(opts = {}) {
      return sh.sortSessions([...sessions.values()].filter((s) => opts.includeArchived || !s.archivedAt));
    },
    async searchSessions(q) {
      const out = [];
      for (const s of sessions.values()) {
        const b = await api.bundle(s.id);
        if (b && sh.searchBundle(b, q)) out.push(s);
      }
      return sh.sortSessions(out);
    },
    async bundle(id) {
      const session = sessions.get(id);
      if (!session) return null;
      const rs = [...runs.values()].filter((r) => r.sessionId === id);
      return {
        session,
        runs: rs,
        activeRun: rs.filter((r) => r.status === "running").pop() ?? null,
        events: events.filter((e) => rs.some((r) => r.id === e.runId)),
        contexts: contexts.filter((c) => c.sessionId === id),
        checkpoints: checkpoints.filter((c) => c.sessionId === id),
      };
    },
    async deleteSession(id) {
      sessions.delete(id);
      for (const [rid, r] of runs) if (r.sessionId === id) runs.delete(rid);
    },
    async putRun(r) {
      runs.set(r.id, { ...r });
    },
    async getRun(id) {
      return runs.get(id) ?? null;
    },
    async putEvents(evs) {
      events.push(...evs);
    },
    async putContexts(sid, items) {
      for (const c of items) contexts.push({ ...c, id: sid + ":" + c.label, sessionId: sid });
    },
    async putCheckpoint(c) {
      checkpoints.push(c);
    },
  };
  return api;
}

const offlineFetch = async () => new Response(JSON.stringify({ mode: "offline" }), { status: 503 });

test("IndexedDB fallback parity: create, rename, pin, archive, search, delete", async () => {
  const local = fakeLocalStore();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = offlineFetch;
  try {
    const c = new storage.WinkitPersistenceClient(local);
    const s = await c.createSession({ title: "First" });
    assert.equal(local.sessions.get(s.id).title, "First");

    await c.updateSession(s.id, { title: "Renamed", pinned: true });
    assert.equal(local.sessions.get(s.id).title, "Renamed");
    assert.equal(local.sessions.get(s.id).pinned, true);

    await c.updateSession(s.id, { archived: true });
    assert.ok(local.sessions.get(s.id).archivedAt);
    assert.equal((await c.listSessions()).length, 0, "archived sessions are hidden by default");
    assert.equal((await c.listSessions({ includeArchived: true })).length, 1);
    await c.updateSession(s.id, { archived: false });
    assert.equal(local.sessions.get(s.id).archivedAt, null, "unarchive clears the timestamp");

    await c.startRun(s.id, { id: "run1", prompt: "Investigate the flaky deploy" });
    await c.setRunStatus(s.id, "run1", "completed");
    assert.equal((await c.searchSessions("flaky deploy")).length, 1);
    assert.equal((await c.searchSessions("nothing here")).length, 0);

    assert.equal(await c.deleteSession(s.id), true);
    assert.equal(local.sessions.has(s.id), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("branchSession forks the visible history into a new local session", async () => {
  const local = fakeLocalStore();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = offlineFetch;
  try {
    const c = new storage.WinkitPersistenceClient(local);
    const src = await c.createSession({ title: "Source" });
    await c.startRun(src.id, { id: "run-a", prompt: "first turn" });
    await c.appendEvents(src.id, "run-a", [{ runId: "run-a", seq: 1, kind: "assistant", payload: { type: "assistant" } }]);
    await c.setRunStatus(src.id, "run-a", "completed");

    const br = await c.branchSession(src.id, { fromRunId: "run-a" });
    assert.ok(br);
    assert.match(br.title, /^↳ Source/);
    assert.equal(br.claudeSessionId, null, "the branch starts a fresh Claude context");
    const b = await local.bundle(br.id);
    assert.ok(b.runs.length >= 1);
    assert.ok(b.events.some((e) => e.payload.type === "assistant"), "history was copied");
    assert.equal(b.runs[0].status, "completed");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Postgres mode still mirrors sessions into the IndexedDB fallback", async () => {
  const local = fakeLocalStore();
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method ?? "GET" });
    if (String(url).startsWith("/api/sessions") && (init?.method ?? "GET") === "POST") {
      return new Response(
        JSON.stringify({ session: { id: "srv-1", title: "From server", workspaceId: "default", claudeSessionId: null, providerProfileId: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", archivedAt: null } }),
        { status: 201 },
      );
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  try {
    const c = new storage.WinkitPersistenceClient(local);
    const s = await c.createSession({ title: "From server" });
    assert.equal(s.id, "srv-1");
    assert.equal(local.sessions.get("srv-1").title, "From server", "session mirrored locally");
    await c.updateSession("srv-1", { title: "Renamed" });
    assert.equal(local.sessions.get("srv-1").title, "Renamed", "title updates mirrored locally");
    assert.deepEqual(calls.map((x) => x.method), ["POST", "PATCH"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
