import * as THREE from "three";
import { mulberry, type GameMap, type WorldPhysics } from "@winkit/shared";

/*
 * Grass and rubble. Purely visual and ankle high, so it never hides anyone, and it is drawn in two
 * instanced calls. Low quality leaves it out.
 */
export function tuft(blades: number, rnd: () => number) {
  const pos: number[] = [], col: number[] = [], nor: number[] = [];
  for (let i = 0; i < blades; i++) {
    const a = rnd() * 6.283, r = rnd() * 0.09, h = 0.07 + rnd() * 0.13, w = 0.005 + rnd() * 0.005, lean = 0.03 + rnd() * 0.08, x = Math.cos(a) * r, z = Math.sin(a) * r, t = a + (rnd() - 0.5) * 2, px = -Math.sin(t) * w, pz = Math.cos(t) * w, dx = Math.cos(t) * lean, dz = Math.sin(t) * lean, dry = rnd();
    const base = [0.1 + dry * 0.05, 0.115, 0.045], tip = [0.33 + dry * 0.32, 0.38 + dry * 0.14, 0.14 + dry * 0.08];
    const mx = x + dx * 0.35, my = h * 0.6, mz = z + dz * 0.35, tri = [[x - px, 0, z - pz, base], [x + px, 0, z + pz, base], [mx + px * 0.7, my, mz + pz * 0.7, tip], [x - px, 0, z - pz, base], [mx + px * 0.7, my, mz + pz * 0.7, tip], [mx - px * 0.7, my, mz - pz * 0.7, tip], [mx - px * 0.7, my, mz - pz * 0.7, tip], [mx + px * 0.7, my, mz + pz * 0.7, tip], [x + dx, h, z + dz, tip]] as [number, number, number, number[]][];
    for (const [X, Y, Z, c] of tri) { pos.push(X, Y, Z); col.push(...c); nor.push(0, 1, 0); }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3)); g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3)); return g;
}
export function addScenery(group: THREE.Group, map: GameMap, phys: WorldPhysics, density: number) {
  if (!density) return;
  const rnd = mulberry(77), m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), p = new THREE.Vector3(), s = new THREE.Vector3(), c = new THREE.Color();
  /** Bare, open dirt only: not on roads, floors, or inside anything. */
  const free = (x: number, z: number) => { if (phys.rayDistance(x, 0.3, z, 0, 1, 0, 12) >= 0) return false; const d = phys.castShot(x, 2.4, z, 0, -1, 0, 3); return d && d.material === 3 && Math.abs(d.distance - 2.4) < 0.05; };
  const spots: [number, number, number][] = [], stones: [number, number, number][] = [];
  const patches = Array.from({ length: 190 }, () => [(rnd() * 2 - 1) * map.bounds.x, (rnd() * 2 - 1) * map.bounds.z, 0.25 + rnd() * 1.1] as const);
  const want = Math.round(2400 * density), wantStones = Math.round(900 * density);
  for (let i = 0; i < want * 4 && spots.length < want; i++) {
    let x: number, z: number;
    if (i % 3 === 0) { // Growing along the foot of walls and cover
      const b = map.boxes[Math.floor(rnd() * map.boxes.length)]!; if (b.y - b.sy / 2 > 0.1) continue; const side = Math.floor(rnd() * 4), off = 0.05 + rnd() * 0.16, u = rnd() - 0.5, lx = side < 2 ? u * b.sx : (side === 2 ? 1 : -1) * (b.sx / 2 + off), lz = side < 2 ? (side ? 1 : -1) * (b.sz / 2 + off) : u * b.sz, cy = Math.cos(b.yaw), sy = Math.sin(b.yaw); x = b.x + lx * cy + lz * sy; z = b.z - lx * sy + lz * cy;
    } else { const t = patches[Math.floor(rnd() * patches.length)]!, a = rnd() * 6.283, r = Math.sqrt(rnd()) * t[2]; x = t[0] + Math.cos(a) * r; z = t[1] + Math.sin(a) * r; }
    if (Math.abs(x) < map.bounds.x && Math.abs(z) < map.bounds.z && free(x, z)) spots.push([x, z, 0.6 + rnd() * 0.75]);
  }
  for (let i = 0; i < wantStones * 3 && stones.length < wantStones; i++) { const x = (rnd() * 2 - 1) * map.bounds.x, z = (rnd() * 2 - 1) * map.bounds.z; if (free(x, z)) stones.push([x, z, 0.012 + rnd() ** 4 * 0.055]); }
  // One mesh per quarter of the map, so what is behind you is not drawn.
  const quarters = <T extends [number, number, number]>(list: T[]) => [0, 1, 2, 3].map((k) => list.filter(([x, z]) => (x > 0 ? 1 : 0) + (z > 0 ? 2 : 0) === k));
  const grass = tuft(9, rnd), gm = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }), rock = new THREE.IcosahedronGeometry(1, 0), rm = new THREE.MeshLambertMaterial({ flatShading: true });
  const put = (geo: THREE.BufferGeometry, mat: THREE.Material, list: [number, number, number][], stone: boolean) => {
    if (!list.length) return; const i = new THREE.InstancedMesh(geo, mat, list.length); i.receiveShadow = true;
    list.forEach(([x, z, k], n) => { e.set(stone ? rnd() * 3 : 0, rnd() * 6.283, 0); q.setFromEuler(e); p.set(x, stone ? k * 0.25 : 0, z); s.set(k * (stone ? 0.8 + rnd() * 0.7 : 1), k * (stone ? 0.55 + rnd() * 0.4 : 0.8 + rnd() * 0.5), k); i.setMatrixAt(n, m.compose(p, q, s)); const t = 0.7 + rnd() * 0.5; i.setColorAt(n, stone ? c.setRGB(0.3 * t, 0.27 * t, 0.22 * t) : c.setRGB(t, t, t)); });
    i.computeBoundingSphere(); group.add(i);
  };
  for (const l of quarters(spots)) put(grass, gm, l, false); for (const l of quarters(stones)) put(rock, rm, l, true);
}
