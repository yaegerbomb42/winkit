import * as THREE from "three";
import { smokeAt, type Flyer, type SmokeRow } from "@winkit/shared";

/** Most soft balls drawn, how many make a cloud, and the seconds one takes to swell and to thin out. */
const MOST = 440, PER_CLOUD = 14, SWELL = 0.9, THIN = 1.6;
interface Cloud { row: SmokeRow; age: number; left: number }
const rand = (n: number): number => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };

/** Clouds out of the smoke machine: soft balls that turn to the camera, all in one draw. They thin out toward the floor, which would cut them off in a line. */
export class SmokeView {
  private clouds = new Map<number, Cloud>(); private readonly mesh: THREE.InstancedMesh; private readonly look: THREE.InstancedBufferAttribute; private n = 0; private readonly m = new THREE.Matrix4();
  constructor(scene: THREE.Scene) {
    const g = new THREE.PlaneGeometry(2, 2); this.look = new THREE.InstancedBufferAttribute(new Float32Array(MOST * 3), 3); g.setAttribute("look", this.look);
    this.mesh = new THREE.InstancedMesh(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false,
      vertexShader: "attribute vec3 look; varying vec2 u; varying float a; varying float seed; varying float up; void main(){ u = position.xy; vec4 c = modelViewMatrix * instanceMatrix * vec4(0., 0., 0., 1.); float s = length(instanceMatrix[0].xyz); c.xy += position.xy * s; a = look.x * smoothstep(.2, 1.8, -c.z); seed = look.y; up = (inverse(viewMatrix) * c).y - look.z; gl_Position = projectionMatrix * c; }",
      fragmentShader: "varying vec2 u; varying float a; varying float seed; varying float up; void main(){ float r = length(u), w = atan(u.y, u.x); float edge = .82 + .1 * sin(w * 3. + seed * 6.) + .07 * sin(w * 5. - seed * 11.); float k = 1. - smoothstep(edge * .35, edge, r); if (k < .01) discard; gl_FragColor = vec4(mix(vec3(.6, .63, .67), vec3(.9, .92, .94), clamp(.55 + u.y * .5 + seed * .16, 0., 1.)), k * a * smoothstep(0., 1.1, up)); }" }), MOST);
    this.mesh.count = 0; this.mesh.frustumCulled = false; this.mesh.renderOrder = 3; this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.look.setUsage(THREE.DynamicDrawUsage); scene.add(this.mesh);
  }
  set(rows: readonly SmokeRow[]): void { this.clouds.clear(); for (const r of rows) this.clouds.set(r.id, { row: r, age: SWELL, left: THIN }); }
  add(row: SmokeRow): void { this.clouds.set(row.id, { row, age: this.clouds.get(row.id)?.age ?? 0, left: THIN }); }
  get rows(): SmokeRow[] { return [...this.clouds.values()].filter((c) => c.left > THIN * 0.4).map((c) => c.row); }
  /** How thick it is around the camera, 0 to 1. */
  around(p: THREE.Vector3): number { return this.clouds.size ? smokeAt(this.rows, p.x, p.y, p.z) : 0; }
  private put(x: number, y: number, z: number, size: number, alpha: number, seed: number, floor = -1e4): void { if (this.n >= MOST) return; this.mesh.setMatrixAt(this.n, this.m.makeScale(size, size, size).setPosition(x, y, z)); this.look.setXYZ(this.n++, alpha, seed, floor); }
  update(dt: number, tick: number, now: number, cam: THREE.Vector3, puffs: Iterable<Flyer>): void {
    this.n = 0; for (const [id, c] of [...this.clouds]) if (c.row.until <= tick && c.left <= dt) this.clouds.delete(id); else this.clouds.set(id, { row: c.row, age: c.age + dt, left: c.row.until <= tick ? c.left - dt : THIN });
    const far = (c: Cloud): number => Math.hypot(c.row.x - cam.x, c.row.y - cam.y, c.row.z - cam.z), t = now / 1000;
    for (const c of [...this.clouds.values()].sort((a, b) => far(b) - far(a))) {
      const { row } = c, grown = 1 - (1 - Math.min(1, c.age / SWELL)) ** 3, alpha = 0.8 * (c.left / THIN) * Math.min(1, c.age * 4);
      for (let i = 0; i < PER_CLOUD; i++) { const s = rand(row.id * 31 + i), w = i * 2.4 + t * 0.08 * (s - 0.5), up = (rand(row.id * 17 + i * 3) - 0.42) * 1.1, out = Math.sqrt(1 - Math.min(0.9, up * up)) * (0.25 + 0.4 * rand(row.id + i * 7)) * row.radius * grown; this.put(row.x + Math.cos(w) * out, row.y + up * row.radius * 0.55 * grown + Math.sin(t * 0.5 + s * 9) * 0.08, row.z + Math.sin(w) * out, row.radius * (0.42 + s * 0.22) * (0.3 + 0.7 * grown), alpha, s, row.y - row.radius * 0.35); }
    }
    for (const f of puffs) this.put(f.x, f.y, f.z, f.mega ? 0.9 : 0.42, 0.75, rand(f.id + 1));
    this.mesh.count = this.n; this.mesh.visible = this.n > 0; this.mesh.instanceMatrix.needsUpdate = true; this.look.needsUpdate = true;
  }
}
