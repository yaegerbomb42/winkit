// DRIVE — entry point. Wires world streaming, roads, vehicle physics,
// cameras, audio, HUD, minimap, input (keyboard/mouse/gamepad), and the
// fixed-timestep game loop with a floating origin.
import * as THREE from 'three';
import { World } from './noise';
import { RoadNetwork, MODE_SKYWAY, MODE_TUNNEL, disposeRoadGroup } from './road';
import { TerrainStream } from './terrain';
import { CarMesh } from './car';
import { Vehicle } from './vehicle';
import { CameraRig, CAM_NAMES } from './cameras';
import { AudioEngine } from './audio';
import { SkyRig } from './sky';
import { clamp } from './noise';

const app = document.getElementById('app')!;
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
app.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.1, 12000);
const root = new THREE.Group();
scene.add(root);

const sky = new SkyRig(scene);
const camRig = new CameraRig(camera);
const audio = new AudioEngine();

let world!: World, roads!: RoadNetwork, terrain: TerrainStream, car: CarMesh, vehicle: Vehicle;
let roadGroup: THREE.Group;
let headlights: THREE.SpotLight[] = [];
let brakeGlow: THREE.PointLight;
let origin = { x: 0, z: 0 };
let running = false;
let lastRoadBuild = 0;
let lastRoadX = 1e9, lastRoadZ = 1e9;

// --- loop + session stats state (declared before makeWorld so it can reset) ---
let last = performance.now();
let acc = 0;
let mmTick = 0;
let lastImpactCount = 0;
let impactSoundAt = -1e9;
let tripM = 0;              // metres travelled in the current world
let prevX = 0, prevZ = 0;   // last frame's position (trip integration)
const TOP_KEY = 'drive:topSpeed';
let storedTop = loadTopSpeed();
let topKmh = storedTop;     // session/persisted top speed record (km/h)

function loadTopSpeed(): number {
  try {
    const v = typeof localStorage !== 'undefined' ? Number(localStorage.getItem(TOP_KEY)) : 0;
    return Number.isFinite(v) && v > 0 ? v : 0;
  } catch { return 0; }
}
function saveTopSpeed() {
  if (topKmh <= storedTop + 0.5) return;
  storedTop = topKmh;
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(TOP_KEY, String(Math.round(topKmh))); } catch { /* private mode */ }
}
addEventListener('beforeunload', saveTopSpeed);

const el = {
  surf: document.getElementById('surf')!, sub: document.getElementById('sub')!,
  spd: document.getElementById('spd')!, gear: document.getElementById('gear')!,
  stats: document.getElementById('stats')!,
  msg: document.getElementById('msg')!, title: document.getElementById('title')!,
  seed: document.getElementById('seed') as HTMLInputElement,
  start: document.getElementById('start')!, newseed: document.getElementById('newseed')!,
  minimap: document.getElementById('minimap') as HTMLCanvasElement,
};
const mmCtx = el.minimap.getContext('2d')!;

function flash(text: string, ms = 1800) {
  el.msg.textContent = text; el.msg.style.opacity = '1';
  clearTimeout((flash as any).h);
  (flash as any).h = setTimeout(() => (el.msg.style.opacity = '0'), ms);
}

