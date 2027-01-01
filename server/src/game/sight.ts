import { MODE, TICK_RATE, allied, sameCabin, viewDir, type Solid, type WorldPhysics } from "@winkit/shared";
import type { Player } from "./player";

/*
 * Who may know where somebody is. A browser is told about another player only if its owner could see them now or in
 * the next moment, or if the game itself gives them away. What it is not told, no wallhack can show.
 */

/** Seconds of movement looked ahead: a round trip, the delay others are drawn with, and the time between two looks. */
const LEAD = 0.35;
/** How far to the side of a viewer it is also looked from: a quick step. */
const ASIDE = 0.9;
/** Ticks somebody stays known after the last clear line, and how long a clear line is trusted before the next look. */
const GRACE = 30, TRUST = 15;
/** Ticks between looks at a pair that is near, and at one that is far apart. */
const LOOK = 3, LOOK_FAR = 6;
/** Closer than TOUCHING everybody is known. Up to NEAR a pair gets more looks. */
const TOUCHING = 4, NEAR = 40;
/** How far an engine is heard; the browser plays it from the vehicle itself. */
const ENGINE = 75;
/** How far a sticky camera shows people. */
const CAMERA_SEES = 90;
/** Ticks for which the map marks somebody who fired or used a power, plus a little for the way there. */
/** How long a shot or a power gives a place away. A muffled shot only long enough to draw where it came from. */
export const MUFFLED_SHOWS = Math.round(0.3 * TICK_RATE), SHOT_SHOWS = Math.round(1.9 * TICK_RATE), POWER_SHOWS = Math.round(2.6 * TICK_RATE);

/** Places on or around a player: eyes, where the eyes will be, a step to each side, feet, and above or behind. */
const EYE = 0, SOON = 1, EAST = 2, WEST = 3, SOUTH = 4, NORTH = 5, FEET = 6, ABOVE = 7, PLACES = 8;
interface Body { at: Float64Array; ok: boolean[]; sides: boolean; moving: boolean }
/** One pair of players. Lines work both ways, so two people share it. */
export interface Sighting { until: number; ray: number; next: number; wall: Solid | null }
type Line = readonly [from: number, to: number];
/** The first ones are tried at every look, the others in turn. */
const ALWAYS = 2;
const PEOPLE = ([a, b]: Line): Line[] => [[SOON, SOON], [EYE, EYE], [a, EYE], [EYE, a], [b, EYE], [EYE, b], [EYE, FEET], [ABOVE, EYE], [EYE, ABOVE], [FEET, EYE], [SOON, EYE], [EYE, SOON]];
const BOT = ([a, b]: Line): Line[] => [[SOON, SOON], [EYE, EYE], [a, EYE], [b, EYE], [EYE, FEET], [ABOVE, EYE], [SOON, EYE], [EYE, SOON]];
/** The side steps that matter are the ones across the line between the two. */
const ALONG_X = { people: PEOPLE([SOUTH, NORTH]), bot: BOT([SOUTH, NORTH]) }, ALONG_Z = { people: PEOPLE([EAST, WEST]), bot: BOT([EAST, WEST]) };

export class Sight {
  private bodies = new Map<number, Body>();
  constructor(private phys: WorldPhysics) {}

  forget(id: number): void { this.bodies.delete(id); }

  /** Once a tick, after everybody moved. Pairs take turns, so no tick pays for all of them. */
  look(players: Iterable<Player>, t: number): void {
    const all: Player[] = [], people: Player[] = []; for (const p of players) if (p.alive && p.sim.mode !== MODE.seat) { all.push(p); if (viewer(p)) people.push(p); }
    for (const p of all) this.measure(p, (p.id + t) % LOOK === 0);
    for (const me of people) for (const other of all) {
      const turn = me.id * 7 + other.id + t; if (turn % LOOK || me === other || (viewer(other) && other.id < me.id)) continue; // Two people: once
      this.pair(me, other, t, turn);
    }
  }

  /** Whether `me` is told where `q` is. */
  knows(me: Player, q: Player, t: number): boolean {
    if (q.sim.mode === MODE.seat) return me.sim.mode === MODE.seat && sameCabin(me.sim, q.sim); if (q.sim.mode === MODE.dive) return true; // Behind the hull, unless both are; and then against the open sky
    return allied(me, q) || me.sim.uavT > 0 || this.watched(me, q) || this.given(q, t) || (me.visible.get(q.id)?.until ?? -1) >= t || (q.sim.ride > 0 && away(me, q) < ENGINE);
  }
  /** Seen by the camera they are looking through. */
  private watched(me: Player, q: Player): boolean { const c = me.watch, s = q.sim; return c !== null && Math.hypot(c.x - s.x, c.z - s.z) < CAMERA_SEES && (this.phys.clear(c.x, c.y, c.z, s.x, s.y + s.eye * s.size, s.z) || this.phys.clear(c.x, c.y, c.z, s.x, s.y + 0.3, s.z)); }
  /** The map marks these for everybody. */
  private given(q: Player, t: number): boolean { return q.loudUntil >= t; }

