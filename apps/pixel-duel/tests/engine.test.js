import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createMatch,
  stepMatch,
  roundWinner,
  matchWinner,
  ringRadiusAt,
  timeLeftSeconds,
  countdownSeconds,
  normalizeInput,
  WORLD_W,
  WORLD_H,
  PLAYER_R,
  ROUND_TICKS,
  COUNTDOWN_TICKS,
  ROUND_END_TICKS,
  DASH_COOLDOWN_TICKS,
  MAX_SPEED,
} from "../src/engine.js";

function playingMatch(seed = "test-seed") {
  const s = createMatch({
    seed,
    players: [
      { id: "p1", name: "You" },
      { id: "p2", name: "BYTE", isBot: true },
      { id: "p3", name: "NOVA", isBot: true },
    ],
  });
  s.phase = "playing";
  s.phaseTick = 0;
  s.tick = 0;
  return s;
}
const byId = (s, id) => s.players.find((p) => p.id === id);
const stepN = (s, inputs, n) => {
  let all = [];
  for (let i = 0; i < n; i++) all = all.concat(stepMatch(s, inputs));
  return all;
};

test("countdown leads into playing after COUNTDOWN_TICKS", () => {
  const s = createMatch({ seed: "cd", players: [{ id: "p1", name: "A" }, { id: "p2", name: "B" }] });
  assert.equal(s.phase, "countdown");
  assert.equal(countdownSeconds(s), 3);
  const evs = stepN(s, {}, COUNTDOWN_TICKS);
  assert.equal(s.phase, "playing");
  assert.ok(evs.some((e) => e.type === "go"));
  assert.ok(evs.some((e) => e.type === "countdown"));
});

test("movement accelerates toward input and respects walls", () => {
  const s = playingMatch();
  s.hazards = []; s.gems = [];
  byId(s, "p2").x = 900; byId(s, "p2").y = 600;
  byId(s, "p3").x = 900; byId(s, "p3").y = 550;
  const p = byId(s, "p1");
  p.x = 100; p.y = 100; p.vx = 0; p.vy = 0;
  stepN(s, { p1: { mx: 1, my: 0 } }, 60);
  assert.ok(p.x > 160, `moved right (x=${p.x})`);
  assert.ok(Math.hypot(p.vx, p.vy) <= MAX_SPEED + 1);

  p.x = PLAYER_R + 1; p.y = 200; p.vx = -100; p.vy = 0;
  stepN(s, { p1: { mx: -1, my: 0 } }, 10);
  assert.ok(p.x >= PLAYER_R);
  p.x = WORLD_W - PLAYER_R - 1;
  stepN(s, { p1: { mx: 1, my: 0 } }, 10);
  assert.ok(p.x <= WORLD_W - PLAYER_R);
});

test("normalizeInput clamps magnitude and rejects junk", () => {
  assert.deepEqual(normalizeInput(null), { mx: 0, my: 0, dash: false });
  assert.deepEqual(normalizeInput({ mx: 5, my: -5 }), { mx: 1 / Math.SQRT2, my: -1 / Math.SQRT2, dash: false });
  assert.deepEqual(normalizeInput({ mx: NaN, my: undefined, dash: 1 }), { mx: 0, my: 0, dash: true });
});

