import * as THREE from "three";
import { FL, PLANES, mulberry, type EntitySample } from "@winkit/shared";
import { ISLAND, LANES, boarder, planeOnIsland, shotAt } from "../boarding";
import type { PlayerRow } from "../net";
import type { Quality } from "../settings";
import { PALE, lettering } from "./brand";
import type { Effects } from "./effects";
import { Kit, kitMaterial } from "./kit";
import type { Pose } from "./planes";
import { Soldier } from "./soldier";
import { waterMaterial } from "./water";

/* Winkit Island, where a match begins: sand, five runways, a hangar with the name on it, and the sea all round. Built once, drawn only during the countdown. */
const SIZE = { x: 132, z: 205 } as const, STRIP = { wide: 13, from: 14, to: -168 } as const, FEWER = 4;
const hash = (a: number, b: number): number => { const s = Math.sin(a * 91.7 + b * 317.3) * 43758.5453; return s - Math.floor(s); };

/** Grass in the middle, then sand, sloping into the water. */
function ground(): THREE.BufferGeometry {
  const rings = 26, n = 96, pos: number[] = [], col: number[] = [], idx: number[] = [], c = new THREE.Color(), grass = new THREE.Color(0x66703a), dry = new THREE.Color(0x8a8450), sand = new THREE.Color(0xd9c08c), wet = new THREE.Color(0x9c8558);
  for (let r = 0; r <= rings; r++) for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2, k = r / rings, coast = 1 + 0.07 * Math.sin(a * 3 + 1) + 0.045 * Math.sin(a * 7 + 2) + 0.02 * Math.sin(a * 17), edge = Math.max(0, k - 0.86) / 0.14;
    pos.push(Math.cos(a) * SIZE.x * k * coast, -5 * edge * edge, Math.sin(a) * SIZE.z * k * coast); const h = hash(i, r);
    c.copy(grass).lerp(dry, h * 0.8).lerp(sand, THREE.MathUtils.smoothstep(k + (h - 0.5) * 0.08, 0.72, 0.86)).lerp(wet, THREE.MathUtils.smoothstep(k, 0.92, 0.96)).multiplyScalar(0.9 + 0.2 * h); col.push(c.r, c.g, c.b);
    if (r < rings) { const p = r * n + i, q = r * n + ((i + 1) % n); idx.push(p, q, p + n, q, q + n, p + n); }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx); g.computeVertexNormals(); return g;
}
/** Tarmac and the paint on it, flat on the ground. */
function tarmac(): THREE.BufferGeometry {
  const pos: number[] = [], col: number[] = [], c = new THREE.Color(), quad = (x0: number, x1: number, z0: number, z1: number, y: number, hex: number): void => { c.setHex(hex); for (const [x, z] of [[x0, z0], [x0, z1], [x1, z1], [x0, z0], [x1, z1], [x1, z0]] as const) { pos.push(x, y, z); const k = 0.94 + 0.1 * hash(x, z); col.push(c.r * k, c.g * k, c.b * k); } };
  const half = 2 * LANES.apart + 16; for (let x = -half; x < half; x += 7.8) for (let z = -12; z < 34; z += 7.7) quad(x, Math.min(half, x + 7.7), z, z + 7.6, 0.03, hash(x, z) > 0.5 ? 0x6d6e6a : 0x747570);
  for (let i = 0; i < PLANES.count; i++) {
    const x = (i - (PLANES.count - 1) / 2) * LANES.apart, w = STRIP.wide / 2; for (let z = STRIP.from; z > STRIP.to; z -= 26) quad(x - w, x + w, z - 26, z, 0.05, hash(i, z) > 0.5 ? 0x3b3d3e : 0x404243);
    for (let z = -46; z > STRIP.to; z -= 9) quad(x - 0.18, x + 0.18, z - 4.5, z, 0.07, 0xd9d5c6); for (const s of [-1, 1]) quad(x + s * (w - 0.5) - 0.12, x + s * (w - 0.5) + 0.12, STRIP.to, -14, 0.07, 0xd9d5c6);
    for (let k = -3; k <= 3; k++) quad(x + k * 1.5 - 0.45, x + k * 1.5 + 0.45, -22, -15, 0.07, 0xd9d5c6); for (const s of [-1, 1]) quad(x + s * 1.35 - 0.05, x + s * 1.35 + 0.05, LANES.foot + 1, 25, 0.07, 0xd6a02c);
  }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3)); g.computeVertexNormals(); return g;
}
function palm(k: Kit, x: number, z: number, tall: number, R: () => number): void {
  const bend = (R() - 0.5) * 2.4, a = R() * 6.28, at = (t: number): [number, number, number] => [x + Math.cos(a) * bend * t * t, tall * t - 0.2, z + Math.sin(a) * bend * t * t];
  k.paint(0x7a6248, 0.95, 0, 0.75); for (let i = 0; i < 5; i++) k.rod(at(i / 5), at((i + 1) / 5), 0.22 - i * 0.022, 0.2 - i * 0.022, 7); const top = at(1);
  for (let i = 0; i < 9; i++) { const b = (i / 9) * 6.283 + R() * 0.4, l = 2.3 + R() * 0.8; k.paint(i % 2 ? 0x4f6b2c : 0x5e7a34, 0.9, 0, 0.75); let p = top; for (let j = 1; j <= 3; j++) { const t = j / 3, q: [number, number, number] = [top[0] + Math.cos(b) * l * t, top[1] + 0.55 * Math.sin(t * 2.4) - t * t * 1.1, top[2] + Math.sin(b) * l * t]; k.box(0.62 * (1.15 - t * 0.75), 0.03, l / 3 + 0.12, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2], [-Math.atan2(q[1] - p[1], l / 3) * Math.sin(b), Math.PI / 2 - b, 0]); p = q; } }
}
/** Hangar, tower, crates, fuel and palms. */
function buildings(): THREE.BufferGeometry {
  const k = new Kit(), R = mulberry(12), H = Math.PI / 2; k.corner = 1;
  k.paint(0x7e8478, 0.7, 0.3).add(new THREE.CylinderGeometry(17, 17, 26, 28, 1, false, 0, Math.PI), [0, 3, 56], [H, 0, H]).box(34, 3.2, 26, [0, 1.5, 56]).paint(0x23282a, 0.8).box(22, 9.5, 0.3, [0, 4.6, 42.95]).paint(0x9a3f27, 0.6, 0.2).box(23.4, 1, 0.6, [0, 9.8, 42.9]).box(0.9, 10, 0.6, [-11.4, 4.9, 42.9]).box(0.9, 10, 0.6, [11.4, 4.9, 42.9]);
  k.paint(0x8f958a, 0.7, 0.3); for (let i = 0; i < 7; i++) k.add(new THREE.TorusGeometry(17.08, 0.16, 5, 24, Math.PI), [0, 3, 44 + i * 4]);
  k.paint(0xb9b2a0, 0.9).box(5, 13, 5, [58, 6.5, 48]).paint(0x9a3f27, 0.6, 0.2).box(7.6, 0.5, 7.6, [58, 13.2, 48]).paint(0x18252b, 0.12, 0.6).box(6.6, 2.6, 6.6, [58, 14.7, 48]).paint(0xb9b2a0, 0.9).box(7.8, 0.4, 7.8, [58, 16.2, 48]).paint(0x5b6063, 0.5, 0.7).cyl(0.06, 0.09, 6, [58, 19.3, 48], undefined, 6);
  for (let i = 0; i < 26; i++) { const x = (i % 2 ? 1 : -1) * (21 + R() * 30), z = 37 + R() * 7, s = 1.1 + R() * 0.9; k.paint([0x5b6238, 0x7a5c38, 0x9a3f27, 0x4a5358][i % 4]!, 0.8, 0.1).box(s * 1.4, s, s, [x, s / 2, z], [0, R() * 0.5, 0]); }
  for (let i = 0; i < 9; i++) k.paint(i % 3 ? 0x4c5a3a : 0x9a3f27, 0.5, 0.4).cyl(0.42, 0.42, 1.2, [-46 + (i % 5) * 1, 0.6, 31 + Math.floor(i / 5) * 1], undefined, 12);
  for (let i = 0; i < 46; i++) { const a = R() * Math.PI * 2, x = Math.cos(a) * SIZE.x * (0.7 + R() * 0.1), z = Math.sin(a) * SIZE.z * (0.7 + R() * 0.1); if (z < 30 && Math.abs(x) < 84) continue; palm(k, x, z, 6 + R() * 4.5, R); } for (let i = 0; i < 15; i++) palm(k, (i % 2 ? 1 : -1) * (87 + R() * 9), 12 - i * 9, 6 + R() * 4, R);
  return k.build();
}
/** The name over the hangar door and, large, across the runways. */
function names(): THREE.BufferGeometry {
  const pos: number[] = [], uv: number[] = [], put = (at: (u: number, v: number) => [number, number, number]): void => { for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]] as const) { pos.push(...at(u, v)); uv.push(u, v); } };
  put((u, v) => [9 - 18 * u, 11 + 4.5 * v, 42.8]); for (const s of [-1, 1]) put((u, v) => [s * LANES.apart / 2 + (0.5 - u) * 13, 0.08, -50 - v * -3.4]);
  for (const s of [-1.5, 1.5]) put((u, v) => [s * LANES.apart + (u - 0.5) * 14, 0.08, 1 - v * 3.5]);
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.computeVertexNormals(); return g;
}