function makeWorld(seed: string) {
  // free the previous world's GPU resources before rebuilding
  if (terrain) { root.remove(terrain.group); terrain.dispose(); }
  if (roadGroup) { root.remove(roadGroup); disposeRoadGroup(roadGroup); }
  if (car) { root.remove(car.group); car.dispose(); }
  if (roads) roads.dispose();
  world = new World(seed);
  roads = new RoadNetwork(world);
  terrain = new TerrainStream(world, roads);
  root.add(terrain.group);
  roadGroup = new THREE.Group(); root.add(roadGroup);
  car = new CarMesh(); root.add(car.group);
  vehicle = new Vehicle(world, roads);
  vehicle.spawnOnRoad(0);
  // headlights
  headlights = [];
  for (const sx of [-0.55, 0.55]) {
    const sl = new THREE.SpotLight(0xfff0d0, 0, 150, 0.5, 0.42, 1.1);
    sl.position.set(sx, 0.62, 2.3);
    sl.target.position.set(sx * 2, -1.2, 40);
    car.group.add(sl, sl.target);
    headlights.push(sl);
  }
  brakeGlow = new THREE.PointLight(0xff2211, 0, 8, 2);
  brakeGlow.position.set(0, 0.7, -2.4);
  car.group.add(brakeGlow);
  origin = { x: 0, z: 0 };
  root.position.set(0, 0, 0);
  rebuildRoadMeshes(true);
  lastRoadBuild = performance.now();
  lastRoadX = vehicle.pos.x; lastRoadZ = vehicle.pos.z;
  terrain.update(vehicle.pos.x, vehicle.pos.z);
  camRig.reset();
  // reset per-world loop/audio/stat state
  acc = 0;
  lastImpactCount = 0;
  impactSoundAt = -1e9;
  tripM = 0;
  prevX = vehicle.pos.x; prevZ = vehicle.pos.z;
  const loadingEl = document.getElementById('loading');
  if (loadingEl) loadingEl.textContent = 'READY — ' + world.terrain(vehicle.pos.x, vehicle.pos.z).biome.toUpperCase();
}

function rebuildRoadMeshes(force = false) {
  const now = performance.now();
  // rebuild only when we've moved far enough to matter (avoids frame spikes)
  if (!force) {
    const moved = Math.hypot(vehicle.pos.x - lastRoadX, vehicle.pos.z - lastRoadZ);
    if (now - lastRoadBuild < 900 || moved < 55) return;
  }
  lastRoadBuild = now;
  lastRoadX = vehicle.pos.x; lastRoadZ = vehicle.pos.z;
  roads.ensureRange(vehicle.pos.x, vehicle.pos.z);
  if (roadGroup) { root.remove(roadGroup); disposeRoadGroup(roadGroup); }
  roadGroup = roads.buildMeshes(vehicle.pos.x, vehicle.pos.z);
  root.add(roadGroup);
}

// ---------- input ----------
const keys: Record<string, boolean> = {};
let mouseDown = false;
const touchState = { l: false, r: false, b: false, g: false };

// release everything we think is held (window blur, pause) so the car never
// lurches with a phantom throttle after an alt-tab or Esc
function clearHeldInput() {
  for (const k of Object.keys(keys)) keys[k] = false;
  mouseDown = false;
  touchState.l = touchState.r = touchState.b = touchState.g = false;
}
addEventListener('blur', clearHeldInput);

addEventListener('keydown', (e) => {
  keys[e.code] = true;
  if (e.code === 'Space') e.preventDefault();
  if (!running) return;
  if (e.code === 'KeyC') { camRig.cycle(); flash('CAMERA: ' + CAM_NAMES[camRig.mode]); }
  if (e.code === 'KeyR') { respawn(); }
  if (e.code === 'KeyT') { flash('TIME: ' + sky.cycle()); updateNightLights(); }
  if (e.code === 'KeyM') { flash(audio.toggleMute() ? 'AUDIO MUTED' : 'AUDIO ON'); }
  if (e.code === 'KeyN') { newWorld(); }
  if (e.code === 'Escape') { el.title.style.display = 'flex'; running = false; clearHeldInput(); saveTopSpeed(); }
});
addEventListener('keyup', (e) => { keys[e.code] = false; });
renderer.domElement.addEventListener('pointerdown', () => { mouseDown = true; });
addEventListener('pointerup', () => { mouseDown = false; });
addEventListener('pointermove', (e) => {
  if (!mouseDown || !running) return;
  camRig.look.x = clamp(camRig.look.x - e.movementX * 0.0035, -1.3, 1.3);
  camRig.look.y = clamp(camRig.look.y - e.movementY * 0.0025, -0.6, 0.7);
});
// touch controls — pointer capture keeps release/cancel events arriving even
// when the finger slides off the button (no stuck keys)
for (const [id, k] of [['tL', 'l'], ['tR', 'r'], ['tB', 'b'], ['tG', 'g']] as const) {
  const b = document.getElementById(id)!;
  const set = (v: boolean) => { (touchState as any)[k] = v; };
  b.addEventListener('pointerdown', (e: any) => {
    e.preventDefault();
    try { b.setPointerCapture?.(e.pointerId); } catch { /* stub dom */ }
    set(true);
  });
  b.addEventListener('pointerup', () => set(false));
  b.addEventListener('pointercancel', () => set(false));
  b.addEventListener('lostpointercapture', () => set(false));
  b.addEventListener('pointerleave', () => set(false));
}

