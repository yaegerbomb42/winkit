// Leaderboard scores, /api/mp/rooms lobby listing, barcode stub.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer } from "./helpers/server.mjs";

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });

const ENTRY_KEYS = ["createdAt", "game", "id", "meta", "player", "score"];

test("GET /api/games/scores with no param returns the seeded scores (unfiltered)", async () => {
  const r = await srv.req("/api/games/scores");
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.json.scores));
  // Seed rows from loadState() defaults (no /data file in tests).
  const byGame = Object.fromEntries(r.json.scores.map((s) => [s.game, s]));
  assert.equal(byGame.stickshot.player, "yaeger");
  assert.equal(byGame.stickshot.score, 4200);
  assert.equal(byGame.pulsebreaker.score, 1850);
  assert.equal(byGame.dweebs.score, 960);
  for (const entry of r.json.scores) assert.deepEqual(Object.keys(entry).sort(), ENTRY_KEYS);
});

test("POST /api/games/scores returns 201 with the stored entry shape", async () => {
  const r = await srv.req("/api/games/scores", {
    method: "POST",
    body: { game: "scoretest", player: "ada", score: 1234, meta: "Level 9" },
  });
  assert.equal(r.status, 201);
  assert.deepEqual(Object.keys(r.json.entry).sort(), ENTRY_KEYS);
  assert.equal(r.json.entry.game, "scoretest");
  assert.equal(r.json.entry.player, "ada");
  assert.equal(r.json.entry.score, 1234);
  assert.equal(r.json.entry.meta, "Level 9");
  assert.ok(r.json.entry.id.length >= 8);
  assert.ok(!Number.isNaN(Date.parse(r.json.entry.createdAt)));
});

test("POST truncates player to 24 chars and meta to 40 chars, coerces numeric strings", async () => {
  const r = await srv.req("/api/games/scores", {
    method: "POST",
    body: { game: "scoretest", player: "x".repeat(40), score: "321", meta: "m".repeat(60) },
  });
  assert.equal(r.status, 201);
  assert.equal(r.json.entry.player, "x".repeat(24));
  assert.equal(r.json.entry.player.length, 24);
  assert.equal(r.json.entry.meta, "m".repeat(40));
  assert.equal(r.json.entry.meta.length, 40);
  assert.equal(r.json.entry.score, 321);
  assert.equal(typeof r.json.entry.score, "number");
});

test("POST defaults: game=stickshot, meta=''; a write without a player or score is a 400", async () => {
  // REST write guards require an explicit player and a numeric score >= 0.
  const empty = await srv.req("/api/games/scores", { method: "POST", body: {} });
  assert.equal(empty.status, 400);
  assert.equal(empty.json.error, "score must be a number between 0 and 1000000000");
  const noPlayer = await srv.req("/api/games/scores", { method: "POST", body: { score: 0 } });
  assert.equal(noPlayer.status, 400);
  assert.equal(noPlayer.json.error, "player is required");

  const r = await srv.req("/api/games/scores", { method: "POST", body: { player: "anonymous", score: 0 } });
  assert.equal(r.status, 201);
  assert.equal(r.json.entry.game, "stickshot");
  assert.equal(r.json.entry.player, "anonymous");
  assert.equal(r.json.entry.score, 0);
  assert.equal(r.json.entry.meta, "");
});

test("scores are kept sorted desc and ?game= filters exactly", async () => {
  for (const score of [50, 500, 5]) {
    const r = await srv.req("/api/games/scores", {
      method: "POST",
      body: { game: "sortgame", player: "p", score },
    });
    assert.equal(r.status, 201);
  }
  const filtered = await srv.req("/api/games/scores?game=sortgame");
  assert.equal(filtered.status, 200);
  assert.deepEqual(filtered.json.scores.map((s) => s.score), [500, 50, 5]);
  assert.ok(filtered.json.scores.every((s) => s.game === "sortgame"));

  const unknown = await srv.req("/api/games/scores?game=no-such-game");
  assert.equal(unknown.status, 200);
  assert.deepEqual(unknown.json, { scores: [] });

  // The unfiltered list is globally desc-sorted after any POST.
  const all = await srv.req("/api/games/scores");
  const values = all.json.scores.map((s) => s.score);
  assert.deepEqual(values, [...values].sort((a, b) => b - a));
});

test("GET caps the returned list at 30 entries", async () => {
  for (let i = 0; i < 35; i++) {
    const r = await srv.req("/api/games/scores", {
      method: "POST",
      body: { game: "capgame", player: `p${i}`, score: 1000 + i },
    });
    assert.equal(r.status, 201);
  }
  const r = await srv.req("/api/games/scores?game=capgame");
  assert.equal(r.status, 200);
  assert.equal(r.json.scores.length, 30);
  assert.equal(r.json.scores[0].score, 1034);
  assert.equal(r.json.scores[29].score, 1005);
});

test("GET /api/mp/rooms starts empty and ?game= filters (no rooms until a socket joins)", async () => {
  const all = await srv.req("/api/mp/rooms");
  assert.equal(all.status, 200);
  assert.deepEqual(all.json, { rooms: [], count: 0 });

  const filtered = await srv.req("/api/mp/rooms?game=stickshot");
  assert.equal(filtered.status, 200);
  assert.deepEqual(filtered.json, { rooms: [], count: 0 });

  const wrongMethod = await srv.req("/api/mp/rooms", { method: "POST", body: {} });
  assert.equal(wrongMethod.status, 404);
  assert.deepEqual(wrongMethod.json, { error: "Not found" });
});

test("GET /api/barcode/:code is a stub that echoes the code", async () => {
  const r = await srv.req("/api/barcode/012345678905");
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, {
    code: "012345678905",
    found: false,
    product: null,
    message: "Barcode lookup stub",
  });
});