interface Runner { soldier: Soldier; pose: EntitySample; plane: number; seat: number }

export class Island {
  private group = new THREE.Group(); private runners: Runner[] = [];
  constructor(private scene: THREE.Scene, private q: Quality) {
    const flat = (g: THREE.BufferGeometry, m: THREE.Material): void => { const o = new THREE.Mesh(g, m); o.receiveShadow = true; this.group.add(o); }, paint = (): THREE.MeshLambertMaterial => new THREE.MeshLambertMaterial({ vertexColors: true });
    flat(ground(), paint()); flat(tarmac(), paint()); flat(names(), new THREE.MeshLambertMaterial({ map: lettering(), color: PALE, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 }));
    const b = new THREE.Mesh(buildings(), kitMaterial(q.pbr, 0)); b.castShadow = b.receiveShadow = true; this.group.add(b); const sea = new THREE.Mesh(new THREE.CircleGeometry(1000, 48).rotateX(-Math.PI / 2), waterMaterial(0, 0x12434f, 0x2f7f82)); sea.position.y = -1.3; this.group.add(sea);
    this.group.position.set(ISLAND.x, 0, ISLAND.z); this.group.visible = false; scene.add(this.group);
  }
  get active(): boolean { return this.group.visible; }
  /** Puts the people of this match in line, ten to a plane, you behind the middle one. */
  open(rows: readonly PlayerRow[], me: number): void {
    this.close(); this.group.visible = true; const all = [...rows].filter((p) => p.connected).sort((a, b) => Number(b.id === me) - Number(a.id === me) || a.id - b.id), step = this.q.pbr ? 1 : FEWER, order = [2, 1, 3, 0, 4];
    all.slice(0, PLANES.count * PLANES.seats).forEach((p, k) => {
      const plane = order[k % PLANES.count]!, seat = Math.floor(k / PLANES.count); if (seat % step && plane !== 2) return;
      const soldier = new Soldier(this.q.pbr, p.weapon); soldier.setDistance(plane === 2 ? 0 : 100); this.scene.add(soldier.root); this.runners.push({ soldier, plane, seat, pose: { id: p.id, flags: FL.grounded, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, eye: 1.64, weapon: p.weapon, size: 1 } });
    });
  }
  close(): void { this.group.visible = false; for (const r of this.runners) { this.scene.remove(r.soldier.root); r.soldier.mesh.skeleton.dispose(); (r.soldier.mesh.material as THREE.Material).dispose(); } this.runners = []; }
  /** Everything as it is `t` seconds into the countdown. Gives back where the planes are. */
  update(t: number, dt: number, fx: Effects): Pose[] {
    for (const r of this.runners) { const b = boarder(r.plane, r.seat, t); r.soldier.root.visible = !b.aboard; if (b.aboard) continue; r.pose = { ...r.pose, x: b.x, y: b.y, z: b.z, flags: FL.grounded | (b.running ? FL.sprint : 0) }; r.soldier.update(r.pose, dt); }
    return Array.from({ length: PLANES.count }, (_, i) => {
      const p = planeOnIsland(i, t); if (p.rolling > -1.4 && p.y < LANES.floor + 1.5 && Math.random() < dt * 34) fx.wash({ x: p.x + (Math.random() - 0.5) * 9, y: 0.2, z: p.z + 5 + Math.random() * 5 });
      const shiver = p.rolling > -1.4 && p.y <= LANES.floor ? Math.sin(t * 61 + i) * 0.012 : 0; return { x: p.x, y: p.y + shiver, z: p.z, yaw: 0, pitch: p.pitch, roll: 0, high: false };
    });
  }
  camera(cam: THREE.PerspectiveCamera, t: number): void { const s = shotAt(t); cam.position.set(...s.from); cam.up.set(0, 1, 0); cam.lookAt(...s.to); cam.updateMatrixWorld(); }
  fov(t: number): number { return shotAt(t).fov; }
}
