/* CEO2 reliability: recurring pump fault isolation.
 * One task's failure must not starve the others, a failed save must be
 * retried (not forgotten until the next unrelated change), and the store
 * file write must not follow a pre-planted predictable temp symlink. */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createRecurringTask, createStore, addTask } from "../daemon/runs/recurring.mjs";
import { createRecurringPump, loadRecurringStoreFile, saveRecurringStoreFile } from "../daemon/runs/recurring-pump.mjs";

const T0 = Date.UTC(2026, 0, 5, 0); // interval anchor; first run at T0 (inclusive)
const DUE = T0 + 60_000; // one interval later, inside grace

function intervalTask(id) {
  return createRecurringTask({
    id, title: id, prompt: "do it",
    schedule: { kind: "interval", intervalMs: 3600_000, anchorMs: T0 },
    createdAt: T0,
  });
}

test("pump: pollRun throwing for one task neither starves others nor consumes its occurrence", async () => {
  const store = createStore();
  const stuck = addTask(store, intervalTask("stuck"));
  stuck.runningRunId = "q-stuck"; // previous run; status unknown (poll throws)
  stuck.nextRunAt = T0; // due now
  addTask(store, intervalTask("healthy"));
  const enqueued = [];
  const pump = createRecurringPump({
    load: () => store,
    save: () => {},
    enqueue: async (task) => { enqueued.push(task.id); return `q-${task.id}`; },
    pollRun: async () => { throw new Error("scheduler store unreadable"); },
  });
  const s = await pump.tick(DUE);
  assert.deepEqual(enqueued, ["healthy"], "healthy due task still enqueues");
  assert.equal(s.errors.length, 1);
  assert.equal(s.errors[0].taskId, "stuck");
  // Unknown status is still-running, never done — and the due occurrence
  // must survive for the next tick, not be overlap-skipped on a guess.
  assert.equal(stuck.nextRunAt, T0);
  assert.equal(stuck.runningRunId, "q-stuck");
});

test("pump: a poison task (evaluate throws) does not block later tasks", async () => {
  const store = createStore();
  const poison = addTask(store, intervalTask("poison"));
  poison.schedule = { kind: "bogus" }; // in-memory corruption / bad route mutation
  addTask(store, intervalTask("healthy"));
  const pump = createRecurringPump({
    load: () => store,
    save: () => {},
    enqueue: async (task) => `q-${task.id}`,
    pollRun: async () => "running",
  });
  const s = await pump.tick(DUE);
  assert.deepEqual(s.started.map((x) => x.taskId), ["healthy"]);
  assert.deepEqual(s.errors.map((x) => x.taskId), ["poison"]);
});

test("pump: failed save is retried next tick; occurrence enqueued exactly once", async () => {
  const store = createStore();
  addTask(store, intervalTask("only"));
  let saveCalls = 0;
  const persisted = [];
  let enqueueCalls = 0;
  const pump = createRecurringPump({
    load: () => store,
    save: (s) => {
      saveCalls++;
      if (saveCalls === 1) throw new Error("ENOSPC: no space left on device");
      persisted.push(JSON.parse(JSON.stringify(s)));
    },
    enqueue: async () => { enqueueCalls++; return "q-1"; },
    pollRun: async () => "running",
  });
  const s1 = await pump.tick(DUE);
  assert.equal(s1.started.length, 1);
  assert.match(String(s1.saveError), /ENOSPC/);
  // Next tick changes nothing (run still running, next occurrence future),
  // but the unsaved start record must still be flushed — otherwise a
  // restart replays the occurrence and enqueues a duplicate run.
  const s2 = await pump.tick(DUE + 60_000);
  assert.equal(s2.saveError, null);
  assert.equal(saveCalls, 2);
  assert.equal(enqueueCalls, 1);
  assert.equal(persisted.at(-1).tasks[0].runningRunId, "q-1");
  assert.equal(persisted.at(-1).tasks[0].runCount, 1);
});

