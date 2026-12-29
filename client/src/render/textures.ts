import * as THREE from "three";
import { MATERIALS, clamp, lerp, type Material } from "@winkit/shared";
import { fbm, noise, smooth } from "./noise";
import { isPainted, paint, type Painted, type Pixels } from "./painted";
import type { PaintRequest } from "./painter";

export interface SurfaceSet { map: THREE.Texture; normal: THREE.Texture | null; rough: THREE.Texture | null; metal: number; bump: number; size: number }

/** How each scan is laid: metres per tile, strength of its relief, metalness. */
const SURFACES: Record<Exclude<Material, "lamp">, [size: number, bump: number, metal: number]> = {
  concrete: [3, 0.9, 0], plaster: [3.2, 0.9, 0], asphalt: [4, 1, 0], dirt: [2.6, 1, 0], wood: [1.2, 1, 0], metal: [3, 0.7, 0.3], sandbag: [0.55, 0.9, 0], brick: [2.6, 1, 0], grass: [3.4, 1, 0], rock: [3, 1.2, 0],
  marble: [1.8, 0.7, 0], tile: [1.2, 0.8, 0], shingle: [1.5, 1, 0.05], tatami: [1.8, 0.8, 0], shoji: [1.35, 0.8, 0],
};
const loader = new THREE.TextureLoader();
export async function loadTexture(name: string, srgb: boolean, aniso: number) {
  const t = await loader.loadAsync(`${import.meta.env.BASE_URL}tex/${name}.webp`);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = aniso; if (srgb) t.colorSpace = THREE.SRGBColorSpace; return t;
}
/** Paints on a thread of its own, so that loading goes on meanwhile; here if the browser will not give one. */
function paintAside(name: Painted, size: number): Promise<Pixels> {
  return new Promise((done) => {
    const here = (): void => done(paint(name, size)); let w: Worker;
    try { w = new Worker(new URL("./painter.ts", import.meta.url), { type: "module" }); } catch { here(); return; }
    w.onmessage = (e: MessageEvent<Pixels>) => { w.terminate(); done(e.data); }; w.onerror = () => { w.terminate(); here(); }; const ask: PaintRequest = { name, size }; w.postMessage(ask);
  });
}
type Maps = Pick<SurfaceSet, "map" | "normal" | "rough">;
/** The textures at once, still empty, and a promise of their pixels: the map is put together in the meantime. */
function paintSurface(name: Painted, size: number, pbr: boolean, aniso: number): { maps: Maps; painted: Promise<void> } {
  const make = (srgb: boolean): THREE.DataTexture => { const t = new THREE.DataTexture(null, size, size, THREE.RGBAFormat); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = aniso; if (srgb) t.colorSpace = THREE.SRGBColorSpace; return t; };
  const fill = (t: THREE.DataTexture | null, d: Uint8Array): void => { if (t) { t.image = { data: d, width: size, height: size }; t.needsUpdate = true; } }, map = make(true), normal = pbr ? make(false) : null, rough = pbr ? make(false) : null;
  return { maps: { map, normal, rough }, painted: paintAside(name, size).then((p) => { fill(map, p.colour); fill(normal, p.normal); fill(rough, p.rough); }) };
}
export interface Surfaces { sets: Record<string, SurfaceSet>; /** Settles once the painted ones have their pixels. Wait for it before drawing. */ painted: Promise<unknown> }
/** Loads the scanned surfaces at the size this quality level uses. Low takes colour only. */
export async function loadSurfaces(size: number, pbr: boolean, aniso: number, progress: (f: number) => void): Promise<Surfaces> {
  let done = 0; const painting: Promise<void>[] = [], names = MATERIALS.filter((m): m is Exclude<Material, "lamp"> => m !== "lamp");
  const sets = await Promise.all(names.map(async (name) => {
    const [s, bump, metal] = SURFACES[name]; let maps: Maps;
    if (isPainted(name)) { const p = paintSurface(name, size / 2, pbr, aniso); painting.push(p.painted); maps = p.maps; }
    else { const [map, normal, rough] = await Promise.all([loadTexture(`${name}_${size}`, true, aniso), pbr ? loadTexture(`${name}_n_${size}`, false, aniso) : null, pbr ? loadTexture(`${name}_r`, false, 1) : null]); maps = { map, normal, rough }; }
    progress(++done / names.length); return [name, { ...maps, metal, bump, size: s }] as const;
  }));
  return { sets: Object.fromEntries(sets), painted: Promise.all(painting) };
}
/** Plain tileable noise. Wear, stains and grass are drawn from it at unrelated scales, so nothing visibly repeats. */
export function noiseTexture() {
  const n = 256, d = new Uint8Array(n * n); for (let y = 0, i = 0; y < n; y++) for (let x = 0; x < n; x++, i++) d[i] = Math.min(255, Math.max(0, ((fbm(x / n, y / n, 8, 5, 300) - 0.5) * 1.7 + 0.452) * 255));
  const t = new THREE.DataTexture(d, n, n, THREE.RedFormat); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.needsUpdate = true; return t;
}

