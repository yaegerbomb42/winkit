// FrameArtifactStore robustness: a lost blob, a malformed index, or a
// tampered blob must never read as success, crash the store, or live forever.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { FrameArtifactStore } = await import("../daemon/computer/artifacts.mjs");

const mk = (over = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-artifacts-"));
  let now = 1_000_000;
  const store = new FrameArtifactStore({
    dir, now: () => now, runCapBytes: 1000, retentionMs: 5000, ...over,
  });
  return { dir, store, setNow: (v) => { now = v; } };
};
const frame = Buffer.alloc(60, 7);
const runDir = (dir, ws, run) => path.join(dir, ws, run);
const writeIndex = (dir, ws, run, value) => {
  fs.mkdirSync(runDir(dir, ws, run), { recursive: true });
  fs.writeFileSync(path.join(runDir(dir, ws, run), "index.json"),
    typeof value === "string" ? value : JSON.stringify(value));
};

test("artifacts: re-put heals a blob lost after indexing (no false dedup)", () => {
  const { dir, store } = mk();
  const a = store.put("ws1", "run1", frame);
  fs.unlinkSync(path.join(runDir(dir, "ws1", "run1"), a.artifactId + ".bin"));
  assert.equal(store.get("ws1", "run1", a.artifactId), null);
  const again = store.put("ws1", "run1", frame);
  assert.equal(again.deduplicated, false, "missing blob must be rewritten, not deduped");
  assert.deepEqual(store.get("ws1", "run1", a.artifactId).data, frame);
  assert.equal(store.usage("ws1", "run1").bytes, 60, "healing must not double-count cap usage");
});

test("artifacts: malformed index never crashes put/get/prune/usage", () => {
  const { dir, store } = mk();
  for (const bad of [{ frames: null }, { frames: [] }, [], "nope", { frames: { ["a".repeat(64)]: null } },
                     { frames: { ["b".repeat(64)]: { bytes: "x", at: "y" } } }, "{not json"]) {
    writeIndex(dir, "ws2", "run2", bad);
    assert.doesNotThrow(() => store.usage("ws2", "run2"));
    assert.doesNotThrow(() => store.prune());
    const put = store.put("ws2", "run2", frame);
    assert.ok(put.artifactId, `put survives index ${JSON.stringify(bad)}`);
    assert.deepEqual(store.get("ws2", "run2", put.artifactId).data, frame);
  }
});

test("artifacts: entry with non-finite timestamp does not live forever", () => {
  const { dir, store, setNow } = mk();
  const a = store.put("ws3", "run3", frame);
  const idxPath = path.join(runDir(dir, "ws3", "run3"), "index.json");
  const idx = JSON.parse(fs.readFileSync(idxPath, "utf8"));
  idx.frames[a.artifactId].at = "not-a-number";
  fs.writeFileSync(idxPath, JSON.stringify(idx));
  setNow(1_000_000 + 10 * 365 * 24 * 3600 * 1000);
  assert.equal(store.get("ws3", "run3", a.artifactId), null,
    "unparseable stored-at must expire, not retain indefinitely");
});

test("artifacts: tampered blob (size or same-size content) is refused, not served", () => {
  const { dir, store } = mk();
  const a = store.put("ws4", "run4", frame);
  const blob = path.join(runDir(dir, "ws4", "run4"), a.artifactId + ".bin");
  fs.writeFileSync(blob, Buffer.alloc(5000, 1));
  assert.equal(store.get("ws4", "run4", a.artifactId), null, "oversized blob refused");
  const b = store.put("ws4", "run4", frame);
  assert.equal(b.deduplicated, false);
  fs.writeFileSync(blob, Buffer.alloc(60, 9));
  assert.equal(store.get("ws4", "run4", a.artifactId), null,
    "same-size content that no longer hashes to its id refused");
});

test("artifacts: prune removes orphan blobs past retention, keeps fresh ones", () => {
  const { dir, store, setNow } = mk();
  const a = store.put("ws5", "run5", frame);
  // Simulate index loss: blob remains, index entry gone.
  writeIndex(dir, "ws5", "run5", { frames: {} });
  const blob = path.join(runDir(dir, "ws5", "run5"), a.artifactId + ".bin");
  assert.equal(store.prune(), 0, "fresh orphan kept (may be mid-write)");
  assert.ok(fs.existsSync(blob));
  const old = new Date(1_000_000 - 60_000);
  fs.utimesSync(blob, old, old);
  setNow(1_000_000);
  assert.equal(store.prune(), 1, "stale orphan removed");
  assert.ok(!fs.existsSync(blob));
});
