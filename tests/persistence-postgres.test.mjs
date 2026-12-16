import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const persistence = await import("../src/lib/server/persistence.ts");

/**
 * Minimal in-memory stand-in for a pg Pool covering exactly the statements persistence.ts
 * issues, so ownership/idempotency can be proven without a live Postgres.
 */
function fakePool(initial = {}) {
  const state = {
    sessions: new Map(initial.sessions ?? [["sess-1", "owner-1"]]),
    runs: new Map(initial.runs ?? []),
    events: new Set(),
    checkpoints: new Set(),
    contexts: [],
    queries: [],
    commits: 0,
    rollbacks: 0,
    released: 0,
  };
  const exec = async (sql, params = []) => {
    state.queries.push({ sql, params });
    const s = String(sql).trim().toLowerCase();
    if (s.startsWith("create ") || s === "begin") return { rows: [], rowCount: 0 };
    if (s.startsWith("commit")) { state.commits++; return { rows: [], rowCount: 0 }; }
    if (s.startsWith("rollback")) { state.rollbacks++; return { rows: [], rowCount: 0 }; }
    if (s.startsWith("select id from sessions")) return { rows: state.sessions.get(params[0]) === params[1] ? [{ id: params[0] }] : [], rowCount: 0 };
    if (s.startsWith("select s.*")) return { rows: state.sessionRows ?? [], rowCount: (state.sessionRows ?? []).length };
    if (s.startsWith("select session_id from runs")) return { rows: state.runs.has(params[0]) ? [{ session_id: state.runs.get(params[0]) }] : [], rowCount: 0 };
    if (s.startsWith("insert into runs")) {
      if (!state.runs.has(params[0])) state.runs.set(params[0], params[1]);
      return { rows: [], rowCount: 1 };
    }
    if (s.startsWith("insert into run_events")) {
      const key = params[1] + ":" + params[2];
      if (state.events.has(key)) return { rows: [], rowCount: 0 };
      state.events.add(key);
      return { rows: [], rowCount: 1 };
    }
    if (s.startsWith("update runs set last_seq")) return { rows: [{ last_seq: params[1] }], rowCount: 1 };
    if (s.startsWith("insert into contexts")) { state.contexts.push(params); return { rows: [], rowCount: 1 }; }
    if (s.startsWith("insert into checkpoints")) {
      if (state.checkpoints.has(params[0])) return { rows: [], rowCount: 0 };
      state.checkpoints.add(params[0]);
      return { rows: [], rowCount: 1 };
    }
    if (s.startsWith("update sessions")) {
      if (state.sessions.get(params[0]) !== params[1]) return { rows: [], rowCount: 0 };
      return {
        rows: [{ id: params[0], title: params[2] ?? "New session", pinned: params[9] ? !!params[10] : false, archived_at: params[7] ? (params[8] ? new Date().toISOString() : null) : null, owner_id: params[1] }],
        rowCount: 1,
      };
    }
    if (s.startsWith("delete from sessions")) {
      if (state.sessions.get(params[0]) !== params[1]) return { rows: [], rowCount: 0 };
      state.sessions.delete(params[0]);
      return { rows: [], rowCount: 1 };
    }
    if (s.startsWith("alter table sessions")) return { rows: [], rowCount: 0 };
    return { rows: [], rowCount: 0 };
  };
  return {
    state,
    query: exec,
    connect: async () => ({ query: exec, release() { state.released++; } }),
  };
}

test("ingestEvents refuses a runId owned by another session (404 path) and rolls back", async () => {
  const fake = fakePool({ runs: [["run-shared", "sess-other"]] });
  persistence.setPersistencePoolForTests(fake);
  const r = await persistence.ingestEvents("owner-1", "sess-1", { runId: "run-shared", events: [{ seq: 1 }] });
  assert.equal(r, null);
  assert.equal(fake.state.rollbacks, 1);
  assert.equal(fake.state.commits, 0);
  assert.equal(fake.state.events.size, 0, "no event was appended to the foreign run");
  assert.equal(fake.state.released, 1, "client always released");
});

