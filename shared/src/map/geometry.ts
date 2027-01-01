import { MATERIALS, type GameMap, type MapBox } from "./builder";
import { CANYON } from "./canyon";
import { meadow, canopy } from "./ground";
import { HiddenFaces } from "./hidden";
import { clamp, hash01 } from "../math";
import type { WorldPhysics } from "../physics";

/** Plain vertex arrays, one mesh per (chunk, material). No rendering dependency, so the light baker can run in Node. */
export interface MapMesh {
  material: number; chunk: number;
  /** 0 is always drawn, 1 is small decoration and 2 is furniture: see {@link DETAIL_RANGE}. */
  detail: 0 | 1 | 2;
  position: number[]; normal: number[]; uv: number[]; color: number[]; index: number[];
}

/** How far beyond its own bounds, in metres, a mesh of each detail level is still shown. */
export const DETAIL_RANGE = [Infinity, 62, 16] as const;

/** Trim is small, or long and as thin as a rail. Neither is missed from across the map. */
function detailOf(b: MapBox): 0 | 1 | 2 {
  const [thin, mid, long] = [b.sx, b.sy, b.sz].sort((p, q) => p - q) as [number, number, number], slim = thin < 0.11 && mid < 0.13 && long < 20;
  return b.fine ? 2 : !b.move && !b.shot && (long < 4 || slim) ? 1 : 0;
}
export function buildMapMeshes(map: GameMap): MapMesh[] {
  const CHUNKS_X = 7, CHUNKS_Z = 5, meshes = new Map<number, MapMesh>();
  let detail: 0 | 1 | 2 = 0;
  const meshFor = (material: number, x: number, z: number) => {
    const cx = clamp(Math.floor(((x + map.bounds.x) / (2 * map.bounds.x)) * CHUNKS_X), 0, CHUNKS_X - 1);
    const cz = clamp(Math.floor(((z + map.bounds.z) / (2 * map.bounds.z)) * CHUNKS_Z), 0, CHUNKS_Z - 1);
    const chunk = cz * CHUNKS_X + cx, key = (chunk * 16 + material) * 3 + detail;
    let m = meshes.get(key);
    if (!m) meshes.set(key, (m = { material, chunk, detail, position: [], normal: [], uv: [], color: [], index: [] }));
    return m;
  };

  /** Adds a flat patch as a grid of quads so baked light has vertices to live on. */
  const patch = (mat: number, tint: number, o: number[], u: number[], v: number[], lu: number, lv: number, n: number[],
    uv0: number, uv1: number, cell: number, turn: boolean) => {
    const field = MATERIALS[mat] === "grass" && n[1]! > 0.9;
    const nu = Math.max(1, Math.ceil(lu / cell)), nv = Math.max(1, Math.ceil(lv / cell));
    const chunkStep = lu > 40 ? 1 : 0; // Split the ground and roads across chunks.
    const r = ((tint >> 16) & 255) / 255, g = ((tint >> 8) & 255) / 255, b = (tint & 255) / 255;
    const strips = chunkStep ? CHUNKS_X * 2 : 1, rows = lv > 40 ? CHUNKS_Z * 2 : 1;
    for (let s = 0; s < strips; s++) for (let q = 0; q < rows; q++) {
      const i0 = Math.round((nu * s) / strips), i1 = Math.round((nu * (s + 1)) / strips);
      const j0 = Math.round((nv * q) / rows), j1 = Math.round((nv * (q + 1)) / rows);
      if (i1 <= i0 || j1 <= j0) continue;
      const mu = (i0 + i1) / 2 / nu * lu, mv = (j0 + j1) / 2 / nv * lv;
      const m = meshFor(mat, o[0]! + u[0]! * mu + v[0]! * mv, o[2]! + u[2]! * mu + v[2]! * mv);
      const base = m.position.length / 3, w = i1 - i0 + 1;
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const a = (i / nu) * lu, c = (j / nv) * lv;
        m.position.push(o[0]! + u[0]! * a + v[0]! * c, o[1]! + u[1]! * a + v[1]! * c, o[2]! + u[2]! * a + v[2]! * c);
        m.normal.push(n[0]!, n[1]!, n[2]!);
        if (turn) m.uv.push(uv1 + c, uv0 + a); else m.uv.push(uv0 + a, uv1 + c);
        if (field) {
          const dry = meadow(m.position.at(-3)!, m.position.at(-1)!);
          m.color.push(r * (0.82 + dry * 0.18), g * (1 - dry * 0.1), b * (1 - dry * 0.23));
        } else m.color.push(r, g, b);
      }
      for (let j = 0; j < j1 - j0; j++) for (let i = 0; i < i1 - i0; i++) {
        const p = base + j * w + i;
        m.index.push(p, p + 1, p + w, p + 1, p + w + 1, p + w);
      }
    }
  };

  /** A course of sandbags: rounded, slightly uneven, each slumped onto the one below. */
  const bags = (b: MapBox, id: number, mat: number) => {
    const n = Math.max(1, Math.round(b.sx / 0.58)), len = b.sx / n, cy = Math.cos(b.yaw), sy = Math.sin(b.yaw), AROUND = 8, ALONG = 4;
    const sq = (x: number, e: number) => Math.sign(x) * Math.pow(Math.abs(x), e);
    for (let q = 0; q < n; q++) {
      const h = (k: number) => hash01(id * 97 + q * 13 + k), m = meshFor(mat, b.x, b.z), base = m.position.length / 3, shade = 0.86 + h(1) * 0.2;
      const L = len * 0.53, H = b.sy * (0.56 + h(2) * 0.05), D = b.sz / 2 * (0.95 + h(3) * 0.1), turn = (h(4) - 0.5) * 0.09, off = (q + 0.5) * len - b.sx / 2, push = (h(5) - 0.5) * 0.04;
      const ct = Math.cos(turn), st = Math.sin(turn), col = [16, 8, 0].map((k) => ((b.tint >> k) & 255) / 255 * shade);
      for (let i = 0; i <= ALONG; i++) for (let j = 0; j <= AROUND; j++) {
        const a = (i / ALONG - 0.5) * Math.PI, w = (j / AROUND) * Math.PI * 2, ca = sq(Math.cos(a), 0.42), sa = sq(Math.sin(a), 0.8), cw = sq(Math.cos(w), 0.62), sw = sq(Math.sin(w), 0.7);
        const x = sa * L, y = ca * sw * H, z = ca * cw * D + push;
        let nx = sq(Math.sin(a), 1.4) / L, ny = Math.cos(a) * Math.sin(w) / H * 0.55, nz = Math.cos(a) * Math.cos(w) / D; const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
        const X = off + x * ct + z * st, Z = z * ct - x * st, NX = nx * ct + nz * st, NZ = nz * ct - nx * st;
        m.position.push(b.x + X * cy + Z * sy, b.y + y, b.z - X * sy + Z * cy); m.normal.push(NX * cy + NZ * sy, ny, -NX * sy + NZ * cy);
        m.uv.push(x + h(6), (j / AROUND) * (H + D) * 2 + h(7)); m.color.push(col[0]!, col[1]!, col[2]!);
        if (i < ALONG && j < AROUND) { const p = base + i * (AROUND + 1) + j, r = p + AROUND + 1; m.index.push(p, r, p + 1, p + 1, r, r + 1); }
      }
    }
  };

  const hidden = new HiddenFaces(map.boxes.filter((b) => b.vis && b.mat !== "lamp" && b.mat !== "sandbag" && detailOf(b) === 0));
  // Small things also hide what they touch of their own kind, since those are shown and left out together.
  const alike = ([1, 2] as const).map((d) => new HiddenFaces(map.boxes.filter((b) => b.vis && b.mat !== "lamp" && b.mat !== "sandbag" && detailOf(b) === d)));
  map.boxes.forEach((b, id) => {
    if (!b.vis) return;
    detail = detailOf(b);
    const cy = Math.cos(b.yaw), sy = Math.sin(b.yaw), cp = Math.cos(b.pitch), sp = Math.sin(b.pitch);
    // Columns of Ry * Rx
    const X = [cy, 0, -sy], Y = [sy * sp, cp, cy * sp], Z = [sy * cp, -sp, cy * cp];
    const mat = MATERIALS.indexOf(b.mat);
    if (b.mat === "sandbag" && !b.shot && !b.fine && b.sx > 0.3) { bags(b, id, mat); return; }
    const aligned = b.pitch === 0 && Math.abs(Math.sin(b.yaw)) < 1e-6;
    const flat = b.sy <= 0.35 && b.sx > 5 && b.sz > 5;
    const strip = [b.sx, b.sy, b.sz].filter((n) => n < 0.5).length > 1; // Light hardly changes along a cornice, a post or a beam
    const cell = b.sx > 60 || b.mat === "grass" ? 5 : strip ? 6 : flat ? 3 : 2.8;
    const face = (ax: number[], bx: number[], nx: number[], la: number, lb: number, ln: number) => {
      const n = nx;
      if (b.fine && n[1]! < -0.99 && b.sy > 0.02) return; // A ceiling is as thin as paint, and is all underside
      if (hidden.has(b, n) || (detail > 0 && alike[detail - 1]!.has(b, n))) return;
      const low = b.y - b.sy / 2; if (n[1]! < -0.99 && (Math.abs(low) < 0.01 || (low < -0.9 && !(map.canyon && Math.abs(b.x) < CANYON.half)))) return; // Resting on the ground or a cellar floor: never seen.
      const o = [0, 1, 2].map((k) => [b.x, b.y, b.z][k]! + n[k]! * ln / 2 - ax[k]! * la / 2 - bx[k]! * lb / 2);
      // World-aligned UVs keep texture continuous across split walls.
      let u0 = (id * 0.37) % 1, v0 = (id * 0.71) % 1;
      if (aligned) {
        u0 = o[0]! * ax[0]! + o[1]! * ax[1]! + o[2]! * ax[2]!;
        v0 = o[0]! * bx[0]! + o[1]! * bx[1]! + o[2]! * bx[2]!;
      }
      patch(mat, b.tint, o, ax, bx, la, lb, n, u0, v0, cell, b.mat === "wood" && lb > la * 1.5); // Planks run along the long side.
    };
    const neg = (a: number[]) => a.map((q) => -q);
    face(neg(Z), Y, X, b.sz, b.sy, b.sx); face(Z, Y, neg(X), b.sz, b.sy, b.sx);
    face(X, neg(Z), Y, b.sx, b.sz, b.sy); face(X, Z, neg(Y), b.sx, b.sz, b.sy);
    face(X, Y, Z, b.sx, b.sy, b.sz); face(neg(X), Y, neg(Z), b.sx, b.sy, b.sz);
  });

  for (const c of map.cylinders) {
    detail = c.r < 0.25 && c.h < 2 ? 1 : 0; const SEG = c.r > 2 ? 32 : c.r < 0.12 ? 8 : 14, rests = c.axis === "y" && Math.abs(c.y - c.h / 2) < 0.01;
    const m = meshFor(MATERIALS.indexOf(c.mat), c.x, c.z);
    const col = [((c.tint >> 16) & 255) / 255, ((c.tint >> 8) & 255) / 255, (c.tint & 255) / 255];
    const put = (r: number, a: number, h: number, nr: number, nh: number, u: number, v: number) => {
      const p = Math.cos(a), q = Math.sin(a);
      const at = (rr: number, hh: number) => c.axis === "y" ? [p * rr, hh, q * rr] : c.axis === "x" ? [hh, p * rr, q * rr] : [q * rr, p * rr, hh];
      const P = at(r, h), N = at(nr, nh);
      m.position.push(c.x + P[0]!, c.y + P[1]!, c.z + P[2]!); m.normal.push(N[0]!, N[1]!, N[2]!);
      m.uv.push(u, v); m.color.push(col[0]!, col[1]!, col[2]!);
      return m.position.length / 3 - 1;
    };
    for (let i = 0; i < SEG; i++) {
      const a = (i / SEG) * Math.PI * 2, e = ((i + 1) / SEG) * Math.PI * 2, H = c.h / 2, L = c.r * 6.28 / SEG;
      const p0 = put(c.r, a, -H, 1, 0, i * L, 0), p1 = put(c.r, e, -H, 1, 0, (i + 1) * L, 0);
      const p2 = put(c.r, e, H, 1, 0, (i + 1) * L, c.h), p3 = put(c.r, a, H, 1, 0, i * L, c.h);
      m.index.push(p0, p2, p1, p0, p3, p2);
      for (const s of rests ? [1] : [-1, 1]) {
        const q0 = put(0, 0, H * s, 0, s, 0, 0), q1 = put(c.r, a, H * s, 0, s, Math.cos(a) * c.r, Math.sin(a) * c.r), q2 = put(c.r, e, H * s, 0, s, Math.cos(e) * c.r, Math.sin(e) * c.r);
        if (s > 0) m.index.push(q0, q2, q1); else m.index.push(q0, q1, q2);
      }
    }
  }
  return [...meshes.values()].sort((a, b) => a.chunk - b.chunk || a.material - b.material || a.detail - b.detail);
}

