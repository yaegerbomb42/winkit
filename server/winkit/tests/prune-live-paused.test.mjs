import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pruneRunJournals, loadRunMeta } from "../daemon/runs/journal.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "winkit-prune-paused-"));
const DAY = 24 * 60 * 60 * 1000;

// A paused run is resumable checkpoint state. Retention keyed on pausedAt
// deleted it after 7 days, silently destroying a run the operator could
// still resume (24/7 personal runs pause across days/machine sleep).
test("prune: old paused run is kept, still resumable", () => {
  const dir = tmp();
  const now = Date.now();
  const pausedAt = new Date(now - 30 * DAY).toISOString();
  fs.writeFileSync(path.join(dir, "run-paused-old.meta.json"),
    JSON.stringify({ runId: "run-paused-old", status: "paused", startedAt: pausedAt, pausedAt }));
  fs.writeFileSync(path.join(dir, "run-paused-old.ndjson"),
    JSON.stringify({ type: "winkit", event: "run:paused", runId: "run-paused-old", seq: 1, t: now - 30 * DAY }) + "\n");
  const removed = pruneRunJournals({ dir, now });
  assert.equal(removed, 0);
  assert.equal(loadRunMeta("run-paused-old", dir)?.status, "paused");
  assert.ok(fs.existsSync(path.join(dir, "run-paused-old.ndjson")));
});

// Terminal runs past retention still prune (guard is not a leak).
test("prune: old terminal run still removed", () => {
  const dir = tmp();
  const now = Date.now();
  const endedAt = new Date(now - 30 * DAY).toISOString();
  fs.writeFileSync(path.join(dir, "run-done-old.meta.json"),
    JSON.stringify({ runId: "run-done-old", status: "completed", startedAt: endedAt, endedAt }));
  fs.writeFileSync(path.join(dir, "run-done-old.ndjson"), '{"type":"x","seq":1,"t":1}\n');
  assert.equal(pruneRunJournals({ dir, now }), 1);
  assert.ok(!fs.existsSync(path.join(dir, "run-done-old.meta.json")));
});
