import { ARMOR_MAX, BODY, CRATE, LETHALS, MOVE, POWERS, POWER_USES, STREAKS, WEAPONS, WP, cleanFit, gunOf, packFit, unpackFit, type ClientMessages } from "@winkit/shared";
import type { Match } from "./match";
import type { Player } from "./player";

/* A private room for trying things out: weapons, rewards, supplies and targets on request. Its match never starts. */
export const MOST_TARGETS = 5;
const AHEAD = 7, FIRST_TARGET = 120; // Above the ids of people, and still within the 7 bits that shots have for it

/** Gives somebody what they ask for. False when it is not to be had, or not here. */
export function practice(m: Match, id: number, ask: Partial<ClientMessages["practice"]>): boolean {
  const p = m.players.get(id), i = ask.i ?? 0; if (!p?.alive || m.phase !== "waiting" || !Number.isInteger(i)) return false;
  if (ask.give === "weapon") return arm(p, i, ask.fit ?? 0);
  if (ask.give === "streak") return reward(m, p, i);
  if (ask.give === "lethal") { if (!LETHALS[i]) return false; m.gadgets.give(p, i); return true; }
  if (ask.give === "supplies") { supply(p); return true; }
  if (ask.give === "crate") return crate(m, p);
  if (ask.give === "target") { target(m, p); return true; }
  return false;
}
function arm(p: Player, i: number, asked: number): boolean {
  const s = p.sim; if (!WEAPONS[i] || !Number.isInteger(asked)) return false; const fit = packFit(cleanFit(i, unpackFit(asked)));
  const other = i === WP.knife ? WP.pistol : WP.knife;
  Object.assign(s, { weapon: i, fit, ammo: gunOf(i, fit).magazine, holster: other, holsterFit: 0, holsterAmmo: WEAPONS[other]!.magazine, reload: 0, fireCd: 0, holsterCd: 0, spin: 0, ads: 0, volley: 0 }); p.weapon = i; return true;
}
function reward(m: Match, p: Player, i: number): boolean {
  if (!STREAKS[i]) return false; const before = p.earned; p.earned = [i];
  const done = m.streaks.callIn(p.id); p.earned = before; return done;
}
function supply(p: Player): void { p.body = ARMOR_MAX; Object.assign(p.sim, { ...Object.fromEntries(POWERS.map((q, i) => [POWER_USES[i]!, q.uses])), pounceCd: 0, leg: 0, ammo: gunOf(p.sim.weapon, p.sim.fit).magazine }); }
/** Comes down a few steps ahead, most of its fall already done. */
function crate(m: Match, p: Player): boolean {
  if (m.crates.list.length >= CRATE.most) return false;
  const s = p.sim, at = [AHEAD, 4, -4].map((d) => m.crates.ground(s.x - Math.sin(s.yaw) * d, s.z - Math.cos(s.yaw) * d)).find((q) => q !== null); if (!at) return false;
  m.crates.drop(m.tickNo % POWERS.length, at, CRATE.height / CRATE.fall - 4); return true;
}

/** Somebody who only stands there, a few steps ahead or as far as the way is free. The oldest moves when there are enough. */
function target(m: Match, p: Player): void {
  const all = [...m.players.values()].filter((q) => q.bot).sort((a, b) => a.spawnTick - b.spawnTick); let id = FIRST_TARGET; while (m.players.has(id)) id++;
  if (all.length >= MOST_TARGETS) { id = all[0]!.id; m.leave(id); }
  const q = m.join(id, `Target ${id - FIRST_TARGET + 1}`, true), s = p.sim, at = { x: s.x, y: s.y, z: s.z };
  m.phys.move(at, -Math.sin(s.yaw) * AHEAD, 0, -Math.cos(s.yaw) * AHEAD, BODY.standHeight, BODY.radius, true); m.phys.move(at, 0, -MOVE.stepHeight, 0, BODY.standHeight, BODY.radius, true);
  m.placeTarget(q, at, s.yaw + Math.PI);
}