/**
 * Bakes two bytes per vertex: how much sky it sees, and how much lamp light reaches it.
 * Runs at build time (scripts/bake-lighting.ts); the client only loads the result.
 */
export function bakeLighting(map: GameMap, meshes: MapMesh[], phys: WorldPhysics, rays = 48): Uint8Array {
  const total = meshes.reduce((s, m) => s + m.position.length / 3, 0);
  const out = new Uint8Array(total * 2);
  const skyUnderTrees = canopy(map.props);
  const dirs: number[][] = [];
  for (let i = 0; i < rays; i++) { // Fibonacci hemisphere, cosine weighted
    const u = (i + 0.5) / rays, a = i * 2.399963, r = Math.sqrt(u);
    dirs.push([Math.cos(a) * r, Math.sin(a) * r, Math.sqrt(1 - u)]);
  }
  let k = 0;
  for (const m of meshes) for (let i = 0; i < m.position.length; i += 3) {
    const n = [m.normal[i]!, m.normal[i + 1]!, m.normal[i + 2]!];
    const p = { x: m.position[i]! + n[0]! * 0.04, y: m.position[i + 1]! + n[1]! * 0.04, z: m.position[i + 2]! + n[2]! * 0.04 };
    const t = Math.abs(n[1]!) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    const b1 = norm(cross(t, n)), b2 = cross(n, b1);
    let sky = 0;
    for (const d of dirs) {
      const x = b1[0]! * d[0]! + b2[0]! * d[1]! + n[0]! * d[2]!, y = b1[1]! * d[0]! + b2[1]! * d[1]! + n[1]! * d[2]!, z = b1[2]! * d[0]! + b2[2]! * d[1]! + n[2]! * d[2]!;
      const h = phys.rayDistance(p.x, p.y, p.z, x, y, z, 14);
      // A blocked ray still carries bounced light, more from surfaces further away.
      sky += h < 0 ? 1 : 0.1 + 0.32 * Math.min(1, h / 9);
    }
    let lamp = 0;
    for (const l of map.lamps) {
      const dx = l.x - p.x, dy = l.y - p.y, dz = l.z - p.z, d = Math.hypot(dx, dy, dz);
      if (d > 11) continue;
      const cos = (dx * n[0]! + dy * n[1]! + dz * n[2]!) / d;
      if (cos <= -0.2 && n[1]! > -0.9) continue;
      if (phys.rayDistance(p.x, p.y, p.z, dx / d, dy / d, dz / d, d - 0.05) >= 0) continue;
      lamp += (Math.max(cos, 0) * 3.4 + 0.4) / (1 + d * d * 0.34) * (1 - d / 11);
    }
    if (n[1]! > 0.9 && (MATERIALS[m.material] === "grass" || MATERIALS[m.material] === "dirt")) {
      sky *= skyUnderTrees(p.x, p.y, p.z);
    }
    out[k++] = Math.round(clamp(sky / rays, 0, 1) * 255);
    out[k++] = Math.round(clamp(lamp, 0, 1) * 255);
  }
  return out;
}
const cross = (a: number[], b: number[]) => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
const norm = (a: number[]) => { const l = Math.hypot(a[0]!, a[1]!, a[2]!); return a.map((q) => q / l); };
