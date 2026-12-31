import * as THREE from "three";
import { WP, clamp, gunOf, reloadTime, type SimState, type WeaponDef } from "@winkit/shared";
import type { Hold } from "./holds";
import { NUT, SLACK } from "./oddities";

/*
 * What the hands do besides shooting: load, take a weapon up, and look it over. Loading is posed from the simulation's own timer,
 * so it always ends exactly when the gun is ready; everything else is for show and stops for anything that matters.
 */
export interface Pose {
  /** The whole gun: shift and turn. */
  x: number; y: number; z: number; rx: number; ry: number; rz: number;
  /** The left hand, from where it holds the gun, and how it turns. */
  hand: THREE.Vector3; hx: number; hz: number;
  /** Magazine: metres down from its place. Cocking handle, feed cover, breech and lever: 0 home to 1 all the way. */
  mag: number; rack: number; lid: number; breech: number; lever: number;
  /** A round between the fingers. */
  round: boolean; /** Shells in the breech: metres back from home, or null for none. */ shells: number | null; /** String of a crossbow; null leaves it where the last shot did. */ string: number | null; bolt: number | null;
}
export const newPose = (): Pose => ({ x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, hand: new THREE.Vector3(), hx: 0, hz: 0, mag: 0, rack: 0, lid: 0, breech: 0, lever: 0, round: false, shells: 0, string: null, bolt: 0 });
/** 0 before `a`, 1 after `b`, eased. */
export const ramp = (t: number, a: number, b: number): number => { const k = clamp((t - a) / (b - a), 0, 1); return k * k * (3 - 2 * k); };
const knock = (t: number, at: number, sharp = 26): number => Math.exp(-(((t - at) * sharp) ** 2));
/** From the left hand's own origin to the middle of its palm around a magazine. */
const PALM = new THREE.Vector3(-0.012, -0.06, 0.05), CUFF = new THREE.Vector3(0.0, 0.0, -0.02), SIDEARM: ReadonlySet<number> = new Set([WP.pistol, WP.revolver, WP.machine]);
const to = new THREE.Vector3(), aux = new THREE.Vector3();
/** Points `hand` at a place on the gun, `much` of the way there. */
const reach = (p: Pose, H: Hold, at: THREE.Vector3, much: number, x = 0, y = 0, z = 0): void => { p.hand.lerp(to.copy(at).sub(H.guard).add(aux.set(x, y, z)), much); };

