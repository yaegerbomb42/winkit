import { soar, type Fling } from "./fling";
import * as THREE from "three";
import { FL, SCOPED, clamp, gunOf, lerp, type EntitySample, type GameMap, type SimState, type WorldPhysics, type Zone } from "@winkit/shared";
import type { Light } from "../lens";
import { QUALITY, pickPreset, settings, type Quality } from "../settings";
import { AdaptiveScale } from "./adaptive";
import { Effects } from "./effects";
import { Birds } from "./birds";
import { Blasts } from "./blasts";
import { BuiltView } from "./built-view";
import { Chutes } from "./chutes";
import { Craters } from "./craters";
import { Target } from "./target";
import { Drums } from "./drums";
import { ThingView } from "./thing-view";
import { loadGuns } from "./gun";
import { Loose } from "./loose";
import { setCloth } from "./kit";
import { Machines } from "./machines";
import { RigModels } from "./rigs";
import { Planes } from "./planes";
import { portraits } from "./portraits";
import { SkyCrates } from "./skycrates";
import { SmokeView } from "./smoke";
import { Soldier, warmSoldiers } from "./soldier";
import { keepStill } from "./still";
import { buildSpriteAtlas, loadTexture } from "./textures";
import { ViewModel } from "./viewmodel";
import { SUN, skyLook } from "./skies";
import { FLOW } from "./water";
import { World } from "./world";

/** Degrees seen from top to bottom without a scope. */
const FULL_VIEW = 52;
/** Where drawing begins on foot, and the share of their height it may begin at for somebody up in the air. */
const NEAR = 0.09, CLEAR = 40;
export interface Actor { soldier: Soldier; occluded: boolean; nextCheck: number; seen: number }

/** Owns the renderer and everything drawn. Knows nothing about networking or rules. */
export class View {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(82, 1, 0.05, 600);
  readonly quality: Quality;
  effects!: Effects; smoke!: SmokeView; vm!: ViewModel; loose!: Loose; blasts!: Blasts; machines!: Machines; rigs!: RigModels; crates!: SkyCrates; drums!: Drums; things!: ThingView; birds!: Birds; planes!: Planes; craters!: Craters; chutes!: Chutes; target!: Target; built!: BuiltView; private world!: World;
  /** Pictures of the weapons, for menus. */ portraits: string[] = [];
  readonly actors = new Map<number, Actor>();
  private corpses: { soldier: Soldier; pose: EntitySample; t: number; fly: Fling | null }[] = [];
  private adaptive = new AdaptiveScale(); private frameNo = 0;
  private light = { sun: 1, sky: 1, next: 0 };
  readonly gpu: string;

