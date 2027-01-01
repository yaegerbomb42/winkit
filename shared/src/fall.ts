import { BODY, BTN, DT } from "./constants";
import { approach, clamp, lerp } from "./math";
import type { WorldPhysics } from "./physics";
import { stepCabin } from "./cabin";
import { CHUTE, DIVE, MODE_CHUTE, MODE_DIVE, MODE_SEAT } from "./planes";
import type { SimState } from "./sim";

/* The way down at the start of a match: a walk about the plane, a free fall, then a parachute. Part of the player simulation, so the client predicts it. */

/** What happened: tipped or jumped out, the parachute opened, or hit the ground at this speed. */
export interface Fall { left: boolean; opened: boolean; crash: number }
/** Metres from the edge of the map nobody falls past, and how gently they are held back: metres a second for every metre left. Else they would come down on the cliffs. */
const EDGE = { keep: 4.5, ease: 3 } as const;
const held = (v: number, p: number, edge: number): number => clamp(v, -(edge + p) * EDGE.ease, (edge - p) * EDGE.ease);
const NOTHING: Fall = { left: false, opened: false, crash: 0 };

/** One tick for somebody who is not on the ground yet. `wx`, `wz` is where they push. */
export function stepFall(s: SimState, btn: number, pressed: number, wx: number, wz: number, w: WorldPhysics): Fall { return s.mode === MODE_SEAT ? ride(s, btn, pressed, wx, wz) : drop(s, pressed, wx, wz, w); }

function ride(s: SimState, btn: number, pressed: number, wx: number, wz: number): Fall {
  if (!stepCabin(s, btn, pressed, wx, wz)) return NOTHING; s.mode = MODE_DIVE; s.modeT = 0; return { left: true, opened: false, crash: 0 };
}
type Falling = Pick<SimState, "x" | "y" | "z" | "vx" | "vy" | "vz" | "pitch" | "mode">;
/** The speed `dt` seconds on. */
function rush(s: Falling, wx: number, wz: number, w: WorldPhysics, dt: number): { vx: number; vy: number; vz: number } {
  const head = clamp(-s.pitch / 1.2, 0, 1), chute = s.mode === MODE_CHUTE, across = chute ? lerp(CHUTE.glide, CHUTE.rush, head) : lerp(DIVE.glide, DIVE.rush, head), k = (chute ? CHUTE.steer : DIVE.steer) * dt;
  return { vx: held(approach(s.vx, wx * across, k), s.x, w.map.bounds.x - EDGE.keep), vz: held(approach(s.vz, wz * across, k), s.z, w.map.bounds.z - EDGE.keep), vy: chute ? approach(s.vy, -lerp(CHUTE.fall, CHUTE.sink, head), CHUTE.brake * dt) : approach(s.vy, -lerp(DIVE.flat, DIVE.head, head), (DIVE.pull + 14 * head) * dt) };
}
/** Coarse steps for looking ahead, and how far down the ground is looked for. */
const AHEAD = { dt: 1 / 15, steps: 640, down: 400, /** Steps between two looks at what is below. */ look: 2 } as const;
/** Where somebody comes down if they keep pushing towards (wx, wz) and looking as they do now. Null on the ground, or over nothing. */
export function landingSpot(s: SimState, wx: number, wz: number, w: WorldPhysics): { x: number; y: number; z: number } | null {
  if (s.mode !== MODE_DIVE && s.mode !== MODE_CHUTE) return null; let ground = -Infinity;
  const f: Falling = { x: s.x, y: s.y, z: s.z, vx: s.vx, vy: s.vy, vz: s.vz, pitch: s.pitch, mode: s.mode };
  for (let i = 0; i < AHEAD.steps; i++) { // What is below changes on the way, so look down again and again
    if (i % AHEAD.look === 0) { const d = w.rayDistance(f.x, f.y, f.z, 0, -1, 0, AHEAD.down); if (d < 0) return null; ground = f.y - d; if (f.mode === MODE_DIVE && d < CHUTE.open && f.vy < 0) f.mode = MODE_CHUTE; }
    const v = rush(f, wx, wz, w, AHEAD.dt), t = Math.min(AHEAD.dt, Math.max(0, f.y - ground) / -Math.min(v.vy, -0.01)); Object.assign(f, v); f.x += v.vx * t; f.y += v.vy * t; f.z += v.vz * t;
    if (t < AHEAD.dt) return { x: f.x, y: ground, z: f.z };
  }
  return null;
}
/** Near enough to whatever is below for the parachute to open by itself. */
const low = (s: Falling, w: WorldPhysics): boolean => s.vy < 0 && w.rayDistance(s.x, s.y, s.z, 0, -1, 0, CHUTE.open) >= 0;
function drop(s: SimState, pressed: number, wx: number, wz: number, w: WorldPhysics): Fall {
  s.modeT += DT; const opened = s.mode === MODE_DIVE && ((pressed & BTN.jump) !== 0 && s.modeT > CHUTE.early || low(s, w)); if (opened) { s.mode = MODE_CHUTE; s.modeT = 0; }
  const was = -s.vy, y = s.y; Object.assign(s, rush(s, wx, wz, w, DT));
  w.move(s, s.vx * DT, s.vy * DT, s.vz * DT, BODY.standHeight, BODY.radius, false);
  if (!w.grounded && (was < HUNG || y - s.y > was * DT * 0.1)) return opened ? { left: false, opened, crash: 0 } : NOTHING; // Still falling. Hung up on something, they walk off it
  s.mode = 0; s.modeT = 0; s.vx *= 0.15; s.vz *= 0.15; s.vy = 0; s.grounded = w.grounded ? 1 : 0; s.eye = lerp(BODY.standEye, DIVE.crouch, clamp(was / 22, 0, 1)); s.weaponLock = DIVE.dazed; return { left: false, opened: false, crash: was };
}
/** Whoever falls slower than this has only just left the ramp, perhaps with a hop, and is not hung up on anything. */
const HUNG = 2;
