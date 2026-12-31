import { REGION } from "./hitboxes";
import type { EntitySample } from "./codec";

/** One recorded shot from the killer inside the clip window. */
export interface ClipShot { tick: number; o: [number, number, number]; e: [number, number, number]; hit: number }
/** Everything needed to rebuild a kill. Event data only: no video, no re-simulation. */
export interface KillClip {
  killer: number; victim: number; killerName: string; victimName: string;
  /** Tick of the fatal shot, and the first recorded tick. */
  tick: number; start: number;
  /** Poses are sampled every `step` ticks. frames[i] holds everyone present at start + i * step. */
  step: number; frames: EntitySample[][];
  shots: ClipShot[]; region: number; distance: number;
  weapon: { id: number; fit: number; ads: number; ammo: number; mega: boolean };
  score: number; reason: "winning" | "best";
}
/** How much of a kill a clip holds: the film everybody sees at the end, and the short one for whoever just died. */
export const FILM = { ticks: 150, people: 10 } as const, REPLAY = { ticks: 60, people: 4 } as const;
/** The shot to follow: the one that hit, or for a blast the one that went off beside them. Null when nothing was fired at that moment. */
export function fatalShot(c: Pick<KillClip, "tick" | "victim" | "shots">): ClipShot | null {
  const now = c.shots.filter((s) => s.tick === c.tick); return now.findLast((s) => s.hit === c.victim) ?? now.at(-1) ?? null;
}
export interface KillFacts {
  distance: number; region: number; victimSpeed: number; killerSpeed: number;
  /** Kills by this player in the last few seconds, including this one. */
  chain: number;
  /** Shots fired in the burst that ended with this kill; 1 means one clean shot. */
  burst: number;
  /** Vertical angle of the shot in radians. */
  elevation: number; airborne: boolean;
}
/** Deterministic: the same facts always produce the same score. */
export function scoreKill(f: KillFacts): number {
  let s = 10;
  s += Math.min(f.distance, 80) * 0.5;
  if (f.region === REGION.head) s += 25;
  s += Math.min(f.victimSpeed, 8) * 2 + Math.min(f.killerSpeed, 8);
  s += (f.chain - 1) * 22;
  s += Math.max(0, 6 - f.burst) * 2;
  s += Math.min(Math.abs(f.elevation), 0.6) * 25;
  if (f.airborne) s += 10;
  return Math.round(s * 10) / 10;
}
/** The winning kill takes priority unless it was dull and something clearly better happened. */
export function selectClip(winning: KillClip | null, best: KillClip | null): KillClip | null {
  if (!winning) return best ? { ...best, reason: "best" } : null;
  if (best && winning.score < 25 && best.score > winning.score * 1.5) return { ...best, reason: "best" };
  return { ...winning, reason: "winning" };
}
