import * as THREE from "three";
import { newHit } from "../../../shared/src/collide.ts";
import type { World } from "../../../shared/src/world.ts";
import { shared } from "./shade.ts";

const N = 48, CELL = 0.75, BOX = new THREE.Vector3(26, 16, 26), DROPS = 9000, RINGS = 1600;
/**
 * Rain that stops at roofs. A small map of the highest thing over each place around the eye is kept up to date a few
 * cells at a time; the drops and their rings on the ground both read it, so it never rains indoors.
 */
export class Rain {
  readonly group = new THREE.Group(); private tops = new Float32Array(N * N).fill(-1e4); private tex: THREE.DataTexture; private at = 0; private hit = newHit(); private last = { x: 1e9, z: 1e9 };
  private u = { fwTop: { value: null as THREE.Texture | null }, rAt: { value: new THREE.Vector3() }, rEye: { value: new THREE.Vector3() }, rFall: { value: new THREE.Vector3() }, rK: { value: 0 }, rT: { value: 0 }, rPix: { value: 0.0012 } };
  constructor(private world: World) {
    const t = (this.tex = new THREE.DataTexture(this.tops, N, N, THREE.RedFormat, THREE.FloatType)); t.minFilter = t.magFilter = THREE.NearestFilter; this.u.fwTop.value = t; const uniforms = { ...shared, ...this.u };
    const quads = (n: number): THREE.InstancedBufferGeometry => { const g = new THREE.InstancedBufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3)); g.setIndex([0, 1, 2, 0, 2, 3]); g.instanceCount = n; const h = new Float32Array(n * 4); for (let i = 0; i < h.length; i++) h[i] = Math.random(); g.setAttribute("ih", new THREE.InstancedBufferAttribute(h, 4)); return g; };
    const head = `attribute vec4 ih; uniform sampler2D fwTop; uniform vec3 rAt, rEye, rFall; uniform float rK, rT, rPix; varying vec2 vU; varying float vA; const vec3 B = vec3(${BOX.x.toFixed(1)}, ${BOX.y.toFixed(1)}, ${BOX.z.toFixed(1)});
float topAt(vec2 p) { ivec2 c = ivec2(floor(p / ${CELL})); c = ((c % ${N}) + ${N}) % ${N}; return texelFetch(fwTop, c, 0).r; }`, light = `uniform vec3 fwHorizon, fwZenith; varying vec2 vU; varying float vA;`;
    const drop = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide, uniforms, vertexShader: `${head}
void main() { vec3 r = mod(ih.xyz * B + rFall * (.88 + ih.w * .24) * 1. - rAt, B) - B * .5; vec3 w = rAt + rEye + r; float top = topAt(w.xz); vec3 p = cameraPosition + r, dir = normalize(vec3(.09, -1., .05) + vec3(ih.w - .5, 0., ih.x - .5) * .05), away = r; float d = length(away); vec3 side = normalize(cross(dir, away)); float wide = max(.0011, d * rPix * .5), l = .22 + .3 * ih.w;
 p += side * position.x * wide - dir * position.y * l; vU = position.xy; vA = rK * step(ih.w, rK) * .0011 / wide * (1. - smoothstep(9., 12.5, length(r.xz))) * smoothstep(.35, 1.1, d); if (w.y < top + .02) vA = 0.; gl_Position = vA <= 0. ? vec4(2., 2., 2., 1.) : projectionMatrix * viewMatrix * vec4(p, 1.); }`,
      fragmentShader: `${light} void main() { float a = (1. - vU.x * vU.x) * smoothstep(0., .25, vU.y) * smoothstep(1., .5, vU.y); gl_FragColor = vec4(fwHorizon * 1.25 + fwZenith * .3, a * vA * .4); }` });
    const ring = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide, uniforms, vertexShader: `${head}
float h1(float n) { return fract(sin(n * 91.345) * 47453.5); }
void main() { float t = rT * (2.6 + ih.w) + ih.z * 40., life = fract(t), n = floor(t) + ih.x * 311.; vec2 q = vec2(h1(n), h1(n + 17.3)) * 14., r = mod(q - (rAt + rEye).xz, 14.) - 7., w = (rAt + rEye).xz + r; float top = topAt(w); bool up = ih.y < .5; float d = length(r); vec3 p = vec3(cameraPosition.x + r.x, top - (rAt.y + rEye.y) + cameraPosition.y + .008, cameraPosition.z + r.y);
 if (up) { vec3 side = normalize(vec3(r.y, 0., -r.x)); p += side * position.x * (.004 + .014 * life) + vec3(0., position.y * (.032 * sin(life * 3.14) + .003), 0.); vU = vec2(position.x, position.y + 4.); } else { p.xz += vec2(position.x, position.y * 2. - 1.) * (.006 + .032 * life); vU = vec2(position.x, position.y * 2. - 1.); }
 vA = rK * (1. - life) * (1. - smoothstep(4., 7., d)); gl_Position = vA <= 0. || top < -999. ? vec4(2., 2., 2., 1.) : projectionMatrix * viewMatrix * vec4(p, 1.); }`,
      fragmentShader: `${light} void main() { float a; if (vU.y > 2.) { float y = vU.y - 4.; a = smoothstep(.45, .0, abs(abs(vU.x) - y * .75)) * (1. - y * .7) * .3; } else { float d = length(vU); a = smoothstep(.25, .0, abs(d - .74)) * .26; } gl_FragColor = vec4(fwHorizon * 1.1 + fwZenith * .3, a * vA); if (gl_FragColor.a < .004) discard; }` });
    for (const [g, m] of [[quads(DROPS), drop], [quads(RINGS), ring]] as const) { const o = new THREE.Mesh(g, m); o.frustumCulled = false; o.renderOrder = 6; this.group.add(o); }
    this.group.visible = false;
  }
  /** Which cell of the world a slot of the map stands for, nearest to the eye. */
  private look(n: number, x: number, y: number, z: number): void {
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL), wrap = (slot: number, c: number): number => c + ((((slot - c) % N) + N + N / 2) % N) - N / 2, i = n % N, j = Math.floor(n / N), wx = (wrap(i, cx) + 0.5) * CELL, wz = (wrap(j, cz) + 0.5) * CELL;
    this.tops[n] = Math.max(this.world.space.support(wx, wz, y + 45, y - 60, this.hit) ? this.hit.y : -1e4, this.world.terrain.water(wx, wz));
  }
  /** `p` is where the eye is in the world. */
  update(dt: number, p: THREE.Vector3, rain: number, pixel: number): void {
    const u = this.u; this.group.visible = rain > 0.02; if (!this.group.visible) { this.last.x = 1e9; return; } const far = Math.hypot(p.x - this.last.x, p.z - this.last.z) > 9; this.last.x = p.x; this.last.z = p.z; for (let k = far ? N * N : 150; k > 0; k--) { this.look(this.at, p.x, p.y, p.z); this.at = (this.at + 1) % (N * N); } this.tex.needsUpdate = true;
    u.rK.value = rain; u.rT.value = (u.rT.value + dt) % 600; u.rPix.value = pixel; const f = u.rFall.value; f.x += 0.8 * dt; f.y -= 9 * dt; f.z += 0.45 * dt; if (f.y < -7200) f.set(0, 0, 0); // The eye's place is split in two so that the shader never adds a small number to a large one
    u.rAt.value.copy(p); u.rEye.value.set(0, 0, 0);
  }
}
