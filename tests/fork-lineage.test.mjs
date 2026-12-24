import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const timeline = await import("../src/lib/timeline.ts");
const storage = await import("../src/lib/storage.ts");
const persistence = await import("../src/lib/server/persistence.ts");
const fork = await import("../src/lib/checkpointFork.ts");
const shared = await import("../src/app/api/timeline/_shared.ts");
const tt = await import("../src/lib/timeTravel.ts");

const source = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

/* ── fixtures ── */

const at = (s) => `2026-12-13T10:00:${String(s).padStart(2, "0")}.000Z`;

function branchFixture() {
  const runs = [
    { id: "r1", sessionId: "s1", status: "completed", prompt: "first turn", configSnapshot: null, stats: null, lastSeq: 2, startedAt: at(0), endedAt: at(3) },
    { id: "r2", sessionId: "s1", status: "completed", prompt: "second turn", configSnapshot: null, stats: null, lastSeq: 1, startedAt: at(4), endedAt: at(6) },
  ];
  const events = [
    { runId: "r1", seq: 1, kind: "assistant", payload: { type: "assistant", message: { content: [{ type: "text", text: "a" }] } } },
    { runId: "r1", seq: 2, kind: "result", payload: { type: "result", is_error: false, result: "done" } },
    { runId: "r2", seq: 1, kind: "assistant", payload: { type: "assistant", message: { content: [{ type: "text", text: "b" }] } } },
  ];
  return { runs, events };
}

/** In-memory stand-in for the IndexedDB store (same semantics as localStore). */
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
    async putSession(s) { sessions.set(s.id, { ...s }); },
    async getSession(id) { return sessions.get(id) ?? null; },
    async listSessions(opts = {}) {
      return [...sessions.values()].filter((s) => opts.includeArchived || !s.archivedAt);
    },
    async searchSessions() { return [...sessions.values()]; },
    async bundle(id) {
      const session = sessions.get(id);
      if (!session) return null;
      const rs = [...runs.values()].filter((r) => r.sessionId === id).sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));
      return {
        session,
        runs: rs,
        activeRun: rs.filter((r) => r.status === "running").pop() ?? null,
        events: events.filter((e) => rs.some((r) => r.id === e.runId)).sort((a, b) => a.seq - b.seq),
        contexts: contexts.filter((c) => c.sessionId === id),
        checkpoints: checkpoints.filter((c) => c.sessionId === id).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))),
      };
    },
    async deleteSession(id) {
      sessions.delete(id);
      for (const [rid, r] of runs) if (r.sessionId === id) runs.delete(rid);
    },
    async putRun(r) { runs.set(r.id, { ...r }); },
    async getRun(id) { return runs.get(id) ?? null; },
    async putEvents(evs) { events.push(...evs); },
    async putContexts(sid, items) { for (const c of items) contexts.push({ ...c, id: sid + ":" + c.label, sessionId: sid }); },
    async putCheckpoint(c) { checkpoints.push(c); },
  };
  return api;
}

const offlineFetch = async () => new Response(JSON.stringify({ mode: "offline" }), { status: 503 });

/* ── forkStepForRun: the timeline step a run-based branch forks from ── */

test("forkStepForRun finds the last frame inside the cut, null when unknown", () => {
  const { runs, events } = branchFixture();
  // Frames: 0 user(r1) 1 assistant 2 result 3 user(r2) 4 assistant.
  assert.equal(timeline.forkStepForRun(runs, events, "r1"), 2, "last frame of run r1");
  assert.equal(timeline.forkStepForRun(runs, events, "r2"), 4, "last frame of run r2");
  assert.equal(timeline.forkStepForRun(runs, events, null), 4, "fork from latest = final frame");
  assert.equal(timeline.forkStepForRun(runs, events, "nope"), null, "unknown run: no step is invented");
  assert.equal(timeline.forkStepForRun([], [], "r1"), null, "no frames: no step");
  // A mid-run cut keeps only frames up to fromSeq.
  assert.equal(timeline.forkStepForRun(runs, events, "r1", 1), 1);
});

/* ── local branching records lineage so the session-list badge lights up ── */

