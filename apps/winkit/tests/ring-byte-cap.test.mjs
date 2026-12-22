import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RingBuffer, RunJournal, RING_MAX_BYTES } from "../daemon/runs/journal.mjs";

const frame = (seq, chars) => ({ seq, type: "tool_result", content: "x".repeat(chars) });
const ringBytes = (rb) => rb.items.reduce((a, f) => a + Buffer.byteLength(JSON.stringify(f)), 0);

test("ring is byte-capped, not just count-capped (512 large tool outputs)", () => {
  const rb = new RingBuffer();
  for (let seq = 1; seq <= 512; seq++) rb.push(frame(seq, 256 * 1024));
  assert.ok(ringBytes(rb) <= RING_MAX_BYTES, `ring holds ${ringBytes(rb)} bytes > cap ${RING_MAX_BYTES}`);
  assert.equal(rb.lastSeq, 512, "newest frame always retained");
  assert.equal(rb.since(0), null, "evicted history reports null so replay falls back to disk");
  assert.ok(rb.since(rb.items[0].seq - 1).length === rb.items.length, "retained window replays from ring");
});

test("ring byte cap is configurable and count cap still applies", () => {
  const rb = new RingBuffer(512, 10_000);
  for (let seq = 1; seq <= 50; seq++) rb.push(frame(seq, 1_000));
  assert.ok(ringBytes(rb) <= 10_000);
  assert.equal(rb.lastSeq, 50);
  const small = new RingBuffer(3, RING_MAX_BYTES);
  for (let seq = 1; seq <= 10; seq++) small.push(frame(seq, 10));
  assert.deepEqual(small.items.map((f) => f.seq), [8, 9, 10]);
});

test("single frame larger than the byte cap is kept (newest never evicted)", () => {
  const rb = new RingBuffer(512, 1_000);
  rb.push(frame(1, 5_000));
  assert.equal(rb.items.length, 1);
  rb.push(frame(2, 5_000));
  assert.deepEqual(rb.items.map((f) => f.seq), [2]);
});

test("invalid byte cap falls back to the default, never unbounded", () => {
  for (const bad of [0, -1, NaN, Infinity, "lots", null]) {
    const rb = new RingBuffer(512, bad);
    assert.equal(rb.maxBytes, RING_MAX_BYTES, `maxBytes for ${String(bad)}`);
  }
});

test("journal replay after byte eviction reconstructs full frames from disk", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-ring-"));
  const j = new RunJournal("run-ringcap", { dir, capacity: 512 });
  j.ring.maxBytes = 20_000; // shrink after construction; eviction applies on push
  for (let n = 1; n <= 30; n++) j.append({ type: "tool_result", content: "y".repeat(2_000), n });
  assert.ok(ringBytes(j.ring) <= 20_000, `ring ${ringBytes(j.ring)} bytes`);
  const seen = [];
  j.replay(0, (f) => seen.push(f), () => {});
  const frames = seen.filter((f) => f.type === "tool_result");
  assert.equal(frames.length, 30, "disk fallback returns every frame");
  assert.ok(frames.every((f) => f.content.length === 2_000), "full fidelity, not slimmed");
  assert.deepEqual(frames.map((f) => f.seq), Array.from({ length: 30 }, (_, i) => i + 1));
  j.finish("completed");
});

test("daemon entrypoint exports the byte-capped ring (shipped surface)", async () => {
  const daemon = await import("../public/winkit.mjs");
  assert.equal(daemon.RING_MAX_BYTES, RING_MAX_BYTES);
  const rb = new daemon.RingBuffer();
  for (let seq = 1; seq <= 512; seq++) rb.push(frame(seq, 256 * 1024));
  assert.ok(ringBytes(rb) <= RING_MAX_BYTES, `entrypoint ring ${ringBytes(rb)} bytes`);
  assert.equal(rb.lastSeq, 512);
});
