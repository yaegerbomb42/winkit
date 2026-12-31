import * as THREE from "three";

const V = (x = 0, y = 0, z = 0): THREE.Vector3 => new THREE.Vector3(x, y, z), a = V(), b = V(), c = V(), d = V(), e = V(), q0 = new THREE.Quaternion(), q1 = new THREE.Quaternion(), q2 = new THREE.Quaternion(), m0 = new THREE.Matrix4();
export type Side = "L" | "R";
/** How a hand sits on something, in the frame of that thing: where the wrist is, which way fingers and palm look, how far the fingers close. */
export interface Hold { at: THREE.Vector3; fingers: THREE.Vector3; palm: THREE.Vector3; curl: [number, number, number, number, number]; spread?: number }
const hold = (at: [number, number, number], f: [number, number, number], p: [number, number, number], curl: Hold["curl"], spread = 0): Hold => ({ at: V(...at), fingers: V(...f).normalize(), palm: V(...p).normalize(), curl, spread });
export const HOLDS = {
  grip: hold([0.028, -0.035, 0.098], [-0.1, -0.28, -1], [-1, 0.02, 0.12], [0.55, 0.34, 1.12, 1.16, 1.2]), guard: hold([-0.05, -0.004, -0.2], [0.6, 0.05, -0.78], [0.3, 1, 0.12], [0.5, 0.95, 1.0, 1.0, 1.0]), vert: hold([-0.052, -0.02, -0.262], [0.62, -0.1, -0.7], [1, 0.05, 0.4], [0.5, 1.1, 1.15, 1.2, 1.2]), mag: hold([-0.045, -0.09, -0.02], [0.62, 0.1, -0.7], [1, 0.1, 0.3], [0.4, 0.9, 0.95, 1, 1]), bolt: hold([-0.07, 0.07, -0.0], [0.9, -0.1, -0.35], [0.1, -1, 0.1], [0.3, 1.0, 1.1, 1.2, 1.2]), open: hold([-0.17, -0.05, -0.33], [0.25, 0.25, -1], [0.6, -0.55, -0.2], [0.1, 0.15, 0.2, 0.3, 0.35], 0.12),
} satisfies Record<string, Hold>;
/** The bones of one person, and the few ways they are bent by hand rather than by a recording. */
export class Rig {
  readonly bone = new Map<string, THREE.Bone>(); private frame = new Map<Side, { hand: THREE.Quaternion; curlAxis: THREE.Vector3 }>(); private rest = new Map<THREE.Bone, THREE.Quaternion>();
  constructor(readonly root: THREE.Object3D) {
    root.traverse((o) => { if ((o as THREE.Bone).isBone) { this.bone.set(o.name, o as THREE.Bone); this.rest.set(o as THREE.Bone, o.quaternion.clone()); } });
    for (const s of ["L", "R"] as const) { // Which way fingers and palm look in the hand's own frame, read off the bones
      const mid = this.get(`${s}_Finger2`).position, th = this.get(`${s}_Finger1`).position, lit = this.get(`${s}_Finger4`).position, f = mid.clone().normalize(), side = th.clone().sub(lit); side.addScaledVector(f, -side.dot(f)).normalize(); const palm = V().crossVectors(side, f).multiplyScalar(s === "R" ? 1 : -1); this.frame.set(s, { hand: basis(f, palm).invert(), curlAxis: side.clone().multiplyScalar(s === "R" ? 1 : -1) });
    }
  }
  get(n: string): THREE.Bone { const o = this.bone.get(n); if (!o) throw new Error(`no bone ${n}`); return o; }
  /** Turns a bone by a rotation given in the world. */
  turn(o: THREE.Object3D, by: THREE.Quaternion): void { o.parent!.getWorldQuaternion(q0); q1.copy(q0).invert().multiply(by).multiply(q0); o.quaternion.premultiply(q1); o.updateWorldMatrix(false, true); }
  private aim(o: THREE.Object3D, child: THREE.Object3D, to: THREE.Vector3): void { o.getWorldPosition(a); child.getWorldPosition(b).sub(a).normalize(); c.copy(to).sub(a).normalize(); this.turn(o, q2.setFromUnitVectors(b, c)); }
  /** Two bones reach for a point; `pole` is a direction in the world that the joint prefers. */
  reach(up: string, low: string, end: string, to: THREE.Vector3, pole: THREE.Vector3): void {
    const U = this.get(up), L = this.get(low), E = this.get(end); U.updateWorldMatrix(true, true); const s = U.getWorldPosition(V()), k = L.getWorldPosition(V()), h = E.getWorldPosition(V()), l1 = s.distanceTo(k), l2 = k.distanceTo(h), dir = to.clone().sub(s), dist = Math.min(dir.length(), (l1 + l2) * 0.998); dir.normalize(); const x = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist), y = Math.sqrt(Math.max(0, l1 * l1 - x * x)); d.copy(pole).addScaledVector(dir, -pole.dot(dir)).normalize(); const elbow = s.clone().addScaledVector(dir, x).addScaledVector(d, y); this.aim(U, L, elbow); this.aim(L, E, e.copy(s).addScaledVector(dir, dist));
  }
  /** A hand on a thing whose frame is given by its world matrix. */
  hand(s: Side, h: Hold, on: THREE.Matrix4, pole: THREE.Vector3, twist = 0.5): void {
    const at = h.at.clone().applyMatrix4(on); this.reach(`${s}_UpperArm`, `${s}_Forearm`, `${s}_Hand`, at, pole); const H = this.get(`${s}_Hand`), F = this.get(`${s}_Forearm`), fr = this.frame.get(s)!; m0.extractRotation(on); const w = q2.setFromRotationMatrix(m0).clone().multiply(basis(h.fingers, h.palm)).multiply(fr.hand);
    // Half of the wrist's turn about the arm belongs to the forearm
    H.getWorldQuaternion(q0); const rel = w.clone().multiply(q0.clone().invert()), ax = H.getWorldPosition(V()).sub(F.getWorldPosition(V())).normalize(), p = V(rel.x, rel.y, rel.z).dot(ax), tw = new THREE.Quaternion(ax.x * p, ax.y * p, ax.z * p, rel.w).normalize(); if (tw.w < 0) tw.set(-tw.x, -tw.y, -tw.z, -tw.w); this.turn(F, new THREE.Quaternion().slerp(tw, twist)); H.parent!.getWorldQuaternion(q0); H.quaternion.copy(q0.invert().multiply(w)); this.curl(s, h); H.updateWorldMatrix(false, true);
  }
  /** Every joint of a finger closes about the same line across the hand; the thumb closes over the others. */
  curl(s: Side, h: Hold): void {
    const ax = this.frame.get(s)!.curlAxis, f = this.get(`${s}_Finger2`).position; for (let i = 0; i < 5; i++) { const inHand = i ? ax.clone() : d.copy(ax).applyAxisAngle(e.copy(f).normalize(), (s === "R" ? 1 : -1) * 0.9).clone(), up = new THREE.Quaternion(); for (let j = 0; j < 3; j++) { const o = this.bone.get(`${s}_Finger${i}${j || ""}`); if (!o) continue; const r = this.rest.get(o)!, local = inHand.clone().applyQuaternion(up.clone().invert()), k = h.curl[i]! * (i ? [0.85, 1.05, 0.7][j]! : [0.3, 0.5, 0.6][j]!); o.quaternion.copy(q0.setFromAxisAngle(local, k)).multiply(r); if (!j && i && h.spread) o.quaternion.premultiply(q1.setFromAxisAngle(c.crossVectors(ax, f).normalize(), (i - 2.5) * h.spread)); up.multiply(r); } }
  }
  reset(): void { for (const [o, r] of this.rest) o.quaternion.copy(r); }
}
function basis(f: THREE.Vector3, p: THREE.Vector3): THREE.Quaternion { const x = f.clone().normalize(), y = p.clone().addScaledVector(x, -p.dot(x)).normalize(), z = V().crossVectors(x, y); return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)); }
