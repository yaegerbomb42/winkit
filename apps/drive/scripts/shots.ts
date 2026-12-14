// Visual spot-check harness: builds the real world/car/cockpit, places the car
// in four scenarios (cockpit on highway, chase on a skyway, inside a tunnel,
// off-road in the mountains), renders them with the software rasterizer and
// writes PNGs to ../art/. Also asserts the frames are neither black nor flat.
// Run: npx tsx scripts/shots.ts
import * as THREE from 'three';
import { PNG } from 'pngjs';
import { writeFileSync, mkdirSync } from 'node:fs';

const noop = () => { };
function fakeCanvas(): any {
  const c: any = { width: 1, height: 1, style: {}, getContext: () => ctx };
  return c;
}
const ctx: any = new Proxy({}, {
  get(_t, k) { if (k === 'canvas') return fakeCanvas(); if (k === 'measureText') return () => ({ width: 10, chars: [] }); if (k === 'createLinearGradient' || k === 'createRadialGradient') return () => ({ addColorStop: noop }); return noop; },
  set() { return true; },
});
const g: any = globalThis as any;
if (!g.document) g.document = { createElement: (_t: string) => fakeCanvas() };
if (!g.window) g.window = { devicePixelRatio: 1, addEventListener: noop };
if (!g.performance) g.performance = { now: () => Date.now() };

import { World } from '../src/noise';
import { RoadNetwork, MODE_SKYWAY, MODE_TUNNEL } from '../src/road';
import { TerrainStream } from '../src/terrain';
import { CarMesh } from '../src/car';
import { Vehicle } from '../src/vehicle';
import { CameraRig } from '../src/cameras';
import { SkyRig } from '../src/sky';
import { SoftRaster } from './raster';

const seed = process.argv[2] || 'alpine-7';
const W = 640, H = 360;
mkdirSync(new URL('../art/', import.meta.url), { recursive: true });

const world = new World(seed);
const roads = new RoadNetwork(world);
const scene = new THREE.Scene();
const sky = new SkyRig(scene);
const terrain = new TerrainStream(world, roads);
scene.add(terrain.group);
const car = new CarMesh();
scene.add(car.group);
let roadGroup = new THREE.Group();
scene.add(roadGroup);
const vehicle = new Vehicle(world, roads);
const camera = new THREE.PerspectiveCamera(62, W / H, 0.1, 12000);
const rig = new CameraRig(camera);

// headlights for night tunnel shot
const hpos = new THREE.Vector3(), hdir = new THREE.Vector3(0, 0, 1);

function placeAt(mode: number, offRoad = false) {
  let pick: any = null;
  for (const s of roads.segs) {
    if (offRoad) { // find open terrain far from any road
      if (s.road !== 0) continue;
      const x = s.x + 90, z = s.z + 40;
      const q = roads.query(x, z, 40);
      if (!q) { pick = { x, z, y: roads.groundHeight(x, z).h, tx: s.tx, tz: s.tz, yaw: Math.atan2(s.tx, s.tz) }; break; }
      continue;
    }
    if (s.mode === mode) { pick = { x: s.x, z: s.z, y: s.y, yaw: Math.atan2(s.tx, s.tz) }; break; }
  }
  if (!pick) throw new Error('no sample for mode ' + mode);
  vehicle.pos = { x: pick.x, y: pick.y + 0.02, z: pick.z };
  vehicle.yaw = pick.yaw;
  vehicle.vel = { x: 0, y: 0, z: 0 };
  vehicle.spawnOnRoad(pick.z);
  if (offRoad) { vehicle.pos = { x: pick.x, y: pick.y + 0.4, z: pick.z }; vehicle.yaw = pick.yaw; }
  roadGroup.removeFromParent();
  roadGroup = roads.buildMeshes(vehicle.pos.x, vehicle.pos.z);
  scene.add(roadGroup);
  for (let i = 0; i < 6; i++) terrain.update(vehicle.pos.x, vehicle.pos.z);
  (terrain as any).lastCX = 1e9; // force a fill pass
  for (let i = 0; i < 4; i++) terrain.update(vehicle.pos.x, vehicle.pos.z + i);
  for (let i = 0; i < 30; i++) {
    (terrain as any).lastCX = 1e9;
    terrain.update(vehicle.pos.x + i * 0.001, vehicle.pos.z);
  }
}

