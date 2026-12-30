import * as THREE from "three";
import { RIDE, lerpAngle, type DogRow, type Parked, type RollRow, type Vec3 } from "@winkit/shared";
import { Kit, kitMaterial } from "./kit";

const H = Math.PI / 2;
/** A vehicle: one body, and wheels that turn. */
interface Rig { root: THREE.Group; wheels: { spin: THREE.Object3D; steer: THREE.Object3D | null; radius: number }[]; bars: THREE.Object3D | null; flame: THREE.Object3D }
interface Ridden { rig: Rig; kind: number; x: number; y: number; z: number; yaw: number; seen: boolean; /** Speed up and along, to tell a landing and a kick in the back. */ vy: number; v: number; /** How far the springs are pressed in, and how fast they move. */ squash: number; bounce: number }
/** Springs and body roll, drawn far beyond what is sensible. */
const BODY = { stiff: 170, damp: 9, hit: 0.32, most: 0.34, roll: 0.0085, lift: 0.021, wheelie: 0.3, dip: 0.75 } as const;
const UP = new THREE.Vector3(0, 1, 0);
/** Parked further away than this they are not drawn. */
const PARKED_SEEN = 170;
interface DogView { root: THREE.Group; legs: THREE.Object3D[]; head: THREE.Object3D; tail: THREE.Object3D; to: THREE.Vector3; yaw: number; phase: number; owner: number }
/** A vehicle nobody drives: where it is said to be, and how far it has turned over in the air. */
interface Still { rig: Rig; at: THREE.Vector3; to: THREE.Vector3; yaw: number; air: boolean; tumble: number; /** Still on its way there. */ moving: boolean }
/** How fast one turns over for each m/s, how fast it comes back onto its wheels, and the height it turns about. */
const TUMBLE = { rate: 0.55, most: 9, settle: 7, mid: 0.65, jump: 9 } as const;
interface Flash { mesh: THREE.Mesh; t: number }

// ---- Models. Metres, -Z is forward, the origin is on the ground.

