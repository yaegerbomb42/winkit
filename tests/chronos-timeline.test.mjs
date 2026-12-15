import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { daemon, tmp } from "./helpers.mjs";

const timeline = await import("../src/lib/timeline.ts");
const fork = await import("../src/lib/checkpointFork.ts");
const persistence = await import("../src/lib/server/persistence.ts");
const shared = await import("../src/app/api/timeline/_shared.ts");

const { ShadowCheckpointEngine } = daemon;
const SECRET = "sk-ant-api03-TESTSECRETVALUE1234567890";

/** Real shadow-git workspace with two checkpointed states. */
async function workspaceFixture() {
  const wt = tmp("winkit-chronos-wt-");
  const store = tmp("winkit-chronos-store-");
  const engine = new ShadowCheckpointEngine({ workTree: wt, storeDir: store });
  fs.writeFileSync(path.join(wt, "a.txt"), "one\n");
  const pre = await engine.snapshot("pre");
  fs.writeFileSync(path.join(wt, "a.txt"), "one\ntwo\n");
  fs.writeFileSync(path.join(wt, "b.txt"), "bee\n");
  const post = await engine.snapshot("post");
  fs.writeFileSync(path.join(wt, "a.txt"), "one\ntwo\nthree\n");
  fs.rmSync(path.join(wt, "b.txt"));
  const post2 = await engine.snapshot("post2");
  return { wt, store, engine, pre: pre.sha, post: post.sha, post2: post2.sha };
}

function bundleFixture({ pre, post, post2 }) {
  const at = (s) => `2026-12-13T10:00:${String(s).padStart(2, "0")}.000Z`;
  const events = [
    { runId: "run-1", seq: 1, kind: "assistant", createdAt: at(1), payload: {
      type: "assistant",
      winkit_turn: { provider: "groq", model: "gpt-oss-120b", tokens: 150, inputTokens: 100, outputTokens: 50 },
      message: { model: "gpt-oss-120b", usage: { input_tokens: 90, cache_read_input_tokens: 10, output_tokens: 50 }, content: [
        { type: "text", text: `Working with key ${SECRET} now` },
        { type: "tool_use", id: "tu-1", name: "Write", input: { file_path: "/workspace/a.txt", content: "one\ntwo\n" } },
      ] },
    } },
    { runId: "run-1", seq: 2, kind: "user", createdAt: at(3), payload: {
      type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tu-1", content: "written", is_error: false }] },
    } },
    { runId: "run-1", seq: 3, kind: "winkit", createdAt: at(4), payload: {
      type: "winkit", event: "checkpoint", turnId: "t1", preSha: pre, postSha: post, filesChanged: 2, insertions: 2, deletions: 0,
    } },
    { runId: "run-1", seq: 4, kind: "assistant", createdAt: at(5), payload: {
      type: "assistant", message: { content: [
        { type: "tool_use", id: "tu-2", name: "Bash", input: { command: "false" } },
      ] },
    } },
    { runId: "run-1", seq: 5, kind: "user", createdAt: at(6), payload: {
      type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tu-2", content: "exit 1", is_error: true }] },
    } },
    { runId: "run-1", seq: 6, kind: "winkit", createdAt: at(7), payload: {
      type: "winkit", event: "checkpoint", turnId: "t2", preSha: post, postSha: post2, filesChanged: 2, insertions: 1, deletions: 2,
    } },
    { runId: "run-1", seq: 7, kind: "result", createdAt: at(8), payload: {
      type: "result", is_error: false, result: "done", total_cost_usd: 0.0123, duration_ms: 7000,
    } },
  ];
  return {
    session: { id: "sess-parent", title: "Parent session", workspaceId: "default", providerProfileId: null, claudeSessionId: null, createdAt: at(0), updatedAt: at(8), archivedAt: null },
    runs: [{ id: "run-1", sessionId: "sess-parent", status: "completed", prompt: "edit a.txt", configSnapshot: null, stats: null, lastSeq: 7, startedAt: at(0), endedAt: at(8) }],
    events,
    contexts: [{ id: "ctx-1", sessionId: "sess-parent", kind: "file", label: "a.txt", source: "attached" }],
    checkpoints: [{ id: "cp-1", sessionId: "sess-parent", runId: "run-1", label: "turn", gitRef: post, createdAt: at(4) }],
  };
}

