import { test } from "node:test";
import assert from "node:assert/strict";
import {
  fetchLeaderboard, submitScore, loadLocalScores, saveLocalScore, mergeScores, LOCAL_SCORES_KEY,
} from "../src/net.js";

function fakeStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    map: m,
  };
}

const okFetch = async (url, init) => {
  if (init && init.method === "POST") {
    const body = JSON.parse(init.body);
    return {
      ok: true, status: 201,
      json: async () => ({ entry: { id: "api-1", game: body.game, player: body.player, score: body.score, meta: body.meta, createdAt: "2026-01-01T00:00:00Z" } }),
    };
  }
  return {
    ok: true, status: 200,
    json: async () => ({ scores: [{ id: "s1", player: "Ada", score: 900, meta: "win", createdAt: "2026-01-01T00:00:00Z" }] }),
  };
};

test("fetchLeaderboard returns API scores on success", async () => {
  const res = await fetchLeaderboard({ fetchImpl: okFetch, storage: fakeStorage() });
  assert.equal(res.source, "api");
  assert.equal(res.scores.length, 1);
  assert.equal(res.scores[0].player, "Ada");
});

test("offline shim response (no scores array) falls back to local scores", async () => {
  const storage = fakeStorage();
  saveLocalScore({ player: "Local", score: 42 }, storage);
  const shimFetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, offline: true }) });
  const res = await fetchLeaderboard({ fetchImpl: shimFetch, storage });
  assert.equal(res.source, "local");
  assert.equal(res.scores.length, 1);
  assert.equal(res.scores[0].player, "Local");
});

test("network failure falls back to local scores", async () => {
  const res = await fetchLeaderboard({
    fetchImpl: async () => { throw new Error("offline"); },
    storage: fakeStorage(),
  });
  assert.equal(res.source, "local");
  assert.deepEqual(res.scores, []);
});

test("a hanging request times out into the local fallback", async () => {
  const res = await fetchLeaderboard({
    fetchImpl: () => new Promise(() => {}), // never settles
    timeoutMs: 25,
    storage: fakeStorage(),
  });
  assert.equal(res.source, "local");
});

test("submitScore posts JSON and returns the API entry", async () => {
  let seenBody = null;
  const fetchImpl = async (url, init) => {
    seenBody = JSON.parse(init.body);
    return { ok: true, status: 201, json: async () => ({ entry: { id: "x1", player: seenBody.player, score: seenBody.score, meta: seenBody.meta } }) };
  };
  const storage = fakeStorage();
  const res = await submitScore({ player: "Ada", score: 1200, meta: "champion" }, { fetchImpl, storage });
  assert.equal(res.saved, "api");
  assert.equal(res.entry.score, 1200);
  assert.equal(seenBody.game, "quickdraw");
  assert.equal(seenBody.player, "Ada");
  // API success does not duplicate into local storage.
  assert.equal(loadLocalScores(storage).length, 0);
});

test("submitScore falls back to localStorage when the POST fails", async () => {
  const storage = fakeStorage();
  const res = await submitScore(
    { player: "Bo", score: 300, meta: "" },
    { fetchImpl: async () => { throw new Error("down"); }, storage },
  );
  assert.equal(res.saved, "local");
  const local = loadLocalScores(storage);
  assert.equal(local.length, 1);
  assert.equal(local[0].player, "Bo");
  assert.ok(storage.map.has(LOCAL_SCORES_KEY));
});

test("submitScore clamps player to 24 chars and meta to 40 chars in the payload", async () => {
  let seen = null;
  const fetchImpl = async (url, init) => {
    seen = JSON.parse(init.body);
    return { ok: true, status: 201, json: async () => ({ entry: { player: seen.player, score: seen.score, meta: seen.meta } }) };
  };
  await submitScore(
    { player: "x".repeat(40), score: 10, meta: "y".repeat(80) },
    { fetchImpl, storage: fakeStorage() },
  );
  assert.equal(seen.player.length, 24);
  assert.equal(seen.meta.length, 40);
});

test("local scores are sorted desc and capped", () => {
  const storage = fakeStorage();
  for (let i = 0; i < 40; i++) saveLocalScore({ player: `P${i}`, score: i }, storage);
  const local = loadLocalScores(storage);
  assert.equal(local.length, 30);
  assert.equal(local[0].score, 39);
  assert.equal(local[29].score, 10);
});

test("mergeScores de-duplicates by id and sorts desc", () => {
  const a = [{ id: "1", player: "Ada", score: 10, meta: "" }];
  const b = [
    { id: "1", player: "Ada", score: 10, meta: "" },
    { id: "2", player: "Bo", score: 50, meta: "" },
  ];
  const merged = mergeScores(a, b);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].player, "Bo");
});
