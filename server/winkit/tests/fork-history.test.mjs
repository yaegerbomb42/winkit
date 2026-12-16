import test from "node:test";
import assert from "node:assert/strict";

const sh = await import("../src/lib/sessionHistory.ts");
const fork = await import("../src/lib/checkpointFork.ts");
const { WinkitPersistenceClient } = await import("../src/lib/storage.ts");

function bundle() {
  return {
    session: { id: "s1", title: "Build", workspaceId: "ws-1", providerProfileId: null, createdAt: "2026-01-01", updatedAt: "2026-01-01", archivedAt: null, claudeSessionId: null },
    runs: [
      { id: "r2", sessionId: "s1", status: "completed", prompt: "second", startedAt: "2026-01-02", endedAt: null, lastSeq: 2 },
      { id: "r1", sessionId: "s1", status: "completed", prompt: "first", startedAt: "2026-01-01", endedAt: null, lastSeq: 2 },
    ],
    events: [
      { runId: "r2", seq: 1, kind: "assistant", payload: { type: "assistant", seq: 1, message: { id: "b", content: [{ type: "text", text: "two" }] } } },
      { runId: "r1", seq: 1, kind: "assistant", payload: { type: "assistant", seq: 1, message: { id: "a", content: [{ type: "text", text: "one" }] } } },
      { runId: "r1", seq: 1, kind: "assistant", payload: { type: "assistant", seq: 1, message: { id: "a", content: [{ type: "text", text: "one" }] } } },
      { runId: "r1", seq: 2, kind: "result", payload: { type: "result", seq: 2 } },
      { runId: "r2", seq: 2, kind: "result", payload: { type: "result", seq: 2 } },
    ],
    contexts: [],
    checkpoints: [
      { id: "cp1", sessionId: "s1", runId: "r1", label: "turn 1", gitRef: "abc", createdAt: "2026-01-01", seq: 2 },
      { id: "cp2", sessionId: "s1", runId: "r2", label: "turn 2", gitRef: "def", createdAt: "2026-01-02", seq: 2 },
    ],
  };
}

test("branchPlan: chronological order, monotonic renumber, provenance, exact cut, parent immutable", () => {
  const b = bundle();
  const before = JSON.stringify(b);
  const plan = sh.branchPlan(b, { newRunId: "br1", fromRunId: "r2", fromSeq: 1 });
  assert.deepEqual(plan.events.map((e) => e.seq), [1, 2, 3], "no (runId,seq) collisions");
  assert.deepEqual(plan.events.map((e) => e.origin), [
    { runId: "r1", seq: 1 },
    { runId: "r1", seq: 2 },
    { runId: "r2", seq: 1 },
  ]);
  assert.equal(plan.dropped, 1, "cut boundary exact (r2 seq2 dropped, duplicate deduped)");
  assert.deepEqual(plan.checkpoints.map((c) => c.seq), [2], "checkpoint seq remapped, later checkpoint excluded");
  assert.equal(JSON.stringify(b), before, "parent bundle untouched");
});

test("repeated same-step forks get unique workspaces; plan carries provenance", () => {
  const b = bundle();
  const framesPlan1 = fork.planFork(b, 1, { newRunId: "f1", workspaceNonce: "aaa111" });
  const framesPlan2 = fork.planFork(b, 1, { newRunId: "f2", workspaceNonce: "bbb222" });
  assert.ok(framesPlan1 && framesPlan2);
  assert.notEqual(framesPlan1.workspaceId, framesPlan2.workspaceId);
  assert.ok(framesPlan1.events.every((e) => e.origin), "provenance preserved through fork plan");
  const seqs = framesPlan1.events.map((e) => e.seq);
  assert.deepEqual(seqs, [...seqs].sort((x, y) => x - y));
  assert.equal(new Set(seqs).size, seqs.length);
});

function fakeLocalStore() {
  const sessions = new Map(), runs = new Map(), events = new Map(), contexts = [], checkpoints = [];
  return {
    sessions, runs, events,
    async putSession(s) { sessions.set(s.id, s); },
    async getSession(id) { return sessions.get(id) ?? null; },
    async listSessions() { return [...sessions.values()]; },
    async searchSessions() { return []; },
    async deleteSession(id) { sessions.delete(id); },
    async putRun(r) { runs.set(r.id, r); },
    async getRun(id) { return runs.get(id) ?? null; },
    async putEvents(evs) { for (const e of evs) events.set(e.runId + ":" + e.seq, e); },
    async putContexts(_sid, items) { contexts.push(...items); },
    async putCheckpoint(c) { checkpoints.push(c); },
    async bundle(id) {
      const session = sessions.get(id);
      if (!session) return null;
      const rs = [...runs.values()].filter((r) => r.sessionId === id).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
      const evs = [...events.values()].filter((e) => rs.some((r) => r.id === e.runId));
      return { session, runs: rs, activeRun: null, events: evs, contexts, checkpoints };
    },
  };
}

test("appendEvents uses the injected store and reports ack honestly", async () => {
  const local = fakeLocalStore();
  const client = new WinkitPersistenceClient(local);
  client.mode = "indexeddb";
  const s = await client.createSession({ title: "x" });
  await client.startRun(s.id, { id: "run-1", prompt: "go" });
  const ack = await client.appendEvents(s.id, "run-1", [{ runId: "run-1", seq: 1, kind: "assistant", payload: { type: "assistant" } }]);
  assert.deepEqual(ack, { ok: true, ackedSeqs: [1] });
  assert.equal(local.runs.get("run-1").lastSeq, 1, "run row updated in injected store, not global");
  const failing = new WinkitPersistenceClient({ ...local, putEvents: async () => { throw new Error("disk full"); } });
  failing.mode = "indexeddb";
  const nack = await failing.appendEvents(s.id, "run-1", [{ runId: "run-1", seq: 2, kind: "result", payload: {} }]);
  assert.deepEqual(nack, { ok: false, ackedSeqs: [] }, "failed append not acked — outbox retains it");
});

test("forkFromStep twice at same step: distinct children/workspaces, parent unchanged", async () => {
  const local = fakeLocalStore();
  const client = new WinkitPersistenceClient(local);
  client.mode = "indexeddb";
  const src = await client.createSession({ title: "Build", workspaceId: "ws-1" });
  await client.startRun(src.id, { id: "r1", prompt: "first" });
  await client.appendEvents(src.id, "r1", [
    { runId: "r1", seq: 1, kind: "assistant", payload: { type: "assistant", seq: 1, message: { id: "a", content: [{ type: "text", text: "one" }] } } },
    { runId: "r1", seq: 2, kind: "result", payload: { type: "result", seq: 2 } },
  ]);
  await client.setRunStatus(src.id, "r1", "completed");
  const parentBefore = JSON.stringify(await local.bundle(src.id));
  const c1 = await client.forkFromStep(src.id, 2);
  const c2 = await client.forkFromStep(src.id, 2);
  assert.ok(c1 && c2);
  assert.notEqual(c1.id, c2.id);
  assert.notEqual(c1.workspaceId, c2.workspaceId, "unique fork workspaces");
  assert.equal(JSON.stringify(await local.bundle(src.id)), parentBefore, "parent immutable");
  const child = await local.bundle(c1.id);
  const seqs = child.events.map((e) => e.seq).sort((a, b) => a - b);
  assert.deepEqual(seqs, [0, 1, 2], "marker + renumbered history, no collisions");
});
