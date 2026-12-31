import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { dyeOf } from "../looks";
import { SKIN_DYE, SKIN_PEARL } from "./dye";

export type V = readonly [number, number, number];
const UP = new THREE.Vector3(0, 1, 0);
/** Kinds of surface for `paint`: patterned cloth is 1, plain woven cloth and wood are these, and anything hard is 0. */
export const WEBBING = 0.75, WOOD = -1;
const MOST_WEAR = 0.45;
/** How far each corner of a rounded or bevelled part lies on an edge, 0 to 1: where hands and doorways rub the finish off. */
function edges(g: THREE.BufferGeometry, bevelled: boolean): Float32Array {
  const n = g.attributes.normal!; return Float32Array.from({ length: n.count }, (_, i) => { const x = Math.abs(n.getX(i)), top = bevelled ? x : Math.max(x, Math.abs(n.getY(i)), Math.abs(n.getZ(i))); return bevelled && x < 0.12 ? 0 : Math.min(1, (1 - top) / 0.22); });
}
/** Collects primitive parts into one vertex-coloured mesh, optionally bound to bones. */
export class Kit {
  private parts: THREE.BufferGeometry[] = [];
  private m = new THREE.Matrix4(); private e = new THREE.Euler(); private q = new THREE.Quaternion();
  bone = 0; /** Steps in a rounded corner, unless a part asks for its own. */ corner = 2; color = 0x888888; rough = 0.6; metal = 0; fabric = 0;
  /** Offset applied to everything added, e.g. a gun placed in a hand. */
  base = new THREE.Matrix4();

  paint(color: number, rough = 0.6, metal = 0, fabric = 0) { this.color = color; this.rough = rough; this.metal = metal; this.fabric = fabric; return this; }
  add(g: THREE.BufferGeometry, p: V, r: V = [0, 0, 0], s: V = [1, 1, 1], colors?: Uint8Array) {
    const geo = g.index ? g.toNonIndexed() : g, n = geo.attributes.position!.count, cutOut = g instanceof THREE.ExtrudeGeometry, worn = this.fabric === 0 && (cutOut || g instanceof RoundedBoxGeometry) ? edges(geo, cutOut) : null;
    this.m.compose(new THREE.Vector3(...p), this.q.setFromEuler(this.e.set(...r)), new THREE.Vector3(...s)).premultiply(this.base);
    geo.applyMatrix4(this.m);
    for (const k of Object.keys(geo.attributes)) if (k !== "position" && k !== "normal") geo.deleteAttribute(k);
    const c = new THREE.Color(this.color), col = new Float32Array(n * 3), surf = new Float32Array(n * 3), bi = new Uint16Array(n * 4), bw = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) { if (colors) c.setRGB(colors[i * 3]! / 255, colors[i * 3 + 1]! / 255, colors[i * 3 + 2]! / 255, THREE.SRGBColorSpace); col.set([c.r, c.g, c.b], i * 3); surf.set([this.rough, this.metal, worn ? worn[i]! * MOST_WEAR : this.fabric], i * 3); bi[i * 4] = this.bone; bw[i * 4] = 1; }
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3)); geo.setAttribute("surf", new THREE.BufferAttribute(surf, 3));
    geo.setAttribute("skinIndex", new THREE.BufferAttribute(bi, 4)); geo.setAttribute("skinWeight", new THREE.BufferAttribute(bw, 4));
    this.parts.push(geo);
    return this;
  }
  box(sx: number, sy: number, sz: number, p: V, r?: V) { return this.add(new THREE.BoxGeometry(sx, sy, sz), p, r); }
  /** Rounded boxes come out square and capsules short of points, for what is only seen from a distance. */
  plain = false;
  round(sx: number, sy: number, sz: number, rad: number, p: V, r?: V, seg = this.corner) { if (this.plain) return this.box(sx, sy, sz, p, r); return this.add(new RoundedBoxGeometry(sx, sy, sz, seg, Math.min(rad, sx / 2.01, sy / 2.01, sz / 2.01)), p, r); }
  cyl(r0: number, r1: number, h: number, p: V, r?: V, seg = 12, open = false) { return this.add(new THREE.CylinderGeometry(r0, r1, h, seg, 1, open), p, r); }
  ball(rad: number, p: V, s: V = [1, 1, 1], r?: V, seg = 12) { return this.add(new THREE.SphereGeometry(rad, seg, Math.ceil(seg * 0.7)), p, r, s); }
  capsule(rad: number, len: number, p: V, r?: V, seg = 9, s?: V) { return this.add(new THREE.CapsuleGeometry(rad, len, this.plain ? 1 : 3, this.plain ? Math.min(seg, 6) : seg), p, r, s); }
  /** A turned shape: radius at each height, top to bottom. `s` flattens it. */
  turned(profile: [number, number][], p: V, seg = 12, s: V = [1, 1, 1], r?: V) { return this.add(new THREE.LatheGeometry(profile.map(([y, q]) => new THREE.Vector2(q, y)).reverse(), seg), p, r, s); }
  /** A tapered rod between two points. */
  rod(a: V, b: V, ra: number, rb: number, seg = 8) { const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), l = d.length(), e = new THREE.Euler().setFromQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, d.divideScalar(l))); return this.cyl(rb, ra, l, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], [e.x, e.y, e.z], seg); }
  /** Shapes that are drawn on their own but reshaped along with the rest: scans. */
  beside: THREE.BufferGeometry[] = [];
  /** How many parts there are so far, to `reshape` only what comes after. */
  get count(): number { return this.parts.length; }
  /** Moves the corners of every part added since `from`: a barrel drawn out, a magazine made deeper. For stretching along an axis; the normals stay. */
  reshape(from: number, move: (p: THREE.Vector3) => void) { const p = new THREE.Vector3(); for (const g of [...this.parts.slice(from), ...this.beside]) { const a = g.attributes.position!; for (let i = 0; i < a.count; i++) { move(p.fromBufferAttribute(a, i)); a.setXYZ(i, p.x, p.y, p.z); } a.needsUpdate = true; } return this; }
  build() { const g = mergeGeometries(this.parts); this.parts = []; return g; }
}

