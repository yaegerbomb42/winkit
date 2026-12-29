import * as THREE from "three";
import { blastRadius, type Zone } from "@winkit/shared";
import { SPEED_OF_SOUND } from "../audio";
import { Warhead } from "./warhead";

const NOISE = `float h(vec3 p){ return fract(sin(dot(p, vec3(127.1,311.7,74.7))) * 43758.5453); }
  float n(vec3 p){ vec3 i=floor(p), f=fract(p); f=f*f*(3.-2.*f); return mix(mix(mix(h(i),h(i+vec3(1,0,0)),f.x),mix(h(i+vec3(0,1,0)),h(i+vec3(1,1,0)),f.x),f.y),mix(mix(h(i+vec3(0,0,1)),h(i+vec3(1,0,1)),f.x),mix(h(i+vec3(0,1,1)),h(i+vec3(1,1,1)),f.x),f.y),f.z); }
  float fbm(vec3 p){ return n(p)*.55 + n(p*2.1+3.)*.28 + n(p*4.3+7.)*.17; }`;
interface One { dome: THREE.Mesh; cloud: THREE.Mesh; shock: THREE.Mesh; du: Record<string, THREE.IUniform>; cu: Record<string, THREE.IUniform>; su: Record<string, THREE.IUniform>; warhead: Warhead }
/** The ring of the shock travels with its sound, so it passes over you as you hear it. Seconds it lasts. */
const SHOCK = 1.7;

/**
 * The warheads of a battle royale: a flash, a mushroom cloud that keeps standing over the horizon, and a wall
 * of fallout that creeps outward. The wall is drawn exactly where the server starts to hurt people.
 */
