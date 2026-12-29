import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { BRIDGE, CANYON, FACES, LEAN, RIVER, cableAt, cableLine, mulberry, rimAt, riverAt, type GameMap } from "@winkit/shared";
import { fallMaterial, waterMaterial } from "./water";

/*
 * What the canyon looks like. The rock follows the boxes people walk on to within a hand's breadth, so nobody
 * floats or sinks; it is cut into lengths along the river so that only those in view are drawn. Beyond the south
 * edge of the map it goes on, coarser, until the haze takes it.
 */
/** How far the canyon can be seen past the south edge, metres per length of rock, and per row of points in it. */
export const BEYOND = 134;
const CHUNK = 37, ROW = 1.35, FAR_ROW = 6;
/** Rock colours from the rim down, by height; between them the layers of the stone. */
const LAYERS: readonly (readonly [number, number])[] = [[0, 0xb98a5c], [-1.6, 0xd8a878], [-3.4, 0xb5673f], [-5.4, 0xcf8a5a], [-8, 0xa4532f], [-10.5, 0xdcae82], [-12.4, 0xb8653c], [-15.5, 0x9a4c2e], [-18, 0xc98d62], [-21, 0x8e4a31], [-24, 0xa9714e], [-26, 0x9c7a58]];
const TONES = LAYERS.map(([y, c]) => [y, new THREE.Color(c)] as const);

const hash = (a: number, b: number): number => { const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return s - Math.floor(s); };
function noise(x: number, y: number): number { const i = Math.floor(x), j = Math.floor(y), f = x - i, g = y - j, u = f * f * (3 - 2 * f), v = g * g * (3 - 2 * g), a = hash(i, j), b = hash(i + 1, j), c = hash(i, j + 1), d = hash(i + 1, j + 1); return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v; }
function tone(y: number, z: number, out: THREE.Color): THREE.Color {
  const h = y + (noise(z * 0.05, 3) - 0.5) * 1.6; let k = 0; while (k < TONES.length - 2 && h < TONES[k + 1]![0]) k++;
  const [y0, a] = TONES[k]!, [y1, b] = TONES[k + 1]!, t = Math.min(1, Math.max(0, (y0 - h) / (y0 - y1))); return out.copy(a).lerp(b, t < 0.75 ? 0 : (t - 0.75) * 4).multiplyScalar(0.86 + 0.28 * noise(z * 0.3, h * 2.6));
}
/** One point of the profile: metres in from the rim, height, how rough it may be, and how much sky it sees. */
interface Knot { inset: number; y: number; rough: number; sky: number }
/** From the flat ground behind the rim down to the middle of the floor. */
function profile(): Knot[] {
  const out: Knot[] = [{ inset: -9, y: 0.004, rough: 0, sky: 1 }, { inset: -0.7, y: 0.012, rough: 0.02, sky: 1 }];
  for (const f of FACES) {
    const open = 1 + f.y0 / 62, n = Math.ceil((f.y0 - f.y1) / 1.15); out.push({ inset: f.inset - 0.12, y: f.y0, rough: 0.08, sky: open });
    for (let i = 1; i <= n; i++) { const t = i / n; out.push({ inset: f.inset + LEAN * t, y: f.y0 + (f.y1 - f.y0) * t, rough: i === n ? 0.08 : 0.34, sky: open * (0.86 - 0.3 * t) }); }
  }
  const foot = FACES.at(-1)!.inset + LEAN; out.push({ inset: foot + 2.4, y: CANYON.floor, rough: 0.06, sky: 0.5 }, { inset: foot + 6.5, y: CANYON.floor, rough: 0.07, sky: 0.56 }, { inset: CANYON.rim, y: CANYON.floor, rough: 0.07, sky: 0.58 }); return out;
}
const PROFILE = profile();

