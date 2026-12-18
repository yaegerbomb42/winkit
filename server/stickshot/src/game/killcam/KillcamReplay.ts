// KillcamReplay.ts — Deterministic replay of a recorded killcam clip.
//
// A clip is recorded state, not a re-simulation: replay picks (and, for
// positions, linearly interpolates between) the recorded frames at time
// `t`. Same clip + same `t` always yields the same frame — no RNG, no
// wall clock — so replay determinism is directly testable.

import type { KillcamClip, KillcamFrame } from "./KillcamRecorder.ts";

export function clipDuration(clip: KillcamClip): number {
  if (clip.frames.length === 0) return 0;
  return clip.frames[clip.frames.length - 1].t - clip.frames[0].t;
}

export function clipStart(clip: KillcamClip): number {
  return clip.frames.length > 0 ? clip.frames[0].t : 0;
}

/** Frame at absolute time `t` (clamped to the clip bounds). */
export function frameAtTime(clip: KillcamClip, t: number): KillcamFrame | null {
  const frames = clip.frames;
  if (frames.length === 0) return null;
  if (t <= frames[0].t) return frames[0];
  if (t >= frames[frames.length - 1].t) return frames[frames.length - 1];
  let lo = 0;
  for (let i = 0; i < frames.length - 1; i++) {
    if (frames[i].t <= t && t <= frames[i + 1].t) {
      lo = i;
      break;
    }
  }
  const a = frames[lo];
  const b = frames[lo + 1];
  const span = b.t - a.t;
  const k = span > 0 ? (t - a.t) / span : 0;
  const lerp = (u: number, v: number) => u + (v - u) * k;
  // Interpolate only when the enemy roster is identical between the two
  // recorded frames (same kinds, same order); otherwise return the nearer
  // recorded frame verbatim — never invent positions for a changed roster.
  const rosterSame =
    a.enemies.length === b.enemies.length &&
    a.enemies.every((e, i) => e.kind === b.enemies[i].kind);
  const base = k < 0.5 ? a : b;
  if (!rosterSame) return { ...base, t, bullets: base.bullets.map((bullet) => ({ ...bullet })) };
  return {
    t,
    player: {
      x: lerp(a.player.x, b.player.x),
      y: lerp(a.player.y, b.player.y),
      hp: k < 0.5 ? a.player.hp : b.player.hp,
      weapon: a.player.weapon,
    },
    enemies: a.enemies.map((e, i) => ({
      kind: e.kind,
      x: lerp(e.x, b.enemies[i].x),
      y: lerp(e.y, b.enemies[i].y),
      hp: k < 0.5 ? e.hp : b.enemies[i].hp,
    })),
    bullets: base.bullets.map((bullet) => ({ ...bullet })),
    bounds: a.bounds,
  };
}
