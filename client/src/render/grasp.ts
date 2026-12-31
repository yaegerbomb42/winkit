import * as THREE from "three";
import type { HandHold, OwnHolds } from "../own-holds";
import { Kit, WEBBING } from "./kit";

const GLOVE = 0x4b4639, PAD = 0x2b2923, CLOTH = 0x706a55, H = Math.PI / 2, FOREARM = 0.62;
/** Where my shoulders are, seen from my eyes. */
const SHOULDER = new THREE.Vector3(0.21, -0.34, 0.12);
/** Below this a hand is not worth drawing. */
const LEAST = 0.04;

/** A fist closed round a bar that lies along X at the origin, with the forearm behind it along +Z. */
function buildFist(side: 1 | -1): THREE.BufferGeometry {
  const k = new Kit(); k.paint(GLOVE, 0.86, 0, WEBBING).round(0.088, 0.05, 0.07, 0.02, [0, 0.02, 0.036], [0.35, 0, 0], 3);
  for (let i = 0; i < 4; i++) { const x = (i - 1.5) * 0.0205; k.capsule(0.0105, 0.03, [x, 0.03, -0.004], [H - 0.35, 0, 0], 8).capsule(0.0102, 0.026, [x, 0.008, -0.026], [0.1, 0, 0], 8).capsule(0.0098, 0.018, [x, -0.016, -0.012], [H + 0.5, 0, 0], 8); }
  k.capsule(0.0115, 0.04, [-side * 0.034, -0.014, 0.02], [H + 0.2, 0, side * 0.5], 8);
  k.paint(PAD, 0.7).round(0.074, 0.014, 0.022, 0.006, [0, 0.043, 0.012], [0.2, 0, 0]).cyl(0.036, 0.034, 0.05, [0, 0.008, 0.094], [H, 0, 0], 18);
  k.paint(CLOTH, 0.93, 0, 1).cyl(0.058, 0.036, FOREARM - 0.1, [0, 0.004, 0.1 + (FOREARM - 0.1) / 2], [H, 0, 0], 18); return k.build();
}

/** My two hands while they hold on to a ladder or an edge. Drawn with the gun, so they never sink into the wall. */
export class Grasp {
  readonly root = new THREE.Group(); private readonly hands: readonly [THREE.Mesh, THREE.Mesh]; private readonly to = new THREE.Vector3(); private readonly back = new THREE.Quaternion();
  constructor(sleeves: THREE.Material) {
    this.hands = [new THREE.Mesh(buildFist(-1), sleeves), new THREE.Mesh(buildFist(1), sleeves)];
    for (const h of this.hands) { h.visible = false; h.frustumCulled = false; this.root.add(h); }
  }
  /** `cam` looks at the world and `own` at the hands: with another angle of view, so places are moved to where they show up. */
  update(holds: OwnHolds, cam: THREE.PerspectiveCamera, own: THREE.PerspectiveCamera): void {
    const k = Math.tan((cam.fov * Math.PI) / 360) / Math.tan((own.fov * Math.PI) / 360); this.back.copy(cam.quaternion).invert();
    this.place(this.hands[0], holds.left, -1, cam, k); this.place(this.hands[1], holds.right, 1, cam, k);
  }
  private place(m: THREE.Mesh, h: HandHold, side: number, cam: THREE.PerspectiveCamera, k: number): void {
    m.visible = h.k > LEAST; if (!m.visible) return;
    const p = this.to.set(h.at.x, h.at.y, h.at.z).sub(cam.position).applyQuaternion(this.back); p.x /= k; p.y /= k;
    m.position.set(side * 0.24, -0.5, -0.12).lerp(p, h.k); m.lookAt(side * SHOULDER.x, SHOULDER.y, SHOULDER.z);
  }
}
