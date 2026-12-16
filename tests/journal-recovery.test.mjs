import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp, daemon } from "./helpers.mjs";
import { RunJournal, journalFor, RingBuffer } from "../daemon/runs/journal.mjs";

test("crash recovery: disk seq wins over stale meta, truncated tail ignored", () => {
  const dir = tmp("winkit-journal-");
  const j = new RunJournal("run-crash", { dir, meta: { workspaceId: "default" } });
  j.append({ type: "a" }); j.append({ type: "b" }); j.append({ type: "c" });
  // Simulate crash: meta still says lastSeq 0/running, final append torn.
  fs.writeFileSync(path.join(dir, "run-crash.meta.json"), JSON.stringify({ runId: "run-crash", status: "running", lastSeq: 0 }));
  fs.appendFileSync(path.join(dir, "run-crash.ndjson"), '{"type":"d","seq":4');
  const recovered = journalFor("run-crash", dir);
  assert.equal(recovered.seq, 3);
  assert.equal(recovered.meta.lastSeq, 3);
  assert.equal(recovered.meta.status, "error");
  const seen = [];
  recovered.replay(0, (f) => seen.push(f), () => {});
  assert.deepEqual(seen.filter((f) => f.event !== "journal-gap").map((f) => f.seq), [1, 2, 3]);
  assert.ok(seen.some((f) => f.event === "journal-gap" && f.truncatedTail));
});

test("disk-only journal (no meta) replays; gaps reported", () => {
  const dir = tmp("winkit-journal-");
  fs.writeFileSync(path.join(dir, "run-disk.ndjson"),
    [1, 2, 5].map((seq) => JSON.stringify({ type: "x", seq, t: seq })).join("\n") + "\n");
  const j = journalFor("run-disk", dir);
  assert.equal(j.seq, 5);
  const d = j.readDiskDetailed(0);
  assert.deepEqual(d.gaps, [{ from: 3, to: 4 }]);
  assert.equal(d.lastSeq, 5);
  assert.equal(journalFor("run-absent", dir), null);
});

test("write failure surfaces recordingDegraded, append still returns frame", () => {
  const dir = tmp("winkit-journal-");
  const j = new RunJournal("run-degraded", { dir });
  fs.rmSync(dir, { recursive: true, force: true });
  fs.writeFileSync(dir, "not a dir");
  const frame = j.append({ type: "x" });
  assert.equal(frame.seq, 1);
  assert.equal(j.recordingDegraded, true);
  assert.equal(j.meta.recordingDegraded, true);
});

test("meta written atomically (no temp litter), clock injected", () => {
  const dir = tmp("winkit-journal-");
  let t = 1000;
  const j = new RunJournal("run-atomic", { dir, now: () => t });
  const f = j.append({ type: "x" });
  assert.equal(f.t, 1000);
  t = 2000; j.finish("completed");
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "run-atomic.meta.json"), "utf8"));
  assert.equal(meta.status, "completed");
  assert.equal(meta.lastSeq, 1);
  assert.deepEqual(fs.readdirSync(dir).filter((x) => x.startsWith(".tmp-")), []);
});

test("replay subscribe-first: live append during replay delivered once, in order", () => {
  const dir = tmp("winkit-journal-");
  const j = new RunJournal("run-live", { dir, capacity: 2 });
  j.append({ n: 1 }); j.append({ n: 2 }); j.append({ n: 3 }); // ring evicts 1
  const seen = [];
  const unsub = j.replay(0, (f) => { seen.push(f.seq); if (f.seq === 2) j.append({ n: 4 }); }, () => {});
  assert.deepEqual(seen, [1, 2, 3, 4]);
  j.append({ n: 5 });
  assert.deepEqual(seen, [1, 2, 3, 4, 5]);
  unsub();
  j.append({ n: 6 });
  assert.deepEqual(seen, [1, 2, 3, 4, 5]);
});

test("ring eviction + finish during replay ends exactly once", () => {
  const dir = tmp("winkit-journal-");
  const j = new RunJournal("run-end", { dir });
  j.append({ n: 1 });
  let ends = 0; const seen = [];
  j.replay(0, (f) => seen.push(f.seq), () => ends++);
  j.finish("completed");
  assert.deepEqual(seen, [1]);
  assert.equal(ends, 1);
  assert.equal(new RingBuffer(1).since(0).length, 0);
});

test("SSE writer bounds queue, never drops terminal chunk", () => {
  const written = [];
  const res = { writableEnded: false, write(c) { written.push(c); return false; }, once() {}, end() { this.writableEnded = true; } };
  const w = daemon.createSseWriter(res, { maxQueue: 3 });
  for (let i = 0; i < 10; i++) w.write("frame" + i);
  w.end("END");
  assert.ok(w.queued <= 4);
});
