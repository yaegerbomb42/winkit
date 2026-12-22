import test from "node:test";
import assert from "node:assert/strict";

const { SeqGate, TrajectoryProjector, projectEvents, reconcileTerminal } = await import("../src/lib/trajectory.ts");
const { SseParser } = await import("../src/lib/daemon.ts");
const { EventOutbox } = await import("../src/lib/storage.ts");
const timeline = await import("../src/lib/timeline.ts");

const frames = [
  { runId: "r1", seq: 1, payload: { type: "assistant", seq: 1, t: 1000, winkit_turn: { provider: "p", model: "m1", tokens: 15 }, message: { id: "a1", model: "m1", usage: { input_tokens: 10, output_tokens: 5 }, content: [{ type: "text", text: "hi" }, { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] } } },
  { runId: "r1", seq: 2, payload: { type: "user", seq: 2, t: 3000, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "done" }] } } },
  { runId: "r1", seq: 3, payload: { type: "winkit", seq: 3, t: 3100, event: "checkpoint", turnId: "x", preSha: "aaa", postSha: "bbb", filesChanged: 2, insertions: 3, deletions: 1 } },
  { runId: "r1", seq: 4, payload: { type: "winkit", seq: 4, t: 3200, event: "computer:verified", text: "Save dialog appeared", evidence: "dialog visible" } },
  { runId: "r1", seq: 5, payload: { type: "result", seq: 5, t: 4000, total_cost_usd: 0.5, num_turns: 1, usage: { input_tokens: 10, output_tokens: 5 } } },
];

test("live push and batch hydration converge deep-equal, duplicates ignored", () => {
  const live = new TrajectoryProjector();
  for (const f of frames) live.push(f.runId, f.payload);
  live.push("r1", frames[0].payload); // duplicate delivery
  live.push("r1", frames[4].payload);
  const hydrated = projectEvents([{ id: "r1" }], [...frames].reverse());
  assert.deepEqual(hydrated.entries, live.entries);
  assert.deepEqual(hydrated.usage(), live.usage());
  assert.equal(live.usage().inputTokens, 10, "terminal usage not double-counted");
  assert.equal(live.entries[0].at, 1000, "daemon t preserved");
  assert.equal(live.entries[0].identity.blockIndex, 0);
  assert.equal(live.entries[1].identity.blockIndex, 1);
  assert.equal(live.entries[1].detail, "done", "tool result resolved");
  assert.equal(live.entries[1].toolLatencyMs, 2000);
  assert.equal(live.toolLatencyMs(), 2000);
  assert.ok(live.entries.some((e) => e.kind === "checkpoint"));
  assert.ok(live.entries.some((e) => e.tag === "computer:verified"));
});

test("tool correlation is scoped by run; repeated ids across runs stay separate", () => {
  const p = new TrajectoryProjector();
  const mk = (runId, seq) => ({ type: "assistant", seq, message: { id: "same", content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }] } });
  p.push("r1", mk("r1", 1));
  p.push("r2", mk("r2", 1));
  p.push("r2", { type: "user", seq: 2, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "r2 done" }] } });
  assert.equal(p.entries[0].detail, undefined, "r1 tool not resolved by r2 result");
  assert.equal(p.entries[1].detail, "r2 done");
});

test("SeqGate: 1,3,2 never skips 2; acked is a separate contiguous cursor", () => {
  const g = new SeqGate(0);
  assert.deepEqual(g.accept(1), { duplicate: false, gap: false, contiguous: 1 });
  assert.equal(g.accept(3).gap, true);
  assert.equal(g.contiguous, 1, "replay resumes from 1, not max seen 3");
  assert.deepEqual(g.pendingGap, [3]);
  assert.equal(g.accept(2).contiguous, 3);
  assert.equal(g.accept(2).duplicate, true);
  assert.equal(g.markAcked([1, 3]), 1, "ack does not jump the gap");
  assert.equal(g.markAcked([2]), 3);
});

