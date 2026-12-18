// Headless runtime verification: builds the real terrain chunks, car mesh and
// sky materials in Node with a minimal DOM/canvas stub, then drives the real
// vehicle physics with an autopilot for 30s per seed.
// Run: npx tsx scripts/headless.ts
import * as THREE from 'three';

// ---- minimal DOM stub (CanvasTexture only needs a canvas-like object) ----
const noop = () => { };
function fakeCtx(): any {
  const ctx: any = new Proxy({}, {
    get(_t, k) {
      if (k === 'canvas') return fakeCanvas();
      if (k === 'measureText') return () => ({ width: 10 });
      if (k === 'createLinearGradient' || k === 'createRadialGradient') return () => ({ addColorStop: noop });
      return noop;
    },
    set() { return true; },
  });
  return ctx;
}
function fakeCanvas(): any {
  const c: any = { width: 1, height: 1, style: {} };
  c.getContext = () => fakeCtx();
  return c;
}
const g: any = globalThis as any;
if (!g.document) g.document = { createElement: (t: string) => (t === 'canvas' ? fakeCanvas() : { style: {} }) };
if (!g.window) g.window = { devicePixelRatio: 1, addEventListener: noop, AudioContext: undefined };
if (!g.performance) g.performance = { now: () => Date.now() };

import { World, clamp } from '../src/noise';
import { RoadNetwork, MODE_SKYWAY, MODE_TUNNEL, disposeRoadGroup } from '../src/road';
import { TerrainStream } from '../src/terrain';
import { CarMesh } from '../src/car';
import { Vehicle } from '../src/vehicle';
import { SkyRig } from '../src/sky';

let checks = 0, failures = 0;
function ok(name: string, cond: boolean, detail = '') {
  checks++;
  if (!cond) { failures++; console.log(`  ✗ ${name} ${detail}`); }
}

function finiteGeom(g: THREE.BufferGeometry): boolean {
  const p = g.getAttribute('position');
  if (!p) return false;
  const a = p.array as ArrayLike<number>;
  for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) return false;
  const idx = g.getIndex();
  if (idx) for (let i = 0; i < idx.array.length; i++) if (idx.array[i] >= p.count || idx.array[i] < 0) return false;
  return true;
}

const SEEDS = ['alpine-7', 'canyon-42', 'skyway-909', 'granite-13', 'nightfall-256'];
const normAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

