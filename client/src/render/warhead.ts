import * as THREE from "three";
import type { Zone } from "@winkit/shared";

type Blast = Zone["blasts"][number];
/** Seconds from the siren to the ground, how high it is first seen, and how far out. */
export const FALL = 10;
const HEIGHT = 380, OUT = 210, GATHERS = 0.82, LINGER = 9, FLASH = 3.2, SIZE = 2.1;
/** Seconds that a stretch of trail takes to spread to its full width. */
const SPREAD = 7;

/** Where a warhead is at `t` seconds into the match: in from beyond the edge of the map, steeply. Null before it is seen; on the ground afterwards. */
export function fallPoint(z: Zone, b: Blast, t: number): THREE.Vector3 | null {
  const left = b.at - t; if (left > FALL) return null;
  const k = Math.max(0, left / FALL) ** GATHERS, dx = b.x - z.x, dz = b.z - z.z, l = Math.hypot(dx, dz) || 1; return new THREE.Vector3(b.x + (dx / l) * OUT * k, HEIGHT * k, b.z + (dz / l) * OUT * k);
}

/** One warhead on its way down: the body, the glow of the air in front of it, and the trail it leaves. Three draw calls for ten seconds, none otherwise. */
export class Warhead {
  private readonly body: THREE.Mesh; private readonly glow: THREE.Mesh; private readonly trail: THREE.Mesh;
  private readonly gu = { size: { value: 1 }, power: { value: 1 }, tint: { value: new THREE.Color(1, 0.55, 0.2) } };
  private readonly tu = { head: { value: new THREE.Vector3() }, tail: { value: new THREE.Vector3() }, t: { value: 0 }, fade: { value: 1 }, hot: { value: 1 } };
  constructor(private readonly group: THREE.Group, private readonly zone: Zone, private readonly blast: Blast) {
    this.body = new THREE.Mesh(BODY, new THREE.MeshStandardMaterial({ color: 0x2b2927, roughness: 0.55, metalness: 0.6, emissive: 0xff5a1c, emissiveIntensity: 0.07, fog: false }));
    this.glow = new THREE.Mesh(QUAD, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: this.gu, vertexShader: GLOW_VERTEX, fragmentShader: GLOW_FRAGMENT }));
    this.trail = new THREE.Mesh(STRIP, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms: this.tu, vertexShader: TRAIL_VERTEX, fragmentShader: TRAIL_FRAGMENT }));
    this.trail.renderOrder = 5; this.glow.renderOrder = 8;
    const start = fallPoint(zone, blast, blast.at - FALL)!; this.tu.tail.value.copy(start); this.body.scale.setScalar(SIZE); this.body.quaternion.setFromUnitVectors(DOWN, new THREE.Vector3(blast.x, 0, blast.z).sub(start).normalize());
    for (const m of [this.body, this.glow, this.trail]) { m.visible = false; m.frustumCulled = false; group.add(m); }
  }
  update(t: number): void {
    const age = t - this.blast.at, p = fallPoint(this.zone, this.blast, t), falling = !!p && age < 0;
    this.body.visible = falling; this.glow.visible = !!p && age < FLASH; this.trail.visible = !!p && age < LINGER; if (!p) return;
    this.tu.head.value.copy(p); this.tu.t.value = t; this.tu.fade.value = 1 - Math.max(0, age) / LINGER; this.tu.hot.value = falling ? 1 : 0;
    if (falling) { this.body.position.copy(p); this.glow.position.copy(p); this.gu.size.value = 15 + Math.sin(t * 41) * 0.8; this.gu.power.value = 0.9 + 0.1 * Math.sin(t * 67); }
    else if (this.glow.visible) { const k = age / FLASH; this.glow.position.set(p.x, 14 + age * 16, p.z); this.gu.size.value = 150 + 60 * k; this.gu.power.value = 2.2 * (1 - k) ** 2; }
  }
  dispose(): void { for (const m of [this.body, this.glow, this.trail]) { this.group.remove(m); (m.material as THREE.Material).dispose(); } }
}

const DOWN = new THREE.Vector3(0, -1, 0), QUAD = new THREE.PlaneGeometry(1, 1), STRIP = new THREE.PlaneGeometry(1, 1, 1, 48);
/** Nose down: a blunt tip, a long cone, a flared skirt and a flat base. */
const BODY = new THREE.LatheGeometry([[0.001, -1.5], [0.1, -1.46], [0.16, -1.36], [0.42, 0.1], [0.44, 0.16], [0.44, 0.24], [0.5, 0.62], [0.47, 0.68], [0.001, 0.68]].map(([x, y]) => new THREE.Vector2(x!, y!)), 24);
const GLOW_VERTEX = "varying vec2 u; uniform float size; void main(){ u = uv * 2. - 1.; vec4 p = modelViewMatrix * vec4(0., 0., 0., 1.); p.xy += position.xy * max(size, -p.z * .035); gl_Position = projectionMatrix * p; }";
const GLOW_FRAGMENT = "varying vec2 u; uniform float power; uniform vec3 tint; void main(){ float d = length(u), halo = pow(max(0., 1. - d), 3.), core = smoothstep(.16, .02, d); gl_FragColor = vec4((tint * halo * 1.1 + vec3(1., .9, .72) * core) * power, 1.); }";
/** `uv.y` runs from the first sighting, 0, to the warhead, 1. The strip always turns its face to the camera and widens with age. */
const TRAIL_VERTEX = `varying vec2 u; varying float old; varying float along; uniform vec3 head, tail; uniform float fade; void main(){
  u = uv; vec3 p = mix(tail, head, uv.y), axis = normalize(head - tail + vec3(0., 1e-3, 0.)), side = normalize(cross(axis, cameraPosition - p)); along = length(head - p);
  old = clamp(along / ${(HEIGHT / FALL).toFixed(1)} / ${SPREAD.toFixed(1)} + (1. - fade), 0., 1.); p += side * (uv.x - .5) * 2. * (1. + 8. * sqrt(old)); gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.); }`;
const TRAIL_FRAGMENT = `varying vec2 u; varying float old, along; uniform float t, fade, hot;
  float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); } float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
  void main(){ float x = abs(u.x - .5) * 2., q = n(vec2(u.x * 3., u.y * 60.)) * .6 + n(vec2(u.x * 7. + 4., u.y * 150.)) * .4, a = smoothstep(1., .25, x + (q - .5) * .9) * mix(.85, .3, old) * smoothstep(0., .08, u.y) * fade, fire = exp(-along / 16.) * hot;
    gl_FragColor = vec4(mix(vec3(.34, .31, .29), vec3(.74, .71, .67), q) + vec3(3., 1.1, .22) * fire * (.5 + q), clamp(a + fire * smoothstep(1., .3, x), 0., 1.));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;