type Load = (p: Pose, t: number, s: SimState, g: WeaponDef, H: Hold) => void;
/** Out with the old magazine, in with the new, and the handle pulled when the gun ran dry. */
const magazine: Load = (p, t, s, g, H) => {
  const empty = s.ammo === 0 && !UNCOCKED.has(s.weapon), tilt = ramp(t, 0, 0.12) - ramp(t, 0.84, 1), jolt = knock(t, 0.6), out = ramp(t, 0.18, 0.32) - ramp(t, 0.4, 0.59), on = ramp(t, 0.05, 0.16) - ramp(t, empty ? 0.84 : 0.68, empty ? 0.97 : 0.86), fist = SIDEARM.has(s.weapon);
  p.rack = empty ? ramp(t, 0.72, 0.78) - ramp(t, 0.8, 0.84) : 0; const grab = empty ? ramp(t, 0.64, 0.71) - ramp(t, 0.82, 0.88) : 0;
  p.x = -0.02 * tilt; p.y = 0.03 * tilt + jolt * 0.012; p.z = 0.035 * tilt + p.rack * 0.008; p.rx = 0.2 * tilt + jolt * 0.035; p.ry = 0.1 * tilt - p.rack * 0.03; p.rz = -0.5 * tilt - p.rack * 0.08; p.mag = -0.5 * out;
  reach(p, H, H.mag, on, ...(fist ? CUFF : PALM).toArray()); p.hand.y -= 0.46 * out * on; p.hand.z += 0.1 * out * on; p.hx = 0.35 * on; p.hz = -0.2 * on;
  if (grab > 0) { p.hand.lerp(to.copy(COCK[s.weapon] ?? COCKED).sub(H.guard).add(aux.set(0, 0, p.rack * 0.03)), grab); p.hx *= 1 - grab; }
};
/** Nothing for the left hand to pull: a bolt worked with the right one, and motors. */
const UNCOCKED: ReadonlySet<number> = new Set([WP.sniper, WP.minigun, WP.rail, WP.skyglass, WP.sixfoot, WP.coil]);
/** Where the handle is that is pulled on a gun that ran dry. */
const COCKED = new THREE.Vector3(-0.035, 0.05, 0.0), COCK: Readonly<Record<number, THREE.Vector3>> = { [WP.pistol]: new THREE.Vector3(-0.022, 0.038, 0.04), [WP.burst]: new THREE.Vector3(-0.034, 0.075, -0.1), [WP.machine]: new THREE.Vector3(-0.016, 0.082, -0.1), [WP.carbine]: new THREE.Vector3(-0.02, 0.07, 0.07), [WP.smg]: new THREE.Vector3(-0.04, 0.05, -0.15) };
/** Cover up, old box off, new box on, belt over the tray, cover down with the flat of the hand, handle. */
const belt: Load = (p, t, s, g, H) => {
  const empty = s.ammo === 0, tilt = ramp(t, 0, 0.1) - ramp(t, 0.88, 1), out = ramp(t, 0.24, 0.34) - ramp(t, 0.42, 0.57), slam = knock(t, 0.735, 34), jolt = knock(t, 0.58, 30);
  p.lid = ramp(t, 0.11, 0.2) - ramp(t, 0.68, 0.735) + slam * 0.02; p.mag = -0.5 * out; p.rack = empty ? ramp(t, 0.82, 0.87) - ramp(t, 0.88, 0.91) : 0;
  p.x = -0.03 * tilt; p.y = -0.02 * tilt + jolt * 0.012 - slam * 0.02; p.z = 0.06 * tilt; p.rx = 0.12 * tilt - slam * 0.06; p.ry = 0.16 * tilt; p.rz = -0.42 * tilt - p.rack * 0.05;
  const lid = ramp(t, 0.03, 0.1) - ramp(t, 0.19, 0.24), box = ramp(t, 0.2, 0.25) - ramp(t, 0.57, 0.61), lay = ramp(t, 0.58, 0.62) - ramp(t, 0.66, 0.7), slap = ramp(t, 0.66, 0.7) - ramp(t, 0.77, 0.83);
  reach(p, H, LID_AT, lid, 0, p.lid * 0.13, p.lid * 0.07); reach(p, H, H.mag, box, -0.02, -0.055, 0.02); p.hand.y -= 0.46 * out * box; p.hand.x -= 0.06 * out * box; reach(p, H, TRAY_AT, lay); reach(p, H, LID_AT, slap, 0, p.lid * 0.13, p.lid * 0.07 + 0.06);
  p.hx = 0.3 * box + 0.25 * (lid + slap); p.hz = 0.3 * (lid + slap) - 0.3 * box;
};
const LID_AT = new THREE.Vector3(-0.035, 0.1, -0.16), TRAY_AT = new THREE.Vector3(-0.045, 0.075, -0.12);
/** Barrels drop, two empties jump out, two fresh ones in, shut. */
const open: Load = (p, t, s, g, H) => {
  const tilt = ramp(t, 0, 0.12) - ramp(t, 0.86, 1), shut = knock(t, 0.86, 30); p.breech = ramp(t, 0.07, 0.19) - ramp(t, 0.76, 0.86);
  p.shells = t < 0.17 ? 0 : t < 0.32 ? ramp(t, 0.17, 0.32) * 0.34 : t < 0.48 ? null : (1 - ramp(t, 0.5, 0.63)) * 0.12; const on = ramp(t, 0.26, 0.4) - ramp(t, 0.63, 0.74);
  p.x = -0.025 * tilt; p.y = 0.012 * tilt + shut * 0.014; p.z = 0.03 * tilt; p.rx = 0.26 * tilt + shut * 0.07 - knock(t, 0.19, 24) * 0.05; p.ry = 0.2 * tilt; p.rz = -0.32 * tilt;
  p.hand.set(0, -0.055 * p.breech, 0.012 * p.breech); reach(p, H, BREECH_AT, on, 0, -0.16 * (1 - ramp(t, 0.38, 0.48)), 0.02 + (p.shells ?? 0.12) * 0.9); p.round = false; p.hx = 0.3 * on; p.hz = -0.5 * on; if (t > 0.12 && t < 0.24) p.x += Math.sin(t * 90) * 0.0008;
};
const BREECH_AT = new THREE.Vector3(-0.025, 0.055, 0.0);
/** Nose down, string back to the nut, a bolt from under the rail into the groove. */
const crank: Load = (p, t, s, g, H) => {
  const tilt = ramp(t, 0, 0.12) - ramp(t, 0.82, 1), pull = ramp(t, 0.16, 0.47), click = knock(t, 0.48, 34), seat = ramp(t, 0.6, 0.75); p.string = SLACK + (NUT - SLACK) * pull; p.bolt = t < 0.56 ? null : (1 - seat) * -0.07;
  const strain = pull * (1 - pull) * 4, hook = ramp(t, 0.06, 0.15) - ramp(t, 0.49, 0.55), fetch = ramp(t, 0.5, 0.57) - ramp(t, 0.77, 0.86);
  p.x = -0.02 * tilt; p.y = -0.015 * tilt - strain * 0.02 + click * 0.012; p.z = 0.05 * tilt + strain * 0.02; p.rx = -0.24 * tilt * (1 - ramp(t, 0.5, 0.62)) + 0.1 * tilt - strain * 0.07; p.ry = 0.14 * tilt; p.rz = -0.3 * tilt + strain * Math.sin(t * 60) * 0.004;
  reach(p, H, STRING_AT, hook, 0, 0, p.string + 0.02); reach(p, H, GROOVE_AT, fetch, 0, (1 - ramp(t, 0.55, 0.63)) * -0.08, (p.bolt ?? -0.07) * 1); p.hx = 0.3 * (hook + fetch); p.hz = 0.25 * (hook + fetch);
};
const STRING_AT = new THREE.Vector3(-0.03, 0.075, 0.0), GROOVE_AT = new THREE.Vector3(-0.03, 0.075, -0.24);
/** One round after another: down to the belt, up to the gun, and home on the very tick it counts. */
const rounds: Load = (p, t, s, g, H) => {
  const lead = g.oneByOne!, each = (g.reloadEmpty - lead) / g.magazine, left = s.reload - lead / 2, ahead = left / each, q = left <= 0 ? 1 : ahead >= g.magazine - s.ammo ? 0 : 1 - (ahead - Math.floor(ahead)), gone = s.reloadDur - s.reload, on = ramp(gone, 0, lead * 0.45) * ramp(s.reload, lead * 0.3, lead * 0.55), gate = s.weapon === WP.lever || s.weapon === WP.saddle, drum = s.weapon === WP.launcher;
  const push = 1 - ramp(q, 0, 0.2) + ramp(q, 0.62, 0.95), fetch = ramp(q, 0, 0.26) - ramp(q, 0.3, 0.62), hit = knock(q, 0.94, 22) * (left > 0 ? 1 : 0), last = ramp(s.reload, lead * 0.3, lead * 0.08) * 1;
  p.x = (gate ? -0.07 : -0.02) * on; p.y = ((gate ? 0.05 : 0.02) + hit * 0.006) * on; p.z = 0.03 * on; p.rx = (0.22 + hit * 0.02) * on; p.ry = (gate ? 0.42 : 0.16) * on; p.rz = (gate ? 0.54 : drum ? -0.34 : -0.62) * on;
  reach(p, H, gate ? GATE_AT : drum ? CHAMBER_AT : PORT_AT, on, fetch * -0.05, -0.2 * fetch, (1 - push) * (drum ? 0.05 : 0.045) + 0.05 * fetch); p.hx = 0.3 * on; p.hz = -0.35 * on; p.round = on > 0.8 && left > 0 && q > 0.28 && q < 0.96;
  if (last > 0 && s.reload > 0 && !drum) { const w = clamp(1 - s.reload / (lead * 0.3), 0, 1), work = Math.sin(w * Math.PI); if (gate) p.lever = work; else p.rack = work; }
};
const PORT_AT = new THREE.Vector3(-0.012, -0.045, -0.04), GATE_AT = new THREE.Vector3(0.03, -0.01, -0.02), CHAMBER_AT = new THREE.Vector3(-0.045, 0.0, 0.0);
/** Swung out, emptied, filled at once, flicked shut. */
const cylinder: Load = (p, t, s, g, H) => { magazine(p, t, { ...s, ammo: 1 }, g, H); const up = ramp(t, 0.2, 0.3) - ramp(t, 0.36, 0.44); p.rx += up * 0.55; p.y += up * 0.03; p.rz += (ramp(t, 0.72, 0.78) - ramp(t, 0.8, 0.9)) * 0.3; p.mag = 0; };
/** Over the shoulder, or to the belt. */
const fetch: Load = (p, t) => { const tilt = ramp(t, 0, 0.12) - ramp(t, 0.84, 1); p.x = -0.02 * tilt; p.y = -0.1 * tilt; p.z = 0.035 * tilt; p.rx = -0.15 * tilt; p.ry = 0.1 * tilt; p.rz = -0.2 * tilt; };
const LOADS: Readonly<Record<number, Load>> = { [WP.lmg]: belt, [WP.double]: open, [WP.crossbow]: crank, [WP.quarrel]: crank, [WP.shotgun]: rounds, [WP.slug]: rounds, [WP.lever]: rounds, [WP.saddle]: rounds, [WP.launcher]: rounds, [WP.revolver]: cylinder, [WP.bow]: fetch, [WP.tomahawk]: fetch, [WP.knife]: fetch, [WP.stars]: fetch, [WP.blowdart]: fetch };