function syncCar() {
  car.group.position.set(vehicle.pos.x, vehicle.pos.y - 0.34, vehicle.pos.z);
  car.group.rotation.set(0, vehicle.yaw, 0, 'YXZ');
  car.updateGauges(165, 5400, 4, 0.6);
}

function shoot(name: string, camMode: 0 | 1 | 2 | 3, tod: number, headlight = false) {
  rig.mode = camMode;
  (rig as any).init = false;
  sky.apply(tod, true);
  const sunDir = sky.sunDir.clone();
  // warm up the rig so spring cameras settle like in game
  for (let i = 0; i < 40; i++) {
    if (camMode === 1) vehicle.yaw += 0.0005; // let the chase cam trail naturally
    rig.look.x = 0; rig.look.y = 0;
    rig.update(1 / 60, vehicle, (x: number, z: number) => roads.groundHeight(x, z).h, false);
  }
  camera.aspect = W / H; camera.updateProjectionMatrix();
  hpos.copy(car.group.position).add(new THREE.Vector3(0, 0.7, 2.2));
  hdir.set(Math.sin(vehicle.yaw), -0.08, Math.cos(vehicle.yaw)).normalize();
  const skyCol = new THREE.Color(sky.fog.color.getHex());
  const r = new SoftRaster(W, H, skyCol.getHex());
  const t0 = performance.now();
  r.render(scene, camera, sunDir, sky.sun.color, tod === 3 ? 0.25 : 0.55, headlight ? { pos: hpos, dir: hdir } : undefined);
  const ms = performance.now() - t0;
  const rgba = r.toRGBA();
  // frame sanity: must not be flat/black
  let lum = 0, min = 255, max = 0;
  const hist = new Set<number>();
  for (let i = 0; i < W * H; i++) {
    const l = (rgba[i * 4] * 0.3 + rgba[i * 4 + 1] * 0.5 + rgba[i * 4 + 2] * 0.2);
    lum += l; min = Math.min(min, l); max = Math.max(max, l);
    hist.add(Math.round(rgba[i * 4] / 16) & 15);
  }
  lum /= W * H;
  const png = new PNG({ width: W, height: H });
  png.data = Buffer.from(rgba);
  const path = new URL(`../art/${name}.png`, import.meta.url);
  writeFileSync(path, PNG.sync.write(png));
  const okFrame = lum > 18 && (max - min) > 60;
  console.log(`${okFrame ? '✓' : '✗'} ${name.padEnd(22)} lum ${lum.toFixed(0).padStart(3)} range ${(max - min).toFixed(0).padStart(3)} tones ${hist.size}  ${ms.toFixed(0)}ms`);
  return okFrame;
}

let fails = 0;
const results: boolean[] = [];

placeAt(MODE_SKYWAY); syncCar();
results.push(shoot('1-chase-skyway', 1, 0));
placeAt(0); syncCar();
results.push(shoot('2-cockpit-highway', 0, 1));
placeAt(MODE_TUNNEL); syncCar();
results.push(shoot('3-tunnel-interior', 0, 2, true));
placeAt(0, true); syncCar();
results.push(shoot('4-offroad-mountains', 1, 2));
placeAt(0); syncCar();
results.push(shoot('5-hood-at-speed', 2, 0));
placeAt(MODE_SKYWAY); syncCar();
results.push(shoot('6-orbit-structure', 3, 1));

// close-up of the car itself (proportions / wheels / cockpit framing)
placeAt(0); syncCar();
{
  const eye = new THREE.Vector3(vehicle.pos.x + Math.sin(vehicle.yaw + 2.4) * 6.5, vehicle.pos.y + 1.9, vehicle.pos.z + Math.cos(vehicle.yaw + 2.4) * 6.5);
  camera.position.copy(eye);
  camera.lookAt(vehicle.pos.x, vehicle.pos.y + 0.5, vehicle.pos.z);
  sky.apply(1, true);
  const r = new SoftRaster(W, H, sky.fog.color.getHex());
  r.render(scene, camera, sky.sunDir.clone(), sky.sun.color, 0.6);
  const png = new PNG({ width: W, height: H }); png.data = Buffer.from(r.toRGBA());
  writeFileSync(new URL('../art/7-car-closeup.png', import.meta.url), PNG.sync.write(png));
  console.log('✓ 7-car-closeup');
}

fails = results.filter(x => !x).length;
console.log(fails ? `FAILED ${fails} frame(s)` : 'VISUAL SPOT-CHECK OK ✓');
if (fails) process.exit(1);
