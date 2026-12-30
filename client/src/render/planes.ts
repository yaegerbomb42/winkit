import * as THREE from "three";
import { PLANES } from "@winkit/shared";
import type { Quality } from "../settings";
import { lettering } from "./brand";
import { Cabin } from "./cabin";
import { Kit, kitMaterial } from "./kit";

const H = Math.PI / 2, HULL = 0x59635a, DARK = 0x3b423c, RUST = 0xb4482c, PALE = 0xd9d3c2;
/** Middle and radius of the fuselage. The cabin floor, where the seats are, is y = 0; the wheels reach down to `-GEAR`. */
const BODY = { y: 1.1, r: 1.72 } as const;
export const GEAR = 1.5;
/** Where the propellers turn: metres to either side, up and forward, and their radius. */
const ENGINES = [3.7, 7.1] as const, PROP = { y: 2.72, z: -2.75, r: 1.42 } as const;
const TRAIL = 70;

/** Profiles are written from nose to tail; turned shapes are built from the far end. */
const tailFirst = (p: [number, number][]): [number, number][] => [...p].reverse();
/** Wing, flaps and engines: the same from outside and through the windows. */
function wings(k: Kit): void {
  k.paint(HULL, 0.5, 0.3).round(9.2, 0.34, 2.9, 0.14, [0, 2.86, -0.6]); for (const s of [-1, 1]) k.round(8.2, 0.26, 2.2, 0.1, [s * 8.4, 2.98, -0.55], [0, s * -0.05, s * 0.03]).paint(DARK, 0.6, 0.2).box(7.4, 0.05, 0.6, [s * 6.4, 2.86, 0.86]).paint(HULL, 0.5, 0.3).paint(RUST, 0.5, 0.2).round(0.9, 0.29, 2.24, 0.1, [s * 12.1, 3.1, -0.44]).paint(HULL, 0.5, 0.3);
  for (const s of [-1, 1]) for (const x of ENGINES) k.paint(DARK, 0.5, 0.35).turned(tailFirst([[-2.4, 0.3], [-2.2, 0.48], [-0.9, 0.52], [0.7, 0.34], [1.3, 0.12]]), [s * x, PROP.y, -0.3], 14, undefined, [-H, 0, Math.PI]).paint(0x16191a, 0.8, 0.4).cyl(0.13, 0.13, 0.5, [s * x, PROP.y - 0.36, 0.5], [H + 0.3, 0, 0], 8);
}
/** A four-engined transport with a high wing and its ramp down, nose to -Z. */
function hull(): THREE.BufferGeometry {
  const k = new Kit(), { y, r } = BODY; k.corner = 1;
  k.paint(HULL, 0.55, 0.25).turned(tailFirst([[-9.2, 0.05], [-9.05, 0.42], [-8.6, 0.86], [-7.8, 1.28], [-6.6, 1.6], [-5, r], [5.1, r], [5.6, r - 0.07], [5.62, 0.02]]), [0, y, 0], 28, undefined, [-H, 0, Math.PI]);
  k.turned(tailFirst([[3.4, 0.5], [5, 0.86], [6.4, 0.8], [8.4, 0.56], [10.2, 0.28], [10.6, 0.05]]), [0, y + 0.88, 0], 20, [1.35, 1, 1], [-H, 0, Math.PI]); // The boom over the ramp
  k.paint(0x141b20, 0.12, 0.6).round(1.9, 0.52, 0.9, 0.16, [0, y + 0.98, -7.35], [0.5, 0, 0]).round(2.3, 0.4, 0.5, 0.14, [0, y + 0.72, -7.5], [0.3, 0, 0]); // Windscreen
  k.paint(RUST, 0.5, 0.2).turned(tailFirst([[-4.7, r + 0.012], [-4.2, r + 0.012]]), [0, y, 0], 28, undefined, [-H, 0, Math.PI]).turned(tailFirst([[-4.05, r + 0.012], [-3.95, r + 0.012]]), [0, y, 0], 28, undefined, [-H, 0, Math.PI]);
  k.paint(0x10171b, 0.15, 0.5); for (const s of [-1, 1]) for (let i = 0; i < 6; i++) k.cyl(0.17, 0.17, 0.05, [s * (r - 0.06), y + 0.5, -3.1 + i * 1.25], [0, 0, H], 10);
  wings(k);
  // Tail
  k.paint(HULL, 0.5, 0.3).round(0.24, 3.9, 2.3, 0.1, [0, 3.7, 8.7], [-0.32, 0, 0]).round(8.4, 0.2, 1.7, 0.09, [0, 1.95, 9.2]).paint(RUST, 0.5, 0.2).round(0.26, 1, 2.0, 0.1, [0, 5.2, 9.2], [-0.32, 0, 0]);
  // Wheel pods
  for (const s of [-1, 1]) { k.paint(DARK, 0.55, 0.25).round(0.8, 0.9, 4, 0.34, [s * 1.6, -0.25, 0.9], undefined, 3); k.paint(0x141516, 0.95); for (const z of [0, 1.6]) k.cyl(0.48, 0.48, 0.34, [s * 1.62, -GEAR + 0.48, z], [0, 0, H], 14); }
  k.paint(0x6a6f70, 0.4, 0.7).cyl(0.07, 0.07, 1, [0, -0.7, -6.3], undefined, 8).paint(0x141516, 0.95); for (const x of [-0.17, 0.17]) k.cyl(0.36, 0.36, 0.18, [x, -GEAR + 0.36, -6.3], [0, 0, H], 14);
  // The way out: a lit hold, its frame and the ramp
  k.paint(0x20241f, 0.9).box(2.36, 2.1, 0.1, [0, 0.98, 5.62]).paint(0xffc070, 0.3).box(1.9, 1.62, 0.06, [0, 0.92, 5.66]).paint(0x15100a, 0.9).box(1.5, 1.4, 0.08, [0, 0.8, 5.68]).paint(DARK, 0.6, 0.3); for (const s of [-1, 1]) k.box(0.14, 2.2, 0.75, [s * 1.2, 1, 5.75]); k.box(2.5, 0.16, 0.9, [0, 2.08, 5.8]).box(2.2, 0.1, 0.8, [0, -0.05, 5.9]).box(2.2, 0.1, 3.4, [0, -0.7, 7.75], [0.42, 0, 0]);
  k.paint(PALE, 0.7); for (let i = 0; i < 6; i++) k.box(1.9, 0.03, 0.08, [0, -0.13 - i * 0.24, 6.5 + i * 0.53], [0.42, 0, 0]);
  return k.build();
}
/** Four discs of blades, drawn in one go. */
function propeller(): THREE.BufferGeometry { const k = new Kit(); k.paint(0x1b1d1e, 0.5, 0.4); for (let i = 0; i < 4; i++) k.round(0.17, PROP.r, 0.04, 0.02, [Math.sin(i * H) * PROP.r * 0.52, Math.cos(i * H) * PROP.r * 0.52, 0], [0, 0.35, -i * H], 1); k.paint(RUST, 0.4, 0.4).ball(0.2, [0, 0, -0.05], [1, 1, 1.7], undefined, 10); return k.build(); }

