import * as THREE from "three";
import { CABIN } from "@winkit/shared";
import type { Quality } from "../settings";
import { PALE } from "./brand";
import { Kit, kitMaterial } from "./kit";

/* The plane from the inside: a hold with real holes for windows and the ramp down. Drawn in place of the hull while I stand in it. */

const WALL = 1.5, TOP = 2.5, SHOULDER = { x: 0.95, y: 2.02 } as const, FRONT = -5.95, BACK = 5.7, LONG = BACK - FRONT, MID = (BACK + FRONT) / 2;
/** Windows: middle of each along the hold, their width, and where they begin and end over the floor. */
const PANES = [-4.35, -2.4, -0.45, 1.5, 3.45] as const, PANE = { w: 1.15, low: 1.12, high: 1.78 } as const;
const PAINT = 0x6d776c, TRIM = 0x3d453e, FLOOR = 0x4a4d49, WEB = 0xa8412a, YELLOW = 0xe2b53a, STEEL = 0x8d9292;
const STEEP = Math.atan(CABIN.slope), RAMP = -(CABIN.end - CABIN.sill) / Math.cos(STEEP);

function side(k: Kit, s: number): void {
  k.paint(PAINT, 0.7, 0.15).box(0.08, PANE.low, LONG, [s * (WALL + 0.04), PANE.low / 2, MID]).box(0.08, SHOULDER.y - PANE.high, LONG, [s * (WALL + 0.04), (SHOULDER.y + PANE.high) / 2, MID]);
  const dx = WALL - SHOULDER.x, dy = TOP - SHOULDER.y; k.box(Math.hypot(dx, dy) + 0.06, 0.07, LONG, [s * (WALL - dx / 2 + 0.02), SHOULDER.y + dy / 2 + 0.02, MID], [0, 0, -s * Math.atan2(dy, dx)]);
  const ends = [FRONT, ...PANES.flatMap((z) => [z - PANE.w / 2, z + PANE.w / 2]), BACK]; for (let i = 0; i < ends.length; i += 2) { const a = ends[i]!, b = ends[i + 1]!; k.box(0.08, PANE.high - PANE.low, b - a, [s * (WALL + 0.04), (PANE.low + PANE.high) / 2, (a + b) / 2]); }
  k.paint(TRIM, 0.6, 0.3); for (const z of PANES) { for (const y of [PANE.low, PANE.high]) k.box(0.1, 0.045, PANE.w + 0.08, [s * (WALL - 0.01), y, z]); for (const e of [-1, 1]) k.box(0.1, PANE.high - PANE.low, 0.045, [s * (WALL - 0.01), (PANE.low + PANE.high) / 2, z + e * PANE.w / 2]); }
  for (const z of ribs) { k.box(0.09, SHOULDER.y, 0.1, [s * (WALL - 0.03), SHOULDER.y / 2, z]); k.box(Math.hypot(dx, dy), 0.08, 0.1, [s * (WALL - dx / 2 - 0.02), SHOULDER.y + dy / 2 - 0.03, z], [0, 0, -s * Math.atan2(dy, dx)]); }
  // Seats of red webbing, folded up against the wall
  for (const z of PANES) { k.paint(WEB, 0.95, 0, 0.75); for (const e of [-0.29, 0.29]) k.round(0.05, 0.52, 0.48, 0.02, [s * (WALL - 0.06), 0.7, z + e]).round(0.07, 0.34, 0.48, 0.03, [s * (WALL - 0.11), 0.42, z + e], [0, 0, s * 0.12]); k.paint(STEEL, 0.4, 0.7).cyl(0.018, 0.018, 1.25, [s * (WALL - 0.08), 0.98, z], [Math.PI / 2, 0, 0], 8); }
  // The cable nobody has a parachute to hook to
  k.paint(STEEL, 0.4, 0.8).cyl(0.012, 0.012, LONG - 0.3, [s * 0.78, 2.28, MID], [Math.PI / 2, 0, 0], 6); k.paint(YELLOW, 0.8, 0, 0.75); for (let i = 0; i < 6; i++) k.box(0.02, 0.24, 0.05, [s * 0.78, 2.16, -4.6 + i * 1.75], [0.06 * ((i % 3) - 1), 0, 0.08 * ((i % 2) * 2 - 1)]);
  // Edge of the ramp, and the ram that holds it
  k.paint(YELLOW, 0.6, 0.1).box(0.1, 0.16, RAMP, [s * 1.27, slab(0.08).y, slab(0.08).z], [STEEP, 0, 0]); k.paint(STEEL, 0.35, 0.8).rod([s * 1.36, 1.9, 5.75], [s * 1.33, -0.55, 7.6], 0.04, 0.055);
}
const ribs = [FRONT + 0.1, -3.375, -1.425, 0.525, 2.475, 4.5, BACK - 0.05] as const;
/** Middle of the ramp, `up` metres off its surface. */
const slab = (up: number): { y: number; z: number } => ({ y: (CABIN.sill - CABIN.end) * -CABIN.slope / 2 + up * Math.cos(STEEP), z: -(CABIN.sill + CABIN.end) / 2 + up * Math.sin(STEEP) });