function wheel(radius: number, width: number, knobs: number): THREE.BufferGeometry {
  const k = new Kit(), side: [number, number, number] = [0, 0, H];
  k.paint(0x17181a, 0.95).cyl(radius, radius, width * 0.86, [0, 0, 0], side, 24).cyl(radius * 0.94, radius * 0.94, width, [0, 0, 0], side, 24);
  for (let i = 0; i < knobs; i++) { const a = (i / knobs) * Math.PI * 2; k.box(width * 0.92, 0.026, radius * 0.16, [0, Math.cos(a) * radius, Math.sin(a) * radius], [a, 0, 0]); }
  k.paint(0x54585a, 0.45, 0.7).cyl(radius * 0.56, radius * 0.56, width * 1.02, [0, 0, 0], side, 18).paint(0x222426, 0.7, 0.4).cyl(radius * 0.4, radius * 0.4, width * 1.05, [0, 0, 0], side, 18).paint(0x8d9294, 0.35, 0.8).cyl(radius * 0.15, radius * 0.15, width * 1.1, [0, 0, 0], side, 10);
  for (let i = 0; i < 5; i++) { const a = (i / 5) * Math.PI * 2; k.cyl(0.012, 0.012, width * 1.09, [0, Math.cos(a) * radius * 0.28, Math.sin(a) * radius * 0.28], side, 6); }
  return k.build();
}
function atvBody(): THREE.BufferGeometry {
  const k = new Kit(), paint = 0x5b6238, black = 0x1b1d1f, steel = 0x5b6063;
  k.paint(black, 0.6, 0.5); for (const x of [-0.17, 0.17]) k.rod([x, 0.36, -0.62], [x, 0.38, 0.6], 0.022, 0.022).rod([x, 0.38, -0.5], [x, 0.7, -0.3], 0.02, 0.02).rod([x, 0.38, 0.5], [x, 0.7, 0.34], 0.02, 0.02);
  k.paint(steel, 0.45, 0.7).round(0.3, 0.3, 0.42, 0.04, [0, 0.5, 0.02]).cyl(0.09, 0.09, 0.34, [0, 0.62, -0.08], [0, 0, H], 14); for (let i = 0; i < 5; i++) k.box(0.32, 0.01, 0.36, [0, 0.44 + i * 0.045, 0.02]);
  k.paint(0x8a8f92, 0.35, 0.85).rod([0.17, 0.52, 0.05], [0.2, 0.56, 0.72], 0.028, 0.045, 12); // Exhaust
  // Bodywork: nose, tank, mudguards over each wheel, saddle
  k.paint(paint, 0.4, 0.15).round(0.4, 0.2, 0.44, 0.08, [0, 0.8, -0.42], [0.2, 0, 0], 3).round(0.3, 0.16, 0.34, 0.07, [0, 0.86, -0.08], [-0.1, 0, 0], 3);
  for (const x of [-0.42, 0.42]) for (const [z, r] of [[-0.56, 0.12], [0.55, -0.1]] as const) k.round(0.34, 0.045, 0.56, 0.02, [x, 0.72, z], [r, 0, x > 0 ? -0.08 : 0.08], 3).round(0.32, 0.04, 0.2, 0.018, [x, 0.65, z + (z < 0 ? -0.33 : 0.33)], [z < 0 ? -0.75 : 0.75, 0, 0]);
  k.paint(black, 0.88).round(0.3, 0.12, 0.66, 0.05, [0, 0.86, 0.34], [0.06, 0, 0], 3); for (let i = 0; i < 6; i++) k.box(0.302, 0.004, 0.008, [0, 0.922, 0.12 + i * 0.09]);
  k.paint(black, 0.5, 0.6); for (const z of [-0.76, -0.62, -0.48, -0.34]) k.cyl(0.011, 0.011, 0.62, [0, 0.92, z], [0, 0, H], 8); for (const x of [-0.3, 0.3]) k.cyl(0.013, 0.013, 0.5, [x, 0.92, -0.55], [H, 0, 0], 8).rod([x, 0.92, -0.42], [x * 0.75, 0.72, -0.42], 0.011, 0.011).rod([x, 0.92, -0.72], [x * 0.75, 0.7, -0.62], 0.011, 0.011).rod([x, 0.92, 0.66], [x * 0.7, 0.72, 0.52], 0.011, 0.011).rod([x, 0.92, 0.88], [x * 0.7, 0.72, 0.66], 0.011, 0.011);
  for (const z of [0.66, 0.78, 0.9]) k.cyl(0.011, 0.011, 0.66, [0, 0.92, z], [0, 0, H], 8); for (const x of [-0.32, 0.32]) k.cyl(0.013, 0.013, 0.34, [x, 0.92, 0.76], [H, 0, 0], 8);
  k.cyl(0.02, 0.02, 0.6, [0, 0.52, -0.92], [0, 0, H], 10); for (const x of [-0.26, 0.26]) k.rod([x, 0.52, -0.92], [x * 0.6, 0.78, -0.72], 0.016, 0.016); // Bull bar
  k.paint(0x26282a, 0.8); for (const x of [-0.36, 0.36]) k.box(0.2, 0.025, 0.4, [x, 0.32, 0.0]);
  k.paint(steel, 0.4, 0.7); for (const z of [-0.56, 0.55]) for (const x of [-0.36, 0.36]) k.rod([x * 0.4, 0.4, z], [x, 0.3, z], 0.018, 0.018).rod([x * 0.5, 0.72, z * 0.86], [x * 0.9, 0.34, z], 0.024, 0.02);
  k.paint(0xf6f0d8, 0.15).round(0.1, 0.06, 0.02, 0.01, [-0.13, 0.8, -0.65]).round(0.1, 0.06, 0.02, 0.01, [0.13, 0.8, -0.65]).paint(0x9c1f18, 0.3).round(0.2, 0.035, 0.02, 0.01, [0, 0.78, 0.83]);
  return k.build();
}
function atvBars(): THREE.BufferGeometry {
  const k = new Kit(); k.paint(0x1b1d1f, 0.45, 0.6).rod([0, -0.2, -0.08], [0, 0.05, 0], 0.02, 0.02).rod([-0.12, 0.05, 0], [0.12, 0.05, 0], 0.014, 0.014); for (const s of [-1, 1]) k.rod([s * 0.12, 0.05, 0], [s * 0.36, 0.1, 0.1], 0.013, 0.013);
  k.paint(0x111213, 0.95); for (const s of [-1, 1]) k.rod([s * 0.26, 0.079, 0.058], [s * 0.38, 0.104, 0.108], 0.019, 0.019); k.paint(0x25282a, 0.4).round(0.12, 0.05, 0.08, 0.02, [0, 0.08, 0]); return k.build();
}
/** An open-topped scout car: slab bonnet, folded windscreen frame, roll cage, spare on the back. */
function carBody(): THREE.BufferGeometry {
  const k = new Kit(), paint = 0x6d6848, dark = 0x23262a, black = 0x17191b, steel = 0x6d7275;
  k.paint(black, 0.7, 0.4); for (const x of [-0.42, 0.42]) k.box(0.09, 0.11, 3.2, [x, 0.42, 0]); for (const z of [-1.1, 1.08]) k.cyl(0.05, 0.05, 1.4, [0, 0.4, z], [0, 0, H], 10).ball(0.11, [0.12, 0.4, z]);
  k.paint(paint, 0.55, 0.1, 0).round(1.5, 0.12, 2.0, 0.03, [0, 0.54, 0.45]);
  // Bonnet, grille and wings
  k.round(1.04, 0.42, 1.08, 0.06, [0, 0.82, -1.08], [0.035, 0, 0], 3).round(1.0, 0.03, 0.98, 0.012, [0, 1.04, -1.06], [0.035, 0, 0]); for (const x of [-0.7, 0.7]) k.round(0.4, 0.07, 1.12, 0.03, [x, 0.9, -1.1], [0.02, 0, 0], 3).round(0.38, 0.07, 0.34, 0.03, [x, 0.8, -0.44], [-0.75, 0, 0]).round(0.36, 0.08, 1.02, 0.03, [x, 0.9, 1.08], undefined, 3);
  k.paint(dark, 0.7); for (let i = 0; i < 7; i++) k.box(0.05, 0.28, 0.02, [-0.27 + i * 0.09, 0.8, -1.63]); for (const x of [-0.2, 0.2]) k.box(0.16, 0.012, 0.42, [x, 1.063, -1.05], [0.035, 0, 0]);
  // Tub: door sills, tail, bulkhead
  k.paint(paint, 0.55, 0.1); for (const x of [-0.76, 0.76]) k.round(0.07, 0.44, 0.94, 0.025, [x, 0.8, -0.02]).round(0.07, 0.56, 1.06, 0.025, [x, 0.86, 1.06]); k.round(1.5, 0.54, 0.07, 0.025, [0, 0.86, 1.58]).round(1.44, 0.48, 0.08, 0.025, [0, 0.86, -0.52]).round(1.42, 0.12, 0.26, 0.04, [0, 1.06, -0.4]);
  k.paint(dark, 0.6, 0.3); for (const x of [-0.76, 0.76]) k.cyl(0.03, 0.03, 0.9, [x, 1.04, -0.02], [H, 0, 0], 10).box(0.085, 0.03, 0.14, [x, 0.9, 0.3]);
  // Windscreen frame and cage
  k.paint(black, 0.5, 0.6); for (const x of [-0.7, 0.7]) k.rod([x, 1.06, -0.5], [x * 0.96, 1.52, -0.32], 0.024, 0.024).rod([x, 0.96, 0.68], [x * 0.94, 1.78, 0.62], 0.032, 0.032, 12).rod([x * 0.94, 1.78, 0.62], [x, 1.08, 1.5], 0.028, 0.028, 12); k.rod([-0.672, 1.52, -0.32], [0.672, 1.52, -0.32], 0.024, 0.024).rod([-0.658, 1.78, 0.62], [0.658, 1.78, 0.62], 0.032, 0.032, 12).rod([-0.66, 1.3, 0.65], [0.66, 1.3, 0.65], 0.02, 0.02);
  // Seats, dash, wheel in front of the driver
  k.paint(0x3a372c, 0.95, 0, 1); for (const x of [0, -0.5, 0.5]) k.round(0.42, 0.12, 0.44, 0.05, [x, 0.7, 0.2], undefined, 3).round(0.42, 0.5, 0.11, 0.05, [x, 0.96, 0.46], [-0.14, 0, 0], 3);
  k.paint(black, 0.8).add(new THREE.TorusGeometry(0.17, 0.015, 8, 28), [0, 1.04, -0.14], [-0.5, 0, 0]).rod([0, 1.04, -0.14], [0, 0.94, -0.36], 0.016, 0.02); for (let i = 0; i < 3; i++) { const a = i * 2.094 + 0.5; k.rod([0, 1.04, -0.14], [Math.cos(a) * 0.165, 1.04 + Math.sin(a) * 0.145, -0.14 - Math.sin(a) * 0.079], 0.009, 0.009, 6); }
  for (const x of [-0.12, 0.12]) k.paint(0xd8d4c2, 0.4).cyl(0.042, 0.042, 0.01, [x, 1.1, -0.262], [H, 0, 0], 16);
  // Bumpers, lamps, tow hooks, jerrycan, spare
  k.paint(dark, 0.6, 0.4).round(1.6, 0.17, 0.12, 0.03, [0, 0.52, -1.7]).round(1.5, 0.15, 0.1, 0.03, [0, 0.52, 1.68]); for (const x of [-0.44, 0.44]) k.paint(steel, 0.35, 0.8).add(new THREE.TorusGeometry(0.05, 0.014, 8, 16), [x, 0.52, -1.79], [0, H, 0]).paint(dark, 0.5, 0.4).cyl(0.105, 0.09, 0.09, [x, 0.84, -1.64], [H, 0, 0], 20).paint(0xf8f2dc, 0.12).cyl(0.088, 0.088, 0.02, [x, 0.84, -1.688], [H, 0, 0], 20).paint(0x9c1f18, 0.3).round(0.1, 0.07, 0.03, 0.01, [x * 1.4, 0.76, 1.63]);
  k.paint(0x4b5233, 0.6, 0.2).round(0.32, 0.42, 0.15, 0.03, [-0.5, 0.84, 1.72]).box(0.02, 0.36, 0.152, [-0.5, 0.84, 1.722], [0, 0, 0.7]).box(0.02, 0.36, 0.152, [-0.5, 0.84, 1.722], [0, 0, -0.7]);
  k.paint(0x17181a, 0.95).add(new THREE.TorusGeometry(0.28, 0.1, 12, 26), [0.28, 0.9, 1.76]).paint(0x54585a, 0.45, 0.7).cyl(0.19, 0.19, 0.1, [0.28, 0.9, 1.75], [H, 0, 0], 18);
  k.paint(0xd9d4c6, 0.7); for (const x of [-0.8, 0.8]) for (let i = 0; i < 5; i++) { const a = i * (Math.PI * 2 / 5) + H; k.box(0.004, 0.028, 0.12, [x, 0.86 + Math.sin(a) * 0.055, 1.06 + Math.cos(a) * 0.055], [a, 0, 0]); }
  k.paint(black, 0.6).rod([0.68, 1.1, 1.5], [0.72, 2.3, 1.6], 0.006, 0.002, 5); return k.build();
}
/** A shepherd in a working harness. Trunk, head, tail and four legs, apart so they can move. */
function dogParts() {
  const tan = 0x8a6238, dark = 0x2a221c, vest = 0x3f4333, make = (fn: (k: Kit) => void) => { const k = new Kit(); fn(k); return k.build(); };
  return {
    trunk: make((k) => {
      k.paint(tan, 0.95).turned([[0.36, 0.03], [0.3, 0.105], [0.16, 0.145], [0, 0.135], [-0.18, 0.112], [-0.3, 0.11], [-0.38, 0.05]], [0, 0.56, 0], 16, [0.86, 1, 1.08], [-H, 0, 0]).paint(dark, 0.95).round(0.15, 0.1, 0.62, 0.05, [0, 0.655, 0.03], undefined, 3).paint(tan, 0.95).turned([[0.2, 0.06], [0.1, 0.085], [-0.02, 0.115], [-0.08, 0.06]], [0, 0.68, -0.36], 14, [0.9, 1, 1.05], [-0.75, 0, 0]);
      k.paint(vest, 0.9, 0, 1).round(0.28, 0.24, 0.34, 0.08, [0, 0.595, -0.1], undefined, 3).paint(0x1d1f1c, 0.8).round(0.29, 0.262, 0.035, 0.02, [0, 0.59, -0.22]).round(0.29, 0.255, 0.035, 0.02, [0, 0.59, 0.03]).add(new THREE.TorusGeometry(0.05, 0.011, 6, 14, Math.PI), [0, 0.715, -0.09], [0, H, 0]);
    }),
    head: make((k) => {
      k.paint(tan, 0.95).ball(0.095, [0, 0.02, 0], [0.92, 0.9, 1.1], undefined, 16).turned([[0.11, 0.028], [0.09, 0.043], [0, 0.055], [-0.07, 0.078]], [0, -0.004, -0.13], 14, [0.92, 1, 0.95], [-H - 0.08, 0, 0]).paint(dark, 0.9).round(0.05, 0.022, 0.15, 0.01, [0, 0.04, -0.15], [0.16, 0, 0], 3).ball(0.021, [0, 0.016, -0.243], [1.05, 0.85, 0.8]).round(0.062, 0.007, 0.1, 0.003, [0, -0.028, -0.18], [0.06, 0, 0]);
      for (const s of [-1, 1]) k.paint(dark, 0.95).add(new THREE.ConeGeometry(0.045, 0.125, 10), [s * 0.052, 0.128, 0.03], [0.12, 0, -s * 0.16], [1, 1, 0.45]).paint(0x9c7450, 0.95).add(new THREE.ConeGeometry(0.028, 0.09, 8), [s * 0.052, 0.118, 0.014], [0.12, 0, -s * 0.16], [1, 1, 0.4]).paint(0x0c0a08, 0.08).ball(0.0125, [s * 0.047, 0.05, -0.079]);
    }),
    tail: make((k) => { k.paint(dark, 0.95).turned([[0, 0.028], [-0.12, 0.042], [-0.28, 0.034], [-0.38, 0.004]], [0, 0, 0], 10); }),
    leg: (front: boolean) => make((k) => {
      if (front) k.paint(tan, 0.95).turned([[0.06, 0.03], [0, 0.06], [-0.14, 0.045], [-0.24, 0.031], [-0.42, 0.025]], [0, 0, 0], 10);
      else k.paint(tan, 0.95).turned([[0.07, 0.04], [0, 0.082], [-0.14, 0.055], [-0.22, 0.034]], [0, 0, 0.0], 10, [0.75, 1, 1.15], [-0.25, 0, 0]).rod([0, -0.2, 0.05], [0, -0.28, 0.115], 0.034, 0.026).rod([0, -0.27, 0.11], [0, -0.45, 0.05], 0.026, 0.022);
      k.paint(dark, 0.95).round(0.062, 0.045, 0.1, 0.02, [0, -0.45, front ? -0.02 : 0.03]);
    }),
  };
}
/** The eye in the sky: a slim drone with a long wing. */
function droneBody(): THREE.BufferGeometry {
  const k = new Kit(); k.paint(0x8d9498, 0.5, 0.2).turned([[2.2, 0.05], [1.9, 0.3], [1.2, 0.36], [-1.4, 0.22], [-2.2, 0.1]], [0, 0, 0], 14, [1, 1, 1], [-H, 0, 0]).box(9, 0.07, 0.6, [0, 0.12, 0.1]); for (const s of [-1, 1]) k.box(0.05, 1, 0.5, [s * 0.45, 0.4, 2], [0, 0, -s * 0.7]); return k.build();
}

