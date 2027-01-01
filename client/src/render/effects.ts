import { FLASH_HEAT } from "../gunfire";
import * as THREE from "three";
import { TRAILS } from "../looks";
import { DECAL, MATERIALS, SURFACE_BODY, SURFACE_NONE, type Vec3 } from "@winkit/shared";
import type { Quality } from "../settings";
import type { Finish } from "../finish";

/** Most points of light along one charged shot. */
const MOST_SPARKS = 70;
const QUAD = new THREE.PlaneGeometry(1, 1);
/** Which atlas hole each surface shows. */
const HOLE: Record<string, number> = { concrete: 0, plaster: 0, asphalt: 0, dirt: 3, wood: 1, metal: 2, sandbag: 3, lamp: 0, brick: 0, grass: 3, rock: 0, marble: 0, tile: 0, shingle: 0, tatami: 3, shoji: 1 };
const DUST: Record<string, [number, number, number]> = {
  concrete: [0.62, 0.6, 0.56], plaster: [0.78, 0.75, 0.68], asphalt: [0.36, 0.35, 0.33], dirt: [0.5, 0.41, 0.29], wood: [0.6, 0.45, 0.28], metal: [0.5, 0.5, 0.5], sandbag: [0.62, 0.52, 0.36], lamp: [1, 1, 1], brick: [0.55, 0.36, 0.28], grass: [0.34, 0.3, 0.19], rock: [0.5, 0.48, 0.44], marble: [0.84, 0.82, 0.78], tile: [0.8, 0.8, 0.76], shingle: [0.42, 0.46, 0.44], tatami: [0.7, 0.62, 0.42], shoji: [0.82, 0.76, 0.64],
};
interface Particle { x: number; y: number; z: number; vx: number; vy: number; vz: number; life: number; max: number; size: number; grow: number; r: number; g: number; b: number; a: number; tile: number; rot: number; spin: number; gravity: number; drag: number; floor: number; streak: number }

/** Bounded pools for everything short-lived: no effect ever allocates during play. */
export class Effects {
  private decals: THREE.InstancedMesh; private decalBorn = new Float32Array(DECAL.max).fill(-1e9); private nextDecal = 0;
  private parts: Particle[] = []; private live = 0; private points: THREE.InstancedMesh; private pInfo: THREE.InstancedBufferAttribute; private pTint: THREE.InstancedBufferAttribute; private pStretch: THREE.InstancedBufferAttribute;
  private tracers: { x: number; y: number; z: number; dx: number; dy: number; dz: number; at: number; end: number; speed: number; mega: number }[] = []; private tracerMesh: THREE.InstancedMesh; private tracerCount = 0;
  private rings: { m: THREE.Mesh; t: number; d: number; r: number }[] = [];
  private light: THREE.PointLight | null = null; private lightT = 0;
  private now = 0;
  private m = new THREE.Matrix4(); private q = new THREE.Quaternion(); private q2 = new THREE.Quaternion(); private v = new THREE.Vector3(); private s = new THREE.Vector3(); private n = new THREE.Vector3();

  constructor(scene: THREE.Scene, atlas: THREE.Texture, q0: Quality) {
    const inst = (geo: THREE.BufferGeometry, mat: THREE.Material, n: number) => { const m = new THREE.InstancedMesh(geo, mat, n); m.frustumCulled = false; m.count = 0; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); scene.add(m); return m; };