/** 4 x 2 atlas: bullet holes for concrete, wood, metal, soft ground; then puff, spark, star and dot sprites. */
export function buildSpriteAtlas(): THREE.Texture {
  const n = 128, WD = n * 4, H = n * 2, d = new Uint8ClampedArray(WD * H * 4);
  for (let ty = 0; ty < 2; ty++) for (let tx = 0; tx < 4; tx++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const u = x / n * 2 - 1, v = y / n * 2 - 1, r = Math.hypot(u, v), a = Math.atan2(v, u), i = ((ty * n + y) * WD + tx * n + x) * 4, k = ty * 4 + tx;
    const jag = noise((a / Math.PI + 1) * 7, 0.5, 14, 200 + k) * 0.6 + noise((a / Math.PI + 1) * 16, 0.5, 32, 230 + k) * 0.4, f = fbm(x / n, y / n, 6, 4, 250 + k);
    let c = [0, 0, 0], al = 0;
    if (k === 0) { const e = 0.38 + jag * 0.5, core = smooth(0.24, 0.14, r); const chip = smooth(e, e - 0.12, r); const q = lerp(0.74 + f * 0.2, 0.06, core); c = [q, q * 0.98, q * 0.94]; al = Math.max(chip * 0.9, core); }
    else if (k === 1) { const s = Math.hypot(u * 0.55, v * 1.7), e = 0.32 + jag * 0.45, core = smooth(0.24, 0.14, r); const q = lerp(0.72 + f * 0.2, 0.05, core); c = [q, q * 0.78, q * 0.5]; al = Math.max(smooth(e, e - 0.1, s) * 0.9, core); }
    else if (k === 2) { const core = smooth(0.27, 0.2, r), rim = smooth(0.42, 0.34, r) * (1 - core); const q = lerp(0.8, 0.03, core); c = [q, q, q]; al = Math.max(core, rim * (0.6 + f * 0.4), smooth(0.75, 0.3, r) * 0.28); if (r > 0.42) c = [0.12, 0.11, 0.1]; }
    else if (k === 3) { const e = 0.4 + jag * 0.45; c = [0.13, 0.1, 0.07]; al = smooth(e, e - 0.35, r) * 0.85; }
    else if (k === 4) { c = [1, 1, 1]; al = smooth(1, 0.1, r + (f - 0.5) * 0.9) * smooth(1, 0.7, r); }
    else if (k === 5) { c = [1, 1, 1]; al = smooth(1, 0, Math.abs(v) * 5) * smooth(1, 0.4, Math.abs(u)); }
    else if (k === 6) { const star = Math.pow(Math.abs(Math.cos(a * 2.5 + 0.4)), 5) * 0.75 + 0.25; c = [1, 0.86 - r * 0.35, 0.55 - r * 0.45]; al = smooth(star * (0.7 + jag * 0.4), 0, r) + smooth(0.35, 0, r); }
    else { c = [1, 1, 1]; al = smooth(0.9, 0.6, r); }
    d[i] = c[0]! * 255; d[i + 1] = c[1]! * 255; d[i + 2] = c[2]! * 255; d[i + 3] = clamp(al, 0, 1) * 255;
  }
  const t = new THREE.DataTexture(d, WD, H, THREE.RGBAFormat);
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true;
  return t;
}