test("pump: reload refuses to discard unsaved changes when flush fails", async () => {
  const store = createStore();
  addTask(store, intervalTask("only"));
  const pump = createRecurringPump({
    load: () => store,
    save: () => { throw new Error("ENOSPC"); },
    enqueue: async () => "q-1",
    pollRun: async () => "running",
  });
  await pump.tick(DUE);
  assert.throws(() => pump.reload(), /ENOSPC/);
  assert.equal(pump.store().tasks[0].runningRunId, "q-1", "in-memory state kept");
});

test("store file: pre-planted predictable temp symlink is not followed", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-recurring-faults-"));
  try {
    const file = path.join(dir, "recurring.json");
    const victim = path.join(dir, "victim.txt");
    fs.writeFileSync(victim, "do not overwrite");
    // The old writer used exactly this predictable temp name.
    fs.symlinkSync(victim, `${file}.tmp-${process.pid}`);
    const store = createStore();
    addTask(store, intervalTask("t1"));
    saveRecurringStoreFile(file, store);
    assert.equal(fs.readFileSync(victim, "utf8"), "do not overwrite");
    assert.equal(fs.lstatSync(file).isSymbolicLink(), false);
    assert.equal(loadRecurringStoreFile(file).tasks[0].id, "t1");
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    const leftovers = fs.readdirSync(dir).filter((n) => n.startsWith(".tmp-"));
    assert.deepEqual(leftovers, [], "no temp files leaked");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("pump: lost queue item (pollRun null past grace) reaps as uncertain instead of wedging the task forever", async () => {
  // Daemon wiring: pollRun looks the queue id up in the scheduler store.
  // Terminal queue items are pruned after 24h (or past 1000 terminal), so
  // after >24h downtime the prune can win the boot race and the item is
  // gone for good. Unknown-forever must not overlap-skip every future
  // occurrence: after a continuous-unknown grace the run reaps as
  // "uncertain" (never done/failed) and the schedule resumes.
  const store = createStore();
  const task = addTask(store, intervalTask("lost"));
  task.runningRunId = "q-lost";
  task.lastRunAt = T0;
  task.nextRunAt = T0 + 3600_000;
  const enqueued = [];
  const notified = [];
  const pump = createRecurringPump({
    load: () => store,
    save: () => {},
    enqueue: async (t) => { enqueued.push(t.id); return "q-next"; },
    pollRun: async () => null, // queue item pruned/lost
    notify: async (e) => { notified.push(e); },
    unknownRunGraceMs: 60_000,
  });
  const s1 = await pump.tick(T0); // first unknown sighting: grace starts
  assert.equal(task.runningRunId, "q-lost", "transient unknown is still-running, never done");
  assert.deepEqual(s1.finished, []);
  const s2 = await pump.tick(T0 + 59_999); // inside grace
  assert.equal(task.runningRunId, "q-lost");
  assert.deepEqual(s2.finished, []);
  const s3 = await pump.tick(T0 + 60_000); // grace elapsed, still unknown
  assert.equal(task.runningRunId, null, "lost run reaped; task unwedged");
  assert.deepEqual(s3.finished, ["lost"]);
  assert.equal(notified.length, 1);
  assert.equal(notified[0].type, "uncertain", "lost outcome notifies as uncertain, never done/failed");
  // The schedule resumes: the next due occurrence enqueues normally.
  const s4 = await pump.tick(T0 + 3600_000);
  assert.deepEqual(enqueued, ["lost"]);
  assert.equal(s4.started.length, 1);
  assert.equal(task.runningRunId, "q-next");
});

test("pump: unknown grace is continuous — a known status resets it", async () => {
  const store = createStore();
  const task = addTask(store, intervalTask("flappy"));
  task.runningRunId = "q-flappy";
  task.nextRunAt = T0 + 3600_000;
  let status = null;
  const pump = createRecurringPump({
    load: () => store,
    save: () => {},
    enqueue: async () => "q-next",
    pollRun: async () => status,
    unknownRunGraceMs: 60_000,
  });
  await pump.tick(T0); // unknown sighting 1
  status = "running";
  await pump.tick(T0 + 30_000); // known again: grace resets
  status = null;
  await pump.tick(T0 + 40_000); // unknown sighting 2 (fresh grace)
  await pump.tick(T0 + 99_999); // 59,999ms continuous unknown: not yet
  assert.equal(task.runningRunId, "q-flappy", "split unknown windows must not add up to a reap");
  await pump.tick(T0 + 100_000); // 60,000ms continuous unknown: reap
  assert.equal(task.runningRunId, null);
});

/* Disk-model harness: load() returns a fresh deserialized copy and save()
 * persists a copy, exactly like the file store. The same-object load()
 * used above cannot express the reload-during-tick race. */
function diskHarness(tasks) {
  let disk = createStore();
  for (const t of tasks) addTask(disk, t);
  disk = JSON.parse(JSON.stringify(disk));
  return {
    load: () => JSON.parse(JSON.stringify(disk)),
    save: (s) => { disk = JSON.parse(JSON.stringify(s)); },
    disk: () => disk,
  };
}

test("pump: reload during an in-flight tick must not re-enqueue the same occurrence", async () => {
  // Routes call reload() on every /recurring request. If a list-view lands
  // while tick() awaits enqueue, reload must not swap the store object
  // under the tick: the tick flushes its (old) object, memory reverts to
  // the pre-tick disk state (due, runningRunId null), and the next tick
  // enqueues the same occurrence a second time — duplicate execution.
  const h = diskHarness([intervalTask("only")]);
  let enqueueCalls = 0;
  let pump;
  pump = createRecurringPump({
    load: h.load, save: h.save,
    enqueue: async () => { enqueueCalls++; pump.reload(); return "q-1"; }, // GET /recurring mid-tick
    pollRun: async () => "completed", // fast run: queue dedupe no longer protects
  });
  const s1 = await pump.tick(DUE);
  assert.equal(s1.started.length, 1);
  const s2 = await pump.tick(DUE + 15_000);
  assert.equal(enqueueCalls, 1, "same occurrence enqueued exactly once");
  assert.deepEqual(s2.started, []);
  assert.equal(h.disk().tasks[0].runCount, 1);
  assert.equal(pump.store().tasks[0].runCount, 1, "memory and disk agree after the tick");
});

test("pump: route mutation during an in-flight tick survives the tick flush", async () => {
  // POST /recurring mid-tick: reload() -> addTask -> save(). The tick's
  // end-of-tick flush of its own store object must not erase the create.
  const h = diskHarness([intervalTask("only")]);
  let pump;
  pump = createRecurringPump({
    load: h.load, save: h.save,
    enqueue: async () => {
      const store = pump.reload();
      addTask(store, intervalTask("created-mid-tick"));
      pump.save();
      return "q-1";
    },
    pollRun: async () => "running",
  });
  await pump.tick(DUE);
  assert.deepEqual(h.disk().tasks.map((t) => t.id).sort(), ["created-mid-tick", "only"],
    "mid-tick create is not overwritten by the tick flush");
  assert.equal(h.disk().tasks.find((t) => t.id === "only").runningRunId, "q-1");
});

test("pump: task deleted mid-tick is not enqueued and does not skip its neighbour", async () => {
  const h = diskHarness([intervalTask("a"), intervalTask("b"), intervalTask("c")]);
  const enqueued = [];
  let pump;
  pump = createRecurringPump({
    load: h.load, save: h.save,
    enqueue: async (task) => {
      enqueued.push(task.id);
      if (task.id === "a") {
        const store = pump.reload();
        store.tasks = store.tasks.filter((t) => t.id !== "b"); // DELETE /recurring/b mid-tick
        pump.save();
      }
      return `q-${task.id}`;
    },
    pollRun: async () => "running",
  });
  await pump.tick(DUE);
  assert.deepEqual(enqueued, ["a", "c"], "deleted task never enqueues; neighbour not skipped by splice");
  assert.deepEqual(h.disk().tasks.map((t) => t.id), ["a", "c"]);
});