    // ---- Bullet holes
    const dg = QUAD.clone(); dg.setAttribute("tile", new THREE.InstancedBufferAttribute(new Float32Array(DECAL.max), 1));
    const dm = new THREE.MeshLambertMaterial({ map: atlas, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    dm.onBeforeCompile = (s) => { s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nattribute float tile;").replace("#include <uv_vertex>", "#include <uv_vertex>\nvMapUv = vec2((mod(tile, 4.) + uv.x) * .25, (floor(tile / 4.) + uv.y) * .5);"); };
    this.decals = inst(dg, dm, DECAL.max); this.decals.count = DECAL.max; this.decals.receiveShadow = true;
    for (let i = 0; i < DECAL.max; i++) this.decals.setMatrixAt(i, this.m.makeScale(0, 0, 0));

    // ---- Dust, chips, sparks, brass
    const N = q0.particles, pg = QUAD.clone();
    this.pInfo = new THREE.InstancedBufferAttribute(new Float32Array(N * 4), 4); this.pTint = new THREE.InstancedBufferAttribute(new Float32Array(N * 4), 4); this.pStretch = new THREE.InstancedBufferAttribute(new Float32Array(N * 3), 3);
    for (const a of [this.pInfo, this.pTint, this.pStretch]) a.setUsage(THREE.DynamicDrawUsage);
    pg.setAttribute("info", this.pInfo); pg.setAttribute("tint", this.pTint); pg.setAttribute("stretch", this.pStretch);
    this.points = inst(pg, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, uniforms: { map: { value: atlas } },
      vertexShader: `attribute vec4 info, tint; attribute vec3 stretch; varying vec2 u; varying vec4 c;
        void main(){ c = tint; float t = info.y; u = vec2((mod(t,4.) + uv.x) * .25, (floor(t/4.) + uv.y) * .5);
          vec4 p = viewMatrix * vec4(instanceMatrix[3].xyz, 1.); vec2 k = position.xy * info.x;
          vec2 d = (viewMatrix * vec4(stretch, 0.)).xy; float l = length(d);
          if (l > .0001) { d /= l; p.xy += d * position.x * (l + info.x) + vec2(-d.y, d.x) * position.y * info.x; }
          else { float s = sin(info.z), q = cos(info.z); p.xy += vec2(k.x*q - k.y*s, k.x*s + k.y*q); }
          gl_Position = projectionMatrix * p; }`,
      fragmentShader: `uniform sampler2D map; varying vec2 u; varying vec4 c; void main(){ vec4 t = texture2D(map, u); gl_FragColor = vec4(c.rgb, c.a * t.a); if (gl_FragColor.a < .004) discard;
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    }), N);
    for (let i = 0; i < N; i++) this.parts.push({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, max: 1, size: 0, grow: 0, r: 0, g: 0, b: 0, a: 0, tile: 4, rot: 0, spin: 0, gravity: 0, drag: 0, floor: 0, streak: 0 });

    this.tracerMesh = inst(new THREE.CylinderGeometry(0.006, 0.006, 1, 4, 1, true).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: new THREE.Color(1.9, 1.45, 0.85), transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false }), 48);
    for (let i = 0; i < 48; i++) this.tracers.push({ x: 0, y: 0, z: 0, dx: 0, dy: 0, dz: 0, at: 0, end: 0, speed: 0, mega: 0 });

    for (let i = 0; i < 6; i++) { const m = new THREE.Mesh(RING, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: { a: { value: 0 }, c: { value: new THREE.Color() } }, vertexShader: "varying vec2 u; void main(){ u = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }", fragmentShader: "varying vec2 u; uniform float a; uniform vec3 c; void main(){ float r = length(u - .5) * 2.; gl_FragColor = vec4(c * a * smoothstep(.62, .96, r) * smoothstep(1., .97, r), 1.); }" })); m.visible = false; scene.add(m); this.rings.push({ m, t: 9, d: 1, r: 1 }); }
    if (q0.muzzleLight) { this.light = new THREE.PointLight(0xffb866, 0, 9, 1.8); scene.add(this.light); }
  }
  reset() { this.decalBorn.fill(-1e9); for (let i = 0; i < DECAL.max; i++) this.decals.setMatrixAt(i, this.m.makeScale(0, 0, 0)); this.decals.instanceMatrix.needsUpdate = true; this.live = 0; }

  /** Holes in something that is no longer there go with it. */
  unmark(on: (p: Vec3) => boolean): void {
    for (let i = 0; i < DECAL.max; i++) { if (this.decalBorn[i]! < 0) continue; this.decals.getMatrixAt(i, this.m); if (!on(this.v.setFromMatrixPosition(this.m))) continue; this.decalBorn[i] = -1e9; this.decals.setMatrixAt(i, this.m.makeScale(0, 0, 0)); this.decals.instanceMatrix.needsUpdate = true; }
  }
  private emit(p: Partial<Particle>) {
    if (this.live >= this.parts.length) { // Full: recycle the oldest
      const old = this.parts.shift()!; this.parts.push(old); this.live--;
    }
    Object.assign(this.parts[this.live++]!, { vx: 0, vy: 0, vz: 0, grow: 0, r: 1, g: 1, b: 1, a: 1, tile: 4, rot: Math.random() * 6, spin: 0, gravity: 0, drag: 0, floor: -99, streak: 0 }, p);
  }

  /** Hole, dust and debris where a bullet met a surface. */
  impact(p: Vec3, nx: number, ny: number, nz: number, surface: number, near: boolean, mega = false) {
    const R = Math.random;
    if (surface === SURFACE_NONE) return; if (mega) this.megaHit(p, nx, ny, nz);
    if (surface === SURFACE_BODY) { // Restrained: a puff of dust and dark mist
      for (let i = 0; i < 5; i++) this.emit({ x: p.x, y: p.y, z: p.z, vx: (R() - 0.5) * 1.6, vy: R() * 1.1, vz: (R() - 0.5) * 1.6, life: 0.28, max: 0.28, size: 0.09, grow: 0.7, r: 0.3, g: 0.07, b: 0.05, a: 0.5, drag: 4 });
      return;
    }
    const name = MATERIALS[surface] ?? "concrete", d = DUST[name]!;
    const i = this.nextDecal; this.nextDecal = (i + 1) % DECAL.max; this.decalBorn[i] = this.now;
    this.n.set(nx, ny, nz); this.q.setFromUnitVectors(FWD, this.n); this.q2.setFromAxisAngle(FWD, name === "wood" ? 0 : R() * 6.28); this.q.multiply(this.q2);
    const size = (name === "metal" ? 0.1 : name === "dirt" || name === "sandbag" || name === "grass" ? 0.13 : 0.17) * (0.8 + R() * 0.45) * (mega ? 4 : 1);
    this.decals.setMatrixAt(i, this.m.compose(this.v.set(p.x + nx * 0.004, p.y + ny * 0.004, p.z + nz * 0.004), this.q, this.s.setScalar(size)));
    this.decals.instanceMatrix.needsUpdate = true;
    const tile = this.decals.geometry.attributes.tile as THREE.InstancedBufferAttribute; tile.setX(i, HOLE[name]!); tile.needsUpdate = true;

    const many = near ? 1 : 0.5, puff = name === "metal" ? 1 : 4;
    for (let k = 0; k < puff * many; k++) this.emit({ x: p.x + nx * 0.05, y: p.y + ny * 0.05, z: p.z + nz * 0.05, vx: nx * (0.8 + R() * 1.6) + (R() - 0.5) * 0.8, vy: ny * (0.8 + R()) + R() * 0.7, vz: nz * (0.8 + R() * 1.6) + (R() - 0.5) * 0.8, life: 0.7 + R() * 0.5, max: 1.2, size: 0.1, grow: 0.65, r: d[0], g: d[1], b: d[2], a: name === "metal" ? 0.2 : 0.42, drag: 3.2, gravity: 0.3, spin: R() - 0.5 });
    if (name === "metal") for (let k = 0; k < 9 * many; k++) this.emit({ x: p.x, y: p.y, z: p.z, vx: nx * (2 + R() * 5) + (R() - 0.5) * 5, vy: ny * 3 + R() * 3.4, vz: nz * (2 + R() * 5) + (R() - 0.5) * 5, life: 0.16 + R() * 0.24, max: 0.4, size: 0.011, r: 3.2, g: 1.9, b: 0.8, a: 1, tile: 5, gravity: 9, streak: 0.022 });
    else for (let k = 0; k < 6 * many; k++) { const wood = name === "wood"; this.emit({ x: p.x, y: p.y, z: p.z, vx: nx * (1.4 + R() * 2.4) + (R() - 0.5) * 2, vy: ny * 1.5 + R() * 2.4, vz: nz * (1.4 + R() * 2.4) + (R() - 0.5) * 2, life: 0.5 + R() * 0.4, max: 0.9, size: wood ? 0.014 : 0.018 + R() * 0.018, r: d[0] * 0.8, g: d[1] * 0.8, b: d[2] * 0.8, a: 1, tile: 7, gravity: 11, streak: wood ? 0.014 : 0, floor: 0.02 }); }
  }
  /** A Mega Round lands: a ball of sparks and a ring along the wall. */
  private megaHit(p: Vec3, nx: number, ny: number, nz: number) {
    const R = Math.random; this.emit({ x: p.x + nx * 0.1, y: p.y + ny * 0.1, z: p.z + nz * 0.1, life: 0.09, max: 0.09, size: 1.1, r: 4, g: 2.2, b: 0.7, tile: 6 }); this.ring(p, nx, ny, nz, 1.1, 0.28, 0xffa040);
    for (let k = 0; k < 16; k++) this.emit({ x: p.x, y: p.y, z: p.z, vx: nx * (3 + R() * 6) + (R() - 0.5) * 9, vy: ny * 5 + R() * 6, vz: nz * (3 + R() * 6) + (R() - 0.5) * 9, life: 0.25 + R() * 0.35, max: 0.6, size: 0.016, r: 4, g: 2.1, b: 0.6, a: 1, tile: 5, gravity: 11, streak: 0.028 });
  }
  /** A flat ring that races outward and fades. */
  ring(p: Vec3, nx: number, ny: number, nz: number, radius: number, seconds: number, color: number) { const q = this.rings.reduce((a, b) => (b.t / b.d > a.t / a.d ? b : a)); q.t = 0; q.d = seconds; q.r = radius; q.m.visible = true; q.m.position.set(p.x + nx * 0.03, p.y + ny * 0.03, p.z + nz * 0.03); q.m.quaternion.setFromUnitVectors(FWD, this.n.set(nx, ny, nz)); ((q.m.material as THREE.ShaderMaterial).uniforms.c!.value as THREE.Color).setHex(color); }
  /** Your kill: the bigger the moment, the more comes out of it. */
  killBurst(p: Vec3, dx: number, dz: number, tier: number, head: boolean) {
    const R = Math.random, n = 22 + tier * 16; this.emit({ ...p, life: 0.12, max: 0.12, size: 1.6 + tier * 0.7, r: 5, g: 3.4, b: 1.5, tile: 6 }); this.ring({ x: p.x, y: p.y - 0.9, z: p.z }, 0, 1, 0, 2.2 + tier * 1.4, 0.45 + tier * 0.1, tier >= 2 ? 0xff7a2a : 0xffd08a);
    for (let k = 0; k < n; k++) { const a = R() * 6.283, v = 2 + R() * (5 + tier * 2); this.emit({ x: p.x, y: p.y, z: p.z, vx: Math.cos(a) * v + dx * 3, vy: 1.5 + R() * 6, vz: Math.sin(a) * v + dz * 3, life: 0.45 + R() * 0.7, max: 1.1, size: 0.014 + R() * 0.012, r: 3.6, g: head ? 2.9 : 1.9, b: head ? 1.9 : 0.5, a: 1, tile: 5, gravity: 8, streak: 0.024, floor: p.y - 1.4 }); }
    for (let k = 0; k < 9; k++) this.emit({ x: p.x, y: p.y, z: p.z, vx: (R() - 0.5) * 3 + dx * 2.5, vy: R() * 1.8, vz: (R() - 0.5) * 3 + dz * 2.5, life: 0.5, max: 0.5, size: 0.16, grow: 1.3, r: 0.34, g: 0.06, b: 0.04, a: 0.55, drag: 4 });
  }
  /** What sets one of my kills apart: how it was done, where it hit and how many went before. `p` is the chest, the shot went along (dx, dz). */
  finish(p: Vec3, dx: number, dz: number, f: Finish): void {
    const R = Math.random, [r, g, b] = f.hue.map((c) => c * 0.6) as [number, number, number], top = { x: p.x, y: p.y + 0.5, z: p.z };
    for (let i = 0; i < f.sparks; i++) {
      const a = f.family === "blade" ? Math.atan2(dx, -dz) + (i % 2 ? Math.PI : 0) + (R() - 0.5) * 0.5 : R() * 6.283, out = f.speed * (0.45 + R() * 0.55), side = out * (1 - f.along), on = out * f.along;
      this.emit({ ...p, vx: Math.cos(a) * side + dx * on, vy: (R() - 0.25) * out * (0.75 - 0.5 * f.along), vz: Math.sin(a) * side + dz * on, life: 0.25 + R() * 0.35, max: 0.6, size: 0.13, r, g, b, a: 1, tile: 5, gravity: 5, streak: 0.06, floor: p.y - 1.3 });
    }
    for (let i = 0; i < f.crown; i++) { const a = (i / f.crown) * 6.283, v = 1.5 + R() * 0.7; this.emit({ ...top, vx: Math.cos(a) * v, vy: 4.6 + R() * 1.4, vz: Math.sin(a) * v, life: 0.75 + R() * 0.25, max: 1, size: 0.05, r: 2.4, g: 1.5, b: 0.25, a: 1, tile: 7, gravity: 9, floor: p.y - 1.3 }); }
    if (f.crown) this.ring(top, -dx, 0, -dz, 0.7, 0.3, 0xffd34a);
    for (let i = 0, n = Math.round(f.column * 1.6); i < n; i++) this.emit({ x: p.x + (R() - 0.5) * 0.24, y: p.y - 1 + (i / n) * f.column * 0.5, z: p.z + (R() - 0.5) * 0.24, vy: f.column * (0.8 + R() * 0.5), life: 0.5 + R() * 0.35, max: 0.85, size: 0.2, r, g, b, a: 0.9, tile: 5, streak: 0.07 });
    for (let i = 0; i < f.rings; i++) this.ring({ x: p.x, y: p.y - 0.95 + i * 0.5, z: p.z }, 0, 1, 0, 3 + i * 1.6, 0.4 + i * 0.12, (Math.min(255, r * 106) << 16) | (Math.min(255, g * 106) << 8) | Math.min(255, b * 106));
  }
  /** Something left the ground hard, or came down hard. */
  slam(p: Vec3, size: number) { this.dust(p.x, p.y, p.z, Math.round(8 * size), 0.3 * size); this.ring(p, 0, 1, 0, 2.4 * size, 0.4, 0xcfc4a8); }
  /** Somebody came down without a parachute: a skirt of dust racing outward, a column of smoke that stands for seconds, and earth thrown up. `k` is 0 to 1, for how much of it is worth drawing; `clear` metres round the middle stay free of dust, for whoever stands in it. */
  crash(p: Vec3, speed: number, k = 1, clear = 0.5): void {
    const R = Math.random, s = Math.min(1.4, 0.5 + speed / 50); this.ring({ x: p.x, y: p.y + 0.06, z: p.z }, 0, 1, 0, 5.5 * s, 0.4, 0x6e5f45);
    for (let i = 0; i < 26 * k; i++) { const a = (i / (26 * k)) * 6.283 + R() * 0.3, v = (5 + R() * 5) * s; this.emit({ x: p.x + Math.cos(a) * clear, y: p.y + 0.25, z: p.z + Math.sin(a) * clear, vx: Math.cos(a) * v, vy: 0.4 + R() * 0.9, vz: Math.sin(a) * v, life: 0.9 + R() * 0.7, max: 1.6, size: 0.45 * s, grow: 1.5, r: 0.52, g: 0.43, b: 0.31, a: 0.42, drag: 3.4, spin: R() - 0.5 }); }
    for (let i = 0; i < 15 * k; i++) { const a = R() * 6.283, d = clear + R() * 0.4 - 0.4; this.emit({ x: p.x + Math.cos(a) * d, y: p.y + 0.3 + R() * 0.8, z: p.z + Math.sin(a) * d, vx: (R() - 0.5) * 1.2, vy: 1.6 + R() * 4.2 * s, vz: (R() - 0.5) * 1.2, life: 2.2 + R() * 2.4, max: 4.6, size: 0.6 * s, grow: 0.75, r: 0.3, g: 0.26, b: 0.21, a: 0.46, drag: 1.3, gravity: -0.25, spin: (R() - 0.5) * 0.6 }); }
    for (let i = 0; i < 30 * k; i++) { const a = R() * 6.283, v = 1.5 + R() * 6 * s; this.emit({ x: p.x, y: p.y + 0.1, z: p.z, vx: Math.cos(a) * v, vy: 4 + R() * 8 * s, vz: Math.sin(a) * v, life: 1.1 + R() * 0.9, max: 2, size: 0.03 + R() * 0.075, r: 0.27, g: 0.2, b: 0.13, a: 1, tile: 7, gravity: 14, floor: p.y + 0.02 }); }
  }
  /** Air torn off somebody falling fast. */
  private puffs = 0;
  /** `trail` is what they leave behind them, by its number. */
  vapour(p: Vec3, vy: number, trail = 0): void { const R = Math.random, hues = TRAILS[trail] ?? TRAILS[0]!, [r, g, b] = hues[this.puffs++ % hues.length]!, k = trail ? 2.2 : 1; this.emit({ x: p.x + (R() - 0.5) * 0.9, y: p.y + 1.1, z: p.z + (R() - 0.5) * 0.9, vy: vy * 0.25, life: 0.75 * k, max: 0.75 * k, size: 0.16 * k, grow: 0.7, r, g, b, a: trail ? 0.55 : 0.2, drag: 1.5 }); }
  /** Dust blown back by propellers. */
  wash(p: Vec3): void { const R = Math.random; this.emit({ ...p, vx: (R() - 0.5) * 2, vy: 0.4 + R(), vz: 7 + R() * 6, life: 1.6, max: 1.6, size: 0.7, grow: 2, r: 0.66, g: 0.58, b: 0.44, a: 0.3, drag: 1.2, spin: R() - 0.5 }); }
  /** Something went off: a ball of fire, a ring along the ground, sparks, clods and slow dark smoke. */
  blast(p: Vec3, radius: number): void {
    const R = Math.random, k = radius / 5.5; this.emit({ ...p, life: 0.11, max: 0.11, size: 3.2 * k, r: 6, g: 4, b: 1.8, tile: 6 }); this.ring({ x: p.x, y: p.y + 0.05, z: p.z }, 0, 1, 0, radius, 0.38, 0xffb060);
    if (this.light) { this.light.position.set(p.x, p.y + 0.6, p.z); this.light.intensity = 60 * k; this.lightT = 0.14; }
    for (let i = 0; i < 12; i++) { const a = R() * 6.283, v = 2 + R() * 4; this.emit({ x: p.x, y: p.y + 0.3, z: p.z, vx: Math.cos(a) * v, vy: 1 + R() * 3.5, vz: Math.sin(a) * v, life: 0.22 + R() * 0.2, max: 0.42, size: 0.5 * k, grow: 2.6, r: 3.4, g: 1.5, b: 0.4, a: 0.85, drag: 5 }); }
    for (let i = 0; i < 16; i++) { const a = R() * 6.283, v = 1 + R() * 3.5; this.emit({ x: p.x, y: p.y + 0.4, z: p.z, vx: Math.cos(a) * v, vy: 1.4 + R() * 2.6, vz: Math.sin(a) * v, life: 1.3 + R() * 1.4, max: 2.7, size: 0.55 * k, grow: 1.1, r: 0.13, g: 0.12, b: 0.11, a: 0.5, drag: 2.2, gravity: -0.35, spin: R() - 0.5 }); }
    for (let i = 0; i < 26; i++) { const a = R() * 6.283, v = 4 + R() * 9; this.emit({ x: p.x, y: p.y + 0.2, z: p.z, vx: Math.cos(a) * v, vy: 2 + R() * 8, vz: Math.sin(a) * v, life: 0.35 + R() * 0.7, max: 1, size: 0.016, r: 4, g: 2, b: 0.6, a: 1, tile: 5, gravity: 11, streak: 0.026, floor: p.y - 0.1 }); }
    for (let i = 0; i < 14; i++) { const a = R() * 6.283, v = 2 + R() * 6; this.emit({ x: p.x, y: p.y + 0.1, z: p.z, vx: Math.cos(a) * v, vy: 3 + R() * 6, vz: Math.sin(a) * v, life: 1 + R() * 0.6, max: 1.6, size: 0.03 + R() * 0.05, r: 0.2, g: 0.17, b: 0.12, a: 1, tile: 7, gravity: 12, floor: p.y + 0.02 }); }
  }
  /** Sun on glass: held for a frame or two, the same size on screen at any distance. */
  glint(p: Vec3, distance: number, dt: number): void { const life = Math.max(0.03, dt * 2.4); this.emit({ ...p, life, max: life, size: distance * (0.03 + Math.random() * 0.014), r: 9, g: 8.6, b: 7.5, a: 2.4, tile: 6, rot: 0.6 }); }
  /** Metal on stone under somebody sliding. */
  sparks(p: Vec3, vx: number, vz: number, n: number): void { const R = Math.random; for (let i = 0; i < n; i++) this.emit({ x: p.x + (R() - 0.5) * 0.4, y: p.y + 0.05, z: p.z + (R() - 0.5) * 0.4, vx: vx * (0.3 + R() * 0.4) + (R() - 0.5) * 2.5, vy: 0.6 + R() * 2.2, vz: vz * (0.3 + R() * 0.4) + (R() - 0.5) * 2.5, life: 0.15 + R() * 0.25, max: 0.4, size: 0.01, r: 3.4, g: 2, b: 0.8, a: 1, tile: 5, gravity: 9, streak: 0.02 }); }
  /** A coloured pop when a power or pickup lands. */
  burst(p: Vec3, color: number) {
    const r = ((color >> 16) & 255) / 80, g = ((color >> 8) & 255) / 80, b = (color & 255) / 80, R = Math.random;
    this.ring({ x: p.x, y: p.y + 0.05, z: p.z }, 0, 1, 0, 1.8, 0.38, color);
    for (let k = 0; k < 18; k++) this.emit({ x: p.x, y: p.y + 0.8, z: p.z, vx: (R() - 0.5) * 5, vy: 1.2 + R() * 4, vz: (R() - 0.5) * 5, life: 0.35 + R() * 0.3, max: 0.65, size: 0.03, r, g, b, a: 1, tile: 5, gravity: 6, streak: 0.02 });
  }
  /** Trail behind someone running at full tilt. */
  streak(p: Vec3, vx: number, vz: number) { const R = Math.random; for (let i = 0; i < 2; i++) this.emit({ x: p.x + (R() - 0.5) * 0.6, y: p.y + 0.2 + R() * 1.5, z: p.z + (R() - 0.5) * 0.6, vx: vx * 0.25, vz: vz * 0.25, life: 0.28, max: 0.28, size: 0.02, r: 1.2, g: 2.6, b: 4, a: 0.9, tile: 5, streak: 0.16 }); }
  tracer(from: Vec3, to: Vec3, mega = false, arc = false) {
    const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z, l = Math.hypot(dx, dy, dz); if (arc) this.scorchedAir(from, dx / l, dy / l, dz / l, l);
    if (l < (mega ? 0.5 : 4)) return;
    const t = this.tracerCount < this.tracers.length ? this.tracers[this.tracerCount++]! : this.tracers[Math.floor(Math.random() * this.tracers.length)]!;
    t.x = from.x; t.y = from.y; t.z = from.z; t.dx = dx / l; t.dy = dy / l; t.dz = dz / l; t.at = 1; t.end = l; t.speed = mega ? 190 : 420; t.mega = mega ? 1 : 0;
  }
  /** The line a charged shot leaves glowing behind it, thinner the farther it goes. */
  private scorchedAir(p: Vec3, dx: number, dy: number, dz: number, l: number): void {
    const n = Math.min(MOST_SPARKS, Math.ceil(l / 0.45)); for (let i = 0; i < n; i++) { const d = ((i + 0.6) / n) ** 1.5 * l, life = 0.22 + Math.random() * 0.3; this.emit({ x: p.x + dx * d, y: p.y + dy * d, z: p.z + dz * d, vx: (Math.random() - 0.5) * 0.3, vy: Math.random() * 0.3, vz: (Math.random() - 0.5) * 0.3, life, max: life, size: 0.05 + Math.random() * 0.05, r: 0.5, g: 1.5, b: 3.2, tile: 6 }); }
  }
  muzzle(p: Vec3, dx: number, dy: number, dz: number, firstPerson: boolean, size = 1, color = FLASH_HEAT) {
    if (!firstPerson) this.emit({ x: p.x + dx * 0.1, y: p.y + dy * 0.1, z: p.z + dz * 0.1, life: 0.045, max: 0.045, size: (0.5 + Math.random() * 0.25) * size, ...(color === FLASH_HEAT ? { r: 3, g: 2.3, b: 1.4 } : { r: 0.9, g: 2, b: 3.4 }), tile: 6 });
    this.emit({ x: p.x + dx * 0.15, y: p.y + dy * 0.15, z: p.z + dz * 0.15, vx: dx * 1.8, vy: dy * 1.8 + 0.25, vz: dz * 1.8, life: 0.4, max: 0.4, size: 0.07, grow: 0.75, r: 0.7, g: 0.68, b: 0.64, a: firstPerson ? 0.1 : 0.2, drag: 4 });
    if (this.light) { this.light.position.set(p.x + dx * 0.3, p.y + dy * 0.3, p.z + dz * 0.3); this.light.color.setHex(color); this.light.intensity = 9 * size; this.lightT = 0.05; }
  }
  brass(p: Vec3, rx: number, rz: number, floor: number) { this.emit({ ...p, vx: rx * (1.7 + Math.random()), vy: 1.5 + Math.random(), vz: rz * (1.7 + Math.random()), life: 1, max: 1, size: 0.013, r: 0.78, g: 0.56, b: 0.24, tile: 7, gravity: 11, floor: floor + 0.01, streak: 0.006 }); }
  dust(x: number, y: number, z: number, n: number, size = 0.2) { for (let i = 0; i < n; i++) this.emit({ x: x + (Math.random() - 0.5) * 0.4, y: y + 0.05, z: z + (Math.random() - 0.5) * 0.4, vx: Math.random() - 0.5, vy: 0.3 + Math.random() * 0.3, vz: Math.random() - 0.5, life: 0.7, max: 0.7, size, grow: 0.7, r: 0.55, g: 0.47, b: 0.35, a: 0.24, drag: 2 }); }
  update(dt: number) {
    this.now += dt;
    for (const q of this.rings) if (q.m.visible) { q.t += dt; const k = q.t / q.d; if (k >= 1) { q.m.visible = false; continue; } q.m.scale.setScalar(2 * q.r * (1 - (1 - k) ** 3)); (q.m.material as THREE.ShaderMaterial).uniforms.a!.value = (1 - k) * 1.8; }
    if (this.light && (this.lightT -= dt) <= 0) this.light.intensity = 0;
    for (let k = 0; k < 4; k++) { // Retire old holes a few at a time
      const i = Math.floor(Math.random() * DECAL.max);
      if (this.decalBorn[i]! > -1e8 && this.now - this.decalBorn[i]! > DECAL.life) { this.decalBorn[i] = -1e9; this.decals.setMatrixAt(i, this.m.makeScale(0, 0, 0)); this.decals.instanceMatrix.needsUpdate = true; }
    }
    // Particles: swap-remove keeps the live ones packed at the front
    const pm = this.points.instanceMatrix.array as Float32Array;
    for (let i = 0; i < this.live; i++) {
      const p = this.parts[i]!; p.life -= dt;
      if (p.life <= 0) { const l = this.parts[--this.live]!; this.parts[this.live] = p; this.parts[i] = l; i--; continue; }
      const k = Math.exp(-p.drag * dt); p.vx *= k; p.vz *= k; p.vy = p.vy * k - p.gravity * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; p.size += p.grow * dt; p.rot += p.spin * dt;
      if (p.y < p.floor) { p.y = p.floor; p.vy *= -0.35; p.vx *= 0.5; p.vz *= 0.5; }
      const o = i * 16; pm.fill(0, o, o + 12); pm[o + 12] = p.x; pm[o + 13] = p.y; pm[o + 14] = p.z; pm[o + 15] = 1;
      this.pInfo.setXYZW(i, p.size, p.tile, p.rot, 0); this.pTint.setXYZW(i, p.r, p.g, p.b, p.a * Math.min(1, (p.life / p.max) * 1.6)); this.pStretch.setXYZ(i, p.vx * p.streak, p.vy * p.streak, p.vz * p.streak);
    }
    this.points.count = this.live; this.points.visible = this.live > 0;
    for (const a of [this.points.instanceMatrix, this.pInfo, this.pTint, this.pStretch]) a.needsUpdate = true;
    // Tracers
    for (let i = 0; i < this.tracerCount; i++) {
      const t = this.tracers[i]!, len = t.mega ? 3.2 : 7, fat = t.mega ? 11 : 1; t.at += t.speed * dt;
      if (t.at - len > t.end) { const l = this.tracers[--this.tracerCount]!; this.tracers[this.tracerCount] = t; this.tracers[i] = l; i--; continue; }
      const a = Math.max(0, t.at - len), b = Math.min(t.end, t.at), mid = (a + b) / 2;
      this.q.setFromUnitVectors(FWD, this.v.set(t.dx, t.dy, t.dz)); this.tracerMesh.setMatrixAt(i, this.m.compose(this.v.set(t.x + t.dx * mid, t.y + t.dy * mid, t.z + t.dz * mid), this.q, this.s.set(fat, fat, Math.max(0.01, b - a))));
    }
    this.tracerMesh.count = this.tracerCount; this.tracerMesh.instanceMatrix.needsUpdate = true;
  }
}
const FWD = new THREE.Vector3(0, 0, 1), RING = new THREE.PlaneGeometry(1, 1);
