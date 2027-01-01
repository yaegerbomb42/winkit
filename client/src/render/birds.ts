import * as THREE from "three";
import { mulberry, type GameMap } from "@winkit/shared";

const FLOCKS = 9, EACH = 7, ALL = FLOCKS * EACH;
/** Seconds in the air, seconds before they dare come back, and how near a shot has to be to scare them. */
const FLIGHT = 9, AWAY = 45, NERVES = 42;
interface Flock { x: number; y: number; z: number; /** When it was scared off, and which way it went. */ at: number; dir: number }

/** Crows that pick at open ground until somebody fires nearby. One draw for all of them, and nothing to work out while they sit. */
export class Birds {
  private flocks: Flock[]; private mesh: THREE.Mesh; private u = { now: { value: 0 } }; private fled: THREE.InstancedBufferAttribute;
  remove(): void { this.mesh.removeFromParent(); this.mesh.geometry.dispose(); (this.mesh.material as THREE.Material).dispose(); }
  constructor(scene: THREE.Scene, map: GameMap) {
    const R = mulberry(77), far: Flock[] = []; for (let i = 0; i < 400 && far.length < FLOCKS; i++) { const s = map.spawns[Math.floor(R() * map.spawns.length)]; if (s && far.every((f) => Math.hypot(f.x - s.x, f.z - s.z) > 55)) far.push({ x: s.x, y: s.y, z: s.z, at: -1e4, dir: 0 }); }
    this.flocks = far; const g = new THREE.InstancedBufferGeometry(), home = new Float32Array(ALL * 4); this.fled = new THREE.InstancedBufferAttribute(new Float32Array(ALL * 2).fill(-1e4), 2);
    // A body and two wings. x < 0 or > 0 is a wing tip and flaps
    g.setAttribute("position", new THREE.Float32BufferAttribute([0, 0.03, -0.2, -0.035, 0, 0.12, 0.035, 0, 0.12, 0, 0.02, -0.08, 0, 0.02, 0.09, -0.36, 0.02, 0.04, 0, 0.02, -0.08, 0.36, 0.02, 0.04, 0, 0.02, 0.09], 3));
    far.forEach((f, i) => { for (let k = 0; k < EACH; k++) { const a = R() * 6.283, r = 0.6 + R() * 2.6; home.set([f.x + Math.sin(a) * r, f.y + 0.09, f.z + Math.cos(a) * r, R()], (i * EACH + k) * 4); } });
    g.setAttribute("home", new THREE.InstancedBufferAttribute(home, 4)); g.setAttribute("fled", this.fled); g.instanceCount = far.length * EACH;
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ side: THREE.DoubleSide, uniforms: this.u,
      vertexShader: `attribute vec4 home; attribute vec2 fled; uniform float now; varying float far;
        void main(){ float t = now - fled.x - home.w * .5, gone = ${(FLIGHT + AWAY).toFixed(1)}, up = step(0., t) * step(t, gone), s = clamp(t, 0., ${FLIGHT.toFixed(1)}) * up;
          float yaw = up > 0. ? fled.y + (home.w - .5) * 1.5 + sin(s * .9 + home.w * 9.) * .3 : home.w * 6.283, flap = up > 0. ? sin(now * 26. + home.w * 40.) * .24 : 0.;
          vec3 p = position; float tip = step(.2, abs(p.x)); if (up < .5) { p.x *= mix(1., .22, tip); p.y += sin(now * 3. + home.w * 50.) * .02 * step(p.z, -.15); } p.y += tip * flap;
          float c = cos(yaw), n = sin(yaw); p = vec3(p.x * c + p.z * n, p.y, -p.x * n + p.z * c);
          vec3 w = home.xyz + p + vec3(-n, 0., -c) * s * (5. + home.w * 3.) + vec3(0., 1., 0.) * s * (2.6 + home.w * 1.8);
          float size = t > ${FLIGHT.toFixed(1)} && up > 0. ? 0. : 1.; vec4 v = viewMatrix * vec4(mix(home.xyz, w, size), 1.); far = length(v.xyz); gl_Position = projectionMatrix * v; }`,
      fragmentShader: `varying float far; void main(){ gl_FragColor = vec4(mix(vec3(.022,.022,.028), vec3(.42,.42,.4), 1. - exp(-pow(far * .0034, 2.))), 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }` })); this.mesh.frustumCulled = false; scene.add(this.mesh);
  }
  update(now: number): void { this.u.now.value = now / 1000; }
  /** A bang at this place. Returns where flocks took off, for the sound of it. */
  scare(x: number, z: number, now: number, nerves = NERVES): { x: number; y: number; z: number }[] {
    const t = now / 1000, up = this.flocks.filter((f) => t - f.at > FLIGHT + AWAY && Math.hypot(f.x - x, f.z - z) < nerves);
    for (const f of up) {
      const i = this.flocks.indexOf(f); f.at = t; f.dir = Math.atan2(-(f.x - x), -(f.z - z)); for (let k = 0; k < EACH; k++) this.fled.setXY(i * EACH + k, t, f.dir); this.fled.needsUpdate = true;
    }
    return up;
  }
}
