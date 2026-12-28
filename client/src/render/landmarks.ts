import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

/*
 * Things to steer by, out of reach above HQ: a helicopter that came down on the roof, the smoke still
 * rising from it, and a turning radar. Drawn only; nobody can stand or hide there.
 */
const ROOF = 6.6;
export class Landmarks {
  readonly group = new THREE.Group();
  private dish = new THREE.Group(); private time = { value: 0 };
  constructor() {
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }), heli = new THREE.Group(), col = new THREE.Color();
    const add = (to: THREE.Object3D, g: THREE.BufferGeometry, color: number, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
      const n = g.getAttribute("position").count, c = new Float32Array(n * 3), p = g.getAttribute("position"); col.setHex(color);
      for (let i = 0; i < n; i++) { const soot = 0.55 + 0.45 * Math.abs(Math.sin(p.getX(i) * 3.1 + p.getZ(i) * 1.7 + p.getY(i) * 2.3)); c[i * 3] = col.r * soot; c[i * 3 + 1] = col.g * soot; c[i * 3 + 2] = col.b * soot; }
      g.setAttribute("color", new THREE.BufferAttribute(c, 3)); const m = new THREE.Mesh(g, mat); m.position.set(x, y, z); m.rotation.set(rx, ry, rz); m.castShadow = m.receiveShadow = true; to.add(m); return m;
    };
    const G = 0x59614a, D = 0x24282a, box = (x: number, y: number, z: number) => new THREE.BoxGeometry(x, y, z);
    // Fuselage: rings of a rounded square, nose to boom, along -Z
    const rings: [number, number, number, number][] = [[-3.3, 0.12, 0.12, 0.75], [-3.05, 0.5, 0.42, 0.8], [-2.4, 0.9, 0.78, 0.95], [-1.5, 1.08, 1, 1.12], [0.4, 1.1, 1.02, 1.14], [1.5, 0.95, 0.85, 1.25], [2.4, 0.45, 0.42, 1.55], [5.6, 0.2, 0.2, 1.75]];
    const pos: number[] = [], idx: number[] = [], N = 16; for (const [z, w, h, y] of rings) for (let i = 0; i < N; i++) { const a = (i / N) * 6.283, s = (v: number) => Math.sign(v) * Math.abs(v) ** 0.6; pos.push(s(Math.cos(a)) * w, y + s(Math.sin(a)) * h, z); }
    for (let r = 0; r < rings.length - 1; r++) for (let i = 0; i < N; i++) { const a = r * N + i, b = r * N + ((i + 1) % N); idx.push(a, b, a + N, b, b + N, a + N); }
    const hull = new THREE.BufferGeometry(); hull.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); hull.setIndex(idx); hull.computeVertexNormals(); add(heli, hull, G);
    for (const e of [-1, 1]) { add(heli, box(0.04, 0.62, 0.95), D, e * 1.0, 1.45, -2.0, 0, e * 0.22); add(heli, box(0.04, 1.35, 1.5), 0x15181a, e * 1.1, 1.15, -0.3); add(heli, box(0.1, 0.08, 3.6), D, e * 0.95, -0.12, -0.6, 0.06); add(heli, box(0.06, 0.5, 0.06), D, e * 0.95, 0.12, -1.6); }
    add(heli, box(1.5, 0.62, 0.05), D, 0, 1.62, -2.62, -0.75); add(heli, box(1.1, 0.5, 2.1), G, 0, 2.3, 0); add(heli, new THREE.CylinderGeometry(0.09, 0.12, 0.7, 8), D, 0, 2.8, 0);
    add(heli, box(0.1, 1.5, 0.75), G, 0, 2.5, 5.6, -0.45); add(heli, box(1.9, 0.06, 0.5), G, 0, 1.85, 5.1); for (const r of [0.4, 1.97]) add(heli, box(0.03, 1.7, 0.13), D, 0.14, 2.9, 5.75, r);
    for (const [a, droop, len] of [[0.3, 0.1, 5], [1.9, 0.24, 4.6], [3.5, 0.05, 2.2], [5, 0.3, 4.8]] as const) { const h = new THREE.Group(); h.position.set(0, 3.1, 0); h.rotation.set(0, a, 0); const b = new THREE.Group(); b.rotation.z = -droop; h.add(b); add(b, box(len, 0.045, 0.34), D, len / 2, 0, 0); heli.add(h); }
    heli.scale.setScalar(1.2); heli.position.set(0.4, ROOF + 0.75, 0.3); heli.rotation.set(-0.46, 0.95, 0.24, "YXZ"); this.group.add(heli); // Nose in the roof, tail in the air
    // Radar on its own mast in a corner of the roof
    add(this.group, new THREE.CylinderGeometry(0.12, 0.17, 2.6, 8), 0x8c9296, -7.2, ROOF + 1.3, 3.6); this.dish.position.set(-7.2, ROOF + 2.7, 3.6); this.group.add(this.dish);
    const bowl = new THREE.CylinderGeometry(3.2, 3.2, 1.05, 14, 1, true, Math.PI - 0.42, 0.84); add(this.dish, bowl, 0xb9bcb4, 0, 0.45, 2.9); add(this.dish, box(0.1, 0.1, 1.1), D, 0, 0.1, 0.5); add(this.dish, box(0.3, 0.24, 0.2), D, 0, 0.4, 1.05); add(this.dish, box(0.5, 0.3, 0.5), 0x8c9296, 0, 0, 0);
    // Two meshes in all: what stands still, and what turns
    const merge = (root: THREE.Object3D, skip?: THREE.Object3D) => {
      root.updateMatrixWorld(true); const inv = root.matrixWorld.clone().invert(), parts: THREE.BufferGeometry[] = [], gather = (o: THREE.Object3D) => { if (o === skip) return; if (o instanceof THREE.Mesh) { const g = (o.geometry as THREE.BufferGeometry).clone(); g.deleteAttribute("uv"); parts.push(g.applyMatrix4(inv.clone().multiply(o.matrixWorld))); } o.children.forEach(gather); };
      gather(root); for (const c of [...root.children]) if (c !== skip) root.remove(c); const m = new THREE.Mesh(mergeGeometries(parts), mat); m.castShadow = m.receiveShadow = true; root.add(m);
    };
    merge(this.dish); merge(this.group, this.dish);
    // Smoke: puffs that rise, lean with the wind and fade, all done on the graphics card
    const n = 26, quad = new THREE.InstancedBufferGeometry(); quad.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3)); quad.setIndex([0, 1, 2, 0, 2, 3]); quad.setAttribute("seed", new THREE.InstancedBufferAttribute(new Float32Array(Array.from({ length: n }, (_, i) => i / n)), 1)); quad.instanceCount = n;
    const smoke = new THREE.Mesh(quad, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: { time: this.time },
      vertexShader: `attribute float seed; uniform float time; varying vec2 q; varying float a, k; void main(){ float t = fract(seed + time * .045), r = fract(seed * 91.7); q = position.xy; k = r * 40.; a = smoothstep(0., .08, t) * pow(1. - t, 1.3);
        vec3 c = vec3(.4 + t * t * 13. + sin(t * 9. + r * 6.) * t * 1.2, ${(ROOF + 3.2).toFixed(1)} + t * 21., .3 - t * t * 5. + cos(t * 7. + r * 9.) * t); float s = .7 + t * 4.2, g = r * 6.28 + time * (r - .5) * .4; mat2 m = mat2(cos(g), -sin(g), sin(g), cos(g));
        vec4 v = viewMatrix * vec4(c, 1.); v.xy += m * position.xy * s; gl_Position = projectionMatrix * v; }`,
      fragmentShader: `varying vec2 q; varying float a, k; float h(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); } float n(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y); }
        void main(){ float f = n(q * 2.2 + k) * .6 + n(q * 5. + k) * .4, d = smoothstep(1., .15, length(q) + (f - .5) * .9) * a * .5; if (d < .004) discard; gl_FragColor = vec4(mix(vec3(.035,.034,.033), vec3(.2,.19,.18), f * (1.2 - a)), d);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        }` })); smoke.frustumCulled = false; smoke.renderOrder = 2; this.group.add(smoke);
  }
  update(seconds: number) { this.time.value = seconds % 2000; this.dish.rotation.y = seconds * 0.9; }
}