test("branchSession persists parent + forkedFromStep on the child (badge renders)", async () => {
  const local = fakeLocalStore();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = offlineFetch;
  try {
    const c = new storage.WinkitPersistenceClient(local);
    const src = await c.createSession({ title: "Source" });
    await c.startRun(src.id, { id: "run-a", prompt: "first turn" });
    await c.appendEvents(src.id, "run-a", [
      { runId: "run-a", seq: 1, kind: "assistant", payload: { type: "assistant", message: { content: [{ type: "text", text: "a" }] } } },
      { runId: "run-a", seq: 2, kind: "result", payload: { type: "result", is_error: false, result: "done" } },
    ]);
    await c.setRunStatus(src.id, "run-a", "completed");
    await c.startRun(src.id, { id: "run-b", prompt: "second turn" });
    await c.setRunStatus(src.id, "run-b", "completed");

    const br = await c.branchSession(src.id, { fromRunId: "run-a" });
    assert.ok(br);
    assert.equal(br.parentSessionId, src.id, "child records its parent");
    assert.equal(br.forkedFromStep, 2, "child records the timeline step it forked from");
    assert.equal(tt.forkBadge(br), "forked · step 2", "SessionHistory badge lights up");

    const latest = await c.branchSession(src.id);
    assert.equal(latest.parentSessionId, src.id);
    assert.equal(latest.forkedFromStep, 3, "fork from the latest turn = final frame index");
    assert.equal(tt.forkBadge(latest), "forked · step 3");

    // The lineage tree resolves children from the persisted rows alone.
    const records = [...local.sessions.values()].filter((s) => s.parentSessionId).map((s) => ({
      sessionId: s.id,
      parentSessionId: s.parentSessionId,
      forkedFromStep: s.forkedFromStep ?? null,
      targetSha: null,
      createdAt: s.createdAt ?? null,
    }));
    const tree = timeline.buildLineage(records, src.id);
    assert.deepEqual(tree.tree.children.map((n) => n.sessionId).sort(), [br.id, latest.id].sort(), "children included in the lineage tree");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

/* ── postgres persistence: lineage columns written and validated ── */

function fakePool() {
  const state = { sessions: new Map(), runs: [], events: [], inserts: [], queries: [] };
  const exec = async (sql, params = []) => {
    const s = String(sql).toLowerCase();
    state.queries.push({ sql, params });
    if (s.startsWith("create ") || s.startsWith("alter ")) return { rows: [], rowCount: 0 };
    if (s.startsWith("update sessions s set")) return { rows: [], rowCount: 0 };
    if (s.includes("from sessions where id = $1 and owner_id = $2")) {
      const row = state.sessions.get(params[0]);
      return { rows: row && row.owner_id === params[1] ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (s.includes("insert into sessions")) {
      state.inserts.push({ sql, params });
      const row = {
        id: params[0], owner_id: params[1], title: params[2], workspace_id: params[3],
        provider_profile_id: params[4], parent_session_id: params[5], forked_from_step: params[6],
        created_at: at(0), updated_at: at(0), archived_at: null, pinned: false,
      };
      state.sessions.set(params[0], row);
      return { rows: [row], rowCount: 1 };
    }
    if (s.includes("insert into runs")) { state.runs.push({ id: params[0], session_id: params[1] }); return { rows: [], rowCount: 1 }; }
    if (s.includes("insert into run_events")) {
      // The seq-0 fork marker carries text/tag columns (4 params); regular
      // events are (id, run_id, seq, kind, payload).
      if (s.includes(", 0,")) state.events.push({ run_id: params[1], seq: 0, raw_payload: JSON.parse(params[3]) });
      else state.events.push({ run_id: params[1], seq: params[2], raw_payload: params.length > 4 ? JSON.parse(params[params.length - 1]) : null });
      return { rows: [], rowCount: 1 };
    }
    if (s.includes("update runs set last_seq")) return { rows: [], rowCount: 1 };
    if (s.includes("insert into contexts") || s.includes("insert into checkpoints")) return { rows: [], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  };
  return { state, query: exec, connect: async () => ({ query: exec, release() {} }) };
}

test("createSession writes lineage columns only for an owned parent", async () => {
  const fake = fakePool();
  persistence.setPersistencePoolForTests(fake);
  try {
    fake.state.sessions.set("sess-parent", { id: "sess-parent", owner_id: "owner-1" });

    const ok = await persistence.createSession("owner-1", { title: "Child", parentSessionId: "sess-parent", forkedFromStep: 4 });
    assert.equal(ok.parentSessionId, "sess-parent");
    assert.equal(ok.forkedFromStep, 4);
    const insert = fake.state.inserts.at(-1);
    assert.equal(insert.params[5], "sess-parent", "parent_session_id persisted");
    assert.equal(insert.params[6], 4, "forked_from_step persisted");

    // A parent owned by someone else is dropped, never written.
    const foreign = await persistence.createSession("owner-2", { title: "Hijack", parentSessionId: "sess-parent", forkedFromStep: 4 });
    assert.equal(foreign.parentSessionId, null, "foreign parent is not recorded");
    assert.equal(foreign.forkedFromStep, null);
    const hijack = fake.state.inserts.at(-1);
    assert.equal(hijack.params[5], null);
    assert.equal(hijack.params[6], null);

    // Non-integer / negative steps are dropped too.
    const bad = await persistence.createSession("owner-1", { parentSessionId: "sess-parent", forkedFromStep: 2.5 });
    assert.equal(bad.forkedFromStep, null);
  } finally {
    persistence.setPersistencePoolForTests(null);
  }
});

test("createChildSession persists the lineage columns alongside the fork marker", async () => {
  const fake = fakePool();
  persistence.setPersistencePoolForTests(fake);
  try {
    const { runs, events } = branchFixture();
    const bundle = {
      session: { id: "sess-parent", title: "Parent", workspaceId: "default", providerProfileId: null },
      runs, events, contexts: [], checkpoints: [],
    };
    const plan = fork.planFork(bundle, 2, { newRunId: "fork-run-1" });
    assert.ok(plan);
    const { sessionId } = await shared.createChildSession("owner-1", plan);
    const insert = fake.state.inserts[0];
    assert.equal(insert.params[0], sessionId);
    assert.equal(insert.params[5], "sess-parent", "parent_session_id written at fork time");
    assert.equal(insert.params[6], 2, "forked_from_step written at fork time");
    const marker = fake.state.events.find((e) => e.run_id === "fork-run-1" && e.seq === 0);
    assert.equal(marker.raw_payload.event, "fork", "fork marker event still persisted");
    assert.equal(marker.raw_payload.parentSessionId, "sess-parent");
    // Lineage resolves through the columns alone.
    const lineage = timeline.buildLineage([{ sessionId, parentSessionId: "sess-parent", forkedFromStep: 2, targetSha: null, createdAt: null }], sessionId);
    assert.equal(lineage.ancestors[0].parentSessionId, "sess-parent");
  } finally {
    persistence.setPersistencePoolForTests(null);
  }
});

/* ── API loader: lineage from columns merged with legacy marker events ── */

function lineageFakePool() {
  const state = {
    sessions: new Map([
      ["sess-p", { id: "sess-p", owner_id: "o1" }],
      ["sess-c1", { id: "sess-c1", owner_id: "o1", parent_session_id: "sess-p", forked_from_step: 3 }],
      ["sess-c2", { id: "sess-c2", owner_id: "o1" }],
      ["sess-c3", { id: "sess-c3", owner_id: "o1", parent_session_id: "sess-p", forked_from_step: 7 }],
    ]),
    runs: [
      { id: "run-c2", session_id: "sess-c2" },
      { id: "run-c3", session_id: "sess-c3" },
    ],
    events: [
      { run_id: "run-c2", seq: 0, raw_payload: { type: "winkit", event: "fork", parentSessionId: "sess-p", forkedFromStep: 5, targetSha: "a".repeat(40) } },
      { run_id: "run-c3", seq: 0, raw_payload: { type: "winkit", event: "fork", parentSessionId: "sess-p", forkedFromStep: 5, targetSha: "b".repeat(40) } },
    ],
  };
  const exec = async (sql, params = []) => {
    const s = String(sql).toLowerCase();
    if (s.startsWith("create ") || s.startsWith("alter ")) return { rows: [], rowCount: 0 };
    if (s.startsWith("update sessions s set")) return { rows: [], rowCount: 0 };
    if (s.includes("parent_session_id is not null")) {
      const rows = [...state.sessions.values()]
        .filter((r) => r.owner_id === params[0] && r.parent_session_id)
        .map((r) => ({ session_id: r.id, parent_session_id: r.parent_session_id, forked_from_step: r.forked_from_step, created_at: at(1) }));
      return { rows, rowCount: rows.length };
    }
    if (s.includes("join sessions s on s.id = r.session_id")) {
      const rows = [];
      for (const e of state.events) {
        const run = state.runs.find((r) => r.id === e.run_id);
        const sess = run && state.sessions.get(run.session_id);
        if (sess?.owner_id === params[0]) rows.push({ session_id: sess.id, raw_payload: e.raw_payload, created_at: at(2) });
      }
      return { rows, rowCount: rows.length };
    }
    if (s.includes("from run_events")) {
      const runIds = new Set(state.runs.filter((r) => r.session_id === params[0]).map((r) => r.id));
      return { rows: state.events.filter((e) => runIds.has(e.run_id)), rowCount: 0 };
    }
    if (s.includes("from runs where session_id")) {
      return { rows: state.runs.filter((r) => r.session_id === params[0]), rowCount: 0 };
    }
    if (s.includes("from sessions where id")) {
      const row = state.sessions.get(params[0]);
      return { rows: row && row.owner_id === params[1] ? [{ ...row }] : [], rowCount: 0 };
    }
    return { rows: [], rowCount: 0 };
  };
  return { state, query: exec, connect: async () => ({ query: exec, release() {} }) };
}

test("loadTimelineBundle merges column and marker lineage; ownership enforced", async () => {
  const fake = lineageFakePool();
  persistence.setPersistencePoolForTests(fake);
  try {
    assert.equal(await shared.loadTimelineBundle("o2", "sess-p"), null, "another owner gets nothing");
    const loaded = await shared.loadTimelineBundle("o1", "sess-p");
    const bySession = new Map(loaded.forks.map((f) => [f.sessionId, f]));

    assert.deepEqual(bySession.get("sess-c1"), {
      sessionId: "sess-c1", parentSessionId: "sess-p", forkedFromStep: 3, targetSha: null, createdAt: at(1),
    }, "columns-only child resolves");
    assert.equal(bySession.get("sess-c2").parentSessionId, "sess-p", "legacy marker-only child resolves");
    assert.equal(bySession.get("sess-c2").forkedFromStep, 5);
    assert.equal(bySession.get("sess-c2").targetSha, "a".repeat(40));

    // Columns are authoritative; the marker only donates what they lack (targetSha).
    const c3 = bySession.get("sess-c3");
    assert.equal(c3.parentSessionId, "sess-p");
    assert.equal(c3.forkedFromStep, 7, "column step wins over the older marker step");
    assert.equal(c3.targetSha, "b".repeat(40), "marker targetSha enriches the column record");

    // The lineage tree includes children for the parent timeline.
    const tree = timeline.buildLineage(loaded.forks, "sess-p");
    assert.deepEqual(tree.tree.children.map((n) => n.sessionId).sort(), ["sess-c1", "sess-c2", "sess-c3"]);
  } finally {
    persistence.setPersistencePoolForTests(null);
  }
});

test("schema + DDL keep the lineage migration idempotent and session rows carry it", () => {
  const schema = source("src/db/schema.ts");
  assert.ok(schema.includes("parentSessionId"), "drizzle schema declares the parent column");
  assert.ok(schema.includes("forkedFromStep"), "drizzle schema declares the step column");
  const persistenceSrc = source("src/lib/server/persistence.ts");
  for (const needle of [
    "add column if not exists parent_session_id",
    "add column if not exists forked_from_step",
    "sessions_parent_idx",
    "update sessions s set parent_session_id",
  ]) {
    assert.ok(persistenceSrc.includes(needle), `idempotent DDL/backfill missing: ${needle}`);
  }
  const mapSession = persistenceSrc.includes("parent_session_id as string | null") && persistenceSrc.includes("typeof r.forked_from_step");
  assert.ok(mapSession, "session rows map the lineage columns");
});