test("ingestEvents caps seq to the Postgres integer range and drops invalid values", async () => {
  const fake = fakePool();
  persistence.setPersistencePoolForTests(fake);
  const r = await persistence.ingestEvents("owner-1", "sess-1", {
    runId: "run-1",
    events: [{ seq: 1 }, { seq: 2 }, { seq: 0 }, { seq: -3 }, { seq: 1.5 }, { seq: "x" }, { seq: persistence.MAX_EVENT_SEQ + 1 }],
  });
  // seq 0 is the fork marker and persists (IndexedDB parity, Worker 06);
  // negative/fractional/non-numeric/overflow seqs are still dropped.
  assert.equal(r.inserted, 3);
  assert.equal(r.lastSeq, 2);
  assert.equal(fake.state.events.size, 3);
});

test("retried ingestion is idempotent for events and checkpoints", async () => {
  const fake = fakePool();
  persistence.setPersistencePoolForTests(fake);
  const cp = { seq: 3, label: "turn checkpoint", gitRef: "abc123" };
  const a = await persistence.ingestEvents("owner-1", "sess-1", { runId: "run-1", events: [{ seq: 5 }], checkpoints: [cp] });
  const b = await persistence.ingestEvents("owner-1", "sess-1", { runId: "run-1", events: [{ seq: 5 }], checkpoints: [{ ...cp }] });
  assert.equal(a.inserted, 1);
  assert.equal(b.inserted, 0, "duplicate (run_id, seq) ignored");
  assert.equal(fake.state.events.size, 1);
  assert.equal(fake.state.checkpoints.size, 1, "checkpoint id is deterministic");
  assert.equal(persistence.checkpointId("sess-1", "run-1", cp), persistence.checkpointId("sess-1", "run-1", { ...cp }));
  const inserts = fake.state.queries.filter((q) => q.sql.trim().toLowerCase().startsWith("insert into checkpoints"));
  assert.equal(inserts.length, 2);
  assert.equal(inserts[0].params[0], inserts[1].params[0]);
  assert.match(inserts[0].sql, /on conflict \(id\) do nothing/);
});

test("session updates and deletes are owner-scoped", async () => {
  const fake = fakePool();
  persistence.setPersistencePoolForTests(fake);
  assert.equal(await persistence.updateSession("owner-2", "sess-1", { title: "hijack" }), null, "another owner cannot rename");
  const ok = await persistence.updateSession("owner-1", "sess-1", { title: "renamed", pinned: true, archived: true });
  assert.equal(ok.title, "renamed");
  assert.equal(ok.pinned, true);
  assert.ok(ok.archivedAt, "archive sets the timestamp");
  const unarchived = await persistence.updateSession("owner-1", "sess-1", { archived: false });
  assert.equal(unarchived.archivedAt, null, "unarchive clears the timestamp");
  assert.equal(await persistence.deleteSession("owner-2", "sess-1"), false, "another owner cannot delete");
  assert.equal(await persistence.deleteSession("owner-1", "sess-1"), true);
  assert.equal(fake.state.sessions.has("sess-1"), false);
});

test("listSessions honors includeArchived and searchSessions escapes LIKE wildcards", async () => {
  const fake = fakePool();
  fake.state.sessionRows = [{ id: "sess-1", title: "Deploy 50% rollout", owner_id: "owner-1", pinned: true, run_count: 3, updated_at: "2026-01-01T00:00:00.000Z" }];
  persistence.setPersistencePoolForTests(fake);

  const list = await persistence.listSessions("owner-1", 10, { includeArchived: true });
  assert.equal(list[0].runCount, 3);
  assert.equal(list[0].pinned, true);
  const listQuery = fake.state.queries.find((x) => x.sql.includes("from sessions s"));
  assert.equal(listQuery.params[0], "owner-1");
  assert.doesNotMatch(listQuery.sql, /archived_at is null/, "includeArchived drops the filter");
  await persistence.listSessions("owner-1", 10);
  const filtered = fake.state.queries.filter((x) => x.sql.includes("from sessions s")).pop();
  assert.match(filtered.sql, /archived_at is null/);

  const hits = await persistence.searchSessions("owner-1", "50%");
  assert.equal(hits.length, 1);
  const searchQuery = fake.state.queries.filter((x) => x.sql.includes("ilike")).pop();
  assert.equal(searchQuery.params[0], "owner-1");
  assert.equal(searchQuery.params[1], "%50\\%%", "LIKE wildcards in the query are escaped");
  assert.match(searchQuery.sql, /owner_id = \$1/);
});
