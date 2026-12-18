// Pixel Duel — pure fixed-timestep match engine.
// No DOM, no rendering, no audio: stepMatch(state, inputs) mutates the
// state and returns juice events ({type, ...}) for the UI layer to play
// as particles / shake / sound. One tick = 1/60s of game time.
//
// Phases per match (best-of-3): countdown -> playing -> roundEnd ->
// (next countdown | matchEnd).

import { createRng } from "./rng.js";

export const WORLD_W = 960;
export const WORLD_H = 640;
export const CENTER_X = WORLD_W / 2;
export const CENTER_Y = WORLD_H / 2;
export const PLAYER_R = 18;
export const GEM_R = 11;
export const HAZARD_R = 15;

export const TICK_SECONDS = 1 / 60;
export const ROUND_TICKS = 60 * 60; // 60 second rounds
export const COUNTDOWN_TICKS = 180; // 3,2,1
export const ROUND_END_TICKS = 200; // banner hold between rounds
export const ROUNDS_TO_WIN = 2; // best-of-3
export const MAX_ROUNDS = 3;

export const ACCEL = 2600;
export const MAX_SPEED = 268;
export const DASH_SPEED = 780;
export const DASH_TICKS = 11;
export const DASH_COOLDOWN_TICKS = 108; // 1.8s
export const DASH_HIT_KNOCK = 580;
export const DASH_HIT_STUN_TICKS = 26;
export const HAZARD_KNOCK = 500;
export const HAZARD_INVULN_TICKS = 60;
export const HIT_INVULN_TICKS = 34;

export const GEM_VALUE = 1;
export const GOLDEN_VALUE = 3;
export const GOLDEN_CHANCE = 0.12;
export const TARGET_GEMS = 6;
export const MAX_GEMS = 9;
export const GEM_SPAWN_EVERY_TICKS = 150; // 2.5s

export const RING_START_R = 640;
export const RING_END_R = 205;

export const PLAYER_COLORS = ["#38e1ff", "#ff5da2", "#ffd166", "#7dff6a"];
export const BOT_NAMES = ["BYTE", "NOVA", "PIXEL", "VOLT", "ECHO", "GLITCH"];

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const dist2 = (ax, ay, bx, by) => {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
};

export function ringRadiusAt(tickInRound) {
  const p = clamp(tickInRound / ROUND_TICKS, 0, 1);
  return RING_START_R + (RING_END_R - RING_START_R) * p;
}

export function normalizeInput(input) {
  if (!input || typeof input !== "object") return { mx: 0, my: 0, dash: false };
  let mx = Number(input.mx) || 0;
  let my = Number(input.my) || 0;
  if (!Number.isFinite(mx)) mx = 0;
  if (!Number.isFinite(my)) my = 0;
  mx = clamp(mx, -1, 1);
  my = clamp(my, -1, 1);
  const len = Math.hypot(mx, my);
  if (len > 1) {
    mx /= len;
    my /= len;
  }
  return { mx, my, dash: Boolean(input.dash) };
}

function spawnPositions(count) {
  // Evenly spaced ring of spawn points around the centre.
  const out = [];
  const start = -Math.PI / 2;
  for (let i = 0; i < count; i++) {
    const a = start + (i / Math.max(1, count)) * Math.PI * 2;
    out.push({
      x: CENTER_X + Math.cos(a) * 300,
      y: CENTER_Y + Math.sin(a) * 195,
    });
  }
  return out;
}

export function makePlayer(spec, i, spawn) {
  return {
    id: String(spec.id ?? `p${i + 1}`),
    name: String(spec.name || `Player ${i + 1}`).slice(0, 24),
    color: spec.color || PLAYER_COLORS[i % PLAYER_COLORS.length],
    isBot: Boolean(spec.isBot),
    x: spawn.x,
    y: spawn.y,
    vx: 0,
    vy: 0,
    score: 0, // current round
    matchScore: 0,
    gems: 0, // this round
    matchGems: 0,
    hits: 0, // this round (dash hits landed)
    wins: 0, // rounds won in this match
    dashTicks: 0,
    dashCd: 0,
    invulnTicks: 0,
    stunTicks: 0,
    knockTicks: 0,
    ringBurnTicks: 0,
    faceX: 1,
    faceY: 0,
    dashHitIds: [],
  };
}

