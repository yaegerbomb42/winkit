import * as THREE from "three";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";
import { files } from "./files.ts";
import { clearMaterial, workMaterial } from "./made.ts";

const loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
export async function gltf(path: string): Promise<GLTF> { return loader.parseAsync(await files.bytes(path), ""); }
const plain = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): THREE.BufferAttribute => { const n = a.count, k = a.itemSize, o = new Float32Array(n * k); for (let i = 0; i < n; i++) for (let j = 0; j < k; j++) o[i * k + j] = a.getComponent(i, j); return new THREE.BufferAttribute(o, k); };
/** Points come packed small. They are unpacked once into the frame of their root, in metres, so that wear and grain know their size. */
export function unpack(root: THREE.Object3D): void { root.updateMatrixWorld(true); const inv = root.matrixWorld.clone().invert(), m = new THREE.Matrix4(); root.traverse((o) => { const q = o as THREE.Mesh; if (!q.isMesh) return; const g = q.geometry; g.setAttribute("position", plain(g.attributes.position!)); g.setAttribute("normal", plain(g.attributes.normal!)); m.multiplyMatrices(inv, q.matrixWorld); g.applyMatrix4(m); q.position.set(0, 0, 0); q.quaternion.identity(); q.scale.set(1, 1, 1); q.updateMatrix(); }); }
/** Every root of a file of made things, by name, dressed in the one material for made things. */
export async function made(path: string, size = 1, o: Parameters<typeof workMaterial>[1] = {}): Promise<Map<string, THREE.Object3D>> {
  const { scene } = await gltf(path), work = workMaterial(size, o), clear = clearMaterial(), out = new Map<string, THREE.Object3D>(); for (const r of [...scene.children]) { scene.remove(r); r.updateMatrixWorld(true); unpack(r); r.traverse((q) => { const k = q as THREE.Mesh; if (k.isMesh) { k.material = (k.material as THREE.Material).name === "clear" ? clear : work; k.castShadow = k.receiveShadow = true; } }); out.set(r.name, r); } return out;
}
