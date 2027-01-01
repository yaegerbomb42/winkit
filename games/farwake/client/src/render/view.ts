import { Places } from "./places.ts";
import { Rain } from "./rain.ts";
import * as THREE from "three";
import { SunLight } from "three/addons/lights/SunLight.js";
import type { World } from "../../../shared/src/world.ts";
import { drawItems } from "./arch.ts";
import { GroundView, makeTile, type TileData } from "./ground.ts";
import { Plants, type Growers } from "./plants.ts";
import { plantChunk } from "./plantdata.ts";
import { underIn } from "../../../shared/src/flora.ts";
import { Props } from "./props.ts";
import { Water } from "./water.ts";
import { Post } from "./post.ts";
import { installShade, shared } from "./shade.ts";
import { applyWeather, mixWeather, skyMesh, WEATHERS, type Weather } from "./sky.ts";
import { loadSurfaces, type Surfaces } from "./surface.ts";
import { ALDER_GRID, SkyGrid } from "./visibility.ts";

export interface Quality { samples: number; shadow: number; shadowFar: number; ground: number; far: number; tex: number; ao: boolean; plants: number; scale: number }
export const PRESETS: Record<"low" | "medium" | "high" | "ultra", Quality> = {
  low: { samples: 0, shadow: 1024, shadowFar: 60, ground: 0.75, far: 2600, tex: 512, ao: false, plants: 0.4, scale: 0.7 }, medium: { samples: 2, shadow: 1536, shadowFar: 90, ground: 1, far: 3800, tex: 1024, ao: true, plants: 0.7, scale: 0.85 },
  high: { samples: 4, shadow: 2048, shadowFar: 130, ground: 1.15, far: 5000, tex: 1024, ao: true, plants: 1, scale: 1 }, ultra: { samples: 4, shadow: 3072, shadowFar: 170, ground: 1.4, far: 6000, tex: 1024, ao: true, plants: 1.4, scale: 1 },
};
/** Renders the world. Knows nothing of rules, sockets or menus. */
export class View {
  readonly scene = new THREE.Scene(); readonly camera = new THREE.PerspectiveCamera(74, 16 / 9, 0.08, 9000); readonly sun = new SunLight(0xffffff, 1); readonly post: Post; ground!: GroundView; alder!: SkyGrid; places!: Places; surfaces!: Surfaces; built!: THREE.Group; plants!: Plants; water!: Water; props!: Props; rain!: Rain; readonly origin = shared.fwOrigin.value; weather: Weather = WEATHERS.overcast!;
  private env: THREE.WebGLRenderTarget | null = null; private pmrem: THREE.PMREMGenerator; private skyScene = new THREE.Scene(); private cube: THREE.CubeCamera; private cubeT: THREE.WebGLCubeRenderTarget; private envWeather: Weather | null = null; eye = 1; private eyeAt = new THREE.Vector3(); private w = 4; private h = 4; private want = 1;
  constructor(readonly renderer: THREE.WebGLRenderer, readonly world: World, public quality: Quality) {
    installShade(); renderer.toneMapping = THREE.NoToneMapping; renderer.outputColorSpace = THREE.LinearSRGBColorSpace; renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.info.autoReset = false; this.post = new Post(renderer, this.camera, quality.samples); this.post.aoOn = quality.ao;
    this.sun.castShadow = true; const s = this.sun.shadow; s.mapSize.set(quality.shadow, quality.shadow); s.camera.near = 0.5; s.camera.far = quality.shadowFar; s.bias = -0.0003; s.normalBias = 0.05; s.radius = 1.6; this.scene.add(this.sun, skyMesh()); this.scene.fog = new THREE.Fog(0xffffff, 1, 2);
    this.pmrem = new THREE.PMREMGenerator(renderer); this.cubeT = new THREE.WebGLCubeRenderTarget(128, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter }); this.cube = new THREE.CubeCamera(0.1, 10, this.cubeT); this.skyScene.add(skyMesh());
  }
  async load(tile?: (tx: number, tz: number, size: number) => TileData | Promise<TileData>, onStep: (f: number) => void = () => {}, grow?: Growers): Promise<void> {
    let n = 0; this.surfaces = await loadSurfaces(Math.min(8, this.renderer.capabilities.getMaxAnisotropy()), this.quality.tex, () => onStep(++n / 24)); this.alder = new SkyGrid(ALDER_GRID, this.world.space); this.alder.use(); this.ground = new GroundView(this.world, this.surfaces, tile ?? ((a, b, c) => makeTile(this.world, a, b, c))); this.ground.detail = this.quality.ground; this.ground.far = this.quality.far; this.scene.add(this.ground.group); this.built = drawItems(this.world.site.items, this.surfaces, this.world.site.gaps); this.scene.add(this.built); this.rain = new Rain(this.world); this.scene.add(this.rain.group); const w = this.world; this.plants = new Plants(this.surfaces, grow ?? { plants: (i, j) => plantChunk(w.terrain, i, j), under: (i, j) => underIn(w.terrain, (x, z) => w.ground.at(x, z), i, j) }, this.quality.samples > 0); this.plants.amount = this.quality.plants; await this.plants.load(this.renderer); this.scene.add(this.plants.group); this.water = new Water(w.terrain); this.scene.add(this.water.group); this.water.spill(); this.props = new Props(this.world.site); await this.props.load(); this.scene.add(this.props.group); this.places = new Places(this.world.finds, this.world.space, this.scene, this.surfaces, this.props, this.alder, grow?.light); this.places.far = Math.min(620, this.quality.far * 0.5);
  }
  size(w: number, h: number, scale = this.quality.scale): void { this.w = w; this.h = h; this.renderer.setSize(w, h, false); this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); this.post.size(Math.max(2, Math.round(w * scale)), Math.max(2, Math.round(h * scale))); }
  setWeather(w: Weather, to?: Weather, t = 0): void { this.weather = to ? mixWeather(w, to, t) : w; applyWeather(this.weather, this.sun); }
  /** The sky as light. Drawn again when the day has moved on enough to notice. */
  light(force = false): void {
    const a = this.envWeather, b = this.weather; if (!force && a && Math.abs(a.up - b.up) < 1.5 && Math.abs(a.power - b.power) < 0.15 && Math.abs(a.zenith[2] - b.zenith[2]) < 0.012 && Math.abs(a.horizon[0] - b.horizon[0]) < 0.012) return; this.envWeather = b; const plain = shared.fwSunColor.value.clone(); shared.fwSunColor.value.multiplyScalar(0.2); this.cube.update(this.renderer, this.skyScene); shared.fwSunColor.value.copy(plain); const old = this.env; this.env = this.pmrem.fromCubemap(this.cubeT.texture); this.scene.environment = this.env.texture; old?.dispose();
  }
  /** Keeps numbers small: everything drawn sits near zero, wherever in the world the eye is. */
  follow(x: number, z: number): boolean { const o = this.origin, S = 1024; if (Math.abs(x - o.x) < S * 0.75 && Math.abs(z - o.z) < S * 0.75) return false; const nx = Math.round(x / S) * S, nz = Math.round(z / S) * S; o.set(nx, 0, nz); this.ground.rebase(); this.plants.rebase(); this.water.rebase(); for (const c of this.scene.children) if (c.userData.world) c.position.set(-nx, 0, -nz); this.built.position.set(-nx, 0, -nz); return true; }
  look(x: number, y: number, z: number, yaw: number, pitch: number, roll = 0): void { this.camera.position.set(x - this.origin.x, y - this.origin.y, z - this.origin.z); this.camera.rotation.set(pitch, yaw, roll, "YXZ"); this.camera.updateMatrixWorld(); }
  render(dt: number, to: THREE.WebGLRenderTarget | null = null): void {
    const c = this.camera, p = c.position; this.rain.update(dt, this.eyeAt.set(p.x + this.origin.x, p.y + this.origin.y, p.z + this.origin.z), this.weather.rain, (2 * Math.tan((c.fov * Math.PI) / 360)) / this.post.scene.height); shared.fwTime.value += dt; shared.fwCam.value.copy(c.matrixWorld); this.light();
    // The eye opens in the dark, faster than it closes again in the light
    const open = this.grid.at_(p.x + this.origin.x, p.y + this.origin.y, p.z + this.origin.z); this.want = this.weather.ev * Math.min(4.6, 1 / Math.pow(Math.max(0.04, open), 0.52)); shared.fwIn.value += (34 * Math.min(1, Math.max(0, 1.15 - open * 1.5)) - shared.fwIn.value) * (dt <= 0 ? 1 : 1 - Math.exp(-dt * 2)); const k = dt <= 0 ? 1 : 1 - Math.exp(-dt * (this.want > this.eye ? 1.5 : 3.2)); this.eye += (this.want - this.eye) * k; this.post.exposure.value = this.eye;
    const r = this.renderer; r.info.reset(); r.setRenderTarget(this.post.scene); r.clear(); r.render(this.scene, c); this.post.finish(to);
  }
  /** The share of the sky around the eye: Alder Reach's, or that of the place somebody is in. */
  get grid(): SkyGrid { return this.places?.grid ?? this.alder; }
  get pixels(): [number, number] { return [this.w, this.h]; }
}