/** One length of one wall, with its half of the floor. */
function length(side: -1 | 1, z0: number, z1: number, row: number, wild = false): THREE.BufferGeometry {
  const rows = Math.max(1, Math.round((z1 - z0) / row)), P = PROFILE, pos: number[] = [], col: number[] = [], uv: number[] = [], idx: number[] = [], c = new THREE.Color();
  for (let r = 0; r <= rows; r++) {
    const z = z0 + ((z1 - z0) * r) / rows, rim = rimAt(side, z); let along = 0;
    P.forEach((k, i) => {
      // Upright rock is pushed in and out, level rock up and down: ledges stay level underfoot
      const steep = k.rough > 0.2, n = noise(z * 0.55 + side * 40, k.y * 0.8) - 0.5 + (noise(z * 1.7, k.y * 2.3 + side * 9) - 0.5) * 0.5, x = i === P.length - 1 ? 0 : Math.max(0, i ? rim - k.inset + (steep ? n * k.rough * 1.5 : 0) : CANYON.half + (wild ? 9 : 0.02)), y = (wild && !i ? -0.8 : k.y) + (steep || i < 2 ? 0 : n * k.rough);
      if (i) along += Math.hypot(k.inset - P[i - 1]!.inset, k.y - P[i - 1]!.y);
      pos.push(side * x, y, z); uv.push(z / 5.5, along / 5.5); tone(k.y, z, c); const level = i < 2 ? 0.92 : k.y <= CANYON.floor ? 0.85 : 1; c.multiplyScalar(k.sky * level * (0.94 + n * 0.3)); col.push(c.r, c.g, c.b);
      if (r < rows && i + 1 < P.length) { const a = r * P.length + i, b = a + P.length; if (side > 0) idx.push(a, a + 1, b, b, a + 1, b + 1); else idx.push(a, b, a + 1, b, b + 1, a + 1); }
    });
  }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals(); return g;
}
/** The wall across an end of the canyon, facing `dir`. */
function headwall(z: number, dir: -1 | 1): THREE.BufferGeometry {
  const nx = 40, ny = 18, w = CANYON.half + 3, g = new THREE.PlaneGeometry(w * 2, -CANYON.floor + 0.3, nx, ny).translate(0, CANYON.floor / 2, 0), p = g.attributes.position!, col = new Float32Array(p.count * 3), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i); p.setZ(i, (noise(x * 0.45, y * 0.6) - 0.5) * 1.1 - 0.1 + (0 - y) * 0.03); tone(y, x + 90, c).multiplyScalar(0.62 + (y - CANYON.floor) / 80); col.set([c.r, c.g, c.b], i * 3); g.attributes.uv!.setXY(i, x / 5.5, y / 5.5); }
  g.setAttribute("color", new THREE.BufferAttribute(col, 3)); if (dir < 0) g.rotateY(Math.PI); g.translate(0, 0, z); g.computeVertexNormals(); return g;
}
/** A band of water along the river. */
function ribbon(z0: number, z1: number, step: number, at: (z: number) => number, y: (z: number) => number, half: number): THREE.BufferGeometry {
  const n = Math.ceil((z1 - z0) / step), pos: number[] = [], uv: number[] = [], idx: number[] = []; for (let i = 0; i <= n; i++) { const z = z0 + ((z1 - z0) * i) / n, x = at(z); pos.push(x - half, y(z), z, x + half, y(z), z); uv.push(0, z, 1, z); if (i < n) idx.push(i * 2, i * 2 + 2, i * 2 + 1, i * 2 + 1, i * 2 + 2, i * 2 + 3); }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals(); return g;
}

