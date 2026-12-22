/*
 * SSE backpressure parity: the apps daemon must bound slow-consumer queues
 * exactly like the server daemon (createSseWriter). Before this, apps
 * streamRun + /events called res.write() ignoring `false`, so one stalled
 * tab pinned unbounded frames in daemon memory and drops were impossible
 * to signal. Run: node --test tests/sse-writer.test.mjs (from apps/winkit)
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSseWriter } from "../public/winkit.mjs";

function stalledRes() {
  const written = [];
  let drain = null;
  return {
    written,
    writableEnded: false,
    write(c) { written.push(c); return false; },
    once(ev, fn) { if (ev === "drain") drain = fn; },
    end() { this.writableEnded = true; },
    drainNow() { this.write = (c) => { written.push(c); return true; }; drain(); },
  };
}

test("apps SSE writer bounds queue by count, never drops terminal chunk", () => {
  const res = stalledRes();
  const w = createSseWriter(res, { maxQueue: 3 });
  for (let i = 0; i < 10; i++) w.write("frame" + i);
  w.end("END");
  assert.ok(w.queued <= 4, "queued bounded, got " + w.queued);
  assert.ok(w.dropped > 0, "evictions counted");
});

test("apps SSE writer: byte bound, gap event on drain, keepalive droppable", () => {
  const res = stalledRes();
  const w = createSseWriter(res, { maxQueue: 1000, maxQueueBytes: 100 });
  for (let i = 0; i < 50; i++) w.write("x".repeat(40));
  assert.ok(w.queuedBytes <= 100, "queued bytes bounded, got " + w.queuedBytes);
  assert.ok(w.dropped > 0, "drops counted, not silent");
  const qBefore = w.queued;
  w.write(": keepalive\n\n", false, { droppable: true });
  assert.equal(w.queued, qBefore, "keepalive never evicts real frames");
  res.drainNow();
  const gap = res.written.find((c) => c.includes("event: gap"));
  assert.ok(gap, "gap event emitted");
  assert.match(gap, /"dropped":\d+/);
  assert.match(gap, /backpressure/);
  w.end("END");
  assert.ok(res.written.includes("END"), "terminal chunk delivered");
});

test("apps streamRun + /events route through the bounded writer, not raw res.write", () => {
  const src = readFileSync(new URL("../public/winkit.mjs", import.meta.url), "utf8");
  const streamRun = src.slice(src.indexOf("function streamRun"), src.indexOf("function streamRun") + 1400);
  assert.match(streamRun, /createSseWriter\(res\)/, "streamRun uses bounded writer");
  assert.doesNotMatch(streamRun, /res\.write\(/, "streamRun has no raw res.write");
  const events = src.slice(src.indexOf('sub === "/events"'), src.indexOf('sub === "/events"') + 900);
  assert.match(events, /createSseWriter\(res\)/, "/events uses bounded writer");
  assert.doesNotMatch(events, /res\.write\(/, "/events has no raw res.write");
});
