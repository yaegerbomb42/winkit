import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const storage = await import("../src/lib/storage.ts");

const source = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

/** In-memory stand-in for the IndexedDB store (same semantics as localStore). */
function fakeLocalStore() {
  const sessions = new Map();
  const runs = new Map();
  const events = [];
  const contexts = [];
  const checkpoints = [];
  return {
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
}

const offlineFetch = async () => new Response(JSON.stringify({ mode: "offline" }), { status: 503 });
const originalFetch = globalThis.fetch;

/** A locally stored session whose events mirror what the daemon records. */
async function localFixture() {
  const local = fakeLocalStore();
  const c = new storage.WinkitPersistenceClient(local);
  const src = await c.createSession({ title: "Local session" });
  await c.startRun(src.id, { id: "run-1", prompt: "fix the bug" });
  await c.appendEvents(src.id, "run-1", [
    { runId: "run-1", seq: 1, kind: "assistant", payload: {
      type: "assistant",
      winkit_turn: { provider: "groq", model: "gpt-oss-120b", inputTokens: 10, outputTokens: 5 },
      message: { content: [{ type: "tool_use", id: "tu-1", name: "Write", input: { file_path: "/workspace/a.ts", content: "x" } }] },
    } },
    { runId: "run-1", seq: 2, kind: "user", payload: {
      type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tu-1", content: "written", is_error: false }] },
    } },
    { runId: "run-1", seq: 3, kind: "winkit", payload: {
      type: "winkit", event: "checkpoint", preSha: "aaaa1111bbbb", postSha: "cccc2222dddd", filesChanged: 2, insertions: 3, deletions: 1,
    } },
    { runId: "run-1", seq: 4, kind: "result", payload: {
      type: "result", is_error: false, result: "done", usage: { input_tokens: 10, output_tokens: 5 },
    } },
  ]);
  await c.setRunStatus(src.id, "run-1", "completed");

  // A fork child: lineage columns + the legacy fork marker event.
  const child = await c.createSession({ title: "↳ Local session", parentSessionId: src.id, forkedFromStep: 2 });
  await c.startRun(child.id, { id: "run-c", prompt: "Forked from step 2" });
  await c.appendEvents(child.id, "run-c", [
    { runId: "run-c", seq: 0, kind: "winkit", payload: { type: "winkit", event: "fork", parentSessionId: src.id, forkedFromStep: 2, targetSha: null } },
  ]);
  await c.setRunStatus(child.id, "run-c", "completed");

  // A legacy fork: only the marker event names its parent (no columns).
  const legacy = await c.createSession({ title: "↳ legacy fork" });
  await c.startRun(legacy.id, { id: "run-l", prompt: "Forked from step 1" });
  await c.appendEvents(legacy.id, "run-l", [
    { runId: "run-l", seq: 0, kind: "winkit", payload: { type: "winkit", event: "fork", parentSessionId: src.id, forkedFromStep: 1, targetSha: "dddd3333eeee" } },
    { runId: "run-l", seq: 1, kind: "result", payload: { type: "result", is_error: false, result: "done" } },
  ]);
  await c.setRunStatus(legacy.id, "run-l", "completed");

  return { local, client: c, src, child, legacy };
}

test("getTimeline shapes frames from the local store; unrecorded fields stay null", async () => {
  globalThis.fetch = offlineFetch;
  try {
    const { client, src, child, legacy } = await localFixture();
    const t = await client.getTimeline(src.id);
    assert.ok(t);
    assert.deepEqual(t.frames.map((f) => f.kind), ["user", "tool", "checkpoint", "result"]);
    const tool = t.frames[1];
    assert.equal(tool.action, "Write");
    assert.deepEqual(tool.filesTouched, ["a.ts"]);
    assert.equal(tool.status, "ok");
    assert.equal(tool.provider, "groq");
    assert.equal(tool.model, "gpt-oss-120b");
    assert.equal(tool.inputTokens, 10);
    assert.equal(tool.outputTokens, 5);
    assert.equal(tool.latencyMs, null, "no event timestamps locally: no latency is invented");
    assert.ok(t.frames.every((f) => f.latencyMs === null));
    assert.equal(t.frames[2].checkpointRef, "cccc2222dddd");
    assert.equal(t.frames[2].filesChanged, 2);
    assert.equal(t.stats.steps, 4);
    // Terminal result usage duplicates assistant usage — counted once (Worker 06).
    assert.equal(t.stats.inputTokens, 10);
    assert.equal(t.stats.outputTokens, 5);
    assert.equal(t.stats.latencyMs, null);
    // Session lineage comes only from recorded forks — nothing is fabricated.
    assert.equal(t.lineage.parentSessionId, null);
    assert.deepEqual(
      t.lineage.tree.children.map((n) => n.sessionId).sort(),
      [child.id, legacy.id].sort(),
      "both the column-backed child and the legacy marker-only child are listed",
    );
    assert.equal(await client.getTimeline("sess-missing"), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("local lineage tree: parent resolves for forks, children for the parent", async () => {
  globalThis.fetch = offlineFetch;
  try {
    const { client, src, child, legacy } = await localFixture();

    const parentT = await client.getTimeline(src.id);
    assert.deepEqual(
      parentT.lineage.tree.children.map((n) => n.sessionId).sort(),
      [child.id, legacy.id].sort(),
      "children included in the timeline lineage tree",
    );

    const childT = await client.getTimeline(child.id);
    assert.equal(childT.lineage.parentSessionId, src.id);
    assert.equal(childT.lineage.forkedFromStep, 2);

    const legacyT = await client.getTimeline(legacy.id);
    assert.equal(legacyT.lineage.parentSessionId, src.id, "legacy marker-only fork resolves");
    assert.equal(legacyT.lineage.forkedFromStep, 1);
    assert.equal(legacyT.lineage.ancestors[0].targetSha, "dddd3333eeee");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("local step diff carries only what was recorded (checkpoint summary, no invented bodies)", async () => {
  globalThis.fetch = offlineFetch;
  try {
    const { client, src } = await localFixture();
    const d = await client.getStepDiff(src.id, 1, 2);
    assert.ok(d);
    assert.equal(d.fromSha, "aaaa1111bbbb", "previous state comes from the recorded checkpoint preSha");
    assert.equal(d.toSha, "cccc2222dddd");
    assert.deepEqual(d.files, [], "no shadow repo in the browser: no file bodies are fabricated");
    assert.equal(d.unifiedDiff, null);
    assert.deepEqual(d.summary, { filesChanged: 2, added: null, modified: null, deleted: null, insertions: 3, deletions: 1 });
    assert.match(d.daemonDiffPath, /\/workspace\/diff\?from=aaaa1111bbbb&to=cccc2222dddd/);
    // A range with no checkpoints on either side has no diff data at all.
    assert.equal(await client.getStepDiff(src.id, 9, 10), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("forkFromStep creates a local child with lineage, marker and copied history", async () => {
  globalThis.fetch = offlineFetch;
  try {
    const { client, src } = await localFixture();
    const child = await client.forkFromStep(src.id, 2, { newPrompt: "try another way" });
    assert.ok(child);
    assert.equal(child.parentSessionId, src.id);
    assert.equal(child.forkedFromStep, 2);
    assert.match(child.workspaceId, /-fork-2/, "child gets its own workspace lineage");
    assert.match(child.title, /^↳ |^try another way/);

    const b = await client.getTimeline(child.id);
    assert.ok(b);
    const bundle = await client.loadSession(child.id);
    const run = bundle.runs[0];
    assert.equal(run.status, "completed");
    assert.deepEqual(run.configSnapshot?.fork, {
      parentSessionId: src.id,
      forkedFromStep: 2,
      targetSha: "cccc2222dddd",
      providerOverride: null,
      modelOverride: null,
    }, "run config_snapshot records the fork like the server route");
    // Marker at seq 0, copied events renumbered from 1: no seq collisions.
    const seqs = bundle.events.map((e) => e.seq);
    assert.deepEqual(seqs, [0, 1, 2, 3]);
    const marker = bundle.events[0].payload;
    assert.equal(marker.event, "fork");
    assert.equal(marker.parentSessionId, src.id);
    assert.equal(marker.forkedFromStep, 2);
    // Copied history stops at the cut (step 2 checkpoint = first 3 events).
    assert.equal(bundle.events.length, 4, "marker + copied events only, later ones dropped");
    const childFrames = await client.getTimeline(child.id);
    assert.equal(childFrames.lineage.parentSessionId, src.id);

    // Unknown step fails closed.
    assert.equal(await client.forkFromStep(src.id, 99), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("TimeTravelBar falls back to the local path; empty timeline paints nothing", () => {
  const bar = source("src/components/TimeTravelBar.tsx");
  // Declutter: no recorded steps = no bar (replay/fork appear with the
  // first recorded turn); local fallback wiring itself is unchanged.
  for (const needle of ["getTimeline", "getStepDiff", "forkFromStep", "timelineBarVisible(frames.length)", 'mode === "local"']) {
    assert.ok(bar.includes(needle), `TimeTravelBar missing local-mode wiring: ${needle}`);
  }
  assert.ok(!bar.includes("Timeline unavailable"), "empty timeline card copy must stay gone");
  // The mapping helper keeps local and server payloads on one render path.
  const tt = source("src/lib/timeTravel.ts");
  assert.ok(tt.includes("timelineFromSessionTimeline"));
  // buildFrames stays the single frame source for both modes.
  assert.ok(source("src/lib/storage.ts").includes("getSessionTimeline"));
  assert.ok(source("src/lib/storage.ts").includes("computeStepDiff"));
});