function clear(p: Pose): Pose { p.hand.set(0, 0, 0); p.x = p.y = p.z = p.rx = p.ry = p.rz = p.hx = p.hz = p.mag = p.rack = p.lid = p.breech = p.lever = 0; p.round = false; p.shells = 0; p.string = null; p.bolt = 0; return p; }
/** Poses `p` for the moment of the reload that `s` is in. Nothing else about `p` survives. */
export function reloading(p: Pose, s: SimState, H: Hold): Pose {
  clear(p); const g = gunOf(s.weapon, s.fit); if (s.reload <= 0 || s.reloadDur <= 0) return p;
  (LOADS[s.weapon] ?? magazine)(p, clamp(1 - s.reload / s.reloadDur, 0, 1), s, g, H); return p;
}
/** Whether a whole reload lies ahead, not the rest of one. Used by tests to know how long one takes. */
export const loadTime = (s: SimState): number => reloadTime(gunOf(s.weapon, s.fit), s.ammo);

/** Seconds of looking a weapon over: the left side, the right side, and back to the shoulder. */
export const LOOK_OVER = 3.4;
export function lookOver(p: Pose, t: number, weapon: number): void {
  const on = ramp(t, 0, 0.45) - ramp(t, LOOK_OVER - 0.5, LOOK_OVER), over = ramp(t, 1.45, 2), float = Math.sin(t * 2.1) * 0.02, small = SIDEARM.has(weapon) || weapon === WP.knife || weapon === WP.tomahawk || weapon === WP.stars;
  p.x += on * (-0.06 + over * 0.03); p.y += on * (0.05 + float * 0.2); p.z += on * (small ? 0.06 : -0.02); p.rx += on * (0.16 + float - over * 0.05); p.ry += on * ((small ? -0.95 : -0.62) + over * (small ? 1.9 : 1.35)); p.rz += on * (0.42 - over * 1.0 + float);
  if (weapon !== WP.bow && weapon !== WP.crossbow && weapon !== WP.quarrel && weapon !== WP.double) p.rack = Math.max(p.rack, (ramp(t, 2.3, 2.45) - ramp(t, 2.55, 2.62)) * 0.8); if (weapon === WP.double) p.breech = Math.max(p.breech, (ramp(t, 2.1, 2.3) - ramp(t, 2.6, 2.75)) * 0.7); if (weapon === WP.lever || weapon === WP.saddle) p.lever = Math.max(p.lever, ramp(t, 2.1, 2.3) - ramp(t, 2.5, 2.7)); if (weapon === WP.lmg) p.lid = Math.max(p.lid, (ramp(t, 2.1, 2.35) - ramp(t, 2.55, 2.7)) * 0.5);
}
/** Taking it up: `raise` runs from 0, out of sight, to 1, ready. The gun comes over from its side, and what can be worked is worked. */
export function takingUp(p: Pose, raise: number, weapon: number): void {
  if (raise >= 1) return; const low = 1 - ramp(raise, 0, 1), work = ramp(raise, 0.42, 0.62) - ramp(raise, 0.7, 0.9);
  p.rz += low * (weapon === WP.revolver || weapon === WP.desert ? 1.6 : 0.55); p.ry += low * 0.35; p.x += low * 0.05; p.rx += Math.sin(ramp(raise, 0.6, 1) * Math.PI) * 0.045; if (weapon === WP.lever || weapon === WP.saddle) p.lever = work; else if (weapon !== WP.lmg) p.rack = Math.max(p.rack, work); if (weapon === WP.lmg) p.lid = work * 0.12; if (weapon === WP.double) p.breech = (1 - ramp(raise, 0.3, 0.85)) * 0.8;
}