for (const seed of SEEDS) {
  console.log(`\n== ${seed} ==`);
  const world = new World(seed);
  const roads = new RoadNetwork(world);

  // --- terrain chunks: build a 5x5 patch, validate geometry & timing ---
  const t0 = performance.now();
  const terrain = new TerrainStream(world, roads);
  const cx = Math.floor(roads.segs.find(s => s.road === 0)?.x ?? 0), cz = 0;
  terrain.update(cx, cz);
  const chunkMs = performance.now() - t0;
  let badChunks = 0;
  for (const child of terrain.group.children) {
    const m = child as THREE.Mesh;
    if (m.isMesh && m.geometry) {
      if (!finiteGeom(m.geometry as THREE.BufferGeometry)) badChunks++;
    }
  }
  ok('terrain chunks finite', badChunks === 0, `(${badChunks} bad)`);
  ok('terrain patch builds fast', chunkMs < 3000, `(${chunkMs.toFixed(0)}ms for 49 chunks)`);

  // terrain heights follow the road carving (no hole under the deck)
  const mainSeg = roads.segs.find(s => s.road === 0 && s.mode === 0)!;
  const gh = roads.groundHeight(mainSeg.x, mainSeg.z);
  ok('deck sits on carved terrain', Math.abs(gh.h - mainSeg.y) < 0.35, `(${Math.abs(gh.h - mainSeg.y).toFixed(2)}m)`);

  // --- road meshes ---
  const t1 = performance.now();
  const rg = roads.buildMeshes(mainSeg.x, mainSeg.z);
  const buildMs = performance.now() - t1;
  let badRoadMeshes = 0;
  rg.traverse(o => {
    const m = o as THREE.Mesh;
    if (m.isMesh && m.geometry && !(m as any).isInstancedMesh) if (!finiteGeom(m.geometry as THREE.BufferGeometry)) badRoadMeshes++;
  });
  ok('road mesh geometry finite', badRoadMeshes === 0, `(${badRoadMeshes})`);
  ok('road mesh build under frame budget', buildMs < 260, `(${buildMs.toFixed(0)}ms)`);
  console.log(`  road meshes: ${rg.children.length} objects, ${buildMs.toFixed(0)}ms, terrain ${chunkMs.toFixed(0)}ms`);

  // --- disposal: road meshes rebuild every ~900ms in game, so dropping a
  // group must free every geometry or the GPU heap grows without bound ---
  const uniqueGeoms = new Set<THREE.BufferGeometry>();
  rg.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) uniqueGeoms.add(m.geometry as THREE.BufferGeometry); });
  const freedGeoms = new Set<THREE.BufferGeometry>();
  for (const gg of uniqueGeoms) gg.addEventListener('dispose', () => freedGeoms.add(gg));
  disposeRoadGroup(rg);
  roads.dispose();
  ok('road group dispose frees every geometry', freedGeoms.size === uniqueGeoms.size, `(${freedGeoms.size}/${uniqueGeoms.size})`);
  const rg2 = roads.buildMeshes(mainSeg.x, mainSeg.z);
  ok('road network rebuilds after dispose', rg2.children.length > 0, `(${rg2.children.length})`);
  disposeRoadGroup(rg2);

  // --- car mesh ---
  const car = new CarMesh();
  let badCar = 0;
  car.group.traverse(o => {
    const m = o as THREE.Mesh;
    if (m.isMesh && m.geometry && !finiteGeom(m.geometry as THREE.BufferGeometry)) badCar++;
  });
  ok('car + cockpit geometry finite', badCar === 0, `(${badCar})`);
  ok('car has 4 wheels', car.wheels.length === 4);
  ok('cockpit gauges renderable', !!car.gaugeCanvas && car.gaugeCanvas.width > 0);
  car.updateGauges(123, 4200, 3, 0.7);
  ok('gauge update does not throw', true);

  // --- sky ---
  const scene = new THREE.Scene();
  const sky = new SkyRig(scene);
  ok('sky has sun + fog', !!sky.sun && !!sky.fog);

  // --- vehicle physics: 30s autopilot drive at 240 Hz ---
  const v = new Vehicle(world, roads);
  v.spawnOnRoad(0);
  const startZ = v.pos.z;
  let nan = 0, offDeck = 0, maxSpeed = 0, maxAir = 0, minClear = 99;
  let maxY = -999, minY = 999;
  const DT = 1 / 240;
  let phase: 'cruise' | 'brake' | 'offroad' = 'cruise';
  let phaseT = 0;
  for (let i = 0; i < 240 * 30; i++) {
    const t = i * DT;
    phaseT += DT;
    if (phaseT > 9) { phase = 'brake'; }
    if (phaseT > 13) { phase = 'offroad'; }
    const hit = roads.query(v.pos.x, v.pos.z, 30);
    if (phase === 'offroad') {
      // steer off the road and explore the terrain
      v.throttle = 0.8; v.brake = 0; v.steer = 0.85; v.handbrake = false;
    } else if (phase === 'brake') {
      v.throttle = 0; v.brake = phaseT > 10.2 ? 1 : 0; v.steer = 0; v.handbrake = phaseT > 11.4;
    } else {
      // pure-pursuit autopilot on the road centreline, holding a cruise speed
      const ahead = 24;
      const tx = (hit?.px ?? v.pos.x) + (hit?.tx ?? 0) * ahead;
      const tz = (hit?.pz ?? v.pos.z) + (hit?.tz ?? 1) * ahead;
      const wantYaw = Math.atan2(tx - v.pos.x, tz - v.pos.z);
      const err = normAngle(wantYaw - v.yaw);
      v.steer = clamp(-err * 2.4, -1, 1);
      const targetSpeed = 33; // m/s ~ 120 km/h
      v.throttle = v.speed / 3.6 < targetSpeed ? 0.9 : 0;
      v.brake = v.speed / 3.6 > targetSpeed + 6 ? 0.35 : 0;
      v.handbrake = false;
    }
    v.step(DT);
    if (!Number.isFinite(v.pos.x) || !Number.isFinite(v.pos.y) || !Number.isFinite(v.pos.z) || !Number.isFinite(v.vel.y)) nan++;
    if (Math.abs(v.speed) > maxSpeed) maxSpeed = Math.abs(v.speed);
    maxAir = Math.max(maxAir, v.airTime);
    maxY = Math.max(maxY, v.pos.y); minY = Math.min(minY, v.pos.y);
    if (phase === 'cruise') {
      const h2 = roads.query(v.pos.x, v.pos.z, 20);
      if (h2 && Math.abs(h2.lateral) > h2.halfW + 2.5) offDeck++;
      // how far above the local ground the chassis is (must never be buried)
      const gg = roads.groundHeight(v.pos.x, v.pos.z).h;
      minClear = Math.min(minClear, v.pos.y - gg);
    }
    void t;
  }
  ok('physics finite for 30s', nan === 0, `(${nan} NaN steps)`);
  ok('reaches highway speed', maxSpeed > 110, `(${maxSpeed.toFixed(0)} km/h)`);
  ok('does not fall through the deck', minClear > -1.2, `(min clearance ${minClear.toFixed(2)}m)`);
  ok('stays on the road while cruising', offDeck < 120, `(${offDeck} off-deck steps)`);
  ok('jumps are bounded', maxAir < 12, `(${maxAir.toFixed(1)}s air)`);
  console.log(`  drive: max ${maxSpeed.toFixed(0)} km/h, altitude ${minY.toFixed(0)}..${maxY.toFixed(0)}m, air ${maxAir.toFixed(1)}s, travelled ${(v.pos.z - startZ).toFixed(0)}m`);
  ok('world travelled a meaningful distance', Math.abs(v.pos.z - startZ) > 180, `(${(v.pos.z - startZ).toFixed(0)}m)`);

  // --- mode coverage & structure sanity ---
  const modes = [0, 0, 0];
  for (const s of roads.segs) modes[s.mode]++;
  ok('has skyway + tunnel + surface', modes[0] > 100 && modes[1] > 20 && modes[2] > 0, `(surface ${modes[0]}, skyway ${modes[1]}, tunnel ${modes[2]})`);
  void MODE_SKYWAY; void MODE_TUNNEL;

  // --- per-world disposal (makeWorld rebuilds everything on every seed) ---
  const terrChildren = terrain.group.children.length;
  terrain.dispose();
  ok('terrain dispose empties its group', terrChildren > 0 && terrain.group.children.length === 0, `(${terrChildren} -> ${terrain.group.children.length})`);
  const carGeoms = new Set<THREE.BufferGeometry>();
  car.group.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) carGeoms.add(m.geometry as THREE.BufferGeometry); });
  const carFreed = new Set<THREE.BufferGeometry>();
  for (const gg of carGeoms) gg.addEventListener('dispose', () => carFreed.add(gg));
  car.dispose();
  ok('car dispose frees every geometry', carFreed.size === carGeoms.size, `(${carFreed.size}/${carGeoms.size})`);
  ok('car has real geometry to free', carGeoms.size > 20, `(${carGeoms.size})`);
}

console.log(`\n${checks - failures}/${checks} headless checks passed`);
if (failures) { console.error(`FAILED ${failures}`); process.exit(1); }
console.log('HEADLESS RUNTIME OK ✓');