test("dash bursts, sets cooldown, and cannot re-dash early", () => {
  const s = playingMatch();
  const p = byId(s, "p1");
  p.x = 300; p.y = 320; p.vx = 0; p.vy = 0; p.dashCd = 0;
  // Keep rivals far away.
  byId(s, "p2").x = 900; byId(s, "p2").y = 100;
  byId(s, "p3").x = 900; byId(s, "p3").y = 600;
  s.hazards = [];

  let evs = stepMatch(s, { p1: { mx: 1, my: 0, dash: true } });
  assert.ok(evs.some((e) => e.type === "dash" && e.playerId === "p1"));
  assert.ok(p.vx > 400, `dash velocity vx=${p.vx}`);
  assert.equal(p.dashCd, DASH_COOLDOWN_TICKS);

  const xAfterDash = p.x;
  // Immediate re-dash attempt: cooldown blocks a second burst.
  p.vx = 0; p.vy = 0;
  evs = stepMatch(s, { p1: { mx: 1, my: 0, dash: true } });
  assert.ok(!evs.some((e) => e.type === "dash"));
  assert.ok(p.vx < 200, `no second burst vx=${p.vx}`);
  assert.ok(p.x >= xAfterDash - 1);

  // After the cooldown elapses dashing works again.
  p.dashCd = 0; p.dashTicks = 0; p.vx = 0; p.vy = 0;
  evs = stepMatch(s, { p1: { mx: 1, my: 0, dash: true } });
  assert.ok(evs.some((e) => e.type === "dash"));
});

test("gem pickup scores, counts, and respawns a replacement", () => {
  const s = playingMatch();
  s.hazards = [];
  const p = byId(s, "p1");
  p.x = 480; p.y = 320; p.vx = 0; p.vy = 0; p.score = 0; p.gems = 0;
  s.gems = [{ id: "gt", x: 480, y: 320, value: 3, golden: true, bornTick: 0 }];
  const evs = stepMatch(s, {});
  assert.ok(evs.some((e) => e.type === "pickup" && e.playerId === "p1" && e.value === 3 && e.golden));
  assert.equal(p.score, 3);
  assert.equal(p.matchScore, 3);
  assert.equal(p.gems, 1);
  assert.equal(s.gems.length, 0, "replacement trickles in over time, not instantly");
  stepN(s, {}, 151);
  assert.ok(s.gems.length >= 1, "a fresh gem spawned");
  assert.ok(s.gems.every((g) => g.x > 0 && g.x < WORLD_W && g.y > 0 && g.y < WORLD_H));
});

test("dash hit knocks the victim back, stuns, and swings the score", () => {
  const s = playingMatch();
  s.hazards = []; s.gems = [];
  const a = byId(s, "p1");
  const b = byId(s, "p2");
  a.x = 400; a.y = 320; a.vx = 0; a.vy = 0; a.score = 2; a.dashCd = 0; a.faceX = 1; a.faceY = 0;
  b.x = 460; b.y = 320; b.vx = 0; b.vy = 0; b.score = 3; b.invulnTicks = 0;
  byId(s, "p3").x = 900; byId(s, "p3").y = 600;

  let hit = null;
  for (let i = 0; i < 40 && !hit; i++) {
    const evs = stepMatch(s, { p1: { mx: 1, my: 0, dash: i === 0 } });
    hit = evs.find((e) => e.type === "hit") || null;
  }
  assert.ok(hit, "dash hit event fired");
  assert.equal(hit.attackerId, "p1");
  assert.equal(hit.victimId, "p2");
  assert.ok(b.vx > 150, `victim knocked right vx=${b.vx}`);
  assert.ok(b.stunTicks > 0);
  assert.equal(a.score, 3, "attacker +1");
  assert.equal(b.score, 2, "victim -1");
  assert.equal(a.hits, 1);
});

test("plain (non-dash) contact pushes apart without damage", () => {
  const s = playingMatch();
  s.hazards = []; s.gems = [];
  const a = byId(s, "p1");
  const b = byId(s, "p2");
  a.x = 400; a.y = 320; a.vx = 0; a.vy = 0; a.score = 2;
  b.x = 420; b.y = 320; b.vx = 0; b.vy = 0; b.score = 2;
  byId(s, "p3").x = 900; byId(s, "p3").y = 600;
  const evs = stepMatch(s, {});
  assert.ok(!evs.some((e) => e.type === "hit"));
  assert.ok(Math.abs(b.x - a.x) >= PLAYER_R * 2 - 0.6, `separated to ${Math.abs(b.x - a.x)}`);
  assert.equal(a.score, 2);
  assert.equal(b.score, 2);
});

