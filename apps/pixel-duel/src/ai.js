// Pixel Duel — bot brains. Pure functions over engine state (no DOM).
// Deterministic: decisions depend only on (state, difficulty, rng stream,
// brain memory). Same seed + same state => same inputs, every time.
//
// Difficulty profiles:
//   easy   — slow reactions, sloppy aim, rarely dashes, ignores hazard
//            danger near gems, modest hazard avoidance.
//   normal — steady reactions, decent aim, dashes at nearby gems/opponents.
//   hard   — fast reactions, sharp aim, pre-emptive dashes, strong avoidance.

import {
  CENTER_X,
  CENTER_Y,
  PLAYER_R,
  DASH_COOLDOWN_TICKS,
} from "./engine.js";

export const DIFFICULTIES = {
  easy: {
    reactTicks: 26,
    aimNoise: 0.34,
    hazardAvoid: 0.55,
    hazardRadius: 105,
    ringMargin: 36,
    dashGemMin: 130,
    dashGemMax: 210,
    dashOnOpponent: 0.12,
    dashOnEscape: 0.3,
    gemValueBonus: 30,
    speedScale: 0.82,
  },
  normal: {
    reactTicks: 13,
    aimNoise: 0.14,
    hazardAvoid: 0.95,
    hazardRadius: 130,
    ringMargin: 62,
    dashGemMin: 95,
    dashGemMax: 200,
    dashOnOpponent: 0.45,
    dashOnEscape: 0.7,
    gemValueBonus: 70,
    speedScale: 0.94,
  },
  hard: {
    reactTicks: 5,
    aimNoise: 0.04,
    hazardAvoid: 1.5,
    hazardRadius: 155,
    ringMargin: 92,
    dashGemMin: 75,
    dashGemMax: 240,
    dashOnOpponent: 0.85,
    dashOnEscape: 1,
    gemValueBonus: 130,
    speedScale: 1,
  },
};

export function profileFor(difficulty) {
  return DIFFICULTIES[difficulty] || DIFFICULTIES.normal;
}

export function createBrain(difficulty = "normal") {
  return {
    difficulty,
    nextThinkTick: -1,
    targetGemId: null,
    targetX: CENTER_X,
    targetY: CENTER_Y,
    wantDash: false,
  };
}

/** Score every gem for this bot; safest/best value wins. Pure & deterministic. */
export function chooseTargetGem(state, playerId, difficulty = "normal") {
  const prof = profileFor(difficulty);
  const me = state.players.find((p) => p.id === playerId);
  if (!me || !state.gems || state.gems.length === 0) return null;
  let best = null;
  let bestScore = Infinity;
  for (const g of state.gems) {
    const dc = Math.hypot(g.x - CENTER_X, g.y - CENTER_Y);
    // Penalise gems outside (or near the edge of) the shrinking ring.
    const ringPenalty = dc > state.ringR - prof.ringMargin ? 260 : 0;
    let hazardPenalty = 0;
    for (const h of state.hazards) {
      const dh = Math.hypot(g.x - h.x, g.y - h.y);
      if (dh < prof.hazardRadius) hazardPenalty += (prof.hazardRadius - dh) * (difficulty === "easy" ? 0.35 : 1.4);
    }
    // Crowded gems are contested: slight penalty if another player is closer.
    let contested = 0;
    for (const p of state.players) {
      if (p.id === me.id) continue;
      const dp = Math.hypot(p.x - g.x, p.y - g.y);
      const dm = Math.hypot(me.x - g.x, me.y - g.y);
      if (dp < dm - 40) contested = 45;
    }
    const score =
      Math.hypot(me.x - g.x, me.y - g.y) -
      (g.value - 1) * prof.gemValueBonus +
      ringPenalty +
      hazardPenalty +
      contested;
    if (score < bestScore) {
      bestScore = score;
      best = g;
    }
  }
  return best;
}

