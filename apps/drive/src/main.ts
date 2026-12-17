// DRIVE — entry point. Wires world streaming, roads, vehicle physics,
// cameras, audio, HUD, minimap, input (keyboard/mouse/gamepad), and the
// fixed-timestep game loop with a floating origin.
import * as THREE from 'three';
import { World } from './noise';
import { RoadNetwork, MODE_SKYWAY, MODE_TUNNEL } from './road';
import { TerrainStream } from './terrain';
import { CarMesh } from './car';
import { Vehicle } from './vehicle';
import { CameraRig, CAM_NAMES } from './cameras';
import { AudioEngine } from './audio';
import { SkyRig } from './sky';
import { clamp } from './noise';
import { emptyRace, formatTime, leaderboard, noteProgress, stepGhost, type Pose, type RaceState } from './sync';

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

const el = {
  surf: document.getElementById('surf')!, sub: document.getElementById('sub')!,
  spd: document.getElementById('spd')!, gear: document.getElementById('gear')!,
  msg: document.getElementById('msg')!, title: document.getElementById('title')!,
  seed: document.getElementById('seed') as HTMLInputElement,
  start: document.getElementById('start')!, newseed: document.getElementById('newseed')!,
  minimap: document.getElementById('minimap') as HTMLCanvasElement,
  lap: document.getElementById('lap')!,
  board: document.getElementById('board')!,
  mpbtn: document.getElementById('mpbtn')!,
  modebtn: document.getElementById('modebtn')!,
};
const mmCtx = el.minimap.getContext('2d')!;

function flash(text: string, ms = 1800) {
  el.msg.textContent = text; el.msg.style.opacity = '1';
  clearTimeout((flash as any).h);
  (flash as any).h = setTimeout(() => (el.msg.style.opacity = '0'), ms);
}

function makeWorld(seed: string) {
  if (terrain) { root.remove(terrain.group); terrain.dispose(); }
  if (roadGroup) root.remove(roadGroup);
  if (car) root.remove(car.group);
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
  if (roadGroup) root.remove(roadGroup);
  roadGroup = roads.buildMeshes(vehicle.pos.x, vehicle.pos.z);
  root.add(roadGroup);
}

// ---------- input ----------
const keys: Record<string, boolean> = {};
let mouseDown = false;
addEventListener('keydown', (e) => {
  keys[e.code] = true;
  if (e.code === 'Space') e.preventDefault();
  if (!running) return;
  if (e.code === 'KeyC') { camRig.cycle(); flash('CAMERA: ' + CAM_NAMES[camRig.mode]); }
  if (e.code === 'KeyR') { respawn(); }
  if (e.code === 'KeyT') { flash('TIME: ' + sky.cycle()); applyNight(); }
  if (e.code === 'KeyM') { flash(audio.toggleMute() ? 'AUDIO MUTED' : 'AUDIO ON'); }
  if (e.code === 'KeyN') { newWorld(); }
  if (e.code === 'Escape') { el.title.style.display = 'flex'; running = false; }
});
addEventListener('keyup', (e) => { keys[e.code] = false; });
renderer.domElement.addEventListener('pointerdown', () => { mouseDown = true; });
addEventListener('pointerup', () => { mouseDown = false; });
addEventListener('pointermove', (e) => {
  if (!mouseDown || !running) return;
  camRig.look.x = clamp(camRig.look.x - e.movementX * 0.0035, -1.3, 1.3);
  camRig.look.y = clamp(camRig.look.y - e.movementY * 0.0025, -0.6, 0.7);
});
// touch controls
const touchState = { l: false, r: false, b: false, g: false, h: false };
for (const [id, k] of [['tL', 'l'], ['tR', 'r'], ['tB', 'b'], ['tG', 'g'], ['tH', 'h']] as const) {
  const b = document.getElementById(id)!;
  const set = (v: boolean) => { (touchState as any)[k] = v; };
  b.addEventListener('pointerdown', (e) => { e.preventDefault(); set(true); });
  b.addEventListener('pointerup', () => set(false));
  b.addEventListener('pointerleave', () => set(false));
}

function applyNight() {
  const n = sky.nightFactor;
  for (const h of headlights) h.intensity = n > 0.4 ? 140 : 0;
}

function respawn() {
  vehicle.reset();
  vehicle.spawnOnRoad(0, vehicle.pos.x, vehicle.pos.z);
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
  const extras: Pose[] = (drawMinimap as any).extras || [];
  mmCtx.save();
  mmCtx.translate(R, R); mmCtx.rotate(-yaw);
  mmCtx.fillStyle = '#4db2ff';
  for (const g of extras) {
    const dx = g.x - px, dz = g.z - pz;
    if (dx * dx + dz * dz > 700 * 700) continue;
    mmCtx.fillRect(dx * scale - 3, dz * scale - 3, 6, 6);
  }
  mmCtx.restore();
}

