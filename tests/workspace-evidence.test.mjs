import test from "node:test";
import assert from "node:assert/strict";
const c = await import("../src/lib/workspaceCursor.ts");

const entries = [
  { id: 1, runId: "r1", seq: 10, blockIndex: 0 },
  { id: 2, runId: "r1", seq: 11, blockIndex: 0 },
  { id: 3, runId: "r1", seq: 11, blockIndex: 1 },
  { id: 4, runId: "r2", seq: 11, blockIndex: 0 },
];

test("cursor identity survives filtering (hidden, not moved)", () => {
  const cur = c.enterReplay(c.liveCursor("s1"), "s1", entries[2]);
  assert.equal(c.cursorIndex(cur, entries), 2);
  const filtered = [entries[0], entries[3]];
  assert.equal(c.cursorIndex(cur, filtered), -1);
  assert.equal(cur.seq, 11); assert.equal(cur.blockIndex, 1);
});

test("replay prefix by identity; live frames appended do not move selection", () => {
  const cur = c.enterReplay(c.liveCursor("s1"), "s1", entries[1]);
  assert.equal(c.replayPrefix(cur, entries).length, 2);
  const grown = [...entries, { id: 5, runId: "r2", seq: 12, blockIndex: 0 }];
  assert.equal(c.replayPrefix(cur, grown).length, 2);
  assert.equal(c.cursorIndex(cur, grown), 1);
});

test("stepReplay clamps, grouped blockIndex distinct, live no-op", () => {
  let cur = c.enterReplay(c.liveCursor("s1"), "s1", entries[0]);
  cur = c.stepReplay(cur, entries, -5); assert.equal(cur.seq, 10);
  cur = c.stepReplay(cur, entries, 99); assert.equal(cur.runId, "r2");
  const live = c.liveCursor("s1");
  assert.equal(c.stepReplay(live, entries, 1), live);
});

test("session switch resets; returnToLive clears identity", () => {
  const cur = c.enterReplay(c.liveCursor("s1"), "s1", entries[1]);
  assert.equal(c.switchSession(cur, "s1"), cur);
  const switched = c.switchSession(cur, "s2");
  assert.equal(switched.mode, "live"); assert.equal(switched.seq, null);
  assert.equal(c.returnToLive(cur).mode, "live");
});

test("live phase separates runner/vm/viewer/control; replay and human win", () => {
  const base = { runnerReachable: true, vmRunning: true, viewerConnected: true, controlAvailable: true, mode: "live", humanControl: false, viewerExpected: true };
  assert.equal(c.livePhase(base), "live");
  assert.equal(c.livePhase({ ...base, viewerConnected: false }), "connecting");
  assert.equal(c.livePhase({ ...base, vmRunning: false, viewerConnected: false }), "headless");
  assert.equal(c.livePhase({ ...base, runnerReachable: false }), "disconnected");
  assert.equal(c.livePhase({ ...base, humanControl: true }), "human-control");
  assert.equal(c.livePhase({ ...base, mode: "replay", humanControl: true }), "replay");
});

test("viewer messages bound to iframe instance + origin; reconnect bounded", () => {
  const frame = {};
  assert.equal(c.isViewerMessage({ source: frame, origin: "http://d" }, frame, "http://d"), true);
  assert.equal(c.isViewerMessage({ source: {}, origin: "http://d" }, frame, "http://d"), false);
  assert.equal(c.isViewerMessage({ source: frame, origin: "http://evil" }, frame, "http://d"), false);
  assert.equal(c.isViewerMessage({ source: frame, origin: "http://d" }, null, null), false);
  assert.equal(c.shouldReconnectViewer(c.MAX_VIEWER_RECONNECTS - 1), true);
  assert.equal(c.shouldReconnectViewer(c.MAX_VIEWER_RECONNECTS), false);
});

test("evidence placeholders honest; mobile attention forces work surface", () => {
  assert.match(c.EVIDENCE_PLACEHOLDER.expired, /expired/);
  assert.match(c.EVIDENCE_PLACEHOLDER["human-control"], /human control/);
  assert.equal(c.mobileSurfaceFor("context", true), "work");
  assert.equal(c.mobileSurfaceFor("context", false), "context");
  assert.deepEqual(c.MOBILE_SURFACES.map((m) => m.id), ["conversation", "work", "context"]);
});