test("SSE parser: CRLF, chunk boundaries, comments, multi-line data, flush", () => {
  const parser = new SseParser();
  let out = [];
  out.push(...parser.push(": heartbeat\r\ndata: {\"a\":"));
  out.push(...parser.push("1}\r"));
  out.push(...parser.push("\n\r\nevent: end\r\ndata: {}\r\n\r\n"));
  out.push(...parser.push("data: line1\ndata: line2\n\n"));
  out.push(...parser.flush());
  assert.deepEqual(out, [
    { event: "message", data: '{"a":1}' },
    { event: "end", data: "{}" },
    { event: "message", data: "line1\nline2" },
  ]);
  const p2 = new SseParser();
  assert.deepEqual(p2.push("data: tail"), []);
  assert.deepEqual(p2.flush(), [{ event: "message", data: "tail" }], "premature disconnect tail emitted");
});

test("outbox: ack-retained, failed append recoverable, session isolation, bounded", async () => {
  let fail = true;
  const sent = [];
  const outbox = new EventOutbox(async (sid, runId, events) => {
    sent.push([sid, runId, events.map((e) => e.seq)]);
    return fail ? { ok: false, ackedSeqs: [] } : { ok: true, ackedSeqs: events.map((e) => e.seq) };
  }, { maxPending: 3, maxBatch: 2 });
  const ev = (runId, seq) => ({ runId, seq, kind: "assistant", payload: {} });
  assert.deepEqual(outbox.enqueue("s1", "r1", [ev("r1", 1), ev("r1", 2), ev("r1", 2)]), [], "duplicates deduped");
  assert.equal(outbox.enqueue("s2", "r2", [ev("r2", 1), ev("r2", 2)]).length, 1, "bound reported, not silent");
  await outbox.flush();
  assert.equal(outbox.pendingCount, 3, "failed append retained");
  fail = false;
  const acked = await outbox.flush();
  assert.equal(outbox.pendingCount, 0);
  assert.deepEqual(acked.get("r1"), [1, 2]);
  assert.ok(sent.every(([sid, runId]) => (sid === "s1") === (runId === "r1")), "never flushes prev run into new session");
});

test("reconcileTerminal: daemon wins, stored stands, unknown never completed", () => {
  assert.deepEqual(reconcileTerminal("running", "completed"), { status: "completed", source: "daemon", missingTerminalFrame: true });
  assert.equal(reconcileTerminal("completed", null).status, "completed");
  assert.equal(reconcileTerminal("running", null).status, "running");
  assert.equal(reconcileTerminal(null, null).status, "error");
});

test("timeline frames: dedupe, daemon t, no terminal token double-count, wall vs tool latency", () => {
  const events = frames.map((f) => ({ runId: f.runId, seq: f.seq, kind: f.payload.type, payload: f.payload, createdAt: null }));
  const built = timeline.buildFrames([{ id: "r1", prompt: "go", startedAt: new Date(0).toISOString() }], [...events, events[0]]);
  const stats = timeline.cumulativeStats(built);
  assert.equal(stats.totalTokens, 15);
  assert.equal(stats.toolLatencyMs, 2000);
  assert.equal(stats.wallMs, 4000);
  assert.ok(built.some((f) => f.action === "computer:verified"));
  assert.equal(built.find((f) => f.kind === "assistant").at, new Date(1000).toISOString());
});

test("projection handles >400 entries and legacy frames without timestamps", () => {
  const p = new TrajectoryProjector();
  for (let i = 1; i <= 500; i++) {
    p.push("r1", { type: "assistant", seq: i, message: { id: "m" + i, content: [{ type: "text", text: "x" + i }] } });
  }
  assert.equal(p.entries.length, 500);
  assert.equal(p.entries[0].at, undefined, "timestamp never invented");
});

test("SeqGate: synthetic journal-gap at the cursor is not a duplicate and does not advance contiguous", () => {
  const g = new SeqGate(0);
  g.accept(1); g.accept(2);
  // Synthetic gap anchored at seq == contiguous (dropped append / replay
  // notice): accept() would call it a duplicate and the UI would never
  // learn the trajectory has a hole.
  assert.deepEqual(g.acceptGap("dropped:3:t1"), { duplicate: false, gap: true, contiguous: 2 });
  assert.equal(g.acceptGap("dropped:3:t1").duplicate, true, "same gap re-sent on reconnect is deduped");
  assert.equal(g.acceptGap("dropped:3:t2").duplicate, false, "a later distinct loss at the reused slot still surfaces");
  assert.equal(g.contiguous, 2, "gap does not claim the missing seq");
  assert.equal(g.accept(3).duplicate, false, "reused slot 3 still accepted after the gap");
  assert.equal(g.contiguous, 3);
});
