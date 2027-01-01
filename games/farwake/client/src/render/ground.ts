import * as THREE from "three";
import { smooth } from "../../../shared/src/rng.ts";
import type { World } from "../../../shared/src/world.ts";
import { dress, shared } from "./shade.ts";
import { TEX_GLSL, type Surfaces } from "./surface.ts";

const N = 32; // Squares to a tile side, whatever its size
export interface TileData { pos: Float32Array; nor: Float32Array; kind: Float32Array; index: Uint32Array; min: number; max: number }
/** Works a tile out. No three.js in here: a worker can do it. */
export function makeTile(w: World, tx: number, tz: number, size: number): TileData {
  const e = size / N, x0 = tx * size, z0 = tz * size, M = N + 3, hs = new Float32Array(M * M), fine = size === 32; for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) { const x = x0 + (i - 1) * e, z = z0 + (j - 1) * e; hs[j * M + i] = fine ? w.ground.at(x, z) : w.terrain.height(x, z); }
  const n = (N + 1) ** 2, skirt = 4 * (N + 1), pos = new Float32Array((n + skirt) * 3), nor = new Float32Array((n + skirt) * 3), kind = new Float32Array((n + skirt) * 4), index: number[] = []; let min = Infinity, max = -Infinity;
  for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
    const k = j * (N + 1) + i, a = (j + 1) * M + i + 1, h = hs[a]!, x = x0 + i * e, z = z0 + j * e; let nx = hs[a - 1]! - hs[a + 1]!, nz = hs[a - M]! - hs[a + M]!; const l = Math.sqrt(nx * nx + nz * nz + 4 * e * e); nx /= l; nz /= l; const ny = (2 * e) / l;
    pos[k * 3] = i * e; pos[k * 3 + 1] = h; pos[k * 3 + 2] = j * e; nor[k * 3] = nx; nor[k * 3 + 1] = ny; nor[k * 3 + 2] = nz; min = Math.min(min, h); max = Math.max(max, h);
    // What lies here: worn track, wet stones by the water, dry country
    const t = size <= 128 ? w.terrain.trail(x, z) : null, wl = size <= 512 ? w.terrain.water(x, z) : -1e9; kind[k * 4] = t ? t.core : 0; kind[k * 4 + 1] = wl > -1e8 ? 1 - smooth(wl + 0.2, wl + 1.9, h) : 0; kind[k * 4 + 2] = w.terrain.dry(x, z); kind[k * 4 + 3] = t?.road ? 1 : 0;
  }
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const a = j * (N + 1) + i, b = a + 1, c = a + N + 1, d = c + 1; index.push(a, c, b, b, c, d); }
  let s = n; const drop = size * 0.09 + 0.6; for (let q = 0; q < 4; q++) for (let i = 0; i <= N; i++) { const k = q === 0 ? i : q === 1 ? N * (N + 1) + i : q === 2 ? i * (N + 1) : i * (N + 1) + N; for (let c = 0; c < 3; c++) { pos[s * 3 + c] = pos[k * 3 + c]!; nor[s * 3 + c] = nor[k * 3 + c]!; } pos[s * 3 + 1]! -= drop; for (let c = 0; c < 4; c++) kind[s * 4 + c] = kind[k * 4 + c]!; if (i < N) { const k2 = q === 0 ? i + 1 : q === 1 ? N * (N + 1) + i + 1 : q === 2 ? (i + 1) * (N + 1) : (i + 1) * (N + 1) + N; if (q === 0 || q === 3) index.push(k, k2, s, k2, s + 1, s); else index.push(k, s, k2, k2, s, s + 1); } s++; }
  return { pos, nor, kind, index: new Uint32Array(index), min: min - drop, max };
}

