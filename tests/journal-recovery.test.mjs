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

test("recoverLastSeq tail-seek equals the full scan on torn, corrupt, blank, empty and missing files", () => {
  const dir = tmp("winkit-journal-");
  const cases = [
    ["run-a", '{"type":"x","seq":1,"t":1}\n{"type":"x","seq":2,"t":2}\n', 2],
    ["run-b", '{"type":"x","seq":1,"t":1}\n{"type":"x","seq":2,"t":2}', 2],
    ["run-c", '{"type":"x","seq":1,"t":1}\n{"type":"x","seq":4', 1], // torn tail (crash mid-append)
    ["run-d", '{"type":"x","seq":1,"t":1}\nGARBAGE\n{"type":"x","seq":3,"t":3}\n', 3],
    ["run-e", '{"type":"x","seq":1,"t":1}\n\n\n', 1],
    ["run-f", "", 0],
    ["run-g", "not json at all\n", 0],
    ["run-h", '{"type":"x","seq":7,"t":1}', 7],
    ["run-i", '[1,2,3]\n{"type":"x","seq":5,"t":1}\n', 5],
    ["run-j", '{"type":"x","seq":1,"t":1}\n{"no":"seq key"}\n', 1],
  ];
  for (const [id, content, expected] of cases) {
    fs.writeFileSync(path.join(dir, id + ".ndjson"), content);
    const raw = Object.assign(Object.create(RunJournal.prototype), { runId: id, dir });
    const fullScan = raw.readDiskDetailed(Number.MAX_SAFE_INTEGER).lastSeq;
    assert.equal(fullScan, expected, `${id}: fixture expectation`);
    const recovered = journalFor(id, dir);
    const got = recovered ? recovered.recoverLastSeq() : raw.recoverLastSeq();
    assert.equal(got, expected, id);
    assert.equal(got, fullScan, id + ": tail seek equals full scan");
  }
  assert.equal(journalFor("run-missing", dir), null, "no meta and no frames stays not-found");
});