const sourceFor = (bundle, shadow) => ({
  load: async (id) => (id === bundle.session.id
    ? { session: bundle.session, runs: bundle.runs, events: bundle.events, forks: [] }
    : null),
  ...(shadow ? { diff: (a, b) => shadow.diff(a, b) } : {}),
});

test("frames normalize recorded steps: provider/model, tokens, latency, files, status", async () => {
  const fx = await workspaceFixture();
  const bundle = bundleFixture(fx);
  const frames = timeline.buildFrames(bundle.runs, bundle.events);
  assert.deepEqual(frames.map((f) => f.kind), ["user", "assistant", "tool", "checkpoint", "tool", "checkpoint", "result"]);
  assert.deepEqual(frames.map((f) => f.stepIndex), [0, 1, 2, 3, 4, 5, 6]);
  const assistant = frames[1];
  assert.equal(assistant.provider, "groq");
  assert.equal(assistant.model, "gpt-oss-120b");
  assert.equal(assistant.inputTokens, 100);
  assert.equal(assistant.outputTokens, 50);
  const write = frames[2];
  assert.equal(write.action, "Write");
  assert.deepEqual(write.filesTouched, ["a.txt"]);
  assert.equal(write.status, "ok");
  assert.equal(write.latencyMs, 2000, "tool_use→tool_result wall time");
  assert.equal(frames[4].status, "error");
  assert.equal(frames[3].checkpointRef, fx.post);
  assert.equal(frames[3].preSha, fx.pre);
  const stats = timeline.cumulativeStats(frames);
  assert.equal(stats.tools, 2);
  assert.equal(stats.errors, 1);
  assert.equal(stats.checkpoints, 2);
  assert.equal(stats.totalTokens, 150);
  assert.equal(stats.costUsd, 0.0123);
  assert.deepEqual(stats.filesTouched, ["a.txt"]);
  const snap = timeline.stepSnapshot(frames, 4);
  assert.equal(snap.checkpointRef, fx.post, "effective state at step 4 is first checkpoint");
  assert.equal(timeline.effectiveCheckpointRef(frames, 6), fx.post2);
  assert.equal(timeline.effectiveCheckpointRef(frames, 0), fx.pre, "before first checkpoint: its preSha");
  fs.rmSync(fx.wt, { recursive: true, force: true });
  fs.rmSync(fx.store, { recursive: true, force: true });
});

test("timeline usage: message replays are not double-charged and a result reconciles the run", () => {
  const at = (s) => `2026-12-13T11:00:${String(s).padStart(2, "0")}.000Z`;
  const assistant = (seq, id, input, output, text) => ({
    runId: "run-1", seq, kind: "assistant", createdAt: at(seq),
    payload: { type: "assistant", message: { id, usage: { input_tokens: input, output_tokens: output }, content: [{ type: "text", text }] } },
  });
  const runs = [{ id: "run-1", prompt: "count tokens", startedAt: at(0) }];
  const turns = [
    assistant(1, "msg-1", 80, 20, "first"),
    assistant(2, "msg-1", 100, 40, "first revised"),
    assistant(3, "msg-2", 30, 10, "second"),
  ];
  const open = timeline.cumulativeStats(timeline.buildFrames(runs, turns));
  assert.equal(open.inputTokens, 130, "replay of msg-1 replaces 80, it does not add");
  assert.equal(open.outputTokens, 50);
  assert.equal(open.totalTokens, 180);
  const withResult = timeline.buildFrames(runs, [
    ...turns,
    { runId: "run-1", seq: 4, kind: "result", createdAt: at(4), payload: {
      type: "result", is_error: false, result: "done", total_cost_usd: 0.02,
      usage: { input_tokens: 120, cache_read_input_tokens: 20, output_tokens: 55 },
    } },
  ]);
  const closed = timeline.cumulativeStats(withResult);
  assert.equal(closed.inputTokens, 140, "terminal usage replaces the turn sum");
  assert.equal(closed.outputTokens, 55);
  assert.equal(closed.totalTokens, 195);
  assert.equal(closed.costUsd, 0.02);
  const result = withResult.find((f) => f.action === "result");
  assert.equal(result.inputTokens, 140);
});