  constructor(canvas: HTMLCanvasElement) {
    const probe = document.createElement("canvas").getContext("webgl2"), ext = probe?.getExtension("WEBGL_debug_renderer_info");
    this.gpu = probe ? String(probe.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : probe.RENDERER)) : "";
    probe?.getExtension("WEBGL_lose_context")?.loseContext();
    this.quality = QUALITY[pickPreset(this.gpu)];
    const q = this.quality, r = (this.renderer = new THREE.WebGLRenderer({ canvas, antialias: q.antialias, powerPreference: "high-performance", stencil: false }));
    r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFShadowMap; r.shadowMap.autoUpdate = false;
    r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = skyLook(0).exposure; r.autoClear = false; r.info.autoReset = false;
    this.camera.rotation.order = "YXZ";
    addEventListener("resize", () => this.resize());
  }
  async load(progress: (f: number) => void, phys: WorldPhysics) {
    const q = this.quality, atlas = buildSpriteAtlas();
    [this.world] = await Promise.all([World.create(this.scene, this.renderer, q, progress), loadGuns(q.pbr, q.anisotropy), loadTexture("cloth", false, 2).then(setCloth)]);
    warmSoldiers(q.pbr); keepStill((await this.world.load(phys.map, phys)).group);
    this.effects = new Effects(this.scene, atlas, q); this.smoke = new SmokeView(this.scene); this.vm = new ViewModel(q.pbr, atlas); this.vm.scene.environment = this.scene.environment; this.loose = new Loose(this.scene, q); this.blasts = new Blasts(this.scene); this.crates = new SkyCrates(this.scene, q); this.drums = new Drums(this.scene, phys.map.fuel); this.things = this.furnish(phys.map); this.chutes = new Chutes(this.scene, q); this.planes = new Planes(this.scene, q); this.craters = new Craters(this.scene); this.target = new Target(this.scene); this.built = new BuiltView(this.scene, q); this.birds = new Birds(this.scene, phys.map); this.machines = new Machines(this.scene, q.pbr, q.playerShadows); this.rigs = new RigModels(this.scene, q.pbr, q.playerShadows);
    this.world.show(this.camera); this.portraits = portraits(this.renderer, this.scene.environment, q.pbr); this.resize();
    // Compile everything now so the first firefight does not stutter.
    const s = new Soldier(q.pbr); this.scene.add(s.root); this.built.warm(true); this.renderer.shadowMap.needsUpdate = true;
    this.renderer.compile(this.scene, this.camera); this.renderer.compile(this.vm.scene, this.vm.camera);
    this.renderer.render(this.scene, this.camera); s.dispose(); this.built.warm(false); this.renderer.shadowMap.needsUpdate = true;
  }
  /** Shows another map, built on the first visit. Nobody is in a match meanwhile. */
  async travel(map: GameMap, phys: WorldPhysics): Promise<void> {
    const { group } = await this.world.load(map, phys); if (!this.still.has(group)) { keepStill(group); this.still.add(group); }
    this.things.remove(); this.things = this.furnish(map); this.drums.remove(); this.birds.remove(); this.drums = new Drums(this.scene, map.fuel); this.birds = new Birds(this.scene, map); this.world.show(this.camera); this.renderer.compile(this.scene, this.camera);
  }
  private furnish(map: GameMap): ThingView { return new ThingView(this.scene, map.things, this.quality.pbr, this.quality.playerShadows, () => { this.renderer.shadowMap.needsUpdate = true; }); }
  private still = new WeakSet<THREE.Object3D>();
  /** The weather the server chose for this match; 0 behind the menus. */
  setSky(n: number): void { if (n === this.sky) return; this.sky = n; this.world.setSky(n); this.vm.scene.environmentIntensity = this.scene.environmentIntensity; }
  private sky = 0;
  resize() {
    const w = innerWidth, h = innerHeight, ratio = Math.min(devicePixelRatio, this.quality.maxPixelRatio) * this.renderScale;
    this.renderer.setPixelRatio(ratio); this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); this.vm?.resize(w / h);
  }
  /** Settings use horizontal FOV at 16:9; Three.js wants vertical. */
  setFov(horizontal: number) {
    const v = (2 * Math.atan(Math.tan((horizontal * Math.PI) / 360) * (9 / 16)) * 180) / Math.PI;
    if (Math.abs(v - this.camera.fov) > 0.01) { this.camera.fov = v; this.camera.updateProjectionMatrix(); }
  }
  /** Trades resolution for frame rate, never gameplay detail. */
  adapt(frameMs: number) {
    if (settings.adaptive && (document.hidden || frameMs > 400)) return;
    const before = this.renderScale; this.adaptive.frame(frameMs, performance.now(), settings.adaptive);
    if (this.renderScale !== before) this.resize();
  }
  /** A battle royale's warheads, or none. Their shaders are made ready now, not on the frame of the first blast. */
  setZone(z: Zone | null): void { if (!this.blasts) return; this.blasts.set(z); if (z) void this.renderer.compileAsync(this.blasts.group, this.camera, this.scene); }
  /** What the lens needs to know about the light where the camera is. */
  lightHere(): Light { const c = this.camera, f = this.facing.set(0, 0, -1).applyQuaternion(c.quaternion).dot(SUN), p = c.position; return { indoors: this.indoors === 1, sun: this.light.sun === 1, sunlight: skyLook(this.sky).bright, facing: f, at: this.project(p.x + SUN.x * 100, p.y + SUN.y * 100, p.z + SUN.z * 100) }; }
  private facing = new THREE.Vector3();
  /** Brightness on top of the sky's own: eyes getting used to the light. */ gain = 1;
  /** 0 under open sky, 1 under a roof. */
  get indoors() { return this.light.sky < 1 ? 1 : 0; }
  get renderScale() { return this.adaptive.scale; }

  // ---- People

  actor(id: number, weapon = 0): Actor {
    let a = this.actors.get(id);
    if (!a) { a = { soldier: new Soldier(this.quality.pbr, weapon), occluded: false, nextCheck: 0, seen: 0 }; if (!this.quality.playerShadows) a.soldier.root.add(blobShadow()); this.scene.add(a.soldier.root); this.actors.set(id, a); }
    return a;
  }
  removeActor(id: number) { const a = this.actors.get(id); if (a) { this.dispose(a.soldier); this.actors.delete(id); } }
  private dispose(s: Soldier) { s.dispose(); }
  /** Turns a live body into a falling one that stays on the ground for a while. */
  kill(id: number, pose: EntitySample | null, dx: number, dz: number, fly: Fling | null = null) {
    const a = this.actors.get(id);
    if (!a || !pose) return;
    this.actors.delete(id);
    a.soldier.root.visible = true; a.soldier.die(dx, dz);
    this.corpses.push({ soldier: a.soldier, pose: { ...pose, flags: FL.grounded, y: pose.y }, t: 0, fly });
    if (this.corpses.length > 8) this.dispose(this.corpses.shift()!.soldier);
  }
  clearPeople() { for (const id of [...this.actors.keys()]) this.removeActor(id); for (const c of this.corpses) this.dispose(c.soldier); this.corpses = []; }
  /** Skips bodies that are certainly behind walls. Checked with a margin, so nobody pops into view. */
  cull(a: Actor, e: EntitySample, phys: WorldPhysics, now: number) {
    if (now < a.nextCheck) return !a.occluded;
    a.nextCheck = now + 70 + Math.random() * 40;
    const c = this.camera.position, dx = e.x - c.x, dz = e.z - c.z, d = Math.hypot(dx, dz) || 1, rx = (-dz / d) * 1.1, rz = (dx / d) * 1.1;
    a.soldier.setDistance(d * (this.camera.fov / FULL_VIEW));
    a.occluded = d > 4 && !phys.clear(c.x, c.y, c.z, e.x, e.y + 1.7, e.z) && !phys.clear(c.x, c.y, c.z, e.x + rx, e.y + 1.2, e.z + rz) && !phys.clear(c.x, c.y, c.z, e.x - rx, e.y + 1.2, e.z - rz)
      && !phys.clear(c.x, c.y, c.z, e.x + rx, e.y + 0.3, e.z + rz) && !phys.clear(c.x, c.y, c.z, e.x - rx, e.y + 0.3, e.z - rz) && !phys.clear(c.x, c.y, c.z, e.x, e.y + 0.8, e.z);
    if (!a.occluded) a.soldier.setAmbient(phys.rayDistance(e.x, e.y + 1.2, e.z, 0, 1, 0, 9) >= 0 ? 0.4 : 1);
    return !a.occluded;
  }

  // ---- Frame

  private sunView = new THREE.Vector3();
  /** Draws the frame. `sim` is null when there is no first-person weapon to show. */
  render(dt: number, phys: WorldPhysics, sim: SimState | null, ads: number, blind: number) {
    const r = this.renderer, cam = this.camera, now = performance.now();
    for (let i = this.corpses.length - 1; i >= 0; i--) {
      const c = this.corpses[i]!; c.t += dt; if (c.fly && !soar(c.fly, c.pose, dt, phys)) c.fly = null; if (c.t < 3) c.soldier.root.position.set(c.pose.x, c.pose.y, c.pose.z);
      if (c.soldier.dead < 1.2) c.soldier.update(c.pose, dt);
      if (c.t > 9) { c.soldier.root.position.y -= dt * 0.35; if (c.t > 10.5) { this.dispose(c.soldier); this.corpses.splice(i, 1); } }
    }
    this.effects.update(dt); this.machines.update(dt, cam.position); this.birds.update(now); FLOW.value = (now / 1000) % 1000; this.world.follow(cam.position);
    r.info.reset(); r.clear(); r.toneMappingExposure = skyLook(this.sky).exposure * this.gain;
    if (this.quality.playerShadows && !this.world.still && this.frameNo++ % 3 === 0) r.shadowMap.needsUpdate = true;
    this.clip(phys); r.render(this.scene, cam);
    if (!sim || (SCOPED.has(sim.weapon) && ads > 0.86)) return; // Behind the scope there is only the scope
    if (now > this.light.next) {
      this.light.next = now + 90; const p = cam.position;
      this.light.sun = phys.rayDistance(p.x, p.y, p.z, SUN.x, SUN.y, SUN.z, 60) < 0 ? 1 : 0; this.light.sky = phys.rayDistance(p.x, p.y, p.z, 0, 1, 0, 9) < 0 ? 1 : 0.35;
    }
    this.sunView.copy(SUN).applyQuaternion(cam.quaternion.clone().invert());
    this.vm.update(sim, ads, dt, this.light.sun, this.light.sky, this.sunView, blind);
    this.vm.camera.fov = lerp(52, gunOf(sim.weapon, sim.fit).zoom < 0.5 ? 26 : 40, ads); this.vm.camera.updateProjectionMatrix(); this.vm.reach(cam);
    r.clearDepth(); r.render(this.vm.scene, this.vm.camera);
  }
  /** Metres around the camera that are empty for sure in this frame; whoever places it far from everything says so. */ room: number = NEAR;
  /** Nothing nearer than this is drawn. From high up the nearest thing is far away, and the sooner drawing begins, the less the depth buffer can tell a road from the ground a finger's width under it: the two would flicker. */
  private clip(phys: WorldPhysics): void {
    const c = this.camera, room = this.room; this.room = NEAR; let near = NEAR; if (room > NEAR) { const p = c.position, d = phys.rayDistance(p.x, p.y, p.z, 0, -1, 0, 300); near = Math.max(NEAR, Math.min(room, (d < 0 ? p.y : d) / CLEAR)); }
    if (Math.abs(near - c.near) > c.near * 0.04) { c.near = near; c.updateProjectionMatrix(); }
  }
  /** Screen position of a world point in CSS pixels, or null when behind the camera. */
  project(x: number, y: number, z: number): { x: number; y: number } | null {
    const p = this.tmp.set(x, y, z).applyMatrix4(this.camera.matrixWorldInverse);
    if (p.z > -0.1) return null;
    p.applyMatrix4(this.camera.projectionMatrix);
    return { x: (p.x * 0.5 + 0.5) * innerWidth, y: (-p.y * 0.5 + 0.5) * innerHeight };
  }
  private tmp = new THREE.Vector3();
}
/** Grounds a body where real-time shadows are off. */
let blobMat: THREE.MeshBasicMaterial | null = null; const blobGeo = new THREE.PlaneGeometry(1.15, 1.15).rotateX(-Math.PI / 2).translate(0, 0.02, 0);
function blobShadow() {
  if (!blobMat) { const n = 32, d = new Uint8Array(n * n * 4); for (let i = 0; i < n * n; i++) { const r = Math.hypot((i % n) / (n - 1) * 2 - 1, Math.floor(i / n) / (n - 1) * 2 - 1); d[i * 4 + 3] = 150 * Math.max(0, 1 - r) ** 1.3; } const t = new THREE.DataTexture(d, n, n); t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true; blobMat = new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }); }
  const m = new THREE.Mesh(blobGeo, blobMat); m.renderOrder = 1; return m;
}
export const clamp01 = (n: number) => clamp(n, 0, 1);