const CABLE = { radius: 0.42, rope: 1.05, apart: 0.5, hanger: 3 } as const;
/** Main cables, hangers and the ropes to hold on to: round steel over the flat boxes that carry the feet. */
function cables(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [], xs = cableLine(), up = new THREE.Vector3(0, 1, 0), rod = (a: THREE.Vector3, b: THREE.Vector3, r: number, seg: number): void => { const d = b.clone().sub(a), l = d.length(), g = new THREE.CylinderGeometry(r, r, l, seg, 1, true); g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, d.divideScalar(l))).translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2); parts.push(g); };
  const at = (x: number, z: number, off = 0): THREE.Vector3 => new THREE.Vector3(x, cableAt(x) + off, z);
  for (const z of [-BRIDGE.cableZ, BRIDGE.cableZ]) {
    const inner = Math.sign(z) * (BRIDGE.half - 0.12);
    for (let i = 0; i + 1 < xs.length; i++) { rod(at(xs[i]!, z, -CABLE.radius), at(xs[i + 1]!, z, -CABLE.radius), CABLE.radius, 14); parts.push(new THREE.SphereGeometry(CABLE.radius, 14, 8).translate(xs[i]!, cableAt(xs[i]!) - CABLE.radius, z)); for (const s of [-1, 1]) rod(at(xs[i]!, z + s * CABLE.apart, CABLE.rope), at(xs[i + 1]!, z + s * CABLE.apart, CABLE.rope), 0.018, 5); }
    for (let x = -CANYON.half + 1.5; x <= CANYON.half - 1.4; x += CABLE.hanger) { if (Math.abs(Math.abs(x) - BRIDGE.tower) < 1.9) continue; const y = cableAt(x) - CABLE.radius * 2; for (const o of [-0.12, 0.12]) rod(new THREE.Vector3(x + o, -0.9, inner), new THREE.Vector3(x + o, y + 0.1, z), 0.032, 6); const band = new THREE.CylinderGeometry(CABLE.radius + 0.05, CABLE.radius + 0.05, 0.42, 14, 1, true).rotateZ(Math.PI / 2 + Math.atan2(cableAt(x + 0.2) - cableAt(x - 0.2), 0.4)); parts.push(band.translate(x, cableAt(x) - CABLE.radius, z)); }
    for (let x = -BRIDGE.foot + 2; x < BRIDGE.foot; x += 4) for (const s of [-1, 1]) rod(at(x, z + s * CABLE.radius * 0.8, -CABLE.radius), at(x, z + s * CABLE.apart, CABLE.rope), 0.02, 5);
  }
  return mergeGeometries(parts.map((g) => g.toNonIndexed()));
}

/** Adds the canyon and the bridge's cables to a map that has them. */
export function addCanyon(group: THREE.Group, map: GameMap, rockMap: THREE.Texture, pbr: boolean): void {
  if (!map.canyon) return; const Z = map.bounds.z, south = Z + BEYOND;
  const stone = pbr ? new THREE.MeshStandardMaterial({ map: rockMap, bumpMap: rockMap, bumpScale: 2.4, vertexColors: true, roughness: 0.96, envMapIntensity: 0.3 }) : new THREE.MeshLambertMaterial({ map: rockMap, vertexColors: true }); stone.color.setScalar(1.75); // The photograph is of dark rock
  const add = (g: THREE.BufferGeometry, m: THREE.Material, shadow: boolean): THREE.Mesh => { const o = new THREE.Mesh(g, m); o.castShadow = shadow; o.receiveShadow = m === stone || shadow; o.matrixAutoUpdate = false; group.add(o); return o; };
  const cuts = Math.round((Z * 2) / CHUNK); for (const s of [-1, 1] as const) { for (let i = 0; i < cuts; i++) add(length(s, -Z + (2 * Z * i) / cuts, -Z + (2 * Z * (i + 1)) / cuts, ROW), stone, true); add(length(s, Z, south, FAR_ROW, true), stone, false); }
  add(headwall(-Z, 1), stone, false); add(headwall(south, -1), stone, false);
  const river = waterMaterial(1.5, 0x1c4a48, 0x5d7f62); add(ribbon(-Z, south, 2.5, riverAt, () => RIVER.y, RIVER.half + 0.5), river, false);
  const x = riverAt(-Z); add(ribbon(-Z - 110, -Z + 0.5, 6, () => x, (z) => (z > -Z - 7 ? 0.1 : -0.5), 2.7), river, false);
  const fall = new THREE.PlaneGeometry(5, -CANYON.floor + 0.4, 1, 10), uv = fall.attributes.uv!, p = fall.attributes.position!; for (let i = 0; i < p.count; i++) { const down = (1 - uv.getY(i)) * -CANYON.floor; uv.setY(i, down); p.setX(i, p.getX(i) * (1 + down * 0.012)); p.setZ(i, 0.5 + Math.sqrt(down) * 0.38); }
  add(fall.translate(x, CANYON.floor / 2 + 0.2, -Z), fallMaterial(false), false);
  const R = mulberry(9); add(mergeGeometries(Array.from({ length: 5 }, (_, i) => new THREE.PlaneGeometry(9 + R() * 5, 6 + R() * 3).rotateY((R() - 0.5) * 1.1).translate(x + (R() - 0.5) * 5, CANYON.floor + 2.4 + R(), -Z + 2 + i * 1.1))), fallMaterial(true), false);
  add(cables(), pbr ? new THREE.MeshStandardMaterial({ color: 0xa8402a, roughness: 0.5, metalness: 0.35, envMapIntensity: 0.6 }) : new THREE.MeshLambertMaterial({ color: 0xa8402a }), true);
}