function think(state, me, brain, prof, rng) {
  const gem = chooseTargetGem(state, me.id, brain.difficulty);
  if (gem) {
    brain.targetGemId = gem.id;
    // Aim noise is baked into the cached target point at think time so the
    // bot doesn't jitter axis-by-axis every call (and stays deterministic).
    brain.targetX = gem.x + (rng ? rng.noise(prof.aimNoise * 70) : 0);
    brain.targetY = gem.y + (rng ? rng.noise(prof.aimNoise * 70) : 0);
  } else {
    brain.targetGemId = null;
    brain.targetX = CENTER_X + (rng ? rng.noise(prof.aimNoise * 90) : 0);
    brain.targetY = CENTER_Y + (rng ? rng.noise(prof.aimNoise * 90) : 0);
  }

  brain.wantDash = false;
  if (me.dashCd > 0 || me.stunTicks > 0) return;

  const distToTarget = Math.hypot(brain.targetX - me.x, brain.targetY - me.y);

  // Dash at a gem that sits in the sweet spot ahead of us.
  if (gem && distToTarget >= prof.dashGemMin && distToTarget <= prof.dashGemMax) {
    brain.wantDash = true;
  }

  // Blindside a nearby rival who is doing well (harder bots do it eagerly).
  if (!brain.wantDash) {
    for (const p of state.players) {
      if (p.id === me.id) continue;
      const d = Math.hypot(p.x - me.x, p.y - me.y);
      if (d < PLAYER_R * 2 + 85 && p.score >= me.score) {
        if (!rng || rng.chance(prof.dashOnOpponent)) {
          brain.wantDash = true;
          brain.targetX = p.x;
          brain.targetY = p.y;
        }
        break;
      }
    }
  }

  // Panic-dash away from an imminent hazard.
  if (!brain.wantDash) {
    for (const h of state.hazards) {
      const d = Math.hypot(h.x - me.x, h.y - me.y);
      if (d < 62 && (!rng || rng.chance(prof.dashOnEscape))) {
        brain.wantDash = true;
        brain.targetX = me.x + (me.x - h.x) * 3;
        brain.targetY = me.y + (me.y - h.y) * 3;
        break;
      }
    }
  }
}

/**
 * Decide one tick of input for a bot.
 * brain is mutated (cached target + think schedule). rng is consumed only
 * on think ticks, keeping the stream deterministic for a given seed.
 */
export function botInput(state, playerId, difficulty = "normal", rng = null, brain = null) {
  const me = state && state.players ? state.players.find((p) => p.id === playerId) : null;
  if (!me) return { mx: 0, my: 0, dash: false };
  const prof = profileFor(difficulty);
  const b = brain || createBrain(difficulty);
  b.difficulty = difficulty;
  const now = (state.tickGlobal ?? state.tick ?? 0);

  let rethink = now >= b.nextThinkTick;
  if (b.targetGemId && !state.gems.some((g) => g.id === b.targetGemId)) rethink = true;
  if (rethink) {
    think(state, me, b, prof, rng);
    b.nextThinkTick = now + prof.reactTicks;
  }

  // Steering: homing toward cached target...
  let sx = b.targetX - me.x;
  let sy = b.targetY - me.y;
  const targetLen = Math.hypot(sx, sy);
  if (targetLen > 0.001) {
    sx /= targetLen;
    sy /= targetLen;
  } else {
    sx = 0;
    sy = 0;
  }
  // ...plus avoidance vectors (scaled hardest for hard bots).
  let ax = 0;
  let ay = 0;
  for (const h of state.hazards) {
    const dx = me.x - h.x;
    const dy = me.y - h.y;
    const d = Math.hypot(dx, dy) || 1;
    if (d < prof.hazardRadius) {
      const w = (1 - d / prof.hazardRadius) * prof.hazardAvoid * 2.2;
      const ux = dx / d;
      const uy = dy / d;
      ax += ux * w;
      ay += uy * w;
      // Sidestep around the orb instead of just reversing away from it.
      const cross = ux * sy - uy * sx;
      const side = cross > 0.001 ? 1 : cross < -0.001 ? -1 : me.y <= h.y ? 1 : -1;
      ax += -uy * side * w * 0.85;
      ay += ux * side * w * 0.85;
    }
  }
  // Stay inside the shrinking ring.
  const dcx = me.x - CENTER_X;
  const dcy = me.y - CENTER_Y;
  const dc = Math.hypot(dcx, dcy);
  if (dc > state.ringR - prof.ringMargin && dc > 0.001) {
    const w = 1.6 * ((dc - (state.ringR - prof.ringMargin)) / Math.max(1, prof.ringMargin)) + 0.5;
    ax += (-dcx / dc) * w;
    ay += (-dcy / dc) * w;
  }
  // Shy away from anyone already dashing at us.
  for (const p of state.players) {
    if (p.id === me.id || !(p.dashTicks > 0)) continue;
    const dx = me.x - p.x;
    const dy = me.y - p.y;
    const d = Math.hypot(dx, dy) || 1;
    if (d < 110) {
      ax += (dx / d) * 1.1;
      ay += (dy / d) * 1.1;
    }
  }

  let mx = sx + ax;
  let my = sy + ay;
  const len = Math.hypot(mx, my);
  if (len > 1) {
    mx /= len;
    my /= len;
  }
  // Ease off when we're basically on the target so bots don't orbit gems.
  if (targetLen < 26 && ax === 0 && ay === 0) {
    mx *= 0.45;
    my *= 0.45;
  }
  mx *= prof.speedScale;
  my *= prof.speedScale;

  return { mx, my, dash: Boolean(b.wantDash && me.dashCd === 0 && me.stunTicks === 0) };
}

export { DASH_COOLDOWN_TICKS };
