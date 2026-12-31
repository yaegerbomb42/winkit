import * as THREE from "three";
import { CRATE, KIT_HEX, POWER_HEX, crateHeight, type Crate } from "@winkit/shared";
import type { Quality } from "../settings";
import { Kit, kitMaterial } from "./kit";

/** Room for the power crates, and for the classes of many people at once. */
const MOST = CRATE.most * 2 + 24, UP = new THREE.Vector3(0, 1, 0), BEAM = 70;
/** Seconds the canopy takes to fold once the crate is down. */
const FOLD = 1.4;

/** Power crates: the box, its parachute and a column of coloured light to run toward. Three draws, however many there are. */
export class SkyCrates {
  private all = new Map<number, Crate>(); private down = new Map<number, number>();
  private boxes: THREE.InstancedMesh; private chutes: THREE.InstancedMesh; private beams: THREE.InstancedMesh;
  private m = new THREE.Matrix4(); private q = new THREE.Quaternion(); private p = new THREE.Vector3(); private s = new THREE.Vector3(); private c = new THREE.Color(); private e = new THREE.Euler();

  constructor(scene: THREE.Scene, quality: Quality) {
    const inst = (g: THREE.BufferGeometry, mat: THREE.Material, shadow: boolean): THREE.InstancedMesh => { const i = new THREE.InstancedMesh(g, mat, MOST); i.count = 0; i.visible = false; i.frustumCulled = false; i.castShadow = shadow && quality.playerShadows; i.receiveShadow = shadow; i.instanceMatrix.setUsage(THREE.DynamicDrawUsage); scene.add(i); return i; }, steel = kitMaterial(quality.pbr, 0.5);
    this.boxes = inst(boxShape(), steel, true); steel.side = THREE.DoubleSide; this.chutes = inst(chuteShape(), steel, true);
    this.beams = inst(new THREE.CylinderGeometry(0.22, 0.34, BEAM, 16, 1, true).translate(0, BEAM / 2, 0), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: { t: { value: 0 } },
      vertexShader: "varying vec2 u; varying vec3 c; varying float far; void main(){ u = uv; c = instanceColor; vec4 w = instanceMatrix * vec4(position, 1.); far = smoothstep(3., 22., distance(w.xz, cameraPosition.xz)); gl_Position = projectionMatrix * viewMatrix * w; }",
      fragmentShader: "varying vec2 u; varying vec3 c; varying float far; uniform float t; void main(){ float a = pow(1. - u.y, 1.6) * (.8 + .2 * sin(u.y * 60. - t * 4.)); gl_FragColor = vec4(c * a * .34 * far, 1.); }" }), false);
    this.beams.setColorAt(0, this.c.setHex(0xffffff));
  }
  set(list: readonly Crate[]): void { this.clear(); for (const c of list) this.add(c); }
  add(c: Crate): void { this.all.set(c.id, c); }
  remove(id: number): Crate | null { const c = this.all.get(id) ?? null; this.all.delete(id); this.down.delete(id); return c; }
  clear(): void { this.all.clear(); this.down.clear(); }
  list(): IterableIterator<Crate> { return this.all.values(); }

  /** `landed` is told once about each crate that touches the ground while being watched. */
  update(tick: number, now: number, landed: (c: Crate) => void): void {
    let n = 0, k = 0; const t = now / 1000;
    for (const c of this.all.values()) {
      if (n >= MOST) break;
      const h = crateHeight(c, tick), sway = h > 0 ? Math.min(1, h / 12) : 0, y = c.y + h;
      if (h <= 0 && !this.down.has(c.id)) { const fresh = (tick - c.at) / 60 < CRATE.height / CRATE.fall + 1; this.down.set(c.id, fresh ? now : now - FOLD * 1000); if (fresh) landed(c); }
      const fold = h > 0 ? 0 : Math.min(1, (now - (this.down.get(c.id) ?? now)) / 1000 / FOLD), tilt = Math.sin(t * 1.3 + c.id) * 0.09 * sway;
      this.q.setFromEuler(this.e.set(tilt, c.id * 1.7, Math.cos(t * 1.1 + c.id) * 0.09 * sway)); this.p.set(c.x, y, c.z);
      this.boxes.setMatrixAt(n, this.m.compose(this.p, this.q, this.s.setScalar(1)));
      if (fold < 1) this.chutes.setMatrixAt(k++, this.m.compose(this.p, this.q, this.s.set(1 + fold * 0.5, Math.max(0.02, (1 - fold) ** 2), 1 + fold * 0.5)));
      this.beams.setMatrixAt(n, this.m.compose(this.p, this.q.setFromAxisAngle(UP, 0), this.s.setScalar(1))); this.beams.setColorAt(n, this.c.setHex(c.team ? KIT_HEX : POWER_HEX[c.power] ?? 0xffffff)); n++;
    }
    this.boxes.count = this.beams.count = n; this.chutes.count = k;
    for (const i of [this.boxes, this.beams, this.chutes]) { i.visible = i.count > 0; i.instanceMatrix.needsUpdate = true; }
    if (this.beams.instanceColor) this.beams.instanceColor.needsUpdate = true; (this.beams.material as THREE.ShaderMaterial).uniforms.t!.value = t;
  }
}

/** A reinforced supply case about a metre across, standing on its skids. */
function boxShape(): THREE.BufferGeometry {
  const k = new Kit(); k.paint(0x4c5238, 0.75, 0.1).round(1.1, 0.78, 0.8, 0.05, [0, 0.5, 0]).paint(0x2a2d2c, 0.5, 0.6);
  for (const x of [-0.42, 0.42]) k.box(0.09, 0.82, 0.84, [x, 0.5, 0]).box(0.1, 0.1, 0.95, [x, 0.05, 0]);
  for (const x of [-0.53, 0.53]) for (const z of [-0.38, 0.38]) k.box(0.1, 0.84, 0.1, [x, 0.5, z]);
  k.paint(0xe8c03a, 0.6).box(0.6, 0.12, 0.01, [0, 0.62, 0.405]).box(0.6, 0.12, 0.01, [0, 0.62, -0.405]).paint(0xe9e4d2, 0.4).box(0.22, 0.1, 0.03, [0, 0.4, 0.41]).box(0.22, 0.1, 0.03, [0, 0.4, -0.41]);
  return k.build();
}
/** Canopy in alternating gores, with its lines down to the corners of the case. */
function chuteShape(): THREE.BufferGeometry {
  const k = new Kit(), N = 10, R = 2.6, TOP = 5.6, RIM = 4.2;
  for (let i = 0; i < N; i++) {
    k.paint(i % 2 ? 0xe9e2d0 : 0xd0502e, 0.95).add(new THREE.SphereGeometry(R, 2, 5, (i / N) * Math.PI * 2, (Math.PI * 2) / N, 0, Math.PI / 2), [0, RIM, 0], [0, 0, 0], [1, (TOP - RIM) / R, 1]);
    const a = (i / N) * Math.PI * 2; k.paint(0xcfc9b8, 0.9).rod([Math.cos(a) * R, RIM, Math.sin(a) * R], [Math.sign(Math.cos(a) + 0.01) * 0.5, 0.92, Math.sign(Math.sin(a) + 0.01) * 0.36], 0.012, 0.012, 3);
  }
  return k.build();
}