// ---------- loop ----------
makeWorld('alpine-7');
camRig.mode = 1;
let last = performance.now();
let acc = 0;
const STEP = 1 / 240;
let mmTick = 0;
let lastImpactSeen = 0;
let race: RaceState = emptyRace();
const ghosts = new Map<string, { pose: Pose; mesh: THREE.Group; target: Pose }>();
const COLORS = [0x4db2ff, 0xff5a2e, 0x7dff6a, 0xffd24d, 0xc58bff, 0xff7ad9];
let mp: any = null;
let selfId = 'local';
let selfName = 'Driver';
const LAP = 2000;

function colorFor(id: string) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 33 + (id.codePointAt(i) || 0)) >>> 0;
  return COLORS[h % COLORS.length];
}

function ghostMesh(color: number) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(1.7, 0.55, 3.6),
    new THREE.MeshStandardMaterial({ color, roughness: 0.4, metalness: 0.35 })
  );
  body.position.y = 0.7;
  body.castShadow = true;
  g.add(body);
  root.add(g);
  return g;
}

function upsertGhost(sample: Pose) {
  let g = ghosts.get(sample.id);
  if (!g) {
    const pose = { ...sample };
    g = { pose, target: sample, mesh: ghostMesh(colorFor(sample.id)) };
    ghosts.set(sample.id, g);
  } else g.target = sample;
}

function paintBoard() {
  const rows = leaderboard(race);
  const mine = race.laps[selfId];
  el.lap.textContent = race.mode === 'race'
    ? `LAP ${mine ? mine.lap + 1 : 1}  BEST ${formatTime(mine?.best || 0)}`
    : 'FREE ROAM';
  el.board.innerHTML = rows.slice(0, 6).map((r, i) => `${i + 1}. ${r.id === selfId ? selfName : r.id.slice(0, 8)} ${r.lap}L ${formatTime(r.best)}`).join('<br>');
}

function applyRace(next: RaceState) {
  if (!next || !next.laps) return;
  race = { mode: next.mode === 'race' ? 'race' : 'roam', laps: next.laps };
  el.modebtn.textContent = race.mode === 'race' ? 'RACE' : 'FREE ROAM';
}

declare const WonderMP: any;

async function joinFriends() {
  selfName = (localStorage.getItem('wondermp_name') || 'Driver').slice(0, 16);
  mp = await WonderMP.join({
    game: 'drive',
    name: selfName,
    maxPlayers: 8,
    onMsg: (m: { event: string; data: any; from: string; fromName?: string }) => {
      if (m.event !== 'pose' || !m.data || m.from === selfId) return;
      const d = m.data;
      upsertGhost({
        id: m.from, name: m.fromName || 'Racer',
        x: d[0], y: d[1], z: d[2], yaw: d[3], speed: d[4] || 0,
        gear: 'D', t: performance.now(),
      });
      if (mp?.isHost && typeof d[5] === 'number') race = noteProgress(race, m.from, d[5], performance.now(), LAP);
    },
    onState: (state: RaceState) => applyRace(state),
    onRoom: (room: { players?: { id: string }[] }) => {
      const live = new Set((room.players || []).map(p => p.id));
      for (const id of [...ghosts.keys()]) {
        if (!live.has(id)) { root.remove(ghosts.get(id)!.mesh); ghosts.delete(id); }
      }
    },
  });
  selfId = mp.playerId || 'local';
  if (mp.online && WonderMP.mountPill) WonderMP.mountPill(mp, { label: 'Drive' });
  flash(mp.online ? 'ROOM ' + mp.code : 'SOLO — VPS OFFLINE');
  if (mp.online) race = noteProgress(race, selfId, vehicle.roadS, performance.now(), LAP);
}

el.mpbtn.addEventListener('click', () => { joinFriends().catch(() => flash('SOLO')); });
el.modebtn.addEventListener('click', () => {
  race = { ...race, mode: race.mode === 'race' ? 'roam' : 'race' };
  if (race.mode === 'race') race = noteProgress(race, selfId, ((vehicle.roadS % LAP) + LAP) % LAP, performance.now(), LAP);
  el.modebtn.textContent = race.mode === 'race' ? 'RACE' : 'FREE ROAM';
  if (mp?.online && mp.isHost) mp.setState(race);
  flash(race.mode === 'race' ? 'RACE ON — 2km LOOP' : 'FREE ROAM');
});

function readInput() {
  steerInput = 0; throttleInput = 0; brakeInput = 0;
  if (keys['KeyA'] || keys['ArrowLeft'] || touchState.l) steerInput -= 1;
  if (keys['KeyD'] || keys['ArrowRight'] || touchState.r) steerInput += 1;
  if (keys['KeyW'] || keys['ArrowUp'] || touchState.g) throttleInput = 1;
  if (keys['KeyS'] || keys['ArrowDown'] || touchState.b) brakeInput = 1;
  pollGamepad();
}