  private pair(me: Player, other: Player, t: number, turn: number): void {
    let s = me.visible.get(other.id);
    if (!s) { s = { until: -1, ray: 0, next: ALWAYS, wall: null }; me.visible.set(other.id, s); }
    if (viewer(other) && other.visible.get(me.id) !== s) other.visible.set(me.id, s);
    if (s.until - t > GRACE - TRUST) return; const known = s.until >= t;
    const d = away(me, other), near = d < NEAR; if (d < TOUCHING) { s.until = t + GRACE; return; }
    if (!near && turn % LOOK_FAR) return;
    const flat = Math.abs(me.sim.x - other.sim.x) > Math.abs(me.sim.z - other.sim.z) ? ALONG_X : ALONG_Z, lines = other.bot ? flat.bot : flat.people;
    const a = this.bodies.get(me.id)!, b = this.bodies.get(other.id)!;
    // What worked last time comes first. Nobody is hidden before every line has been tried.
    const tries = known && s.until - t <= LOOK_FAR ? lines.length - ALWAYS : near ? 3 : 1;
    if (known && this.clear(a, b, lines[s.ray] ?? lines[0]!, s)) { s.until = t + GRACE; return; }
    for (let k = 0; k < ALWAYS; k++) if ((k === 0 || a.moving || b.moving) && this.clear(a, b, lines[k]!, s)) { s.until = t + GRACE; s.ray = k; return; }
    for (let k = 0; k < tries; k++) {
      s.next = ALWAYS + ((s.next + 1 - ALWAYS) % (lines.length - ALWAYS));
      if (this.clear(a, b, lines[s.next]!, s)) { s.until = t + GRACE; s.ray = s.next; return; }
    }
  }
  /** Whatever stood in the way last most likely still does, so it is asked first. */
  private clear(a: Body, b: Body, [i, j]: Line, s: Sighting): boolean {
    if (!a.ok[i] || !b.ok[j]) return false; const p = a.at, q = b.at; i *= 3; j *= 3;
    const ax = p[i]!, ay = p[i + 1]!, az = p[i + 2]!, bx = q[j]!, by = q[j + 1]!, bz = q[j + 2]!;
    if (s.wall && this.phys.blocks(s.wall, ax, ay, az, bx, by, bz)) return false;
    const wall = this.phys.blocker(ax, ay, az, bx, by, bz); if (wall) s.wall = wall; return !wall;
  }

  /** Works out the places around a player: the free ones always, the others when `all`. One behind a wall does not count: nobody can look from there. */
  private measure(p: Player, all: boolean): void {
    const s = p.sim; let b = this.bodies.get(p.id); if (!b) all = true; if (!b) this.bodies.set(p.id, (b = { at: new Float64Array(PLACES * 3), ok: new Array<boolean>(PLACES).fill(false), sides: false, moving: false }));
    const { at, ok } = b, x = s.x, y = s.y + s.eye * s.size, z = s.z;
    const put = (i: number, px: number, py: number, pz: number, check: boolean) => { at[i * 3] = px; at[i * 3 + 1] = py; at[i * 3 + 2] = pz; ok[i] = !check || this.phys.clear(x, y, z, px, py, pz); };
    put(EYE, x, y, z, false); put(FEET, s.x, s.y + 0.3, s.z, false); if (!all) return;
    const moving = (b.moving = Math.hypot(s.vx, s.vy, s.vz) > 0.2); put(SOON, x + s.vx * LEAD, y + Math.max(0, s.vy) * LEAD, z + s.vz * LEAD, moving); if (!ok[SOON]) put(SOON, x, y, z, false);
    if (p.bot) return; // Nobody looks through a bot's eyes
    if (s.ride > 0) { // Seen from outside, the way the browser places its camera
      const d = viewDir(s.yaw, s.pitch), far = 5.4; put(ABOVE, x - d.x * far, y - d.y * far + 0.5, z - d.z * far, true);
    } else put(ABOVE, x, y + ASIDE, z, true);
    const w = ASIDE * Math.max(1, s.size); b.sides = !b.sides; // Two sides at a time
    if (b.sides) { put(EAST, x + w, y, z, true); put(WEST, x - w, y, z, true); } else { put(SOUTH, x, y, z + w, true); put(NORTH, x, y, z - w, true); }
  }
}
/** Whoever a browser looks through: people, and bots whose teammate watches them. */
const viewer = (p: Player): boolean => !p.bot || p.guide;
const away = (a: Player, b: Player): number => { const x = a.sim.x - b.sim.x, y = a.sim.y - b.sim.y, z = a.sim.z - b.sim.z; return Math.sqrt(x * x + y * y + z * z); };
