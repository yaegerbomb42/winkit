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
/** How much of a kill a clip holds, and the ticks between two poses: the film everybody sees at the end, and the ten seconds for whoever just died. `people` is the most of them in it. */
export const FILM = { ticks: 150, people: 20, step: 3 } as const, REPLAY = { ticks: 600, people: 20, step: 4 } as const;
/** Metres from the line between killer and victim within which somebody belongs to the scene, whenever in the clip that was. */
export const SCENE = 90;
/** A clip as it is sent: whole numbers in a row. Each person is one track: their number, the frame they come in, their first pose, and from then on only what changed, which is mostly a single byte each. */
export interface PackedClip extends Omit<KillClip, "frames" | "shots"> { /** How many frames there are. */ count: number; tracks: number[][]; lines: number[][] }
/** Numbers per pose, and steps per metre and per radian. */
const POSE = 11, CM = 100, MRAD = 1000;
const whole = (n: number, by: number): number => Math.round(n * by);
const packPose = (e: EntitySample): number[] => [e.flags, whole(e.x, CM), whole(e.y, CM), whole(e.z, CM), whole(e.yaw, MRAD), whole(e.pitch, MRAD), whole(e.eye, CM), whole(e.size, CM), e.weapon, e.fit ?? 0, whole(e.head ?? 0, MRAD)];
function unpackPose(id: number, r: readonly number[]): EntitySample {
  const at = (k: number): number => r[k] ?? 0;
  return { id, flags: at(0), x: at(1) / CM, y: at(2) / CM, z: at(3) / CM, yaw: at(4) / MRAD, pitch: at(5) / MRAD, eye: at(6) / CM, size: at(7) / CM, weapon: at(8), fit: at(9), head: at(10) / MRAD };
}
export function packClip({ frames, shots, ...rest }: KillClip): PackedClip {
  const tracks: number[][] = [], open = new Map<number, { track: number[]; last: number[]; frame: number }>();
  frames.forEach((row, f) => { for (const e of row) {
    const now = packPose(e), t = open.get(e.id); if (t && t.frame === f - 1) { t.track.push(...now.map((n, i) => n - t.last[i]!)); t.last = now; t.frame = f; continue; }
    const track = [e.id, f, ...now]; tracks.push(track); open.set(e.id, { track, last: now, frame: f });
  } });
  return { ...rest, count: frames.length, tracks, lines: shots.map((s) => [s.tick - rest.start, s.hit, ...[...s.o, ...s.e].map((n) => whole(n, CM))]) };
}
export function unpackClip({ count, tracks, lines, ...rest }: PackedClip): KillClip {
  const frames = Array.from({ length: count }, (): EntitySample[] => []);
  for (const [id = 0, first = 0, ...poses] of tracks) { const now = new Array<number>(POSE).fill(0); for (let i = 0; i + POSE <= poses.length; i += POSE) { for (let k = 0; k < POSE; k++) now[k]! += poses[i + k]!; frames[first + i / POSE]?.push(unpackPose(id, now)); } }
  const shots = lines.map((l): ClipShot => { const [t = 0, hit = 0, a = 0, b = 0, c = 0, x = 0, y = 0, z = 0] = l; return { tick: rest.start + t, hit, o: [a / CM, b / CM, c / CM], e: [x / CM, y / CM, z / CM] }; });
  return { ...rest, frames, shots };
}
/** Everybody who is in a clip at any time, and the last frame each of them is in: whoever else fell meanwhile is gone after that. */
export function castOf(c: Pick<KillClip, "frames">): Map<number, number> { const all = new Map<number, number>(); c.frames.forEach((row, f) => { for (const e of row) all.set(e.id, f); }); return all; }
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
