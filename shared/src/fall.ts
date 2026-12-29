import { BODY, BTN, DT } from "./constants";
import { approach, clamp, lerp } from "./math";
import type { WorldPhysics } from "./physics";
import { DIVE, MODE_DIVE, MODE_SEAT } from "./planes";
import type { SimState } from "./sim";

/* The way down at the start of a match: a seat in a plane, then a free fall. Part of the player simulation, so the client predicts it. */

/** What happened: thrown or jumped out, or hit the ground at this speed. */
export interface Fall { left: boolean; crash: number }
/** Metres from the edge of the map nobody falls past, and how gently they are held back: metres a second for every metre left. Else they would come down on the cliffs. */
const EDGE = { keep: 4.5, ease: 3 } as const;
const held = (v: number, p: number, edge: number): number => clamp(v, -(edge + p) * EDGE.ease, (edge - p) * EDGE.ease);
const NOTHING: Fall = { left: false, crash: 0 };

/** One tick for somebody who is not on the ground yet. `wx`, `wz` is where they push. */
export function stepFall(s: SimState, pressed: number, wx: number, wz: number, w: WorldPhysics): Fall { return s.mode === MODE_SEAT ? ride(s, pressed) : dive(s, wx, wz, w); }

function ride(s: SimState, pressed: number): Fall {
  s.x += s.vx * DT; s.z += s.vz * DT; s.modeT -= DT; if (s.modeT > 0 && !(pressed & BTN.jump)) return NOTHING;
  s.mode = MODE_DIVE; s.modeT = 0; s.y -= 2; s.vy = -4; return { left: true, crash: 0 };
}
function dive(s: SimState, wx: number, wz: number, w: WorldPhysics): Fall {
  const head = clamp(-s.pitch / 1.2, 0, 1), across = lerp(DIVE.glide, DIVE.rush, head), k = DIVE.steer * DT, was = -s.vy, y = s.y;
  s.modeT += DT; s.vx = approach(s.vx, wx * across, k); s.vz = approach(s.vz, wz * across, k); s.vy = approach(s.vy, -lerp(DIVE.flat, DIVE.head, head), (DIVE.pull + 14 * head) * DT);
  s.vx = held(s.vx, s.x, w.map.bounds.x - EDGE.keep); s.vz = held(s.vz, s.z, w.map.bounds.z - EDGE.keep);
  w.move(s, s.vx * DT, s.vy * DT, s.vz * DT, BODY.standHeight, BODY.radius, false);
  if (!w.grounded && y - s.y > was * DT * 0.1) return NOTHING; // Still falling. Hung up on something, they walk off it
  s.mode = 0; s.modeT = 0; s.vx *= 0.15; s.vz *= 0.15; s.vy = 0; s.grounded = w.grounded ? 1 : 0; s.eye = DIVE.crouch; s.weaponLock = DIVE.dazed; return { left: false, crash: was };
}