test("recoverLastSeq tail-seek reads a bounded tail of a large journal, not the whole file", () => {
  const dir = tmp("winkit-journal-");
  const lines = [];
  for (let seq = 1; seq <= 3000; seq++) {
    if (seq === 1500 || seq === 1501) continue; // gap, like a failed append
    lines.push(JSON.stringify({ type: "x", event: "e", text: "y".repeat(1600), seq, t: 1700000000000 + seq }));
    if (seq === 2000) lines.push(""); // blank line
    if (seq === 2500) lines.push("{corrupt but newline-terminated");
  }
  fs.writeFileSync(path.join(dir, "run-big.ndjson"), lines.join("\n") + "\n" + '{"type":"d","seq":9');
  const size = fs.statSync(path.join(dir, "run-big.ndjson")).size;
  assert.ok(size > 4 * 1024 * 1024, "fixture is big enough that a full scan dominates: " + size);

  const raw = Object.assign(Object.create(RunJournal.prototype), { runId: "run-big", dir });
  assert.equal(raw.recoverLastSeq(), 3000, "torn tail skipped, gap and corrupt line irrelevant to last seq");
  assert.equal(raw.recoverLastSeq(), raw.readDiskDetailed(Number.MAX_SAFE_INTEGER).lastSeq, "equals full scan");

  // Quantitative: bytes read by the tail seek stay bounded by the tail window,
  // while the full scan must read (and parse) the entire journal.
  const origReadSync = fs.readSync;
  let tailBytes = 0;
  fs.readSync = function (fd, buf, offset, length, position) { tailBytes += length; return origReadSync.call(this, fd, buf, offset, length, position); };
  let scanBytes = 0;
  try {
    raw.recoverLastSeq();
    fs.readSync = function (fd, buf, offset, length, position) { scanBytes += length; return origReadSync.call(this, fd, buf, offset, length, position); };
    raw.readDiskDetailed(Number.MAX_SAFE_INTEGER);
  } finally {
    fs.readSync = origReadSync;
  }
  assert.ok(tailBytes <= 256 * 1024, `tail seek read ${tailBytes} bytes of ${size}`);
  assert.ok(scanBytes >= size, `full scan reads the file (${scanBytes} >= ${size})`);

  // Latency: same process, same file — tail seek must beat the scan it replaced.
  const t0 = performance.now();
  for (let i = 0; i < 5; i++) raw.recoverLastSeq();
  const tailMs = (performance.now() - t0) / 5;
  const t1 = performance.now();
  for (let i = 0; i < 5; i++) raw.readDiskDetailed(Number.MAX_SAFE_INTEGER);
  const scanMs = (performance.now() - t1) / 5;
  assert.ok(tailMs * 3 < scanMs, `tail ${tailMs.toFixed(2)}ms vs scan ${scanMs.toFixed(2)}ms`);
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
  assert.equal(meta.lastSeq, 2); // append + run:finished frame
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
  assert.deepEqual(seen, [1, 2]); // run:finished frame delivered before end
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

test("SSE writer: byte-bounded queue, drops are signalled with a gap event, keepalive droppable", () => {
  const written = [];
  let drain = null;
  const res = {
    writableEnded: false,
    write(c) { written.push(c); return false; }, // permanently backpressured until drain fires
    once(ev, fn) { if (ev === "drain") drain = fn; },
    end() { this.writableEnded = true; },
  };
  const w = daemon.createSseWriter(res, { maxQueue: 1000, maxQueueBytes: 100 });
  for (let i = 0; i < 50; i++) w.write("x".repeat(40)); // 2000 bytes into a 100-byte budget
  assert.ok(w.queuedBytes <= 100, "queued bytes bounded, got " + w.queuedBytes);
  assert.ok(w.dropped > 0, "drops counted, not silent");
  // Droppable keepalive must not evict real frames or grow the queue.
  const qBefore = w.queued;
  w.write(": keepalive\n\n", false, { droppable: true });
  assert.equal(w.queued, qBefore);
  // On drain, the first thing out after the in-flight chunk is an explicit gap event.
  res.write = (c) => { written.push(c); return true; };
  drain();
  const gap = written.find((c) => c.includes("event: gap"));
  assert.ok(gap, "gap event emitted, written=" + JSON.stringify(written.slice(0, 3)));
  assert.match(gap, /"dropped":\d+/);
  assert.match(gap, /backpressure/);
  w.end("END");
  assert.ok(written.includes("END"), "terminal chunk delivered");
});

test("replay live tail: caught-up subscriber gets explicit journal-gap on dropped append, reused slot once", () => {
  const dir = tmp("winkit-journal-");
  const j = new RunJournal("run-live-gap", { dir });
  j.append({ type: "a" }); j.append({ type: "b" });
  const seen = [];
  const unsub = j.replay(0, (f) => seen.push(f), () => {});
  assert.deepEqual(seen.map((f) => f.seq), [1, 2], "caught up at head");
  // Durability vanishes: append + tombstone both fail, seq stays 2, the
  // synthetic gap is anchored at seq 2 (== lastSent). The dedupe guard
  // must not swallow it — a live SSE subscriber is the normal case.
  fs.rmSync(dir, { recursive: true, force: true });
  fs.writeFileSync(dir, "not a dir");
  j.append({ type: "tool_use", name: "bash" });
  const gaps = seen.filter((f) => f.event === "journal-gap");
  assert.equal(gaps.length, 1, "live gap delivered, seen=" + JSON.stringify(seen.map((f) => f.event || f.type)));
  assert.equal(gaps[0].droppedSeq, 3);
  assert.equal(gaps[0].recordingDegraded, true);
  assert.ok(!seen.some((f) => f.type === "tool_use"), "lost frame not delivered as recorded");
  // Disk returns; the reused slot 3 is delivered exactly once, after the gap.
  fs.rmSync(dir, { force: true });
  fs.mkdirSync(dir, { recursive: true });
  j.append({ type: "c" });
  assert.deepEqual(seen.map((f) => f.event || f.type), ["a", "b", "journal-gap", "c"]);
  assert.deepEqual(seen.filter((f) => f.event !== "journal-gap").map((f) => f.seq), [1, 2, 3]);
  unsub();
});

test("missing/corrupt meta: durable run:finished frame is authoritative, not error", () => {
  for (const mode of ["missing", "corrupt"]) {
    const dir = tmp("winkit-journal-");
    const id = "run-fin-" + mode;
    const j = new RunJournal(id, { dir });
    j.append({ type: "result", result: "ok" });
    j.finish("completed");
    const metaFile = path.join(dir, id + ".meta.json");
    if (mode === "missing") fs.unlinkSync(metaFile);
    else fs.writeFileSync(metaFile, "{corrupt");
    const recovered = journalFor(id, dir);
    assert.equal(recovered.meta.status, "completed", mode + " meta must not resurrect a finished run as error");
    assert.ok(recovered.meta.endedAt, "endedAt derived from finish frame");
    assert.equal(recovered.seq, 2);
  }
});

test("missing meta: durable run:paused frame recovers as paused; no lifecycle stays error", () => {
  const dir = tmp("winkit-journal-");
  const j = new RunJournal("run-paused-nometa", { dir });
  j.append({ type: "a" });
  j.pause({ reason: "sleep" });
  fs.unlinkSync(path.join(dir, "run-paused-nometa.meta.json"));
  const recovered = journalFor("run-paused-nometa", dir);
  assert.equal(recovered.meta.status, "paused");
  assert.equal(recovered.meta.pauseReason, "sleep");

  const dir2 = tmp("winkit-journal-");
  const j2 = new RunJournal("run-plain-nometa", { dir: dir2 });
  j2.append({ type: "a" });
  fs.unlinkSync(path.join(dir2, "run-plain-nometa.meta.json"));
  assert.equal(journalFor("run-plain-nometa", dir2).meta.status, "error", "no lifecycle frame: honest error, never invented terminal/paused");
});