export class Blasts {
  private all: One[] = []; private zone: Zone | null = null; private pin: THREE.Mesh;
  /** Everything a zone draws, so that its shaders can be made ready ahead of the first blast. */ readonly group = new THREE.Group();
  constructor(scene: THREE.Scene) {
    this.pin = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 220, 24, 1, true).translate(0, 110, 0), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, fog: false,
      vertexShader: "varying float y; void main(){ y = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }", fragmentShader: "varying float y; void main(){ gl_FragColor = vec4(vec3(.35,.85,.75) * pow(1. - y, 2.6) * .13, 1.); }" }));
    this.pin.visible = false; scene.add(this.pin, this.group);
  }
  set(z: Zone | null) {
    for (const o of this.all) { o.warhead.dispose(); for (const m of [o.dome, o.cloud, o.shock]) { this.group.remove(m); (m.material as THREE.Material).dispose(); } } this.all = []; this.zone = z; this.pin.visible = !!z; if (!z) return;
    this.pin.position.set(z.x, 0, z.z); this.pin.scale.set(2, 1, 2);
    for (const b of z.blasts) {
      const du = { t: { value: 0 }, r: { value: 1 } }, cu = { t: { value: 0 }, k: { value: 0 }, sun: { value: new THREE.Vector3(-0.68, 0.5, 0.55) } }, su = { a: { value: 0 } };
      const dome = new THREE.Mesh(DOME, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms: du,
        vertexShader: "varying vec3 w, o; void main(){ o = position; vec4 p = modelMatrix * vec4(position,1.); w = p.xyz; gl_Position = projectionMatrix * viewMatrix * p; }",
        fragmentShader: `varying vec3 w, o; uniform float t, r; ${NOISE} void main(){ vec3 q = w * .06; q.y -= t * .10; float f = fbm(q + fbm(q * 1.7 - t * .06) * 1.2), d = length(cameraPosition - w), rim = smoothstep(2.6, 0., w.y);
          float a = clamp(.30 + (f - .42) * 1.7, .1, .92) * smoothstep(1., .72, o.y) * smoothstep(0., 5., d); vec3 c = mix(vec3(.24,.10,.035), vec3(.66,.29,.09), smoothstep(.35, .78, f)); c += vec3(1.7,.72,.15) * (rim * .55 + pow(max(f - .62, 0.) * 3.2, 2.));
          gl_FragColor = vec4(c, max(a, rim * .72));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }` }));
      dome.position.set(b.x, 0, b.z); dome.renderOrder = 6;
      const cloud = new THREE.Mesh(CLOUD, new THREE.ShaderMaterial({ transparent: true, side: THREE.DoubleSide, uniforms: cu,
        vertexShader: `varying vec3 o, nn; varying float f; uniform float t, k; ${NOISE} void main(){ vec3 p = position, d = normalize(vec3(p.x, (p.y - 1.) * 1.2 * step(.7, p.y), p.z) + 1e-4); f = fbm(p * 3.4 - vec3(0., t * .05, 0.)); p += d * (f - .5) * .5; o = position; nn = normalize(normalMatrix * normal + (f - .5)); gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.); }`,
        fragmentShader: `varying vec3 o, nn; varying float f; uniform float t, k; uniform vec3 sun; ${NOISE} void main(){ float d = fbm(o * 6. + vec3(0., -t * .08, 0.)) * .6 + f * .4, l = .5 + .5 * dot(nn, normalize((viewMatrix * vec4(sun, 0.)).xyz)), hot = exp(-t * .10);
          vec3 c = mix(vec3(.17,.12,.10), vec3(.86,.72,.60), l * (.35 + .9 * d)); c += vec3(3.4,1.25,.25) * hot * smoothstep(.42, .75, d); c = mix(c, vec3(.76,.75,.71), .30 + .18 * smoothstep(.4, 0., o.y)); gl_FragColor = vec4(c, k * smoothstep(0., .16, o.y));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }` }));
      cloud.position.set(b.x, 0, b.z); cloud.renderOrder = 4;
      const shock = new THREE.Mesh(RING, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms: su, vertexShader: "varying vec2 u; void main(){ u = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }", fragmentShader: "varying vec2 u; uniform float a; void main(){ gl_FragColor = vec4(vec3(1.,.93,.8), a * pow(1. - u.y, 1.5) * .7); }" })); shock.position.set(b.x, 0, b.z); shock.renderOrder = 7;
      for (const m of [dome, cloud, shock]) { m.visible = false; m.frustumCulled = false; this.group.add(m); } this.all.push({ dome, cloud, shock, du, cu, su, warhead: new Warhead(this.group, z, b) });
    }
  }
  /** `t` is seconds into the match. */
  update(t: number) {
    const z = this.zone; if (!z) return;
    z.blasts.forEach((b, i) => {
      const o = this.all[i]!, age = t - b.at, on = age > 0; o.warhead.update(t); o.dome.visible = o.cloud.visible = on; o.shock.visible = on && age < SHOCK; if (!on) return;
      const r = blastRadius(z, b, t); o.dome.scale.set(r, Math.min(r, 34) + 6, r); o.du.t!.value = age; o.du.r!.value = r;
      const g = 1 - Math.exp(-age / 9), s = 14 + 46 * g; o.cloud.scale.set(s * 0.8, s * (0.7 + 0.5 * g), s * 0.8); o.cloud.position.y = 0; o.cu.t!.value = age; o.cu.k!.value = Math.min(1, age / 0.5) * 0.96;
      if (o.shock.visible) { const q = age * SPEED_OF_SOUND; o.shock.scale.set(q, 6 + age * 26, q); o.su.a!.value = 0.6 * Math.max(0, 1 - age / SHOCK); }
    });
  }
}
const DOME = new THREE.SphereGeometry(1, 72, 18, 0, Math.PI * 2, 0, Math.PI / 2), RING = new THREE.CylinderGeometry(1, 1, 1, 72, 1, true).translate(0, 0.5, 0);
/** Skirt, stem, and a rolled cap. */
const CLOUD = new THREE.LatheGeometry([[0.62, 0], [0.42, 0.06], [0.2, 0.2], [0.15, 0.5], [0.17, 0.78], [0.42, 0.86], [0.66, 0.92], [0.8, 1.04], [0.82, 1.18], [0.7, 1.34], [0.46, 1.46], [0.2, 1.52], [0.001, 1.53]].map(([x, y]) => new THREE.Vector2(x!, y!)), 48);
