import { BODY, DT } from "./constants";
import { approach, clamp, lerp } from "./math";
import type { WorldPhysics } from "./physics";
import { stepCabin } from "./cabin";
import { DIVE, MODE_DIVE, MODE_SEAT } from "./planes";
import type { SimState } from "./sim";

/* The way down at the start of a match: a walk about the plane, then a free fall. Part of the player simulation, so the client predicts it. */

/** What happened: tipped or jumped out, or hit the ground at this speed. */
export interface Fall { left: boolean; crash: number }
/** Metres from the edge of the map nobody falls past, and how gently they are held back: metres a second for every metre left. Else they would come down on the cliffs. */
const EDGE = { keep: 4.5, ease: 3 } as const;
const held = (v: number, p: number, edge: number): number => clamp(v, -(edge + p) * EDGE.ease, (edge - p) * EDGE.ease);
const NOTHING: Fall = { left: false, crash: 0 };

/** One tick for somebody who is not on the ground yet. `wx`, `wz` is where they push. */
export function stepFall(s: SimState, btn: number, pressed: number, wx: number, wz: number, w: WorldPhysics): Fall { return s.mode === MODE_SEAT ? ride(s, btn, pressed, wx, wz) : dive(s, wx, wz, w); }

function ride(s: SimState, btn: number, pressed: number, wx: number, wz: number): Fall {
  if (!stepCabin(s, btn, pressed, wx, wz)) return NOTHING; s.mode = MODE_DIVE; s.modeT = 0; return { left: true, crash: 0 };
}
type Falling = Pick<SimState, "x" | "y" | "z" | "vx" | "vy" | "vz" | "pitch">;
/** The speed `dt` seconds on. */
function rush(s: Falling, wx: number, wz: number, w: WorldPhysics, dt: number): { vx: number; vy: number; vz: number } {
  const head = clamp(-s.pitch / 1.2, 0, 1), across = lerp(DIVE.glide, DIVE.rush, head), k = DIVE.steer * dt;
  return { vx: held(approach(s.vx, wx * across, k), s.x, w.map.bounds.x - EDGE.keep), vz: held(approach(s.vz, wz * across, k), s.z, w.map.bounds.z - EDGE.keep), vy: approach(s.vy, -lerp(DIVE.flat, DIVE.head, head), (DIVE.pull + 14 * head) * dt) };
}
/** Coarse steps for looking ahead, and how far down the ground is looked for. */
const AHEAD = { dt: 1 / 15, steps: 300, down: 400 } as const;
/** Where somebody comes down if they keep pushing towards (wx, wz) and looking as they do now. Null on the ground, or over nothing. */
export function landingSpot(s: SimState, wx: number, wz: number, w: WorldPhysics): { x: number; y: number; z: number } | null {
  if (s.mode !== MODE_DIVE) return null; let at = { x: s.x, z: s.z }, ground = 0;
  for (let look = 0; look < 3; look++) { // The ground is as high as wherever one comes down, so look there again
    const d = w.rayDistance(at.x, s.y, at.z, 0, -1, 0, AHEAD.down); if (d < 0) return null; ground = s.y - d;
    let f: Falling = { x: s.x, y: s.y, z: s.z, vx: s.vx, vy: s.vy, vz: s.vz, pitch: s.pitch };
    for (let i = 0; i < AHEAD.steps && f.y > ground; i++) { const v = rush(f, wx, wz, w, AHEAD.dt), t = Math.min(AHEAD.dt, (f.y - ground) / -Math.min(v.vy, -0.01)); f = { ...f, ...v, x: f.x + v.vx * t, y: f.y + v.vy * t, z: f.z + v.vz * t }; if (t < AHEAD.dt) break; }
    at = { x: f.x, z: f.z };
  }
  return { ...at, y: ground };
}
function dive(s: SimState, wx: number, wz: number, w: WorldPhysics): Fall {
  const was = -s.vy, y = s.y; s.modeT += DT; Object.assign(s, rush(s, wx, wz, w, DT));
  w.move(s, s.vx * DT, s.vy * DT, s.vz * DT, BODY.standHeight, BODY.radius, false);
  if (!w.grounded && y - s.y > was * DT * 0.1) return NOTHING; // Still falling. Hung up on something, they walk off it
  s.mode = 0; s.modeT = 0; s.vx *= 0.15; s.vz *= 0.15; s.vy = 0; s.grounded = w.grounded ? 1 : 0; s.eye = DIVE.crouch; s.weaponLock = DIVE.dazed; return { left: false, crash: was };
}
