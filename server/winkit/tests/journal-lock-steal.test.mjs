import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.mjs";
import { RunJournal, journalFor } from "../daemon/runs/journal.mjs";

// Reliability hunt 2026-12-23 (queued from #871 audit): supersedeRecovered
// stole a stale lock with unlink+wx. Two stealers can both stat the stale
// lock; A unlinks and creates a fresh lock, B then unlinks A's FRESH lock
// and creates its own — both hold the "exclusive" lock and both append
// run:finished at seq+1 (chain fork / double supersede). The finally
// unlink likewise deletes a successor's lock when the hold outlived the
// stale window. Steal must be an atomic rename (one winner), a grabbed
// fresh lock must be restored untouched, and release must only remove
// our own lock.

function pausedProbe(runId) {
  const dir = tmp("winkit-lock-steal-");
  const j = new RunJournal(runId, { dir, meta: { workspaceId: "default", prompt: "long task" } });
  j.append({ type: "assistant", message: { content: [{ type: "text", text: "hi" }] } });
  j.pause({ reason: "machine-heartbeat-lost" });
  const probe = journalFor(runId, dir);
  assert.equal(probe.writer, false);
  assert.equal(probe.meta.status, "paused");
  return { dir, probe, lockFile: path.join(dir, runId + ".supersede.lock") };
}

function ageLock(lockFile, content = "") {
  fs.writeFileSync(lockFile, content, { mode: 0o600 });
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(lockFile, old, old);
}

test("fresh supersede lock is refused and left untouched", () => {
  const { dir, probe, lockFile } = pausedProbe("run-fresh-lock");
  fs.writeFileSync(lockFile, "owner-token", { mode: 0o600 });
  assert.equal(probe.supersedeRecovered("run-continuation"), false);
  assert.equal(fs.readFileSync(lockFile, "utf8"), "owner-token");
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "run-fresh-lock.meta.json"), "utf8"));
  assert.equal(meta.status, "paused");
});

test("stale supersede lock is stolen, supersede lands, no litter", () => {
  const { dir, probe, lockFile } = pausedProbe("run-stale-lock");
  ageLock(lockFile);
  assert.equal(probe.supersedeRecovered("run-continuation"), true);
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "run-stale-lock.meta.json"), "utf8"));
  assert.equal(meta.status, "stopped");
  assert.equal(meta.supersededBy, "run-continuation");
  assert.equal(journalFor("run-stale-lock", dir).readDiskDetailed(0).invalidAt, null);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.includes(".lock")), []);
});

test("competitor's fresh lock grabbed mid-steal is restored, supersede refused", () => {
  const { dir, probe, lockFile } = pausedProbe("run-race-lock");
  ageLock(lockFile);
  // Simulate the losing interleaving deterministically: we stat the stale
  // lock, then a competitor steals it and creates its own fresh lock
  // before our steal lands. Old unlink+wx deleted the competitor's fresh
  // lock and proceeded beside it; rename-steal must notice the grabbed
  // lock is fresh, put it back, and refuse.
  const realStat = fs.statSync;
  let swapped = false;
  fs.statSync = function (p, ...rest) {
    const result = realStat.call(this, p, ...rest);
    if (!swapped && p === lockFile) {
      swapped = true;
      fs.unlinkSync(lockFile);
      fs.writeFileSync(lockFile, "competitor-token", { mode: 0o600 });
    }
    return result;
  };
  let outcome;
  try {
    outcome = probe.supersedeRecovered("run-continuation");
  } finally {
    fs.statSync = realStat;
  }
  assert.equal(swapped, true);
  assert.equal(outcome, false);
  assert.equal(fs.readFileSync(lockFile, "utf8"), "competitor-token");
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "run-race-lock.meta.json"), "utf8"));
  assert.equal(meta.status, "paused");
  assert.deepEqual(
    fs.readdirSync(dir).filter((f) => f.includes(".lock") && f !== "run-race-lock.supersede.lock"),
    [],
  );
});