// single source of truth for head/brake lights — used by the frame loop and
// by the T (time-of-day) key right after a cycle
function updateNightLights() {
  const night = sky.nightFactor > 0.4;
  for (const h of headlights) h.intensity = night ? 160 : 0;
  brakeGlow.intensity = night ? (vehicle.brake > 0.1 ? 5 : 1) : 0;
}

function respawn() {
  vehicle.reset();
  vehicle.spawnOnRoad(0, vehicle.pos.x, vehicle.pos.z);
  prevX = vehicle.pos.x; prevZ = vehicle.pos.z; // don't count the teleport as trip
  flash('RECOVERED TO ROAD');
}

function newWorld() {
  const words = ['alpine', 'canyon', 'skyway', 'granite', 'aurora', 'vortex', 'mesa', 'glacier', 'ember', 'neon', 'tundra', 'monsoon'];
  const s = words[(Math.random() * words.length) | 0] + '-' + ((Math.random() * 900 + 100) | 0);
  el.seed.value = s;
  makeWorld(s);
  flash('NEW WORLD: ' + s);
}

const loadingEl = document.getElementById('loading');
el.start.addEventListener('click', () => {
  audio.init();
  const s = el.seed.value.trim() || 'alpine-7';
  if (s !== world.seedStr) makeWorld(s);
  el.title.style.display = 'none';
  running = true;
  if (loadingEl) loadingEl.style.display = 'none';
});
el.newseed.addEventListener('click', () => {
  newWorld();
});
el.seed.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    const s = el.seed.value.trim() || 'alpine-7';
    makeWorld(s);
    flash('WORLD: ' + s);
  }
});

// ---------- gamepad ----------
let padPrev: boolean[] = [];
function pollGamepad() {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  const gp = pads && pads[0];
  if (!gp) return;
  const ax = gp.axes[0] ?? 0;
  if (Math.abs(ax) > 0.12) steerInput = ax;
  if (gp.buttons[7]?.value > 0.05) throttleInput = Math.max(throttleInput, gp.buttons[7].value);
  if (gp.buttons[6]?.value > 0.05) brakeInput = Math.max(brakeInput, gp.buttons[6].value);
  const y = gp.buttons[3];
  if (y?.pressed && !padPrev[3]) { camRig.cycle(); flash('CAMERA: ' + CAM_NAMES[camRig.mode]); }
  const b = gp.buttons[1];
  if (b?.pressed && !padPrev[1]) respawn();
  padPrev = gp.buttons.map(b2 => !!b2.pressed);
}

let steerInput = 0, throttleInput = 0, brakeInput = 0;