/** The shape of the ground out to the horizon: small tiles near the eye, large ones far away. */
export class GroundView {
  readonly group = new THREE.Group(); private tiles = new Map<string, { mesh: THREE.Mesh | null; used: number; tx: number; tz: number; size: number }>(); private wanted: { key: string; tx: number; tz: number; size: number; d: number }[] = []; private frame = 0; readonly material: THREE.MeshStandardMaterial; readonly wear: THREE.DataTexture; private wearAt = { x: 0, z: 0 };
  detail = 1; /** Largest distance drawn. */ far = 5000; busy = 0; private asking = new Set<string>();
  constructor(world: World, s: Surfaces, private make: (tx: number, tz: number, size: number) => TileData | Promise<TileData>) {
    this.group.name = "ground"; this.wear = new THREE.DataTexture(new Uint8Array(128 * 128), 128, 128, THREE.RedFormat); this.wear.magFilter = this.wear.minFilter = THREE.LinearFilter; this.wear.needsUpdate = true; this.material = groundMaterial(world, s, this.wear, this.wearAt);
  }
  /** Tiles are split while they are large for how close they are. */
  update(x: number, z: number, budget: number): void {
    this.frame++; this.wanted.length = 0; const top = 2048, r = Math.ceil(this.far / top), cx = Math.floor(x / top), cz = Math.floor(z / top); for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) this.visit(cx + i, cz + j, top, x, z);
    this.wanted.sort((a, b) => a.d - b.d); for (const w of this.wanted) { if (budget <= 0 || this.asking.size > 6) break; if (this.asking.has(w.key)) continue; budget--; const r2 = this.make(w.tx, w.tz, w.size); if (r2 instanceof Promise) { this.asking.add(w.key); void r2.then((d) => { this.asking.delete(w.key); this.put(w.key, w.tx, w.tz, w.size, d); }, () => this.asking.delete(w.key)); } else this.put(w.key, w.tx, w.tz, w.size, r2); }
    this.busy = this.wanted.length; for (const [k, t] of this.tiles) if (this.frame - t.used > 240) { if (t.mesh) { this.group.remove(t.mesh); t.mesh.geometry.dispose(); } this.tiles.delete(k); }
  }
  private has(tx: number, tz: number, size: number): boolean { return !!this.tiles.get(`${size}:${tx},${tz}`)?.mesh; }
  /** Shows this square with what is there. Returns whether it could be covered. */
  private visit(tx: number, tz: number, size: number, x: number, z: number): boolean {
    const dx = Math.max(tx * size - x, 0, x - (tx + 1) * size), dz = Math.max(tz * size - z, 0, z - (tz + 1) * size), d = Math.sqrt(dx * dx + dz * dz); if (d > this.far) return true;
    const own = this.need(tx, tz, size, d), split = size > 32 && d < size * 1.35 * this.detail; if (!split) { if (own) own.visible = true; return !!own; }
    const kids: [number, number][] = [[0, 0], [1, 0], [0, 1], [1, 1]]; let all = true; for (const [i, j] of kids) { const kx = tx * 2 + i, kz = tz * 2 + j; if (!this.has(kx, kz, size / 2)) { all = false; const ex = Math.max((kx * size) / 2 - x, 0, x - ((kx + 1) * size) / 2), ez = Math.max((kz * size) / 2 - z, 0, z - ((kz + 1) * size) / 2); this.need(kx, kz, size / 2, Math.sqrt(ex * ex + ez * ez)); } }
    if (all || !own) { for (const [i, j] of kids) this.visit(tx * 2 + i, tz * 2 + j, size / 2, x, z); if (own) own.visible = false; return true; } own.visible = true; return true;
  }
  private need(tx: number, tz: number, size: number, d: number): THREE.Mesh | null { const key = `${size}:${tx},${tz}`, t = this.tiles.get(key); if (t?.mesh) { t.used = this.frame; t.mesh.visible = false; return t.mesh; } this.wanted.push({ key, tx, tz, size, d: d - size * 0.5 }); return null; }
  private put(key: string, tx: number, tz: number, size: number, d: TileData): void { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(d.pos, 3)); g.setAttribute("normal", new THREE.BufferAttribute(d.nor, 3)); g.setAttribute("kind", new THREE.BufferAttribute(d.kind, 4)); g.setIndex(new THREE.BufferAttribute(d.index, 1)); g.boundingSphere = new THREE.Sphere(new THREE.Vector3(size / 2, (d.min + d.max) / 2, size / 2), Math.hypot(size / 2, size / 2, (d.max - d.min) / 2) + 1); const m = new THREE.Mesh(g, this.material); m.visible = false; m.receiveShadow = true; m.castShadow = size <= 128; m.userData = { x: tx * size, z: tz * size }; this.place(m); this.group.add(m); this.tiles.set(key, { mesh: m, used: this.frame, tx, tz, size }); }
  private place(m: THREE.Mesh): void { const o = shared.fwOrigin.value; m.position.set((m.userData.x as number) - o.x, -o.y, (m.userData.z as number) - o.z); m.updateMatrixWorld(); }
  rebase(): void { for (const t of this.tiles.values()) if (t.mesh) this.place(t.mesh); }
  /** Paths that feet have made, as a picture of 256 m around the eye. */
  setWear(cx: number, cz: number, at: (i: number, j: number) => number): void { const d = this.wear.image.data as Uint8Array; this.wearAt.x = cx * 2; this.wearAt.z = cz * 2; for (let j = 0; j < 128; j++) for (let i = 0; i < 128; i++) d[j * 128 + i] = Math.min(255, at(cx + i, cz + j) * 5); this.wear.needsUpdate = true; }
  /** Waits for everything in sight; for pictures and tests. */
  async fill(x: number, z: number): Promise<void> { for (let i = 0; i < 4000; i++) { this.update(x, z, 64); if (!this.wanted.length && !this.asking.size) return; if (this.asking.size) await new Promise((r) => setTimeout(r, 1)); } }
}

