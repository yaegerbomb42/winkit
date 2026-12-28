import { expect } from "vitest";
import { RULES, WEAPONS, WP, WorldPhysics, eyePosition, initPhysics, meridian, type Command, type ServerMessages } from "@winkit/shared";
import { Match } from "../../server/src/game/match";
import type { Player } from "../../server/src/game/player";
import { arena, cmd } from "./helpers";

export const ARENA = arena();
let phys: WorldPhysics, big: WorldPhysics;
export async function loadWorlds() { await initPhysics(); phys = new WorldPhysics(ARENA); big = new WorldPhysics(meridian()); }

export type Sent = { to: number | null; type: keyof ServerMessages; msg: any };
/** A match of `n` in the bare yard, where no fallout comes, or on the real map. */
export function setup(n: number, where: "arena" | "meridian" = "arena") {
  const sent: Sent[] = [];
  const m = new Match({ isPrivate: true, seed: 7 }, where === "meridian" ? big : phys, { send: (to, type, msg) => { sent.push({ to, type, msg }); } });
  const p: Player[] = [];
  for (let i = 1; i <= n; i++) p.push(m.join(i, `P${i}`));
  const seq = new Map<number, number>();
  const input = (q: Player, c: Partial<Command>) => { const s = (seq.get(q.id) ?? 0) + 1; seq.set(q.id, s); m.command(q.id, cmd({ yaw: q.sim.yaw, pitch: q.sim.pitch, view: m.tickNo, ...c, seq: s })); };
  const ticks = (k: number, each?: () => void) => { for (let i = 0; i < k; i++) { each?.(); m.tick(); } };
  const live = () => { m.requestStart(1); ticks(60 * RULES.countdown + 2, () => p.forEach((q) => input(q, {}))); expect(m.phase).toBe("live"); if (where === "arena") m.zone = null; };
  const arm = (q: Player, weapon: number) => { q.sim.weapon = q.weapon = weapon; q.sim.ammo = WEAPONS[weapon]!.magazine; };
  /** Puts a player on open ground, settled and unprotected. */
  const place = (q: Player, x: number, z: number, yaw = 0) => {
    Object.assign(q.sim, { x, y: 0, z, vx: 0, vy: 0, vz: 0, yaw, pitch: 0, grounded: 1 }); q.protectedUntil = 0; q.clearHistory(); q.record(m.tickNo);
  };
  const aim = (a: Player, b: Player, h = 0.75) => {
    const e = eyePosition(a.sim), t = { x: b.sim.x, y: b.sim.y + b.sim.eye * h, z: b.sim.z };
    return { yaw: Math.atan2(-(t.x - e.x), -(t.z - e.z)), pitch: Math.atan2(t.y - e.y, Math.hypot(t.x - e.x, t.z - e.z)) };
  };
  return { m, p, sent, input, ticks, live, arm, place, aim, of: (t: keyof ServerMessages) => sent.filter((s) => s.type === t).map((s) => s.msg) };
}
/** Two players 5 m apart in the open, and a third far off so that a kill does not end the match. */
export function duel(weapon: number = WP.rifle) {
  const g = setup(3); g.live();
  const [a, b, c] = g.p as [Player, Player, Player]; g.arm(a, weapon); g.arm(b, WP.rifle); g.place(c, 42, 42); c.protectedUntil = Infinity;
  g.place(a, -30, -30.5, -Math.PI / 2); g.place(b, -24.8, -30.5, Math.PI / 2);
  g.ticks(1);
  g.sent.length = 0;
  return { ...g, a, b, c };
}