// ---------- minimap ----------
function drawMinimap() {
  const W = el.minimap.width, H = el.minimap.height, R = W / 2;
  mmCtx.clearRect(0, 0, W, H);
  mmCtx.save();
  mmCtx.beginPath(); mmCtx.arc(R, R, R - 3, 0, Math.PI * 2); mmCtx.clip();
  mmCtx.fillStyle = '#0a1018'; mmCtx.fillRect(0, 0, W, H);
  const scale = 0.24; // px per meter
  const px = vehicle.pos.x, pz = vehicle.pos.z;
  const yaw = vehicle.yaw;
  mmCtx.translate(R, R); mmCtx.rotate(-yaw);
  for (const s of roads.segs) {
    const dx = s.x - px, dz = s.z - pz;
    if (Math.abs(dx) > 2600 || Math.abs(dz) > 2600) continue;
    if (dx * dx + dz * dz > 700 * 700) continue;
    mmCtx.fillStyle = s.mode === MODE_SKYWAY ? '#4db2ff' : s.mode === MODE_TUNNEL ? '#ffb02e' : s.road === 0 ? '#cfd8e3' : '#8b9bb0';
    const r = s.mode === MODE_SKYWAY ? 3.2 : 2.6;
    mmCtx.fillRect(dx * scale - r / 2, dz * scale - r / 2, r, r);
  }
  mmCtx.restore();
  // player arrow (fixed center pointing up)
  mmCtx.save(); mmCtx.translate(R, R);
  mmCtx.fillStyle = '#ff5a2e';
  mmCtx.beginPath(); mmCtx.moveTo(0, -10); mmCtx.lineTo(7, 8); mmCtx.lineTo(0, 4); mmCtx.lineTo(-7, 8); mmCtx.closePath(); mmCtx.fill();
  mmCtx.restore();
  // north marker
  mmCtx.fillStyle = 'rgba(255,255,255,.6)'; mmCtx.font = 'bold 20px sans-serif'; mmCtx.textAlign = 'center';
  const nx = R + Math.sin(-yaw) * (R - 22), ny = R - Math.cos(-yaw) * (R - 22);
  mmCtx.fillText('N', nx, ny + 7);
}

// ---------- loop ----------
makeWorld('alpine-7');
camRig.mode = 1;

function readInput() {
  steerInput = 0; throttleInput = 0; brakeInput = 0;
  if (keys['KeyA'] || keys['ArrowLeft'] || touchState.l) steerInput -= 1;
  if (keys['KeyD'] || keys['ArrowRight'] || touchState.r) steerInput += 1;
  if (keys['KeyW'] || keys['ArrowUp'] || touchState.g) throttleInput = 1;
  if (keys['KeyS'] || keys['ArrowDown'] || touchState.b) brakeInput = 1;
  pollGamepad();
}

// input → physics substeps → floating origin → world streaming → trip/impact
function stepSimulation(dtReal: number, now: number) {
  readInput();
  vehicle.throttle = throttleInput;
  vehicle.brake = brakeInput;
  vehicle.steer = steerInput;
  vehicle.handbrake = !!keys['Space'];
  if (keys['ShiftLeft'] || keys['ShiftRight']) vehicle.throttle = Math.max(vehicle.throttle, 1);

  acc += dtReal;
  let steps = 0;
  while (acc >= STEP && steps < 12) { vehicle.step(STEP); acc -= STEP; steps++; }
  if (acc > STEP * 12) acc = 0;

  // floating origin rebase
  if (Math.abs(vehicle.pos.x - origin.x) > 2200 || Math.abs(vehicle.pos.z - origin.z) > 2200) {
    origin.x = Math.round(vehicle.pos.x / 400) * 400;
    origin.z = Math.round(vehicle.pos.z / 400) * 400;
    root.position.set(-origin.x, 0, -origin.z);
    rebuildRoadMeshes(true);
  }

  terrain.update(vehicle.pos.x, vehicle.pos.z); // streams 1-2 chunks/frame
  rebuildRoadMeshes();

  // trip odometer + top-speed record (teleports excluded)
  const d = Math.hypot(vehicle.pos.x - prevX, vehicle.pos.z - prevZ);
  if (d < 50) tripM += d;
  prevX = vehicle.pos.x; prevZ = vehicle.pos.z;
  const spd = Math.abs(vehicle.speed);
  if (spd > topKmh) topKmh = spd;

  // impact audio — event driven, throttled (one sound per 140ms max)
  if (vehicle.impactCount !== lastImpactCount) {
    lastImpactCount = vehicle.impactCount;
    if (now - impactSoundAt > 140) { impactSoundAt = now; audio.impact(vehicle.lastImpact); }
  }
}

