import { BODY, CAUSE, MOVE, DT, RIG, SENTRY, ST, TICK_RATE, VEHICLES, aloft, clamp, lerp, wrapAngle } from "@winkit/shared";
import type { Player } from "./player";
import type { Plan, Rig, Rigs } from "./rigs";
import type { StreakHost } from "./streaks";

const secs = (s: number): number => Math.round(s * TICK_RATE), LOOK_EVERY = 6;
/** How nearly it must point at somebody, and how much a quick step makes it miss, by metre a second. */
const TRUE = 0.06, WIDE = 0.4, DODGE = 0.055, WORST = 0.35;
/** A vehicle faster than this, in metres a second, flattens it. */
const CRUSH = 5;
/** The way down on which it finds its feet, and the share of its height that must be free ahead. */
const DOWN = 1.2, SWEEP = 0.9;

/** Where one would stand in front of this player, or null when there is no room or no ground. */
export function sentrySpot(m: StreakHost, p: Player): { x: number; y: number; z: number } | null {
  const s = p.sim, x = s.x - Math.sin(s.yaw) * SENTRY.ahead, z = s.z - Math.cos(s.yaw) * SENTRY.ahead, h = s.y + SENTRY.height * 0.6;
  if (!s.grounded || s.ride || !m.phys.clear(s.x, h, s.z, x, h, z)) return null;
  const down = m.phys.rayDistance(x, h, z, 0, -1, 0, DOWN + SENTRY.height), y = h - down; if (down < 0 || Math.abs(y - s.y) > DOWN / 2) return null;
  return m.phys.fits(x, y + 0.03, z, SENTRY.height, SENTRY.radius) ? { x, y, z } : null;
}

/** A gun on three legs. It looks round, finds the nearest enemy it can see, turns to them, and only then fires. */
export function sentry(m: StreakHost, rigs: Rigs, owner: Player, at: { x: number; y: number; z: number }, rnd: () => number): Plan {
  const home = owner.sim.yaw; let target = 0, since = 0, seen = -Infinity, fired = 0, fall = 0, mark = { x: 0, y: 0, z: 0 };
  const eyeY = (r: Plan): number => r.y + SENTRY.eye;
  const sees = (r: Plan, q: Player): boolean => m.phys.clear(r.x, eyeY(r), r.z, q.sim.x, q.sim.y + q.sim.eye * 0.8 * q.sim.size, q.sim.z);
  const away = (r: Plan, q: Player): number => Math.hypot(q.sim.x - r.x, q.sim.y - r.y, q.sim.z - r.z);
  const look = (r: Plan): void => {
    const fair = [...m.players.values()].filter((q) => q.alive && !m.friendly(q.id, owner.id) && m.tickNo >= q.protectedUntil && !aloft(q.sim) && away(r, q) < SENTRY.range).sort((a, b) => Number(b.id === target) - Number(a.id === target) || away(r, a) - away(r, b));
    const q = fair.find((o) => sees(r, o)); if (!q) { if (m.tickNo - seen > secs(SENTRY.grudge)) target = 0; return; }
    if (q.id !== target) { target = q.id; since = m.tickNo; rigs.warn(q, { streak: ST.sentry, x: r.x, z: r.z }); }
    seen = m.tickNo; mark = { x: q.sim.x, y: q.sim.y + q.sim.eye * 0.75 * q.sim.size, z: q.sim.z };
  };
  /** Turns no faster than its motor allows. Returns how far off it still points. */
  const turn = (r: Plan, yaw: number, pitch: number): number => {
    const step = SENTRY.turn * DT; r.yaw = wrapAngle(r.yaw + clamp(wrapAngle(yaw - r.yaw), -step, step)); r.pitch += clamp(pitch - r.pitch, -step, step); return Math.hypot(wrapAngle(yaw - r.yaw), pitch - r.pitch);
  };
  /** One round: into whoever it looks at, or into what somebody put up in between. */
  const fire = (r: Plan & { shot: number }, q: Player | undefined): void => {
    const y0 = eyeY(r), dx = mark.x - r.x, dy = mark.y - y0, dz = mark.z - r.z, d = Math.hypot(dx, dy, dz) || 1, wall = m.phys.castShot(r.x, y0, r.z, dx / d, dy / d, dz / d, d), piece = wall?.piece ?? 0;
    if (wall && !piece && !wall.thing) return; fired = m.tickNo; r.shot = wall ? wall.distance : d;
    if (wall?.thing) { m.things.struck(wall.thing, r.x + dx / d * wall.distance, y0 + dy / d * wall.distance, r.z + dz / d * wall.distance, { dx: dx / d, dy: dy / d, dz: dz / d }, SENTRY.damage); return; }
    if (piece) { m.building.hurt([[piece, SENTRY.damage]]); return; }
    if (!q?.alive || m.tickNo < q.protectedUntil || !sees(r, q)) return;
    if (rnd() < Math.max(WORST, 1 - Math.hypot(q.sim.vx, q.sim.vz) * DODGE)) m.harm(owner, q, CAUSE.sentry, lerp(SENTRY.damage, SENTRY.far, clamp(d / SENTRY.range, 0, 1)), d);
  };
  return {
    kind: RIG.sentry, owner: owner.id, ...at, yaw: home, pitch: 0, until: m.tickNo + secs(SENTRY.life),
    step() {
      const r = this as Rig;
      fall = Math.max(-MOVE.maxFall, fall - MOVE.gravity * DT); const was = r.y; m.phys.move(r, 0, fall * DT, 0, SENTRY.height * SWEEP, BODY.radius, false); if (m.phys.grounded || r.y >= was) fall = 0; // What it stood on may be gone
      const crusher = [...m.players.values()].find((q) => q.alive && !m.friendly(q.id, owner.id) && VEHICLES[q.sim.ride] && Math.hypot(q.sim.vx, q.sim.vz) > CRUSH && Math.abs(q.sim.y - r.y) < SENTRY.height && Math.hypot(q.sim.x - r.x, q.sim.z - r.z) < VEHICLES[q.sim.ride]!.radius + SENTRY.radius);
      if (crusher) { rigs.hurt(r, crusher, r.health); return false; }
      if (owner.sim.jamT > 0) { r.shot = -1; target = 0; r.pitch += (-0.5 - r.pitch) * 0.1; return true; }
      if (r.shot < 0) r.shot = 0;
      if ((m.tickNo + owner.id) % LOOK_EVERY === 0) look(r);
      const q = target ? m.players.get(target) : undefined; if (!target) { turn(r, home + Math.sin(m.tickNo * 0.012) * 1.1, 0); return true; }
      if (q?.alive && m.tickNo - seen < LOOK_EVERY * 2) mark = { x: q.sim.x, y: q.sim.y + q.sim.eye * 0.75 * q.sim.size, z: q.sim.z };
      const d = Math.hypot(mark.x - r.x, mark.z - r.z), off = turn(r, Math.atan2(-(mark.x - r.x), -(mark.z - r.z)), Math.atan2(mark.y - eyeY(r), d));
      if (off < TRUE + WIDE / Math.max(1, d) && m.tickNo - since > secs(SENTRY.notice) && m.tickNo - fired >= secs(SENTRY.every)) fire(r, q);
      return true;
    },
  };
}