// ---- Lightning

const BOLT_TOP = 95, BOLT_LIFE = 0.55;
/** A jagged channel from the cloud to the ground, forking on the way. Different every time. */
function boltShape(): THREE.BufferGeometry {
  const k = new Kit(), kink = (n: number) => (Math.random() - 0.5) * n, step = 2.4;
  /** From one point toward another: a slow drift with sharp kinks on top, closing in on the target at the end. */
  const run = (from: [number, number, number], to: [number, number, number], width: number, forks: number) => {
    const n = Math.max(3, Math.round(Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]) / step)); let a = from, sx = 0, sz = 0;
    for (let i = 1; i <= n; i++) {
      const f = i / n, hold = Math.min(1, (1 - f) * 5); sx = sx * 0.8 + kink(2.6); sz = sz * 0.8 + kink(2.6);
      const b: [number, number, number] = [from[0] + (to[0] - from[0]) * f + sx * hold, from[1] + (to[1] - from[1]) * f + (i < n ? kink(1.4) : 0), from[2] + (to[2] - from[2]) * f + sz * hold], w = width * (1 - f * 0.45);
      k.rod(a, b, w, w * 0.8, 5); if (forks && i > 3 && i < n - 2 && Math.random() < 0.2) run(b, [b[0] + kink(26), b[1] - 6 - Math.random() * 16, b[2] + kink(26)], w * 0.45, forks - 1); a = b;
    }
  };
  run([kink(24), BOLT_TOP, kink(24)], [0, 0, 0], 0.13, 2); return k.build();
}