export function spawnGem(state, events) {
  const rng = state.rng;
  let x = CENTER_X;
  let y = CENTER_Y;
  for (let attempt = 0; attempt < 24; attempt++) {
    x = rng.range(GEM_R + 34, WORLD_W - GEM_R - 34);
    y = rng.range(GEM_R + 34, WORLD_H - GEM_R - 34);
    let ok = true;
    for (const h of state.hazards) {
      if (dist2(x, y, h.x, h.y) < 78 * 78) { ok = false; break; }
    }
    if (ok) {
      for (const g of state.gems) {
        if (dist2(x, y, g.x, g.y) < 52 * 52) { ok = false; break; }
      }
    }
    if (ok) break;
  }
  const golden = rng.chance(GOLDEN_CHANCE);
  const gem = {
    id: `g${state.nextGemId++}`,
    x: Math.round(x * 10) / 10,
    y: Math.round(y * 10) / 10,
    value: golden ? GOLDEN_VALUE : GEM_VALUE,
    golden,
    bornTick: state.tickGlobal,
  };
  state.gems.push(gem);
  if (events) events.push({ type: "gemSpawn", gemId: gem.id, x: gem.x, y: gem.y, value: gem.value, golden });
  return gem;
}

function makeHazards(state, count) {
  const rng = state.rng;
  const hazards = [];
  for (let i = 0; i < count; i++) {
    const a = rng.range(0, Math.PI * 2);
    const speed = rng.range(95, 150);
    hazards.push({
      id: `h${i + 1}`,
      x: rng.range(120, WORLD_W - 120),
      y: rng.range(100, WORLD_H - 100),
      vx: Math.cos(a) * speed,
      vy: Math.sin(a) * speed,
      r: HAZARD_R,
      angle: rng.range(0, Math.PI * 2),
    });
  }
  return hazards;
}

export function createMatch(opts = {}) {
  const specs = (opts.players && opts.players.length ? opts.players : [
    { id: "p1", name: "You" },
    { id: "p2", name: "BYTE", isBot: true },
  ]).slice(0, 4);
  const spawns = spawnPositions(specs.length);
  const players = specs.map((s, i) => makePlayer(s, i, spawns[i]));
  const state = {
    rng: createRng(opts.seed ?? "pixel-duel"),
    tickGlobal: 0,
    tick: 0, // ticks elapsed in current round (playing phase)
    phase: "countdown",
    phaseTick: 0,
    roundIndex: 0, // 0-based
    roundNumber: 1,
    players,
    gems: [],
    hazards: [],
    nextGemId: 1,
    ringR: RING_START_R,
    gemTimer: 0,
    roundWinnerId: null,
    matchWinnerId: null,
    lastCountdownSec: -1,
    difficulty: opts.difficulty || "normal",
  };
  // Fresh round scenery (hazards + initial gems), shared by round 1 setup.
  state.hazards = makeHazards(state, Math.min(2 + specs.length - 1, 5));
  for (let i = 0; i < TARGET_GEMS; i++) spawnGem(state, null);
  return state;
}

function resetRound(state) {
  const spawns = spawnPositions(state.players.length);
  state.players.forEach((p, i) => {
    p.x = spawns[i].x;
    p.y = spawns[i].y;
    p.vx = 0;
    p.vy = 0;
    p.score = 0;
    p.gems = 0;
    p.hits = 0;
    p.dashTicks = 0;
    p.dashCd = 0;
    p.invulnTicks = 0;
    p.stunTicks = 0;
    p.knockTicks = 0;
    p.ringBurnTicks = 0;
    p.dashHitIds = [];
  });
  state.gems = [];
  state.tick = 0;
  state.gemTimer = 0;
  state.ringR = RING_START_R;
  state.hazards = makeHazards(state, Math.min(2 + state.players.length - 1, 5));
  for (let i = 0; i < TARGET_GEMS; i++) spawnGem(state, null);
}

function startNextRound(state, events) {
  state.roundIndex += 1;
  state.roundNumber = state.roundIndex + 1;
  state.roundWinnerId = null;
  resetRound(state);
  state.phase = "countdown";
  state.phaseTick = 0;
  state.lastCountdownSec = -1;
  events.push({ type: "roundStart", round: state.roundNumber });
}