// car mesh sync + cabin lights + gauges
function syncCarVisual() {
  car.group.position.set(vehicle.pos.x, vehicle.pos.y - 0.34, vehicle.pos.z);
  car.group.rotation.set(vehicle.pitchAngle, vehicle.yaw, vehicle.rollAngle, 'YXZ');
  for (let i = 0; i < 4; i++) {
    const w = vehicle.wheels[i];
    const st = car.wheels[i];
    const spin = car.wheelSpin[i];
    spin.rotation.x = w.spin;
    st.position.y = 0.34 - w.comp * 0.12;
    if (i < 2) st.rotation.y = -vehicle.steer * 0.5;
  }
  car.steerWheel.rotation.z = -vehicle.steer * 2.2;
  car.brakeMat.emissiveIntensity = vehicle.brake > 0.1 ? 2.4 : 0.45;
  car.reverseMat.emissiveIntensity = vehicle.brake > 0.1 && vehicle.speed < 1 ? 1.6 : 0.15;
  car.headMat.emissiveIntensity = sky.nightFactor > 0.3 ? 2.2 : 0.4;
  car.updateGauges(Math.abs(vehicle.speed), vehicle.rpm, vehicle.gear, vehicle.boost);
  updateNightLights();
}

function updateHud(now: number) {
  el.spd.textContent = String(Math.round(Math.abs(vehicle.speed)));
  el.gear.textContent = (vehicle.speed < -0.5 ? 'R' : 'D' + vehicle.gear) + (vehicle.boosting ? ' ·BOOST' : '');
  el.surf.textContent = vehicle.surfaceName;
  const tod = ['GOLDEN SUNSET', 'ALPINE NOON', 'BLUE HOUR', 'STARLIT NIGHT'][sky.todIndex];
  el.sub.textContent = `ALT ${Math.round(vehicle.pos.y)}m · ${CAM_NAMES[camRig.mode]} · ${tod}`;
  if (now - mmTick > 90) {
    mmTick = now;
    saveTopSpeed();
    el.stats.textContent = `TRIP ${(tripM / 1000).toFixed(2)} km · TOP ${Math.round(topKmh)} km/h`;
    drawMinimap();
  }
}

// title-screen orbit camera over the live world
function titleView(now: number) {
  const t = now * 0.00018;
  camRig.orbitAngle = t;
  const v = vehicle;
  camera.position.set(v.pos.x + Math.cos(t) * 22, v.pos.y + 10, v.pos.z + Math.sin(t) * 22);
  camera.lookAt(v.pos.x, v.pos.y + 2, v.pos.z);
  sky.update(camera.position.x, camera.position.y, camera.position.z);
}

const STEP = 1 / 240;

function frame(now: number) {
  requestAnimationFrame(frame);
  const dtReal = Math.min(0.05, (now - last) / 1000);
  last = now;

  if (running) {
    stepSimulation(dtReal, now);
    syncCarVisual();

    // cameras
    const groundAt = (x: number, z: number) => roads.groundHeight(x, z).h;
    camRig.update(dtReal, vehicle, groundAt);
    sky.update(camera.position.x + origin.x, camera.position.y, camera.position.z + origin.z);
    camera.position.x -= origin.x; camera.position.z -= origin.z;

    audio.update(vehicle.rpm, vehicle.throttle, Math.abs(vehicle.speed), vehicle.pos.y,
      clamp(Math.abs(vehicle.accelLat) / 26, 0, 1),
      vehicle.onRoad ? 0 : clamp(Math.abs(vehicle.speed) / 140, 0, 1),
      vehicle.surfaceName === 'TUNNEL' ? 1 : 0, vehicle.boosting);

    updateHud(now);
  } else {
    titleView(now);
  }

  renderer.render(scene, camera);
}
requestAnimationFrame(frame);

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// expose for automated verification
(window as any).DRIVE = {
  get vehicle() { return vehicle; }, get roads() { return roads; }, get world() { return world; },
  get terrain() { return terrain; }, camera, renderer, scene, sky,
  get keys() { return keys; },
  get stats() { return { tripM, topKmh }; },
  start: () => { el.title.style.display = 'none'; running = true; },
  setSeed: (s: string) => { el.seed.value = s; makeWorld(s); },
};