test("hazard hit knocks back, costs 2, and grants immunity", () => {
  const s = playingMatch();
  s.gems = [];
  const p = byId(s, "p1");
  p.x = 500; p.y = 320; p.vx = 0; p.vy = 0; p.score = 5; p.invulnTicks = 0;
  s.hazards = [{ id: "h1", x: 500, y: 320, vx: 0, vy: 0, r: 15, angle: 0 }];
  byId(s, "p2").x = 100; byId(s, "p2").y = 100;
  byId(s, "p3").x = 100; byId(s, "p3").y = 550;

  const evs = stepMatch(s, {});
  assert.ok(evs.some((e) => e.type === "hazardHit" && e.playerId === "p1"));
  assert.equal(p.score, 3);
  assert.ok(p.invulnTicks > 0);

  // Still overlapping next tick: immunity prevents a repeat hit.
  const evs2 = stepMatch(s, {});
  assert.ok(!evs2.some((e) => e.type === "hazardHit"));
  assert.equal(p.score, 3);
});

test("dashing through a hazard is immune", () => {
  const s = playingMatch();
  s.gems = [];
  const p = byId(s, "p1");
  p.x = 480; p.y = 320; p.vx = 0; p.vy = 0; p.score = 4; p.dashCd = 0;
  s.hazards = [{ id: "h1", x: 495, y: 320, vx: 0, vy: 0, r: 15, angle: 0 }];
  byId(s, "p2").x = 100; byId(s, "p2").y = 100;
  byId(s, "p3").x = 100; byId(s, "p3").y = 550;

  const evs = stepMatch(s, { p1: { mx: 1, my: 0, dash: true } });
  assert.ok(!evs.some((e) => e.type === "hazardHit"));
  assert.equal(p.score, 4);
});

test("ring shrinks over the round and burns score outside it", () => {
  assert.ok(ringRadiusAt(ROUND_TICKS) < ringRadiusAt(0));
  assert.equal(ringRadiusAt(0), 640);
  const s = playingMatch("ring-test");
  s.hazards = []; s.gems = [];
  s.tick = ROUND_TICKS - 120; // deep in the late game, ring is small
  const p = byId(s, "p1");
  p.x = 40; p.y = 40; p.vx = 0; p.vy = 0; p.score = 3; p.invulnTicks = 0;
  byId(s, "p2").x = 480; byId(s, "p2").y = 320; // safe in the middle
  byId(s, "p3").x = 480; byId(s, "p3").y = 320;
  byId(s, "p2").vx = 0; byId(s, "p2").vy = 0; byId(s, "p3").vx = 0; byId(s, "p3").vy = 0;
  byId(s, "p2").score = 0;

  let burned = false;
  for (let i = 0; i < 45 && !burned; i++) {
    const evs = stepMatch(s, {});
    burned = evs.some((e) => e.type === "ringBurn" && e.playerId === "p1");
    if (s.phase !== "playing") break;
  }
  assert.ok(burned, "ringBurn fired");
  assert.ok(p.score < 3, `score burned down to ${p.score}`);
});

test("round end crowns the points leader and starts the next round", () => {
  const s = playingMatch("rounds");
  s.hazards = []; s.gems = [];
  byId(s, "p1").score = 9;
  byId(s, "p2").score = 4;
  byId(s, "p3").score = 6;
  s.tick = ROUND_TICKS - 1;

  const evs = stepMatch(s, {});
  assert.equal(s.phase, "roundEnd");
  assert.equal(s.roundWinnerId, "p1");
  assert.equal(byId(s, "p1").wins, 1);
  const roundEnd = evs.find((e) => e.type === "roundEnd");
  assert.ok(roundEnd);
  assert.equal(roundEnd.standings[0].id, "p1");

  stepN(s, {}, ROUND_END_TICKS);
  assert.equal(s.phase, "countdown");
  assert.equal(s.roundNumber, 2);
  assert.equal(byId(s, "p1").score, 0, "round score reset");
  assert.equal(byId(s, "p1").wins, 1, "wins kept");
});

