import * as THREE from "three";

/*
 * Scanned models. The rifle is packed by scripts/assets/gun.mjs, everything else by scripts/assets/models.mjs.
 * Credits are in assets/README.md.
 */
export interface Sheet { map: THREE.Texture; normal: THREE.Texture | null; orm: THREE.Texture | null }
export interface Far { position: Float32Array; color: Uint8Array }
export interface GunAssets { body: THREE.BufferGeometry; magazine: THREE.BufferGeometry; far: Far; sheet: Sheet }
export let gun: GunAssets;
export type ScanName = "sniper" | "axe" | "med" | "armor";
export const scans = {} as Record<ScanName, { geo: THREE.BufferGeometry; bolt: THREE.BufferGeometry | null; far: Far | null; sheet: Sheet }>;

const base = `${import.meta.env.BASE_URL}gun/`;
async function bytes(name: string) { const r = await fetch(base + name); if (!r.ok) throw new Error(`Missing ${name}`); return r.arrayBuffer(); }
function unpack(b: ArrayBuffer) {
  const v = new DataView(b), n = v.getUint32(0, true), k = v.getUint32(4, true), g = new THREE.BufferGeometry(), pos = new Float32Array(n * 3), q = new Int16Array(b, 8, n * 3);
  for (let i = 0; i < pos.length; i++) pos[i] = q[i]! / 32000;
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.BufferAttribute(new Uint16Array(b, 8 + n * 6, n * 2), 2, true));
  g.setAttribute("normal", new THREE.BufferAttribute(new Int8Array(b, 8 + n * 10, n * 4), 4, true)); g.setIndex(new THREE.BufferAttribute(new Uint16Array(b.slice(8 + n * 14, 8 + n * 14 + k * 2)), 1)); return g;
}
function unpackFar(b: ArrayBuffer): Far {
  const v = new DataView(b), n = v.getUint32(0, true), position = new Float32Array(n * 3), color = new Uint8Array(n * 3);
  for (let i = 0; i < n; i++) for (let j = 0; j < 3; j++) { position[i * 3 + j] = v.getInt16(4 + i * 10 + j * 2, true) / 32000; color[i * 3 + j] = v.getUint8(4 + i * 10 + 6 + j); }
  return { position, color };
}
export async function loadGuns(pbr: boolean, aniso: number) {
  const tl = new THREE.TextureLoader(), sheet = async (name: string, flip: boolean): Promise<Sheet> => {
    const tex = async (n: string, srgb = false) => { const t = await tl.loadAsync(base + name + n); t.flipY = flip; if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = aniso; return t; };
    const [map, normal, orm] = await Promise.all([tex("color.webp", true), pbr ? tex("normal.webp") : null, pbr ? tex("orm.webp") : null]); return { map, normal, orm };
  };
  const scan = async (name: ScanName, bolt: boolean, world: boolean) => { const [geo, b, f, s] = await Promise.all([bytes(`${name}.bin`).then(unpack), bolt ? bytes(`${name}_bolt.bin`).then(unpack) : null, world ? bytes(`${name}_world.bin`).then(unpackFar) : null, sheet(`${name}_`, false)]); scans[name] = { geo, bolt: b, far: f, sheet: s }; };
  const [body, magazine, far, s] = await Promise.all([bytes("rifle.bin").then(unpack), bytes("magazine.bin").then(unpack), bytes("world.bin").then(unpackFar), sheet("", true), scan("sniper", true, true), scan("axe", false, true), scan("med", false, false), scan("armor", false, false)]);
  gun = { body, magazine, far, sheet: s };
}
export function scanMaterial(s: Sheet, pbr: boolean, metal = 0.8, env = 1.1) { return pbr ? new THREE.MeshStandardMaterial({ map: s.map, normalMap: s.normal, roughnessMap: s.orm, metalnessMap: s.orm, metalness: metal, roughness: 1, envMapIntensity: env }) : new THREE.MeshLambertMaterial({ map: s.map }); }