test("step diff is accurate against the real shadow repo; preview is non-destructive", async () => {
  const fx = await workspaceFixture();
  const bundle = bundleFixture(fx);
  const shadow = new fork.GitShadowStore(fx.engine.gitDir);
  const diff = await timeline.computeStepDiff("sess-parent", 3, 5, sourceFor(bundle, shadow));
  assert.equal(diff.fromSha, fx.post);
  assert.equal(diff.toSha, fx.post2);
  assert.equal(diff.summary.filesChanged, 2);
  const a = diff.files.find((f) => f.path === "a.txt");
  const b = diff.files.find((f) => f.path === "b.txt");
  assert.equal(a.status, "M");
  assert.equal(a.insertions, 1);
  assert.equal(b.status, "D");
  assert.match(diff.unifiedDiff, /\+three/);

  const frames = timeline.buildFrames(bundle.runs, bundle.events);
  const before = fs.readFileSync(path.join(fx.wt, "a.txt"), "utf8");
  const preview = await fork.previewHistoricalState(frames, 3, shadow);
  assert.equal(preview.checkpointRef, fx.post);
  assert.deepEqual(preview.tree, ["a.txt", "b.txt"]);
  assert.equal(preview.diff.summary.filesChanged, 2);
  assert.equal(fs.readFileSync(path.join(fx.wt, "a.txt"), "utf8"), before, "preview never writes");
  assert.equal(fs.existsSync(path.join(fx.wt, "b.txt")), false, "preview does not restore");
  fs.rmSync(fx.wt, { recursive: true, force: true });
  fs.rmSync(fx.store, { recursive: true, force: true });
});

