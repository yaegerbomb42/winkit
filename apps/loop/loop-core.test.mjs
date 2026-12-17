import assert from "node:assert/strict";
import test from "node:test";
import { applyAction, createRoom, currentItem, filterCatalog, mergeRemote, FALLBACK } from "./loop-core.mjs";

test("play pause index and enqueue", () => {
  let s = createRoom(FALLBACK.slice(0, 2));
  s = applyAction(s, { type: "play" }, 10);
  assert.equal(s.playing, true);
  s = applyAction(s, { type: "pause" }, 11);
  assert.equal(s.playing, false);
  s = applyAction(s, { type: "index", index: 1 }, 12);
  assert.equal(currentItem(s).id, FALLBACK[1].id);
  assert.equal(applyAction(s, { type: "index", index: 9 }, 13), s);
  s = applyAction(s, { type: "enqueue", item: FALLBACK[2] }, 14);
  assert.equal(s.queue.length, 3);
  assert.equal(applyAction(s, { type: "enqueue", item: FALLBACK[2] }, 15).queue.length, 3);
});

test("newer remote snapshot wins, older is ignored", () => {
  const local = applyAction(createRoom(FALLBACK.slice(0, 1)), { type: "play" }, 20);
  const older = { ...local, playing: false, updatedAt: 5 };
  assert.equal(mergeRemote(local, older).playing, true);
  const newer = { v: 1, queue: FALLBACK.slice(2, 4), index: 1, playing: true, updatedAt: 30 };
  const merged = mergeRemote(local, newer);
  assert.equal(merged.queue.length, 2);
  assert.equal(merged.index, 1);
  assert.equal(mergeRemote(local, null), local);
});

test("catalog filter is safe when the api is down", () => {
  assert.equal(filterCatalog(FALLBACK, { category: "Music" }).every((v) => v.category === "Music"), true);
  assert.equal(filterCatalog(FALLBACK, { query: "bunny" })[0].id, "yt_aqz-KE-bpKQ");
  assert.equal(filterCatalog(FALLBACK, { query: "nope" }).length, 0);
});
