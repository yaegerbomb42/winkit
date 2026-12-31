import * as THREE from "three";
import type { Reticle } from "./fittings";

/* What is lit in a sight: a dot, a dot in a ring, or a fine cross. Drawn at the very middle of the view, where the shot goes. */
const RED = new THREE.Color(3, 0.18, 0.1), AT = -0.3, /** Field of view the sizes are meant for. */ USUAL = 40;
const flat = (geo: THREE.BufferGeometry, mat: THREE.Material): THREE.Mesh => { const m = new THREE.Mesh(geo, mat); m.renderOrder = 10; return m; };
export class Sight {
  readonly root = new THREE.Group();
  private lit = new THREE.MeshBasicMaterial({ color: RED, depthTest: false, transparent: true, toneMapped: false }); private ink = new THREE.MeshBasicMaterial({ color: 0x050505, depthTest: false, transparent: true });
  private parts: Readonly<Record<Reticle, THREE.Object3D>>;
  constructor() {
    const dot = flat(new THREE.CircleGeometry(0.00115, 20), this.lit), ring = new THREE.Group(), cross = new THREE.Group(); ring.add(flat(new THREE.CircleGeometry(0.0007, 16), this.lit), flat(new THREE.RingGeometry(0.0068, 0.0075, 56), this.lit));
    for (let i = 0; i < 4; i++) { const tick = flat(new THREE.PlaneGeometry(0.0007, 0.0022), this.lit); tick.rotation.z = (i * Math.PI) / 2; tick.position.set(Math.sin(i * Math.PI / 2) * -0.0084, Math.cos(i * Math.PI / 2) * 0.0084, 0); ring.add(tick); }
    for (const [w, h, x, y] of [[0.0125, 0.00022, -0.0085, 0], [0.0125, 0.00022, 0.0085, 0], [0.00022, 0.0125, 0, -0.0085], [0.014, 0.001, -0.0222, 0], [0.014, 0.001, 0.0222, 0], [0.001, 0.014, 0, -0.0222]] as const) { const line = flat(new THREE.PlaneGeometry(w, h), this.ink); line.position.set(x, y, 0); cross.add(line); }
    for (let i = 1; i <= 3; i++) { const mil = flat(new THREE.PlaneGeometry(0.0022, 0.00022), this.ink); mil.position.y = -0.0035 * i; cross.add(mil); } cross.add(flat(new THREE.CircleGeometry(0.0006, 16), this.lit));
    this.parts = { dot, ring, cross }; this.root.add(dot, ring, cross); this.root.position.z = AT; this.root.visible = false;
  }
  /** `clear` 0..1; the size on screen stays the same whatever the field of view. */
  update(which: Reticle | null, clear: number, fov: number): void {
    this.root.visible = which !== null && clear > 0; if (!this.root.visible) return; for (const [k, o] of Object.entries(this.parts)) o.visible = k === which;
    this.lit.opacity = this.ink.opacity = clear; this.root.scale.setScalar(Math.tan((fov * Math.PI) / 360) / Math.tan((USUAL * Math.PI) / 360));
  }
}