test("replay trace export redacts secrets in JSON and Markdown", async () => {
  const fx = await workspaceFixture();
  const bundle = bundleFixture(fx);
  const json = await timeline.exportReplayTrace("sess-parent", sourceFor(bundle), { format: "json", exportedAt: 0 });
  assert.ok(!json.body.includes(SECRET));
  assert.ok(!json.body.includes("TESTSECRETVALUE"));
  assert.match(json.body, /\[redacted\]/);
  const parsed = JSON.parse(json.body);
  assert.equal(parsed.kind, "replay-trace");
  assert.equal(parsed.stats.totalTokens, 150);
  const md = await timeline.exportReplayTrace("sess-parent", sourceFor(bundle), { format: "markdown", exportedAt: 0 });
  assert.ok(!md.body.includes("TESTSECRETVALUE"));
  assert.match(md.body, /# Winkit replay trace/);
  assert.equal(timeline.redactSecrets("Authorization: Bearer abcdefgh12345678"), "Authorization: [redacted]");
  assert.equal(timeline.redactDeep({ apiKey: "whatever", nested: [{ text: SECRET }] }).apiKey, "[redacted]");
  fs.rmSync(fx.wt, { recursive: true, force: true });
  fs.rmSync(fx.store, { recursive: true, force: true });
});

test("fork restores exact state at step N into child workspace; parent untouched", async () => {
  const fx = await workspaceFixture();
  const bundle = bundleFixture(fx);
  const parentEventsBefore = JSON.stringify(bundle.events);
  const childDir = tmp("winkit-chronos-child-");
  const shadow = new fork.GitShadowStore(fx.engine.gitDir);
  let created = null;
  const result = await fork.forkSessionAtStep("sess-parent", 3, { newPrompt: "try another way", modelOverride: "gpt-oss-20b" }, {
    loadBundle: async () => bundle,
    createChild: async (plan) => { created = plan; return { sessionId: "sess-child" }; },
    restore: async (plan) => shadow.materialize(plan.targetSha, childDir),
    newRunId: () => "fork-run-1",
  });
  assert.equal(result.sessionId, "sess-child");
  assert.equal(result.parentSessionId, "sess-parent");
  assert.equal(result.forkedFromStep, 3);
  assert.equal(result.targetSha, fx.post);
  assert.equal(result.restore.status, "restored");
  assert.notEqual(result.workspaceId, "default", "child gets its own workspace lineage");
  assert.match(result.workspaceId, /^[a-z0-9][a-z0-9_-]{1,47}$/);
  // Exact restoration at step 3 (post): a.txt two lines, b.txt present.
  assert.equal(fs.readFileSync(path.join(childDir, "a.txt"), "utf8"), "one\ntwo\n");
  assert.equal(fs.readFileSync(path.join(childDir, "b.txt"), "utf8"), "bee\n");
  // Parent workspace + history 100% intact.
  assert.equal(fs.readFileSync(path.join(fx.wt, "a.txt"), "utf8"), "one\ntwo\nthree\n");
  assert.equal(fs.existsSync(path.join(fx.wt, "b.txt")), false);
  assert.equal(JSON.stringify(bundle.events), parentEventsBefore);
  // Copied history stops at the cut; later events dropped.
  assert.ok(created.events.length < bundle.events.length);
  assert.ok(created.droppedEvents > 0);
  assert.equal(created.prompt, "try another way");
  assert.equal(created.modelOverride, "gpt-oss-20b");
  const marker = fork.forkEventPayload(created);
  assert.equal(marker.parentSessionId, "sess-parent");
  assert.equal(marker.forkedFromStep, 3);
  // Unknown step/session fail closed.
  assert.equal(await fork.forkSessionAtStep("sess-parent", 99, {}, {
    loadBundle: async () => bundle, createChild: async () => ({ sessionId: "x" }), newRunId: () => "r",
  }), null);
  fs.rmSync(fx.wt, { recursive: true, force: true });
  fs.rmSync(fx.store, { recursive: true, force: true });
  fs.rmSync(childDir, { recursive: true, force: true });
});

test("lineage tree: ancestors and descendants from fork records", () => {
  const records = [
    { sessionId: "b", parentSessionId: "a", forkedFromStep: 3, targetSha: "c".repeat(40), createdAt: null },
    { sessionId: "c", parentSessionId: "b", forkedFromStep: 5, targetSha: null, createdAt: null },
    { sessionId: "d", parentSessionId: "a", forkedFromStep: 1, targetSha: null, createdAt: null },
  ];
  const { ancestors, tree } = timeline.buildLineage(records, "b");
  assert.deepEqual(ancestors.map((r) => r.sessionId), ["b"]);
  assert.equal(tree.children[0].sessionId, "c");
  const root = timeline.buildLineage(records, "a");
  assert.deepEqual(root.tree.children.map((n) => n.sessionId).sort(), ["b", "d"]);
});

/* ── API persistence layer over an in-memory pool ── */

function fakePool(bundle) {
  const state = {
    sessions: new Map([[bundle.session.id, {
      id: bundle.session.id, owner_id: "owner-1", title: bundle.session.title,
      workspace_id: "default", provider_profile_id: null,
    }]]),
    runs: bundle.runs.map((r) => ({
      id: r.id, session_id: bundle.session.id, status: r.status, prompt: r.prompt,
      config_snapshot: null, stats: null, started_at: r.startedAt, ended_at: r.endedAt,
    })),
    events: bundle.events.map((e) => ({ run_id: e.runId, seq: e.seq, kind: e.kind, raw_payload: e.payload, created_at: e.createdAt })),
    contexts: [], checkpoints: [],
  };
  const query = async (sql, params = []) => {
    const s = String(sql).toLowerCase();
    if (s.startsWith("create ") || s.startsWith("alter ")) return { rows: [], rowCount: 0 };
    if (s.includes("from sessions where id")) {
      const row = state.sessions.get(params[0]);
      return { rows: row && row.owner_id === params[1] ? [row] : [], rowCount: 0 };
    }
    if (s.includes("insert into sessions")) {
      state.sessions.set(params[0], { id: params[0], owner_id: params[1], title: params[2], workspace_id: params[3], provider_profile_id: params[4] });
      return { rows: [], rowCount: 1 };
    }
    if (s.includes("insert into runs")) {
      state.runs.push({ id: params[0], session_id: params[1], status: "completed", prompt: params[2], config_snapshot: JSON.parse(params[3]), started_at: new Date().toISOString(), ended_at: null });
      return { rows: [], rowCount: 1 };
    }
    if (s.includes("insert into run_events")) {
      const isMarker = s.includes(", 0,");
      const ev = isMarker
        ? { run_id: params[1], seq: 0, kind: "winkit", raw_payload: JSON.parse(params[3]), created_at: new Date().toISOString() }
        : { run_id: params[1], seq: params[2], kind: params[3], raw_payload: JSON.parse(params[4]), created_at: new Date().toISOString() };
      if (!state.events.some((e) => e.run_id === ev.run_id && e.seq === ev.seq)) state.events.push(ev);
      return { rows: [], rowCount: 1 };
    }
    if (s.includes("update runs set last_seq")) return { rows: [], rowCount: 1 };
    if (s.includes("insert into contexts")) { state.contexts.push(params); return { rows: [], rowCount: 1 }; }
    if (s.includes("insert into checkpoints")) { state.checkpoints.push(params); return { rows: [], rowCount: 1 }; }
    if (s.includes("raw_payload->>'event' = 'fork'")) {
      const rows = [];
      for (const e of state.events) {
        if (e.raw_payload?.event !== "fork") continue;
        const run = state.runs.find((r) => r.id === e.run_id);
        const sess = run && state.sessions.get(run.session_id);
        if (sess?.owner_id === params[0]) rows.push({ session_id: sess.id, raw_payload: e.raw_payload, created_at: e.created_at });
      }
      return { rows, rowCount: rows.length };
    }
    if (s.includes("from run_events")) {
      const runIds = new Set(state.runs.filter((r) => r.session_id === params[0]).map((r) => r.id));
      return { rows: state.events.filter((e) => runIds.has(e.run_id)).sort((a, b) => a.seq - b.seq), rowCount: 0 };
    }
    if (s.includes("from runs where session_id")) return { rows: state.runs.filter((r) => r.session_id === params[0]), rowCount: 0 };
    if (s.includes("from contexts")) return { rows: [], rowCount: 0 };
    if (s.includes("from checkpoints")) return { rows: [], rowCount: 0 };
    return { rows: [], rowCount: 0 };
  };
  return { state, query, connect: async () => ({ query, release() {} }) };
}

test("API loader: ownership enforced, fork persists child + lineage, parent rows intact", async () => {
  const fx = await workspaceFixture();
  const bundle = bundleFixture(fx);
  const pool = fakePool(bundle);
  persistence.setPersistencePoolForTests(pool);
  try {
    assert.equal(await shared.loadTimelineBundle("owner-2", "sess-parent"), null, "other owner gets nothing");
    const loaded = await shared.loadTimelineBundle("owner-1", "sess-parent");
    assert.equal(loaded.events.length, bundle.events.length);
    assert.ok(loaded.events[0].createdAt, "event timestamps loaded");

    const parentEventCount = pool.state.events.length;
    const result = await fork.forkSessionAtStep("sess-parent", 3, {}, {
      loadBundle: async (id) => {
        const b = await shared.loadTimelineBundle("owner-1", id);
        return b && {
          session: { ...bundle.session },
          runs: bundle.runs,
          events: b.events.map((e) => ({ runId: e.runId, seq: e.seq, kind: e.kind, payload: e.payload })),
          contexts: bundle.contexts,
          checkpoints: bundle.checkpoints,
        };
      },
      createChild: (plan) => shared.createChildSession("owner-1", plan),
      newRunId: shared.newRunId,
    });
    assert.equal(result.restore.status, "pending-daemon", "server authorizes; daemon materializes");
    const child = pool.state.sessions.get(result.sessionId);
    assert.ok(child);
    assert.equal(child.workspace_id, result.workspaceId);
    assert.notEqual(child.workspace_id, "default");
    // Parent session/run/events untouched (only child rows appended).
    assert.equal(pool.state.sessions.get("sess-parent").workspace_id, "default");
    assert.ok(pool.state.events.length > parentEventCount);
    // Lineage resolves through the persisted fork marker.
    const childBundle = await shared.loadTimelineBundle("owner-1", result.sessionId);
    const lineage = timeline.buildLineage(childBundle.forks, result.sessionId);
    assert.equal(lineage.ancestors[0].parentSessionId, "sess-parent");
    assert.equal(lineage.ancestors[0].forkedFromStep, 3);
    assert.equal(lineage.ancestors[0].targetSha, fx.post);
    const parentTimeline = await timeline.getSessionTimeline("sess-parent", shared.timelineSource("owner-1"));
    assert.equal(parentTimeline.lineage.tree.children[0].sessionId, result.sessionId);
  } finally {
    persistence.setPersistencePoolForTests(null);
    fs.rmSync(fx.wt, { recursive: true, force: true });
    fs.rmSync(fx.store, { recursive: true, force: true });
  }
});