/** Vehicles, dogs, the drone overhead and lightning: everything a kill streak puts into the world. */
export class Machines {
  private mat: THREE.Material; private geo: { atv: THREE.BufferGeometry; bars: THREE.BufferGeometry; car: THREE.BufferGeometry; atvWheel: THREE.BufferGeometry; carWheel: THREE.BufferGeometry }; private dog = dogParts(); private legs = [this.dog.leg(true), this.dog.leg(false)];
  private parked = new Map<number, Still>(); private ridden = new Map<number, Ridden>(); private dogs = new Map<number, DogView>(); private flashes: Flash[] = [];
  private drone: THREE.Mesh; private droneLeft = 0; private t = 0; private glow = new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 6, 9), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
  private fire = new THREE.ConeGeometry(0.13, 0.9, 10, 1, true).rotateX(H).translate(0, 0, 0.45); private burn = Machines.flameOf(1.5, 0.32, 0.03, 0.75); private hot = Machines.flameOf(1.6, 1.1, 0.35, 0.8);
  constructor(private scene: THREE.Scene, pbr: boolean, private shadows: boolean) {
    this.mat = kitMaterial(pbr, 0.6); this.geo = { atv: atvBody(), bars: atvBars(), car: carBody(), atvWheel: wheel(0.3, 0.24, 18), carWheel: wheel(0.4, 0.26, 22) };
    this.drone = new THREE.Mesh(droneBody(), this.mat); this.drone.visible = false; scene.add(this.drone);
  }
  private static flameOf(r: number, g: number, b: number, opacity: number): THREE.MeshBasicMaterial { return new THREE.MeshBasicMaterial({ color: new THREE.Color(r, g, b), transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false }); }
  private mesh(g: THREE.BufferGeometry): THREE.Mesh { const m = new THREE.Mesh(g, this.mat); m.castShadow = this.shadows; m.receiveShadow = true; return m; }
  private build(kind: number): Rig {
    const root = new THREE.Group(), atv = kind === RIDE.atv, r = atv ? 0.3 : 0.4, wheels: Rig["wheels"] = []; root.rotation.order = "YXZ"; root.add(this.mesh(atv ? this.geo.atv : this.geo.car));
    for (const [z, front] of [[atv ? -0.56 : -1.1, true], [atv ? 0.55 : 1.08, false]] as const) for (const x of atv ? [-0.42, 0.42] : [-0.72, 0.72]) { const steer = new THREE.Group(), spin = this.mesh(atv ? this.geo.atvWheel : this.geo.carWheel); steer.position.set(x, r, z); steer.add(spin); root.add(steer); wheels.push({ spin, steer: front ? steer : null, radius: r }); }
    let bars: THREE.Object3D | null = null; if (atv) { bars = this.mesh(this.geo.bars); bars.position.set(0, 1.02, -0.3); root.add(bars); }
    const flame = new THREE.Group(); flame.position.set(0, atv ? 0.5 : 0.45, atv ? 0.85 : 1.6); for (const x of atv ? [0] : [-0.45, 0.45]) { const out = new THREE.Mesh(this.fire, this.burn), core = new THREE.Mesh(this.fire, this.hot); out.position.x = core.position.x = x; core.scale.set(0.5, 0.5, 0.6); flame.add(out, core); } flame.visible = false; root.add(flame); this.scene.add(root); return { root, wheels, bars, flame };
  }

  // ---- What the server says

  setParked(list: Parked[]): void { this.clear(); for (const v of list) this.park(v); }
  park(v: Parked): void { this.board(v.id); const rig = this.build(v.kind); rig.root.position.set(v.x, v.y, v.z); rig.root.rotation.y = v.yaw; this.parked.set(v.id, { rig, at: rig.root.position.clone(), to: rig.root.position.clone(), yaw: v.yaw, air: false, tumble: 0, moving: false }); }
  /** Knocked about: it goes there over the next frames. */
  roll([id, x, y, z, yaw, air]: RollRow): void { const p = this.parked.get(id); if (p) { p.to.set(x, y, z); p.yaw = yaw; p.air = air > 0; p.moving = true; } }
  board(id: number): void { const r = this.parked.get(id); if (r) { this.scene.remove(r.rig.root); this.parked.delete(id); } }
  setDogs(rows: DogRow[]): void {
    const now = new Set(rows.map((r) => r[0])); for (const [id, d] of this.dogs) if (!now.has(id)) { this.scene.remove(d.root); this.dogs.delete(id); }
    for (const [id, owner, x, y, z, yaw] of rows) { let d = this.dogs.get(id); if (!d) { d = this.newDog(owner); d.root.position.set(x, y, z); d.root.rotation.y = yaw; this.dogs.set(id, d); } d.to.set(x, y, z); d.yaw = yaw; }
  }
  private newDog(owner: number): DogView {
    const root = new THREE.Group(), head = this.mesh(this.dog.head), tail = this.mesh(this.dog.tail); root.add(this.mesh(this.dog.trunk), head, tail); head.position.set(0, 0.86, -0.47); tail.position.set(0, 0.62, 0.36);
    const legs = [[-0.085, -0.24, 0], [0.085, -0.24, 0], [-0.085, 0.26, 1], [0.085, 0.26, 1]].map(([x, z, g]) => { const m = this.mesh(this.legs[g!]!); m.position.set(x!, 0.47, z!); root.add(m); return m; });
    this.scene.add(root); return { root, legs, head, tail, to: new THREE.Vector3(), yaw: 0, phase: 0, owner };
  }
  /** Where the dogs are, for sound and the map. */
  *pack(): Generator<{ owner: number; pos: THREE.Vector3 }> { for (const d of this.dogs.values()) yield { owner: d.owner, pos: d.root.position }; }
  launchDrone(seconds: number): void { this.droneLeft = Math.max(this.droneLeft, seconds); }
  strike(p: Vec3): void { const mesh = new THREE.Mesh(boltShape(), this.glow); mesh.position.set(p.x, p.y, p.z); mesh.frustumCulled = false; this.scene.add(mesh); this.flashes.push({ mesh, t: BOLT_LIFE }); }

  // ---- Each frame

  /** Under somebody. Without a heading of their own, other people's vehicles point the way they travel. */
  ride(id: number, kind: number, x: number, y: number, z: number, look: number, dt: number, heading: number | null, how: { turbo: boolean; grounded: boolean } = { turbo: false, grounded: true }): number {
    let r = this.ridden.get(id); if (r && r.kind !== kind) { this.scene.remove(r.rig.root); r = undefined; }
    if (!r) { r = { rig: this.build(kind), kind, x, z, y, yaw: heading ?? look, seen: true, vy: 0, v: 0, squash: 0, bounce: 0 }; this.ridden.set(id, r); }
    const dx = x - r.x, dz = z - r.z, climb = y - r.y, moved = Math.hypot(dx, dz), before = r.yaw; r.x = x; r.y = y; r.z = z; r.seen = true;
    if (heading !== null) r.yaw = heading; else if (moved > 0.01 * Math.max(1, dt * 60)) { const way = Math.atan2(-dx, -dz), back = Math.cos(way - r.yaw) < 0; r.yaw = lerpAngle(r.yaw, back ? way + Math.PI : way, 1 - Math.exp(-12 * dt)); }
    const root = r.rig.root, along = -(dx * Math.sin(r.yaw) + dz * Math.cos(r.yaw)), turn = Math.atan2(Math.sin(r.yaw - before), Math.cos(r.yaw - before)) / Math.max(dt, 1e-3), steer = Math.max(-0.5, Math.min(0.5, turn * 0.22)) * (along < 0 ? -1 : 1), speed = moved / Math.max(dt, 1e-3);
    const soft = 1 - Math.exp(-8 * dt), step = Math.max(dt, 1e-3), vy = climb / step, v = along / step; // Nose up a slope or under power, leaning out of a turn
    if (vy - r.vy > 3) r.bounce += (vy - r.vy) * BODY.hit; const jerk = Math.max(-30, Math.min(30, (v - r.v) / step)); r.vy = vy; r.v += (v - r.v) * soft;
    for (let left = Math.min(dt, 0.1); left > 0; left -= 1 / 120) { const h = Math.min(left, 1 / 120); r.bounce += (-BODY.stiff * r.squash - BODY.damp * r.bounce) * h; r.squash = Math.max(-BODY.most, Math.min(BODY.most, r.squash + r.bounce * h)); }
    root.position.set(x, y + Math.sin(this.t * 31) * 0.004, z); root.scale.set(1 + r.squash * 0.4, 1 - r.squash, 1 + r.squash * 0.25); r.rig.flame.visible = how.turbo; r.rig.flame.scale.set(1, 1, 0.7 + Math.random() * 0.7);
    const slope = moved > 0.005 ? Math.max(-0.45, Math.min(0.45, Math.atan2(climb, along))) : 0;
    const nose = how.grounded ? jerk * BODY.lift * 0.4 + (how.turbo ? BODY.wheelie : 0) + slope : Math.max(-BODY.dip, Math.min(BODY.dip, vy * 0.06));
    root.rotation.set(root.rotation.x + (nose - root.rotation.x) * soft, r.yaw, root.rotation.z + (-turn * Math.max(-0.5 / BODY.roll / Math.max(1, Math.abs(turn)), Math.min(speed, 24)) * BODY.roll - root.rotation.z) * soft, "YXZ");
    if (how.grounded) root.position.y += Math.sin(Math.min(1, Math.abs(root.rotation.x - slope))) * (kind === RIDE.atv ? 0.55 : 1.08); // Up on one pair of wheels, not through the road
    for (const w of r.rig.wheels) { w.spin.rotation.x -= along / w.radius; if (w.steer) w.steer.rotation.y += (steer - w.steer.rotation.y) * (1 - Math.exp(-14 * dt)); } if (r.rig.bars) r.rig.bars.rotation.y = r.rig.wheels[0]!.steer!.rotation.y;
    return speed;
  }
  private lean = new THREE.Quaternion(); private level = new THREE.Quaternion();
  /** Tilts whoever drives along with the vehicle. Call it once both are placed. */
  carry(id: number, driver: THREE.Object3D): void {
    const r = this.ridden.get(id); if (!r) return; const { root } = r.rig; this.level.setFromAxisAngle(UP, r.yaw).invert(); this.lean.copy(root.quaternion).multiply(this.level);
    driver.quaternion.premultiply(this.lean); driver.position.copy(root.position);
  }
  update(dt: number, eye: Vec3): void {
    for (const p of this.parked.values()) if (p.moving) this.glide(p, dt);
    for (const { rig: { root } } of this.parked.values()) root.visible = Math.hypot(root.position.x - eye.x, root.position.z - eye.z) < PARKED_SEEN;
    this.t += dt; for (const [id, r] of this.ridden) { if (!r.seen) { this.scene.remove(r.rig.root); this.ridden.delete(id); } r.seen = false; }
    for (const d of this.dogs.values()) this.animate(d, dt);
    this.droneLeft -= dt; this.drone.visible = this.droneLeft > 0; if (this.drone.visible) { const a = this.t * 0.22; this.drone.position.set(Math.cos(a) * 85, 78, Math.sin(a) * 85); this.drone.rotation.set(0, -a + Math.PI, 0.3); }
    for (const f of this.flashes) { f.t -= dt; f.mesh.visible = f.t > 0 && (f.t > BOLT_LIFE * 0.7 || Math.sin(f.t * 90) > 0); if (f.t <= 0) { this.scene.remove(f.mesh); f.mesh.geometry.dispose(); } }
    this.flashes = this.flashes.filter((f) => f.t > 0);
  }
  /** Smoothly after what the server says, over and over in the air, and back on its wheels in the end. */
  private glide(p: Still, dt: number): void {
    const { root, wheels } = p.rig, at = p.at, k = 1 - Math.exp(-16 * dt), bx = p.at.x, bz = p.at.z;
    if (at.distanceTo(p.to) > TUMBLE.jump) at.copy(p.to); else at.lerp(p.to, k);
    const dx = at.x - bx, dz = at.z - bz, yaw = lerpAngle(root.rotation.y, p.yaw, k), along = -(dx * Math.sin(yaw) + dz * Math.cos(yaw)), speed = Math.hypot(dx, dz) / Math.max(dt, 1e-3);
    const flat = Math.round(p.tumble / (Math.PI * 2)) * Math.PI * 2; p.tumble = p.air ? p.tumble - Math.sign(along || 1) * Math.min(TUMBLE.most, speed * TUMBLE.rate) * dt : flat + (p.tumble - flat) * Math.exp(-TUMBLE.settle * dt);
    for (const w of wheels) w.spin.rotation.x -= along / w.radius; if (!p.air && at.distanceTo(p.to) < 0.01 && Math.abs(p.tumble - flat) < 0.01 && Math.abs(yaw - p.yaw) < 0.01) { p.tumble = 0; p.moving = false; }
    root.rotation.set(p.tumble, yaw, 0, "YXZ"); root.position.copy(at).add(this.pivot(p.tumble, yaw));
  }
  private off = new THREE.Vector3();
  /** Turning about the middle and not about the ground moves the foot of a vehicle this far. */
  private pivot(tumble: number, yaw: number): THREE.Vector3 { const back = -Math.sin(tumble) * TUMBLE.mid; return this.off.set(Math.sin(yaw) * back, (1 - Math.cos(tumble)) * TUMBLE.mid, Math.cos(yaw) * back); }
  private animate(d: DogView, dt: number): void {
    const p = d.root.position, k = 1 - Math.exp(-13 * dt), bx = p.x, bz = p.z; if (p.distanceTo(d.to) > 6) p.copy(d.to); else p.lerp(d.to, k); d.root.rotation.y = lerpAngle(d.root.rotation.y, d.yaw, 1 - Math.exp(-9 * dt));
    const speed = Math.hypot(p.x - bx, p.z - bz) / Math.max(dt, 1e-3), run = Math.min(1, speed / 6); d.phase += dt * (3 + speed * 1.55); const w = d.phase * 2;
    // A gallop: the front pair and the back pair swing together, a little apart, and the back flexes between them
    d.legs.forEach((l, i) => { const back = i > 1; l.rotation.x = Math.sin(w + (back ? Math.PI * 0.85 : 0) + (i % 2) * 0.45) * 0.85 * run; }); d.root.rotation.x = Math.sin(w + 0.6) * 0.07 * run; p.y += Math.max(0, Math.sin(w)) * 0.05 * run;
    d.head.rotation.x = -0.1 + Math.sin(w + 1) * 0.1 * run; d.tail.rotation.x = 0.65 + run * 0.65; d.tail.rotation.z = Math.sin(this.t * 9) * 0.3 * (1 - run * 0.7);
  }
  clear(): void {
    for (const r of [...this.parked.values(), ...this.ridden.values()].map((q) => q.rig)) this.scene.remove(r.root); for (const d of this.dogs.values()) this.scene.remove(d.root); for (const f of this.flashes) { this.scene.remove(f.mesh); f.mesh.geometry.dispose(); }
    this.parked.clear(); this.ridden.clear(); this.dogs.clear(); this.flashes = []; this.droneLeft = 0; this.drone.visible = false;
  }
}
