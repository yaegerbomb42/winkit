// Pixel Duel — network wire format. Pure encode/decode, no sockets here.
//
// Inputs:  clients mp.send("input", packInput(input)) every few ticks.
// Snapshots: the host mp.setState(encodeSnapshot(state, events)) at ~20Hz;
//            clients decode + interpolate between the last two snapshots.
// Quantising positions to 0.1px and velocities to 1px/s keeps payloads
// small without visible loss at arena scale.

import { normalizeInput } from "./engine.js";

const r1 = (v) => Math.round(Number(v || 0) * 10) / 10;
const r2 = (v) => Math.round(Number(v || 0) * 100) / 100;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export function packInput(input) {
  const n = normalizeInput(input);
  return { x: r2(clamp(n.mx, -1, 1)), y: r2(clamp(n.my, -1, 1)), d: n.dash ? 1 : 0 };
}

export function unpackInput(packed) {
  if (!packed || typeof packed !== "object") return { mx: 0, my: 0, dash: false };
  return normalizeInput({
    mx: Number(packed.x) || 0,
    my: Number(packed.y) || 0,
    dash: packed.d === 1 || packed.d === true,
  });
}

/**
 * Encode an engine state into a compact JSON-able snapshot.
 * opts.events: juice events since the last broadcast (clients use them
 * for pickup/hit sounds + particles). They ride along latest-wins; at
 * 20Hz a dropped packet just drops a ding, never desyncs the world.
 */
export function encodeSnapshot(state, events = []) {
  return {
    v: 1,
    tick: state.tickGlobal,
    rtick: state.tick,
    phase: state.phase,
    phaseTick: state.phaseTick,
    round: state.roundNumber,
    ring: r1(state.ringR),
    winnerId: state.roundWinnerId ?? null,
    matchWinnerId: state.matchWinnerId ?? null,
    difficulty: state.difficulty || "normal",
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      bot: p.isBot ? 1 : 0,
      x: r1(p.x),
      y: r1(p.y),
      vx: r1(p.vx),
      vy: r1(p.vy),
      score: p.score,
      matchScore: p.matchScore,
      gems: p.gems,
      hits: p.hits,
      wins: p.wins,
      dash: p.dashTicks > 0 ? 1 : 0,
      dashCd: p.dashCd,
      invuln: p.invulnTicks,
      stun: p.stunTicks,
      faceX: r2(p.faceX),
      faceY: r2(p.faceY),
    })),
    gems: state.gems.map((g) => ({ id: g.id, x: r1(g.x), y: r1(g.y), value: g.value, golden: g.golden ? 1 : 0 })),
    hazards: state.hazards.map((h) => ({ id: h.id, x: r1(h.x), y: r1(h.y), vx: r1(h.vx), vy: r1(h.vy), angle: r2(h.angle) })),
    ev: events && events.length ? events : undefined,
  };
}

/** Decode a snapshot back into a renderable state-shaped object. */
export function decodeSnapshot(snap) {
  if (!snap || typeof snap !== "object" || !Array.isArray(snap.players)) return null;
  return {
    tickGlobal: snap.tick || 0,
    tick: snap.rtick || 0,
    phase: snap.phase || "playing",
    phaseTick: snap.phaseTick || 0,
    roundNumber: snap.round || 1,
    roundIndex: (snap.round || 1) - 1,
    ringR: snap.ring || 640,
    roundWinnerId: snap.winnerId ?? null,
    matchWinnerId: snap.matchWinnerId ?? null,
    difficulty: snap.difficulty || "normal",
    players: snap.players.map((p) => ({
      id: String(p.id),
      name: p.name || "?",
      color: p.color || "#fff",
      isBot: Boolean(p.bot),
      x: p.x || 0,
      y: p.y || 0,
      vx: p.vx || 0,
      vy: p.vy || 0,
      score: p.score || 0,
      matchScore: p.matchScore || 0,
      gems: p.gems || 0,
      matchGems: p.gems || 0,
      hits: p.hits || 0,
      wins: p.wins || 0,
      dashTicks: p.dash ? 11 : 0,
      dashCd: p.dashCd || 0,
      invulnTicks: p.invuln || 0,
      stunTicks: p.stun || 0,
      faceX: p.faceX ?? 1,
      faceY: p.faceY ?? 0,
      dashHitIds: [],
      ringBurnTicks: 0,
    })),
    gems: (snap.gems || []).map((g) => ({
      id: g.id,
      x: g.x,
      y: g.y,
      value: g.value || 1,
      golden: Boolean(g.golden),
      bornTick: 0,
    })),
    hazards: (snap.hazards || []).map((h) => ({
      id: h.id,
      x: h.x,
      y: h.y,
      vx: h.vx || 0,
      vy: h.vy || 0,
      r: 15,
      angle: h.angle || 0,
    })),
    events: snap.ev || [],
  };
}

/**
 * Blend two decoded snapshots for smooth client rendering.
 * Positions/velocities/hazard spots lerp; scores & timers snap to `curr`.
 * If the player rosters don't line up (new round / mid-join), returns curr.
 */
export function interpolateSnapshots(prev, curr, alpha) {
  if (!curr) return prev;
  if (!prev || prev === curr) return curr;
  const a = clamp(Number(alpha) || 0, 0, 1);
  if (prev.players.length !== curr.players.length) return curr;
  const prevById = new Map(prev.players.map((p) => [p.id, p]));
  const players = curr.players.map((p) => {
    const q = prevById.get(p.id);
    if (!q) return p;
    return {
      ...p,
      x: q.x + (p.x - q.x) * a,
      y: q.y + (p.y - q.y) * a,
      vx: q.vx + (p.vx - q.vx) * a,
      vy: q.vy + (p.vy - q.vy) * a,
    };
  });
  const prevHaz = new Map((prev.hazards || []).map((h) => [h.id, h]));
  const hazards = (curr.hazards || []).map((h) => {
    const q = prevHaz.get(h.id);
    if (!q) return h;
    return { ...h, x: q.x + (h.x - q.x) * a, y: q.y + (h.y - q.y) * a };
  });
  return { ...curr, players, hazards };
}