test("second round win clinches the match", () => {
  const s = playingMatch("clinch");
  byId(s, "p1").wins = 1;
  byId(s, "p1").score = 7;
  byId(s, "p2").score = 1;
  s.tick = ROUND_TICKS - 1;
  s.hazards = []; s.gems = [];

  stepMatch(s, {});
  assert.equal(s.phase, "roundEnd");
  assert.equal(s.matchWinnerId, "p1");

  let matchEnd = null;
  for (let i = 0; i < ROUND_END_TICKS + 2 && !matchEnd; i++) {
    const evs = stepMatch(s, {});
    matchEnd = evs.find((e) => e.type === "matchEnd") || null;
  }
  assert.equal(s.phase, "matchEnd");
  assert.ok(matchEnd);
  assert.equal(matchEnd.winnerId, "p1");
  // Engine is frozen after the match.
  assert.deepEqual(stepMatch(s, {}), []);
});

test("roundWinner/matchWinner tie-breaks are deterministic", () => {
  const players = [
    { id: "b", score: 5, gems: 5, hits: 0, wins: 1, matchScore: 12 },
    { id: "a", score: 5, gems: 5, hits: 1, wins: 1, matchScore: 10 },
    { id: "c", score: 5, gems: 2, hits: 9, wins: 0, matchScore: 30 },
  ];
  // gems first, then hits: "a" beats "b" on hits.
  assert.equal(roundWinner(players), "a");
  // After 3 rounds with tied wins, matchScore breaks it: "b" over "a".
  assert.equal(matchWinner(players, 3), "b");
  // Before 3 rounds and nobody at 2 wins: no winner yet.
  assert.equal(matchWinner(players, 1), null);
  players[2].wins = 2;
  assert.equal(matchWinner(players, 2), "c");
});

test("timeLeftSeconds counts down the round", () => {
  const s = playingMatch();
  s.tick = 0;
  assert.equal(timeLeftSeconds(s), 60);
  s.tick = ROUND_TICKS / 2;
  assert.equal(timeLeftSeconds(s), 30);
  s.tick = ROUND_TICKS + 5000;
  assert.equal(timeLeftSeconds(s), 0);
});

test("createMatch spawns a full, valid arena for 2-4 players", () => {
  for (const n of [2, 3, 4]) {
    const specs = Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, name: `P${i + 1}`, isBot: i > 0 }));
    const s = createMatch({ seed: `n${n}`, players: specs });
    assert.equal(s.players.length, n);
    assert.ok(s.gems.length >= 6);
    assert.ok(s.hazards.length >= 2);
    for (const p of s.players) {
      assert.ok(p.x >= PLAYER_R && p.x <= WORLD_W - PLAYER_R);
      assert.ok(p.y >= PLAYER_R && p.y <= WORLD_H - PLAYER_R);
      assert.ok(PLAYER_COLORS_FALLBACK(p.color));
    }
  }
  function PLAYER_COLORS_FALLBACK(c) { return typeof c === "string" && c.startsWith("#"); }
});

test("same seed + same inputs replay identically", () => {
  const run = () => {
    const s = playingMatch("replay");
    s.phase = "playing";
    const inputs = { p1: { mx: 0.7, my: -0.4, dash: false }, p2: { mx: -0.5, my: 0.8 } };
    for (let i = 0; i < 300; i++) {
      if (i % 90 === 0) inputs.p1.dash = true; else if (i % 90 === 1) inputs.p1.dash = false;
      stepMatch(s, inputs);
    }
    return s.players.map((p) => [p.id, Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100, p.score, p.matchScore]);
  };
  assert.deepEqual(run(), run());
});