/** What a skin does to cloth: a colour for the uniform, one for the gear over it, an accent, a pattern and a finish. */
export interface SkinUniforms { skinA: { value: THREE.Color }; skinB: { value: THREE.Color }; skinC: { value: THREE.Color }; /** Pattern, metal, and whether there is a skin at all. */ skinHow: { value: THREE.Vector3 }; /** Pearl and glow. */ skinFx: { value: THREE.Vector2 } }
export function setSkin(m: THREE.Material, i: number): void {
  const d = dyeOf(i), u = m.userData.skin as SkinUniforms; u.skinA.value.setHex(d.a); u.skinB.value.setHex(d.b); u.skinC.value.setHex(d.c); u.skinHow.value.set(d.pattern, d.metal, i > 0 ? 1 : 0); u.skinFx.value.set(d.pearl, d.glow);
}
let cloth: THREE.Texture; export const setCloth = (t: THREE.Texture) => { cloth = t; };
/** One material for every kit mesh: per-vertex roughness/metalness and an object-space camo on fabric. */
/** `fine` shrinks the patterns of skins: for arms seen from up close. */
export function kitMaterial(pbr: boolean, camo = 1, fine = 1): THREE.MeshStandardMaterial | THREE.MeshLambertMaterial {
  const m = pbr ? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 1, envMapIntensity: 0.7 }) : new THREE.MeshLambertMaterial({ vertexColors: true });
  const light = { value: 1 };
  const skin: SkinUniforms = { skinA: { value: new THREE.Color(1, 1, 1) }, skinB: { value: new THREE.Color(1, 1, 1) }, skinC: { value: new THREE.Color(1, 1, 1) }, skinHow: { value: new THREE.Vector3() }, skinFx: { value: new THREE.Vector2() } };
  m.userData.light = light; m.userData.skin = skin;
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, skin); s.uniforms.ambientScale = light; s.uniforms.clothMap = { value: cloth };
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nattribute vec3 surf; varying vec3 vSurf; varying vec3 vObj, vObjN;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvSurf = surf; vObj = position; vObjN = normal;");
    s.fragmentShader = s.fragmentShader.replace("#include <common>", `#include <common>
      varying vec3 vSurf; varying vec3 vObj, vObjN; uniform float ambientScale; uniform sampler2D clothMap; uniform vec3 skinA, skinB, skinC, skinHow; uniform vec2 skinFx;
      float kh(vec3 p){ return fract(sin(dot(p, vec3(127.1,311.7,74.7))) * 43758.5453); }
      float kn(vec3 p){ vec3 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
        return mix(mix(mix(kh(i),kh(i+vec3(1,0,0)),f.x),mix(kh(i+vec3(0,1,0)),kh(i+vec3(1,1,0)),f.x),f.y),
                   mix(mix(kh(i+vec3(0,0,1)),kh(i+vec3(1,0,1)),f.x),mix(kh(i+vec3(0,1,1)),kh(i+vec3(1,1,1)),f.x),f.y),f.z); }
      ${SKIN_DYE}`)
      .replace("#include <color_fragment>", `#include <color_fragment>
        float kitWear = 0.; vec3 skinLit = vec3(0.);
        if (vSurf.z > .5 && skinHow.z > .5) { // Somebody's reward: its own colours, still woven and still worn
          float uniformCloth = step(.9, vSurf.z), worn = clamp(dot(diffuseColor.rgb, vec3(.33)) * 5., .45, 1.1); vec3 q = vObj * 11.;
          float other = skinHow.x < .5 ? 0. : skinHow.x < 1.5 ? step(.5, fract(vObj.y * 8.)) : skinHow.x < 2.5 ? mod(floor(q.x) + floor(q.y) + floor(q.z), 2.) : .5 + .5 * sin(vObj.y * 26. + vObj.x * 14.);
          vec3 dyed = mix(skinHow.x > .5 ? mix(skinA, skinB, other) : skinA, skinB, (1. - uniformCloth) * (skinHow.x > .5 ? .35 : 1.));
          if (skinHow.x > 3.5) { vec4 d = skinDye(vObj, vObjN, uniformCloth, ${fine.toFixed(2)}); dyed = d.rgb; worn = mix(worn, 1., .45); skinLit = d.rgb * d.a * skinFx.y; }
          diffuseColor.rgb = dyed * worn * mix(1., .55 + .9 * texture2D(clothMap, (abs(vObjN.x) > .6 ? vObj.zy : abs(vObjN.y) > .6 ? vObj.xz : vObj.xy) * 5.5).r, .5);
        } else if (vSurf.z > .5) { // Woven, and patterned in four tones where it is a uniform
          float a = smoothstep(.5, .56, kn(vObj * 17.) * .7 + kn(vObj * 47.) * .3), b = smoothstep(.58, .64, kn(vObj * 25. + 9.) * .75 + kn(vObj * 61.) * .25), c = smoothstep(.66, .7, kn(vObj * vec3(34., 21., 34.) + 31.) * .8 + kn(vObj * 83.) * .2);
          vec3 tone = mix(mix(mix(vec3(1.), vec3(.6, .66, .52), a), vec3(1.34, 1.24, 1.06), b), vec3(.5, .39, .3), c);
          diffuseColor.rgb *= mix(vec3(1.), tone, ${camo.toFixed(2)} * step(.9, vSurf.z)) * mix(1., .45 + 1.1 * texture2D(clothMap, (abs(vObjN.x) > .6 ? vObj.zy : abs(vObjN.y) > .6 ? vObj.xz : vObj.xy) * 5.5).r, .8) * (.88 + .24 * kn(vObj * 7.));
        } else if (vSurf.z < -.5) { // Oiled walnut, its grain running along the gun
          float ring = kn(vObj * vec3(46., 46., 5.) + kn(vObj * 14.) * 1.6), pore = kn(vObj * vec3(420., 420., 22.)); diffuseColor.rgb *= mix(.52, 1.3, ring) * (.8 + .3 * pore);
        } else { // Finish rubbed through to bright metal along the edges
          diffuseColor.rgb *= .9 + .2 * kn(vObj * 70.); kitWear = smoothstep(.34, .74, vSurf.z / .45 * (.1 + .6 * kn(vObj * 95.) + .5 * kn(vObj * 31.))) * smoothstep(.25, .5, vSurf.y); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.36, .36, .37), kitWear * .5);
        }`)
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = vSurf.z > .5 ? mix(vSurf.x, .3, skinHow.y * skinHow.z) : clamp(vSurf.x * (.78 + .44 * kn(vObj * 42.)) - kitWear * .12, .06, 1.);") // Fingermarks
      .replace("#include <metalnessmap_fragment>", "float metalnessFactor = vSurf.z > .5 ? max(vSurf.y, skinHow.y * skinHow.z) : vSurf.y;")
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
        #ifdef STANDARD
        { // Folds in cloth and grain on hard parts, fading out with distance
          float near = smoothstep(16., 5., length(vViewPosition)), cloth = step(.5, vSurf.z);
          if (near > 0.) {
            float ht = mix(kn(vObj * 260.) * .0002, kn(vObj * vec3(26., 11., 26.) + kn(vObj * 9.) * 2.) * .011 + kn(vObj * vec3(60., 34., 60.)) * .0035, cloth) * near;
            vec3 sx = dFdx(vViewPosition), sy = dFdy(vViewPosition), r1 = cross(sy, normal), r2 = cross(normal, sx); float det = dot(sx, r1);
            normal = normalize(abs(det) * normal - sign(det) * (dFdx(ht) * r1 + dFdy(ht) * r2));
          }
        }
        #endif
        ${SKIN_PEARL}`)
      .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance += skinLit;")
      .replace("#include <lights_fragment_maps>", `#include <lights_fragment_maps>
        irradiance *= ambientScale;
        #if defined( RE_IndirectSpecular )
          radiance *= ambientScale;
        #endif`);
  };
  m.customProgramCacheKey = () => `kit${pbr}${camo}${fine}`;
  return m;
}