export function comparePlayers(a, b) {
  // Round standings: score, then gems, then hits, then id (stable/deterministic).
  if (b.score !== a.score) return b.score - a.score;
  if (b.gems !== a.gems) return b.gems - a.gems;
  if (b.hits !== a.hits) return b.hits - a.hits;
  return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
}

export function roundWinner(players) {
  if (!players || players.length === 0) return null;
  return [...players].sort(comparePlayers)[0].id;
}

export function matchWinner(players, roundsPlayed) {
  if (!players || players.length === 0) return null;
  const byWins = [...players].sort((a, b) => {
    if (b.wins !== a.wins) return b.wins - a.wins;
    if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
    return String(a.id) < String(b.id) ? -1 : 1;
  });
  // Clinched best-of-3 early, or final table after MAX_ROUNDS.
  if (byWins[0].wins >= ROUNDS_TO_WIN || roundsPlayed >= MAX_ROUNDS) return byWins[0].id;
  return null;
}

function endRound(state, events) {
  const winnerId = roundWinner(state.players);
  state.roundWinnerId = winnerId;
  const winner = state.players.find((p) => p.id === winnerId);
  if (winner) winner.wins += 1;
  const roundsPlayed = state.roundIndex + 1;
  state.matchWinnerId = matchWinner(state.players, roundsPlayed);
  state.phase = "roundEnd";
  state.phaseTick = 0;
  const standings = [...state.players].sort(comparePlayers).map((p) => ({
    id: p.id, name: p.name, color: p.color, score: p.score, gems: p.gems, hits: p.hits, wins: p.wins,
  }));
  events.push({
    type: "roundEnd",
    round: state.roundNumber,
    winnerId,
    winnerName: winner ? winner.name : null,
    standings,
  });
}

function stepPlayer(p, input, dt) {
  p.dashCd = Math.max(0, p.dashCd - 1);
  p.invulnTicks = Math.max(0, p.invulnTicks - 1);
  p.stunTicks = Math.max(0, p.stunTicks - 1);
  p.knockTicks = Math.max(0, (p.knockTicks || 0) - 1);

  const stunned = p.stunTicks > 0;
  const mx = stunned ? 0 : input.mx;
  const my = stunned ? 0 : input.my;
  if (mx !== 0 || my !== 0) {
    const len = Math.hypot(mx, my) || 1;
    p.faceX = mx / len;
    p.faceY = my / len;
  }

  // Dash start (edge is implicit: cooldown gates re-trigger).
  let dashed = false;
  if (input.dash && p.dashCd === 0 && p.dashTicks === 0 && !stunned) {
    let dx = mx;
    let dy = my;
    if (dx === 0 && dy === 0) {
      dx = p.faceX;
      dy = p.faceY;
    }
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;
    p.faceX = dx;
    p.faceY = dy;
    p.dashTicks = DASH_TICKS;
    p.dashCd = DASH_COOLDOWN_TICKS;
    p.dashHitIds = [];
    p.vx = dx * DASH_SPEED;
    p.vy = dy * DASH_SPEED;
    dashed = true;
  }

  if (p.dashTicks > 0) {
    p.dashTicks -= 1;
    // Keep dash velocity pure (no accel/damping fighting the burst).
    p.vx *= 0.985;
    p.vy *= 0.985;
  } else {
    p.vx += mx * ACCEL * dt;
    p.vy += my * ACCEL * dt;
    const damp = Math.exp(-3.4 * dt);
    p.vx *= damp;
    p.vy *= damp;
    const sp = Math.hypot(p.vx, p.vy);
    if (sp > MAX_SPEED && p.knockTicks <= 0) {
      // Plain running is hard-capped; knockback bursts (knockTicks > 0)
      // are allowed to exceed it and bleed off through damping + stun.
      p.vx = (p.vx / sp) * MAX_SPEED;
      p.vy = (p.vy / sp) * MAX_SPEED;
    }
  }

  p.x += p.vx * dt;
  p.y += p.vy * dt;

  // Arena walls.
  if (p.x < PLAYER_R) { p.x = PLAYER_R; p.vx = Math.abs(p.vx) * 0.4; }
  if (p.x > WORLD_W - PLAYER_R) { p.x = WORLD_W - PLAYER_R; p.vx = -Math.abs(p.vx) * 0.4; }
  if (p.y < PLAYER_R) { p.y = PLAYER_R; p.vy = Math.abs(p.vy) * 0.4; }
  if (p.y > WORLD_H - PLAYER_R) { p.y = WORLD_H - PLAYER_R; p.vy = -Math.abs(p.vy) * 0.4; }
  return dashed;
}

