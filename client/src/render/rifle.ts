import * as THREE from "three";
import { gun, type Far } from "./gun";
import type { Kit } from "./kit";

/* Where things are on the rifle. Metres, -Z is forward, the origin is where the grip meets the receiver. */
export const OPTIC_Y = 0.118, OPTIC_Z = -0.05, MUZZLE = new THREE.Vector3(0, 0.045, -0.59);
export const GRIP_POS = new THREE.Vector3(0, -0.045, 0.022), GUARD_POS = new THREE.Vector3(0, 0.014, -0.255), MAG_POS = new THREE.Vector3(0, -0.06, -0.105), EJECT = new THREE.Vector3(0.03, 0.045, -0.09);
const BLACK = 0x1d1f21, H = Math.PI / 2;

/** The scan was lit from everywhere; outdoors its colours come out pale. */
const FINISH = 0.62;
/** The rifle other players carry, as part of their body. */
export function addWorldRifle(k: Kit) { addFar(k, gun.far); addOptic(k, false); }
export function addFar(k: Kit, f: Far, metal = 0.45) { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(f.position.slice(), 3)); g.computeVertexNormals(); k.paint(0xffffff, 0.45, metal).add(g, [0, 0, 0], undefined, undefined, f.color.map((c) => c * FINISH)); }
/** Tube red dot on a riser. */
export function addOptic(k: Kit, detail: boolean) {
  const seg = detail ? 28 : 12;
  k.paint(BLACK, 0.45, 0.45).round(0.024, 0.024, 0.034, 0.004, [0, 0.083, OPTIC_Z]);
  k.add(new THREE.CylinderGeometry(0.0255, 0.0255, 0.044, seg, 1, true), [0, OPTIC_Y, OPTIC_Z], [H, 0, 0]);
  if (!detail) return;
  k.paint(0x08090a, 0.8).add(new THREE.CylinderGeometry(0.0232, 0.0232, 0.044, 36, 1, true).scale(-1, 1, 1), [0, OPTIC_Y, OPTIC_Z], [H, 0, 0]);
  k.paint(BLACK, 0.45, 0.45); for (const z of [-0.022, 0.022]) k.add(new THREE.TorusGeometry(0.0243, 0.0018, 10, 44), [0, OPTIC_Y, OPTIC_Z + z]);
  k.cyl(0.0075, 0.0075, 0.012, [0.029, OPTIC_Y, OPTIC_Z - 0.004], [0, 0, H], 14).cyl(0.006, 0.006, 0.009, [0, OPTIC_Y + 0.0285, OPTIC_Z - 0.004], undefined, 14);
  for (let i = 0; i < 12; i++) k.box(0.0135, 0.0015, 0.0015, [0.029, OPTIC_Y + Math.cos(i * 0.524) * 0.0075, OPTIC_Z - 0.004 + Math.sin(i * 0.524) * 0.0075], [i * 0.524, 0, 0]);
}
