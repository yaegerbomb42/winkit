import * as THREE from "three";
import type { Vec3 } from "@winkit/shared";

/** Smallest size of the mark, and how much it grows for each metre of distance, so that it can be read from any height. */
const LEAST = 1.6, GROWS = 0.022;
/** A ring with a cross on the ground: here I come down if I keep going like this. */
export class Target {
  private mesh: THREE.Mesh; private to = new THREE.Vector3(); private shown = false;
  constructor(scene: THREE.Scene) {
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({ transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: "varying vec2 u; void main(){ u = uv * 2. - 1.; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",
      fragmentShader: "varying vec2 u; void main(){ float r = length(u), w = fwidth(r), ring = smoothstep(.74 - w, .74, r) * smoothstep(.92 + w, .92, r), c = max(step(abs(u.x), .05), step(abs(u.y), .05)) * step(r, .34), dark = smoothstep(.68, .74, r) * smoothstep(1., .92, r); float a = max(ring, c); if (a + dark < .02) discard; gl_FragColor = vec4(mix(vec3(0.), vec3(1., .82, .3), a), max(a * .95, dark * .35)); }" }));
    this.mesh.visible = false; this.mesh.frustumCulled = false; this.mesh.renderOrder = 5; scene.add(this.mesh);
  }
  /** For the little map. */
  get at(): Vec3 | null { return this.shown ? this.to : null; }
  show(at: Vec3 | null, eye: Vec3, dt: number): void {
    this.mesh.visible = !!at; if (!at) { this.shown = false; return; } this.to.set(at.x, at.y + 0.06, at.z);
    if (this.shown) this.mesh.position.lerp(this.to, 1 - Math.exp(-14 * dt)); else this.mesh.position.copy(this.to); this.shown = true;
    this.mesh.scale.setScalar(Math.max(LEAST, Math.hypot(at.x - eye.x, at.y - eye.y, at.z - eye.z) * GROWS));
  }
}