function frame(now: number) {
  requestAnimationFrame(frame);
  const dtReal = Math.min(0.05, (now - last) / 1000);
  last = now;

  if (running) {
    readInput();
    vehicle.throttle = throttleInput;
    vehicle.brake = brakeInput;
    vehicle.steer = steerInput;
    vehicle.handbrake = !!keys['Space'] || touchState.h;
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

    // car visual sync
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
    if (sky.nightFactor > 0.4) {
      for (const h of headlights) h.intensity = 160;
      brakeGlow.intensity = vehicle.brake > 0.1 ? 5 : 1;
    } else {
      for (const h of headlights) h.intensity = 0;
      brakeGlow.intensity = 0;
    }

    if (vehicle.lastImpact > lastImpactSeen + 0.2) { audio.impact(vehicle.lastImpact); lastImpactSeen = vehicle.lastImpact; }

    // cameras
    const groundAt = (x: number, z: number) => roads.groundHeight(x, z).h;
    camRig.update(dtReal, vehicle, groundAt, false);
    sky.update(camera.position.x + origin.x, camera.position.y, camera.position.z + origin.z);
    camera.position.x -= origin.x; camera.position.z -= origin.z;

    audio.update(vehicle.rpm, vehicle.throttle, Math.abs(vehicle.speed), vehicle.pos.y,
      clamp(Math.abs(vehicle.accelLat) / 26, 0, 1),
      vehicle.onRoad ? 0 : clamp(Math.abs(vehicle.speed) / 140, 0, 1),
      vehicle.surfaceName === 'TUNNEL' ? 1 : 0, vehicle.boosting);

    // HUD
    el.spd.textContent = String(Math.round(Math.abs(vehicle.speed)));
    el.gear.textContent = (vehicle.speed < -0.5 ? 'R' : 'D' + vehicle.gear) + (vehicle.boosting ? ' ·BOOST' : '');
    el.surf.textContent = vehicle.surfaceName;
    const tod = ['GOLDEN SUNSET', 'ALPINE NOON', 'BLUE HOUR', 'STARLIT NIGHT'][sky.todIndex];
    el.sub.textContent = `ALT ${Math.round(vehicle.pos.y)}m · ${CAM_NAMES[camRig.mode]} · ${tod}`;
    const sMod = ((vehicle.roadS % LAP) + LAP) % LAP;
    race = noteProgress(race, selfId, sMod, now, LAP);
    if (mp?.online) {
      if (!((frame as any).poseAt) || now - (frame as any).poseAt > 66) {
        (frame as any).poseAt = now;
        mp.send('pose', [Math.round(vehicle.pos.x * 10) / 10, Math.round(vehicle.pos.y * 10) / 10, Math.round(vehicle.pos.z * 10) / 10, Math.round(vehicle.yaw * 1000) / 1000, Math.round(vehicle.speed), Math.round(sMod)]);
        if (mp.isHost) mp.setState(race);
      }
    }
    for (const g of ghosts.values()) {
      g.pose = stepGhost(g.pose, g.target, dtReal, 0.09);
      g.mesh.position.set(g.pose.x, g.pose.y - 0.2, g.pose.z);
      g.mesh.rotation.y = g.pose.yaw;
    }
    // remote cars on the minimap
    (drawMinimap as any).extras = [...ghosts.values()].map(g => g.pose);
    if (now - mmTick > 90) { mmTick = now; drawMinimap(); paintBoard(); }
  } else {
    // title-screen orbit camera over the live world
    const t = now * 0.00018;
    camRig.orbitAngle = t;
    const v = vehicle;
    camera.position.set(v.pos.x + Math.cos(t) * 22, v.pos.y + 10, v.pos.z + Math.sin(t) * 22);
    camera.lookAt(v.pos.x, v.pos.y + 2, v.pos.z);
    sky.update(camera.position.x, camera.position.y, camera.position.z);
    if (now - mmTick > 500) { mmTick = now; }
  }

  renderer.render(scene, camera);
}
requestAnimationFrame(frame);
if (new URLSearchParams(location.search).get('room') && typeof WonderMP !== 'undefined') joinFriends().catch(() => {});

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// expose for automated verification
(window as any).DRIVE = {
  get vehicle() { return vehicle; }, get roads() { return roads; }, get world() { return world; },
  get terrain() { return terrain; }, camera, renderer, scene, sky,
  start: () => { el.title.style.display = 'none'; running = true; },
  setSeed: (s: string) => { el.seed.value = s; makeWorld(s); },
};