/** Something somebody strapped down by the cockpit door. */
function duck(k: Kit): void { const x = 1.05, z = -5.45; k.paint(0xf4c62a, 0.45).ball(0.3, [x, 0.3, z], [1, 0.8, 1.15]).ball(0.19, [x, 0.68, z + 0.12]).paint(0xe8761f, 0.5).round(0.13, 0.05, 0.14, 0.02, [x, 0.65, z + 0.33]).paint(0x141414, 0.3).ball(0.026, [x - 0.09, 0.73, z + 0.26]).ball(0.026, [x + 0.09, 0.73, z + 0.26]).paint(WEB, 0.9, 0, 0.75).box(0.66, 0.05, 0.06, [x, 0.55, z - 0.12], [0.2, 0, 0]); }

function hold(outside: (k: Kit) => void): THREE.BufferGeometry {
  const k = new Kit(); k.corner = 1; const sill = -CABIN.sill;
  k.paint(FLOOR, 0.75, 0.35).box(WALL * 2, 0.08, sill - FRONT, [0, -0.04, (sill + FRONT) / 2]).box(2.6, 0.08, RAMP, [0, slab(-0.04).y, slab(-0.04).z], [STEEP, 0, 0]);
  k.paint(PALE_HEX, 0.8); for (let i = 1; i < 6; i++) { const z = sill + ((-CABIN.end - sill) * i) / 6; k.box(2.2, 0.025, 0.07, [0, -(z - sill) * CABIN.slope + 0.012, z], [STEEP, 0, 0]); }
  k.paint(YELLOW, 0.7); for (const x of [-0.62, 0.62]) k.box(0.05, 0.006, sill - FRONT - 0.8, [x, 0.003, (sill + FRONT) / 2 + 0.2]);
  k.paint(PAINT, 0.7, 0.15).box(SHOULDER.x * 2 + 0.05, 0.07, LONG, [0, TOP + 0.03, MID]); k.paint(TRIM, 0.6, 0.3); for (const z of ribs) k.box(SHOULDER.x * 2, 0.09, 0.1, [0, TOP - 0.03, z]);
  // The wall to the cockpit, with a door nobody opens
  k.paint(PAINT, 0.7, 0.15).box(WALL * 2, TOP, 0.08, [0, TOP / 2, FRONT]).paint(TRIM, 0.55, 0.3).round(0.86, 1.86, 0.06, 0.03, [0, 0.95, FRONT + 0.06]).paint(STEEL, 0.3, 0.8).ball(0.04, [0.32, 0.95, FRONT + 0.12]);
  for (const s of [-1, 1]) side(k, s); duck(k); outside(k);
  // The tail, carried high over the ramp
  k.paint(HULL, 0.5, 0.3).rod([0, 3.05, 4.6], [0, 2.75, 10.2], 0.55, 0.16, 14).round(8.4, 0.2, 1.7, 0.09, [0, 2.8, 9.4]).round(0.24, 3.2, 2.3, 0.1, [0, 4.3, 9], [-0.32, 0, 0]); return k.build();
}
const HULL = 0x59635a, PALE_HEX = 0xd9d3c2;

function plate(text: string, w: number, at: readonly [number, number, number], turned: boolean): THREE.Mesh {
  const cv = document.createElement("canvas"); cv.width = 512; cv.height = 96; const c = cv.getContext("2d")!; c.fillStyle = "#23281f"; c.fillRect(0, 0, 512, 96); c.fillStyle = PALE; c.font = "700 54px Barlow, 'Arial Narrow', sans-serif"; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText(text, 256, 51, 480);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; const m = new THREE.Mesh(new THREE.PlaneGeometry(w, w * 96 / 512), new THREE.MeshLambertMaterial({ map: t })); m.position.set(...at); if (turned) m.rotation.y = Math.PI; return m;
}

export class Cabin {
  readonly root = new THREE.Group(); private lamp: THREE.MeshBasicMaterial;
  constructor(q: Quality, outside: (k: Kit) => void) {
    const body = new THREE.Mesh(hold(outside), kitMaterial(q.pbr, 0)); this.lamp = new THREE.MeshBasicMaterial({ color: 0x39ff6a });
    const lamps = [-1, 1].map((s) => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.06, 10, 8), this.lamp); m.position.set(s * 1.02, 2.2, BACK - 0.14); return m; });
    const strips = new THREE.InstancedMesh(new THREE.BoxGeometry(0.16, 0.03, 0.9), new THREE.MeshBasicMaterial({ color: 0xffe2b0 }), 3); [-3.4, -0.45, 2.5].forEach((z, i) => strips.setMatrixAt(i, new THREE.Matrix4().makeTranslation(0, TOP - 0.03, z)));
    this.root.add(body, strips, ...lamps, plate("NO PARACHUTES. SORRY", 1.7, [0, 2.3, BACK - 0.11], true), plate("PILOT ASLEEP. DO NOT KNOCK", 1.3, [0, 2.1, FRONT + 0.1], false));
    this.root.visible = false; this.root.traverse((o) => { o.frustumCulled = false; }); this.root.matrixAutoUpdate = false;
  }
  /** `at` is where the plane is, or null when I am not in it. The lamps flash red once the pilot loses patience. */
  show(at: THREE.Matrix4 | null, tipped: boolean, now: number): void {
    this.root.visible = !!at; if (!at) return; this.root.matrix.copy(at); this.root.matrixWorldNeedsUpdate = true; this.lamp.color.setHex(!tipped ? 0x39ff6a : now % 0.4 < 0.2 ? 0xff2a18 : 0x3a0a06);
  }
}