function groundMaterial(world: World, s: Surfaces, wear: THREE.DataTexture, wearAt: { x: number; z: number }): THREE.MeshStandardMaterial {
  const holes = world.terrain.carves.slice(0, 12), lo = holes.map((c) => new THREE.Vector3(c.x0, c.y0, c.z0)), hi = holes.map((c) => new THREE.Vector3(c.x1, c.y1, c.z1)), w = { value: new THREE.Vector2() }; Object.defineProperty(w, "value", { get: () => new THREE.Vector2(wearAt.x, wearAt.z) });
  return dress(new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 }), {
    name: "ground", uniforms: { fwTex: { value: s.color }, fwNr: { value: s.nr }, holeLo: { value: lo }, holeHi: { value: hi }, wear: { value: wear }, wearAt: w }, defines: { HOLES: holes.length },
    vertexPars: `attribute vec4 kind; varying vec4 vKind; varying vec3 vObjN;`, vertex: `vKind = kind; vObjN = normal;`,
    pars: `varying vec4 vKind; varying vec3 vObjN; uniform vec3 holeLo[HOLES], holeHi[HOLES]; uniform sampler2D wear; uniform vec2 wearAt; ${TEX_GLSL} vec3 gNorm; float gRough;
/** How the wind left the snow: long drifts, and the ridges it cut across them. */
float snowH(vec2 p) { float a = dot(p, vec2(.82, .57)), b = dot(p, vec2(-.57, .82)); return fwNoise(p * .16) * .75 + fwNoise(vec2(a * .34, b * 1.15) + 9.) * .13 + fwNoise(vec2(a * 1.05 + fwNoise(p * .6) * 1.5, b * 4.6)) * .026 + fwNoise(p * 9.) * .004; }
struct Lay { vec3 c; vec3 n; float h; };
Lay lay(vec2 u, float l, float m) { Lay a; a.c = fwAlb2(u, l, m); a.n = fwNrm2(u, l, m); a.h = dot(a.c, vec3(.33)); return a; }
void over(inout Lay a, Lay b, float w) { float k = clamp((w * 2. - 1.) + (b.h - a.h) * 1.1 + (w - .5) * .6, 0., 1.); k = mix(w, smoothstep(.0, 1., k), .75) * step(.001, w); a.c = mix(a.c, b.c, k); a.n = mix(a.n, b.n, k); a.h = mix(a.h, b.h, k); }`,
    color: /* glsl */ `
{ vec3 P = fwWorld(); for (int i = 0; i < HOLES; i++) if (all(greaterThan(P, holeLo[i])) && all(lessThan(P, holeHi[i]))) discard;
  vec3 N = normalize(vObjN); float dist = distance(cameraPosition, vFwPos), near = 1. - smoothstep(30., 220., dist); float big = fwFbm(P.xz * .013), mid = fwFbm(P.xz * .11 + 7.), sm = fwNoise(P.xz * .7), slow = smoothstep(.35, .65, fwNoise(P.xz * .19)); float dry = vKind.z, steep = 1. - N.y;
  vec2 u = P.xz; Lay a = lay(u / 2.5, 6., slow); a.c = mix(a.c * vec3(.56, .55, .43), a.c * vec3(.84, .68, .46), smoothstep(.35, .7, mid)); // Needles and moss under the trees
  Lay d = lay(u / 2., 5., slow); d.c *= mix(vec3(.62, .56, .5), vec3(.8, .76, .7), mid); over(a, d, smoothstep(.5, .74, mid * .62 + big * .3 + steep * .75 + dry * .4)); a.c = mix(a.c, a.c * vec3(1.18, 1., .74), dry);
  float worn = max(vKind.x, 0.); vec2 wu = (P.xz - wearAt) / 256.; if (all(greaterThan(wu, vec2(0.))) && all(lessThan(wu, vec2(1.)))) worn = max(worn, texture(wear, wu).r * .95); worn *= .82 + .36 * sm; { float fine = fwNoise(P.xz * 2.7) * .55 + fwNoise(P.xz * 8.3) * .45, edge = smoothstep(.02, .3, worn) * (1. - smoothstep(.6, 1., worn)); a.c = mix(a.c, a.c * vec3(1.2, .98, .72) * (.72 + .4 * fine), edge * .85); worn = clamp(worn + (fine - .46) * 1.5 * edge, 0., 1.2); } // Worn through in spots before it is bare
  Lay tr = lay(u / 1.6 + .3, 5., slow); tr.c *= vec3(.62, .57, .52) * (.85 + .3 * mid); over(a, tr, clamp(worn, 0., 1.)); if (vKind.w > .5) { Lay as_ = lay(u / 3., 7., slow); as_.c *= .95; over(a, as_, clamp(worn * smoothstep(.36, .6, mid + .1), 0., 1.) * .8); }
  Lay st = lay(u / 2.6, 4., slow); st.c *= vec3(.6, .62, .64); over(a, st, vKind.y * (.55 + .5 * sm)); // Stones the river has washed
  float snow = smoothstep(fwSnow - 16., fwSnow + 26., P.y + big * 46. + mid * 20.) * smoothstep(.62, .32, steep + (sm - .5) * .16); snow *= 1. - .92 * smoothstep(.13, .3, steep + (fwFbm(vec2(P.x * .8 + P.z * .6, P.y * 2.6) * .016) - .5) * .34 + (mid - .5) * .12);
  vec3 bn = a.n * 2. - 1.; vec3 n = normalize(vec3(N.x + bn.x * .8, N.y, N.z + bn.y * .8)); float r = a.n.z; vec3 c = a.c; float rk = smoothstep(.2, .36, steep + (mid - .5) * .16 + (a.h - .2) * .12);
  if (rk > .002) { vec3 aw = pow(abs(N), vec3(5.)); aw /= aw.x + aw.y + aw.z; float sc = 1. / 5.; vec3 rc = vec3(0.); vec3 rn = vec3(0.); float rr = 0.;
    if (aw.x > .03) { vec3 q = fwNrm2(P.zy * sc, 4., slow); rc += fwAlb2(P.zy * sc, 4., slow) * aw.x; rn += vec3(0., q.y * 2. - 1., q.x * 2. - 1.) * aw.x; rr += q.z * aw.x; }
    if (aw.z > .03) { vec3 q = fwNrm2(P.xy * sc, 4., slow); rc += fwAlb2(P.xy * sc, 4., slow) * aw.z; rn += vec3(q.x * 2. - 1., q.y * 2. - 1., 0.) * aw.z; rr += q.z * aw.z; }
    if (aw.y > .03) { vec3 q = fwNrm2(P.xz * sc, 4., slow); rc += fwAlb2(P.xz * sc, 4., slow) * aw.y; rn += vec3(q.x * 2. - 1., 0., q.y * 2. - 1.) * aw.y; rr += q.z * aw.y; }
    float band = fwFbm(vec2(P.y * .45 + mid * 3., big * 9.)); rc = mix(vec3(dot(rc, vec3(.33))), rc, .55) * mix(vec3(.62, .64, .68), vec3(1.02, .98, .92), band); rc *= mix(1., .72, smoothstep(.45, .8, fwNoise(vec2(dot(P.xz, vec2(.7)) * .9, P.y * .06))));
    vec3 fq = P / 1.15; vec3 fc = fwAlb(aw.x > aw.z ? fq.zy : fq.xy, 4.); rc *= mix(1., .45 + 2.4 * dot(fc, vec3(.33)), near * .75); float along = dot(P.xz, vec2(.62, .78)), lie = fwFbm(vec2(along * .12, P.y * .34 + along * .05)), split = fwFbm(vec2(along * .42 + 5., P.y * .13)); // Beds that dip a little, and the splits across them
    float dark = max(1. - smoothstep(.0, .028, abs(lie - .5)), (1. - smoothstep(.0, .02, abs(split - .52))) * .8); rc *= 1. - .62 * dark * near; rn += vec3(0., (lie - .5) * 3.2, 0.) * near; rc *= vec3(.7, .7, .69);
    vec3 wide = fwAlb(P.xz * .012 + P.y * .009, 4.); rc = mix(rc, rc * (.55 + wide * 2.1), 1. - near * .6); float moss = smoothstep(.5, .75, mid * .7 + N.y * .5 - dry * .6 - smoothstep(240., 300., P.y)); rc = mix(rc, fwAlb(P.xz / 1.3, 6.) * vec3(.42, .44, .29), moss * .7);
    c = mix(c, rc, rk); n = normalize(mix(n, normalize(N + rn * 1.35), rk)); r = mix(r, rr, rk); }
  if (snow > .002) { // It fills the low places first, and stones stand out of it
    float lum = dot(c, vec3(.33)), lie2 = snow * (1. - worn * .55) + (.3 - clamp(lum * 2.4, 0., 1.)) * .55 * near + (fwNoise(P.xz * 2.3) - .5) * .34 * (1. - snow * .5); snow = smoothstep(.3, .62, lie2); float e = .09, fine = 1. - smoothstep(25., 160., dist), h0 = snowH(P.xz); vec2 sl = vec2(snowH(P.xz + vec2(e, 0.)) - h0, snowH(P.xz + vec2(0., e)) - h0) / e; vec3 sN = normalize(N + vec3(-sl.x, 0., -sl.y) * mix(.4, 2.1, fine));
    float crust = smoothstep(.42, .7, fwNoise(P.xz * .33 + 4.)); vec3 sc2 = mix(vec3(.6, .635, .69), vec3(.47, .515, .585), crust * .7) * (.93 + .07 * sm); vec2 gl = floor(P.xz * 70.); float gr = fract(sin(dot(gl, vec2(12.99, 78.23))) * 43758.5), spark = step(.986, gr) * (1. - smoothstep(4., 15., dist)); sN = normalize(sN + vec3(fract(gr * 977.) - .5, 0., fract(gr * 613.) - .5) * spark * 1.6);
    c = mix(c, sc2, snow); r = mix(r, mix(mix(.72, .42, crust), .12, spark), snow); n = normalize(mix(n, sN, snow)); }
  float far = smoothstep(120., 900., dist) * (1. - snow) * (1. - rk); c = mix(c, mix(vec3(.028, .038, .026), vec3(.075, .07, .045), dry) * (.75 + .7 * mid), far * .75); // Woods, seen from far away
  float damp = fwWet * (1. - snow) * (1. - dry * .7); float pud = smoothstep(.6, .68, fwFbm(P.xz * .42 + 2.) + worn * .1 + damp * .05 - steep * 2.5 - (a.h - .15) * .25) * smoothstep(.25, .7, damp) * (1. - rk) * smoothstep(.2, .7, worn + vKind.y * .5); c *= 1. - .42 * damp; r = mix(r, r * .68, damp * .8); c = mix(c, c * .55, pud); r = mix(r, .04, pud); n = normalize(mix(n, vec3(0., 1., 0.), pud * .96)); float water = smoothstep(.9, 1., vKind.y); c *= 1. - .35 * water; r *= 1. - .45 * water;
  gNorm = n; gRough = clamp(r, .04, 1.); diffuseColor.rgb = c; }`,
    rough: `roughnessFactor = gRough;`, normal: `normal = normalize((viewMatrix * vec4(gNorm, 0.)).xyz);`,
  });
}