/** Advance the match by exactly one 1/60 tick. Returns juice events. */
export function stepMatch(state, inputsById = {}) {
  const events = [];
  if (!state || state.phase === "matchEnd") return events;
  state.tickGlobal += 1;

  if (state.phase === "countdown") {
    state.phaseTick += 1;
    const remaining = COUNTDOWN_TICKS - state.phaseTick;
    const sec = remaining <= 0 ? 0 : Math.ceil(remaining / 60);
    if (sec !== state.lastCountdownSec) {
      state.lastCountdownSec = sec;
      events.push({ type: "countdown", seconds: sec });
    }
    if (remaining <= 0) {
      state.phase = "playing";
      state.phaseTick = 0;
      events.push({ type: "go" });
    }
    return events;
  }

  if (state.phase === "roundEnd") {
    state.phaseTick += 1;
    // Let players drift to a stop behind the banner.
    for (const p of state.players) {
      p.x += p.vx * TICK_SECONDS;
      p.y += p.vy * TICK_SECONDS;
      p.vx *= 0.9;
      p.vy *= 0.9;
      p.x = clamp(p.x, PLAYER_R, WORLD_W - PLAYER_R);
      p.y = clamp(p.y, PLAYER_R, WORLD_H - PLAYER_R);
    }
    if (state.phaseTick >= ROUND_END_TICKS) {
      if (state.matchWinnerId) {
        state.phase = "matchEnd";
        const w = state.players.find((p) => p.id === state.matchWinnerId);
        events.push({
          type: "matchEnd",
          winnerId: state.matchWinnerId,
          winnerName: w ? w.name : null,
          standings: [...state.players].sort((a, b) => (b.wins - a.wins) || (b.matchScore - a.matchScore)).map((p) => ({
            id: p.id, name: p.name, color: p.color, score: p.matchScore, wins: p.wins, gems: p.matchGems,
          })),
        });
      } else {
        startNextRound(state, events);
      }
    }
    return events;
  }

  // ---- playing ----
  state.phaseTick += 1;
  state.tick += 1;
  state.ringR = ringRadiusAt(state.tick);

  const inputs = new Map();
  for (const p of state.players) inputs.set(p.id, normalizeInput(inputsById[p.id]));

  for (const p of state.players) {
    const dashed = stepPlayer(p, inputs.get(p.id), TICK_SECONDS);
    if (dashed) {
      events.push({ type: "dash", playerId: p.id, x: p.x, y: p.y, dx: p.faceX, dy: p.faceY });
    }
  }

  // Hazard orbs roam + bounce off walls.
  for (const h of state.hazards) {
    h.x += h.vx * TICK_SECONDS;
    h.y += h.vy * TICK_SECONDS;
    h.angle += TICK_SECONDS * 3;
    if (h.x < h.r + 6) { h.x = h.r + 6; h.vx = Math.abs(h.vx); }
    if (h.x > WORLD_W - h.r - 6) { h.x = WORLD_W - h.r - 6; h.vx = -Math.abs(h.vx); }
    if (h.y < h.r + 6) { h.y = h.r + 6; h.vy = Math.abs(h.vy); }
    if (h.y > WORLD_H - h.r - 6) { h.y = WORLD_H - h.r - 6; h.vy = -Math.abs(h.vy); }
  }

  // Player vs player: dash hits knock back; otherwise soft push-apart.
  for (let i = 0; i < state.players.length; i++) {
    for (let j = i + 1; j < state.players.length; j++) {
      const a = state.players[i];
      const b = state.players[j];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.hypot(dx, dy);
      const minD = PLAYER_R * 2;
      if (d === 0 || d >= minD) continue;
      const nx = dx / d;
      const ny = dy / d;
      const overlap = (minD - d) / 2;
      a.x -= nx * overlap;
      a.y -= ny * overlap;
      b.x += nx * overlap;
      b.y += ny * overlap;

      const tryHit = (attacker, victim, dirx, diry) => {
        if (attacker.dashTicks <= 0) return;
        if (victim.invulnTicks > 0) return;
        if (attacker.dashHitIds.includes(victim.id)) return;
        attacker.dashHitIds.push(victim.id);
        victim.invulnTicks = Math.max(victim.invulnTicks, HIT_INVULN_TICKS);
        victim.stunTicks = Math.max(victim.stunTicks, DASH_HIT_STUN_TICKS);
        victim.knockTicks = 16;
        victim.vx = dirx * DASH_HIT_KNOCK + attacker.vx * 0.25;
        victim.vy = diry * DASH_HIT_KNOCK + attacker.vy * 0.25;
        if (victim.score > 0) victim.score -= 1;
        attacker.score += 1;
        attacker.hits += 1;
        events.push({
          type: "hit",
          attackerId: attacker.id,
          victimId: victim.id,
          x: victim.x,
          y: victim.y,
          dx: dirx,
          dy: diry,
        });
      };
      tryHit(a, b, nx, ny);
      tryHit(b, a, -nx, -ny);
    }
  }

  // Ring pressure: outside the shrinking ring you burn score and get
  // shoved gently back toward the centre.
  for (const p of state.players) {
    const dx = p.x - CENTER_X;
    const dy = p.y - CENTER_Y;
    const dc = Math.hypot(dx, dy);
    if (dc > state.ringR) {
      p.ringBurnTicks += 1;
      const nx = dc ? dx / dc : 1;
      const ny = dc ? dy / dc : 0;
      p.vx -= nx * 620 * TICK_SECONDS;
      p.vy -= ny * 620 * TICK_SECONDS;
      if (p.ringBurnTicks % 30 === 0) {
        if (p.score > 0) p.score -= 1;
        events.push({ type: "ringBurn", playerId: p.id, x: p.x, y: p.y });
      }
    } else {
      p.ringBurnTicks = 0;
    }
  }

  // Gem pickups.
  for (let gi = state.gems.length - 1; gi >= 0; gi--) {
    const g = state.gems[gi];
    for (const p of state.players) {
      if (dist2(p.x, p.y, g.x, g.y) < (PLAYER_R + GEM_R) * (PLAYER_R + GEM_R)) {
        p.score += g.value;
        p.matchScore += g.value;
        p.gems += 1;
        p.matchGems += 1;
        events.push({
          type: "pickup",
          playerId: p.id,
          gemId: g.id,
          value: g.value,
          golden: g.golden,
          x: g.x,
          y: g.y,
          totalScore: p.score,
        });
        state.gems.splice(gi, 1);
        break;
      }
    }
  }
  // Gems trickle in over time (and trickle back after pickups).
  state.gemTimer += 1;
  if (state.gemTimer >= GEM_SPAWN_EVERY_TICKS) {
    state.gemTimer = 0;
    if (state.gems.length < MAX_GEMS) spawnGem(state, events);
  }

  // Hazard hits (dashing grants immunity — dash *through* spikes).
  for (const p of state.players) {
    const dashing = p.dashTicks > 0;
    if (dashing || p.invulnTicks > 0) continue;
    for (const h of state.hazards) {
      const dx = p.x - h.x;
      const dy = p.y - h.y;
      const d = Math.hypot(dx, dy);
      if (d < PLAYER_R + h.r) {
        // Exact overlap (d≈0) falls back to a fixed +x shove rather than NaN.
        const nx = d > 0.001 ? dx / d : 1;
        const ny = d > 0.001 ? dy / d : 0;
        p.vx = nx * HAZARD_KNOCK + h.vx * 0.4;
        p.vy = ny * HAZARD_KNOCK + h.vy * 0.4;
        p.invulnTicks = HAZARD_INVULN_TICKS;
        p.knockTicks = 16;
        if (p.score > 0) p.score = Math.max(0, p.score - 2);
        events.push({
          type: "hazardHit",
          playerId: p.id,
          hazardId: h.id,
          x: p.x,
          y: p.y,
          dx: nx,
          dy: ny,
        });
        break;
      }
    }
  }

  if (state.tick >= ROUND_TICKS) endRound(state, events);
  return events;
}

export function timeLeftSeconds(state) {
  return Math.max(0, Math.ceil((ROUND_TICKS - state.tick) / 60));
}

export function countdownSeconds(state) {
  if (state.phase !== "countdown") return 0;
  const remaining = COUNTDOWN_TICKS - state.phaseTick;
  return remaining <= 0 ? 0 : Math.ceil(remaining / 60);
}