/** WINKIT along both flanks, across the top of the wing and on the fin. */
function names(): THREE.BufferGeometry {
  const pos: number[] = [], uv: number[] = [], nor: number[] = [], idx: number[] = [];
  const quad = (at: (u: number, v: number) => readonly number[], n: (v: number) => readonly number[], rows: number): void => { const base = pos.length / 3; for (let j = 0; j <= rows; j++) for (const u of [0, 1]) { const v = j / rows; pos.push(...at(u, v)); uv.push(u, v); nor.push(...n(v)); } for (let j = 0; j < rows; j++) { const a = base + j * 2; idx.push(a, a + 1, a + 3, a, a + 3, a + 2); } };
  const R = BODY.r + 0.02, a0 = -0.62, a1 = 0.22; for (const s of [-1, 1]) { quad((u, v) => { const a = a0 + (a1 - a0) * v; return [s * R * Math.cos(a), BODY.y + R * Math.sin(a), s * (3.2 - 6.4 * u) + 0.4]; }, (v) => { const a = a0 + (a1 - a0) * v; return [s * Math.cos(a), Math.sin(a), 0]; }, 5); quad((u, v) => [s * 0.16, 3.05 + v * 0.62, 8.1 + s * (0.95 - 1.9 * u) - 0.1], () => [s, 0, 0], 1); }
  quad((u, v) => [-4.4 + 8.8 * u, 3.05, 0.55 - 2.2 * v], () => [0, 1, 0], 1);
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); return g;
}
/** Four streaks behind the engines, fading out over their length. */
function trails(): THREE.BufferGeometry {
  const pos: number[] = [], uv: number[] = [], idx: number[] = []; for (const s of [-1, 1]) for (const x of ENGINES) for (const flat of [true, false]) { const b = pos.length / 3; for (const v of [0, 1]) for (const q of [-1, 1]) { const w = (0.18 + v * 1.3) * q; pos.push(s * x + (flat ? w : 0), PROP.y + (flat ? 0 : w), 1.4 + v * TRAIL); uv.push((q + 1) / 2, v); } idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2); }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); return g;
}

