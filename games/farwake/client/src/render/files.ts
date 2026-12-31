import * as THREE from "three";

/** Fetching and unpacking, in one place so that a test without a browser can bring its own. */
export interface Pixels { width: number; height: number; data: Uint8ClampedArray | Uint8Array }
export const files = {
  base: "./",
  async bytes(path: string): Promise<ArrayBuffer> { const r = await fetch(files.base + path); if (!r.ok) throw new Error(`${path}: ${r.status}`); return r.arrayBuffer(); },
  async pixels(path: string, size?: number): Promise<Pixels> {
    const b = await createImageBitmap(new Blob([await files.bytes(path)]), { premultiplyAlpha: "none", colorSpaceConversion: "none", ...(size ? { resizeWidth: size, resizeHeight: size, resizeQuality: "high" } : {}) } as ImageBitmapOptions), c = new OffscreenCanvas(b.width, b.height), g = c.getContext("2d", { willReadFrequently: true })!; g.drawImage(b, 0, 0); b.close(); return g.getImageData(0, 0, c.width, c.height);
  },
};
const fallback = (size: number, rgb: [number, number, number]): Pixels => { const data = new Uint8Array(size * size * 4); for (let i = 0; i < data.length; i += 4) { data[i] = rgb[0]; data[i + 1] = rgb[1]; data[i + 2] = rgb[2]; data[i + 3] = 255; } return { width: size, height: size, data }; };
/** Pictures of one size as layers of one texture. One that will not load is replaced by a plain grey, and the game goes on. */
export async function layers(paths: string[], size: number, srgb: boolean, aniso: number, plain: [number, number, number], onOne?: () => void): Promise<THREE.DataArrayTexture> {
  const all = new Uint8Array(size * size * 4 * paths.length);
  await Promise.all(paths.map(async (p, i) => { let q: Pixels; try { q = await files.pixels(p, size); if (q.width !== size) throw new Error("size"); } catch (e) { console.warn("Farwake: using a plain surface for", p, e); q = fallback(size, plain); } all.set(q.data as Uint8Array, i * size * size * 4); onOne?.(); }));
  const t = new THREE.DataArrayTexture(all, size, size, paths.length); t.format = THREE.RGBAFormat; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = aniso; t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.needsUpdate = true; return t;
}
export async function picture(path: string, srgb: boolean, aniso = 4, repeat = true): Promise<THREE.DataTexture> { const q = await files.pixels(path), t = new THREE.DataTexture(new Uint8Array(q.data.buffer, q.data.byteOffset, q.data.byteLength), q.width, q.height, THREE.RGBAFormat); t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = aniso; t.flipY = false; t.needsUpdate = true; return t; }