/** Where to draw a plane: the middle of its cabin floor. */
export interface Pose { x: number; y: number; z: number; yaw: number; pitch: number; roll: number; /** Leaves streaks in the air. */ high: boolean; /** I stand in it; and whether it has its nose up for the last call. */ inside?: boolean; tipped?: boolean }

/** All planes in four draws, wherever they are: over the map or on the island before it. */
export class Planes {
  private hulls: THREE.InstancedMesh; private props: THREE.InstancedMesh; private names: THREE.InstancedMesh; private trails: THREE.InstancedMesh; private spin = 0; private time = 0; private cabin: Cabin;
  private m = new THREE.Matrix4(); private n = new THREE.Matrix4(); private q = new THREE.Quaternion(); private e = new THREE.Euler(0, 0, 0, "YXZ"); private p = new THREE.Vector3(); private one = new THREE.Vector3(1, 1, 1);
  constructor(scene: THREE.Scene, q: Quality) {
    const inst = (g: THREE.BufferGeometry, mat: THREE.Material, n: number, shadow: boolean): THREE.InstancedMesh => { const i = new THREE.InstancedMesh(g, mat, n); i.count = 0; i.visible = false; i.frustumCulled = false; i.castShadow = shadow; i.receiveShadow = shadow; i.instanceMatrix.setUsage(THREE.DynamicDrawUsage); scene.add(i); return i; }, metal = kitMaterial(q.pbr, 0);
    this.cabin = new Cabin(q, wings); scene.add(this.cabin.root);
    this.hulls = inst(hull(), metal, PLANES.count, true); this.props = inst(propeller(), metal, PLANES.count * 4, false);
    this.names = inst(names(), new THREE.MeshLambertMaterial({ map: lettering(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }), PLANES.count, false);
    this.trails = inst(trails(), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, vertexShader: "varying vec2 u; void main(){ u = uv; gl_Position = projectionMatrix * viewMatrix * instanceMatrix * vec4(position, 1.); }", fragmentShader: "varying vec2 u; void main(){ float a = (1. - abs(u.x * 2. - 1.)) * pow(1. - u.y, 1.4) * smoothstep(0., .03, u.y); gl_FragColor = vec4(vec3(.93, .94, .95), a * .3); }" }), PLANES.count, false);
  }
  show(list: readonly Pose[], dt: number): void {
    this.spin = (this.spin + dt * 41) % (Math.PI * 2); this.time += dt; let high = 0, whole = 0, mine = false;
    list.slice(0, PLANES.count).forEach((o, i) => {
      this.m.compose(this.p.set(o.x, o.y, o.z), this.q.setFromEuler(this.e.set(o.pitch, o.yaw, o.roll)), this.one); if (o.inside) { mine = true; this.cabin.show(this.m, !!o.tipped, this.time); } else { this.hulls.setMatrixAt(whole, this.m); this.names.setMatrixAt(whole++, this.m); } if (o.high) this.trails.setMatrixAt(high++, this.m);
      [-1, 1].forEach((s, a) => ENGINES.forEach((x, b) => { this.n.makeRotationZ(this.spin + b).setPosition(s * x, PROP.y, PROP.z).premultiply(this.m); this.props.setMatrixAt(i * 4 + a * 2 + b, this.n); }));
    });
    const n = Math.min(list.length, PLANES.count); this.hulls.count = this.names.count = whole; if (!mine) this.cabin.show(null, false, 0); this.props.count = n * 4; this.trails.count = high; for (const i of [this.hulls, this.props, this.names, this.trails]) { i.visible = i.count > 0; i.instanceMatrix.needsUpdate = true; }
  }
}
