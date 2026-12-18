// DRIVE — entry point. Wires world streaming, roads, vehicle physics, cameras,
// audio, HUD, minimap, input and the fixed-timestep loop, plus the race mode
// (checkpoints/timer/best/ghost) and online races over the shared WonderMP /mp.
import * as THREE from 'three';
import { World, clamp, lerp } from './noise';
import { RoadNetwork, MODE_SKYWAY, MODE_TUNNEL, disposeRoadGroup } from './road';
import { TerrainStream } from './terrain';
import { CarMesh } from './car';
import { Vehicle } from './vehicle';
import { CameraRig, CAM_NAMES, CamMode } from './cameras';
import { AudioEngine } from './audio';
import { SkyRig, TIMES } from './sky';
import { Course, RaceLogic, RaceEvent, BestStore, BestRecord, GhostRecorder, GhostFrame, sampleGhost, formatTime, formatDelta, StorageLike, Gate } from './race';
import { InputManager } from './input';
import { Ui, PositionView } from './ui';
import { QualityManager, QualityLevel } from './quality';
import { MultiplayerSession, RaceStartInfo, packCarState, cleanName, loadWonderMP, SessionHandlers, MPRoom } from './mp';
import { RemoteFleet } from './remote';
import { DriveMp } from './mp';

// ---------------- boot ----------------
const app = document.getElementById('app')!;
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
// PCFSoftShadowMap was removed in three r187 (falls back to PCF with a
// console warning) — use PCF directly for the same result, no warning.
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
try { renderer.domElement.setAttribute('aria-label', 'DRIVE 3D view'); renderer.domElement.setAttribute('role', 'img'); } catch { /* stub DOM in headless tests */ }
app.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.1, 12000);
const root = new THREE.Group();
scene.add(root);

const sky = new SkyRig(scene);
const camRig = new CameraRig(camera);
const audio = new AudioEngine();
const ui = new Ui();
const input = new InputManager();
input.attachLook(renderer.domElement);

// ---------------- persistence ----------------
function storage(): StorageLike | null {
  try { return typeof localStorage !== 'undefined' && localStorage ? localStorage : null; } catch { return null; }
}
interface Settings {
  quality: QualityLevel;
  ghost: boolean;
  touch: 'auto' | 'on' | 'off';
  sound: boolean;
  camera: CamMode;
}
function loadSettings(): Settings {
  const def: Settings = { quality: 'auto', ghost: true, touch: 'auto', sound: true, camera: 1 };
  try {
    const raw = storage()?.getItem('drive:settings:v1');
    if (raw) Object.assign(def, JSON.parse(raw));
  } catch { /* defaults */ }
  if (![0, 1, 2, 3].includes(def.camera)) def.camera = 1;
  if (!['auto', 'high', 'medium', 'low'].includes(def.quality)) def.quality = 'auto';
  if (!['auto', 'on', 'off'].includes(def.touch)) def.touch = 'auto';
  return def;
}
const settings = loadSettings();
function saveSettings() {
  try { storage()?.setItem('drive:settings:v1', JSON.stringify(settings)); } catch { /* ignore */ }
}
function loadPlayerName(): string {
  try { return cleanName(storage()?.getItem('drive:name') || storage()?.getItem('wondermp_name')); } catch { return 'Racer'; }
}
function savePlayerName(n: string) {
  try { storage()?.setItem('drive:name', n); storage()?.setItem('wondermp_name', n); } catch { /* ignore */ }
}

const bestStore = new BestStore(storage());
let playerName = loadPlayerName();

const seedInput = ui.el<HTMLInputElement>('seed');
const nameInput = ui.el<HTMLInputElement>('playerName');
if (nameInput) nameInput.value = playerName;

// ---------------- world ----------------
let world!: World;
let roads!: RoadNetwork;
let terrain!: TerrainStream;
let car!: CarMesh;
let vehicle!: Vehicle;
let roadGroup: THREE.Group | null = null;
let headlights: THREE.SpotLight[] = [];
let brakeGlow!: THREE.PointLight;
let origin = { x: 0, z: 0 };
let running = false;
let paused = false;
let lastRoadBuild = 0;
let lastRoadX = 1e9, lastRoadZ = 1e9;

let quality: QualityManager;

function makeWorld(seed: string) {
  if (terrain) { root.remove(terrain.group); terrain.dispose(); }
  // free the previous world's GPU resources before rebuilding
  if (roadGroup) { root.remove(roadGroup); disposeRoadGroup(roadGroup); }
  if (car) { root.remove(car.group); car.dispose(); }
  if (roads) roads.dispose();
  disposeRaceVisuals();
  race = null; course = null; bestRecord = null; ghostFrames = []; recorder = null;
  world = new World(seed);
  roads = new RoadNetwork(world);
  terrain = new TerrainStream(world, roads);
  root.add(terrain.group);
  roadGroup = new THREE.Group(); root.add(roadGroup);
  car = new CarMesh(); root.add(car.group);
  vehicle = new Vehicle(world, roads);
  vehicle.spawnOnRoad(0);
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
  if (quality) { quality.terrain = terrain; quality.set(settings.quality); }
  ui.loading(null);
  updateHomeBest();
}

function rebuildRoadMeshes(force = false) {
  const now = performance.now();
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

// ---------------- race state ----------------
type Mode = 'free' | 'race' | 'mp';
let mode: Mode = 'free';
let course: Course | null = null;
let race: RaceLogic | null = null;
let raceSeed = '';
let gateGroup: THREE.Group | null = null;
let ghostCar: CarMesh | null = null;
let ghostFrames: GhostFrame[] = [];
let recorder: GhostRecorder | null = null;
let bestRecord: BestRecord | null = null;
let countdownActive = false;
let countdownT = 0;
let countdownShown = '';
let lastSplit: { text: string; good: boolean; until: number } | null = null;
let resultsOpen = false;
let lastResult: { isBest: boolean; timeMs: number; splits: number[] } | null = null;

function coarsePointer(): boolean {
  try { return typeof matchMedia === 'function' && matchMedia('(pointer:coarse)').matches; } catch { return false; }
}

function randomSeed(): string {
  const words = ['alpine', 'canyon', 'skyway', 'granite', 'aurora', 'vortex', 'mesa', 'glacier', 'ember', 'neon', 'tundra', 'monsoon'];
  return words[(Math.random() * words.length) | 0] + '-' + ((Math.random() * 900 + 100) | 0);
}

function updateHomeBest() {
  const seed = seedInput?.value?.trim() || 'alpine-7';
  const rec = bestStore.get(seed, 6);
  const el = ui.el('homeBest');
  if (!el) return;
  el.innerHTML = rec ? `BEST ON THIS COURSE · <b>${formatTime(rec.timeMs)}</b>` : '';
}

function disposeRaceVisuals() {
  if (gateGroup) {
    root.remove(gateGroup);
    gateGroup.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (mat) for (const x of Array.isArray(mat) ? mat : [mat]) {
        const anyMat = x as THREE.MeshStandardMaterial;
        anyMat.map?.dispose();
        x.dispose();
      }
    });
    gateGroup = null;
  }
  if (ghostCar) { root.remove(ghostCar.group); ghostCar = null; }
}

function gateTexture(label: string, finish: boolean, start: boolean): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 128;
  const g = c.getContext('2d')!;
  const accent = finish ? '#37d67a' : start ? '#ffffff' : '#ffb02e';
  g.fillStyle = 'rgba(8,12,20,.94)'; g.fillRect(0, 0, 512, 128);
  g.strokeStyle = accent; g.lineWidth = 8; g.strokeRect(5, 5, 502, 118);
  g.fillStyle = accent; g.font = '900 64px system-ui,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(label, 256, 68);
  if (start) for (let i = 0; i < 16; i++) for (let j = 0; j < 2; j++) if ((i + j) % 2 === 0) { g.fillStyle = '#fff'; g.fillRect(i * 32, j * 16, 32, 16); }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildGateMeshes() {
  if (!course) return;
  disposeRaceVisuals();
  const group = new THREE.Group();
  const postMat = new THREE.MeshStandardMaterial({ color: 0x1b2430, roughness: 0.6, metalness: 0.35 });
  const amber = new THREE.MeshStandardMaterial({ color: 0xffb02e, emissive: 0xffb02e, emissiveIntensity: 1.3, roughness: 0.4 });
  const green = new THREE.MeshStandardMaterial({ color: 0x37d67a, emissive: 0x37d67a, emissiveIntensity: 1.1, roughness: 0.4 });
  const build = (g: Gate, label: string, finish: boolean, start = false) => {
    const half = g.halfW + 1.6;
    const h = 5.2;
    const postGeo = new THREE.BoxGeometry(0.45, h, 0.45);
    for (const side of [-1, 1]) {
      const post = new THREE.Mesh(postGeo, postMat);
      post.position.set(g.x + g.nx * side * half, g.y + h / 2, g.z + g.nz * side * half);
      post.castShadow = true;
      group.add(post);
    }
    const yaw = Math.atan2(g.tx, g.tz);
    const beam = new THREE.Mesh(new THREE.BoxGeometry(half * 2, 0.42, 0.42), finish ? green : start ? postMat : amber);
    beam.position.set(g.x, g.y + h - 0.25, g.z);
    beam.rotation.y = yaw;
    group.add(beam);
    const tex = gateTexture(label, finish, start);
    const banner = new THREE.Mesh(
      new THREE.PlaneGeometry(Math.max(3, half * 2 - 1.2), 1.55),
      new THREE.MeshStandardMaterial({ map: tex, side: THREE.DoubleSide, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.45, roughness: 0.7 }),
    );
    banner.position.set(g.x, g.y + h - 1.5, g.z);
    banner.rotation.y = yaw;
    group.add(banner);
  };
  build(course.start, 'START', false, true);
  course.gates.forEach((g, i) => build(g, i === course!.gates.length - 1 ? 'FINISH' : `CP ${i + 1}`, i === course!.gates.length - 1));
  root.add(group);
  gateGroup = group;
}

function ensureGhostCar() {
  if (ghostCar) { root.remove(ghostCar.group); ghostCar = null; }
  if (!ghostFrames.length || !settings.ghost) return;
  const gc = new CarMesh({ simple: true, color: 0x4db2ff });
  gc.group.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    if (!m) return;
    for (const mat of Array.isArray(m) ? m : [m]) {
      const mm = mat as THREE.MeshStandardMaterial;
      mm.transparent = true; mm.opacity = 0.38; mm.depthWrite = false;
      if (mm.emissiveIntensity != null) mm.emissiveIntensity = Math.min(1.2, mm.emissiveIntensity);
    }
  });
  gc.group.visible = false;
  root.add(gc.group);
  ghostCar = gc;
}

function updateGhost(now: number) {
  if (!ghostCar || !race || !ghostFrames.length) return;
  const t = race.status === 'racing' ? (now - race.startedAt) / 1000 : race.status === 'finished' ? race.elapsedMs / 1000 : -1;
  const f = t >= 0 ? sampleGhost(ghostFrames, t) : null;
  ghostCar.group.visible = !!f && !countdownActive;
  if (f) {
    ghostCar.group.position.set(f.x, f.y - 0.34, f.z);
    ghostCar.group.rotation.set(0, f.yaw, 0, 'YXZ');
  }
}

function spawnAtStart() {
  if (!course) return;
  const g = course.start;
  let lat = 0, back = 0;
  if (mode === 'mp' && session?.room && session.playerId) {
    const players = session.room.players;
    const idx = Math.max(0, players.findIndex((p) => p.id === session!.playerId));
    lat = (idx % 2 === 0 ? -1 : 1) * (2.6 + Math.floor(idx / 2) * 0.8);
    back = Math.floor(idx / 2) * 7;
  }
  vehicle.pos.x = g.x + g.nx * lat - g.tx * back;
  vehicle.pos.z = g.z + g.nz * lat - g.tz * back;
  vehicle.pos.y = g.y + 0.9;
  vehicle.vel = { x: 0, y: 0, z: 0 };
  vehicle.yaw = Math.atan2(g.tx, g.tz);
  vehicle.yawRate = 0; vehicle.speed = 0; vehicle.gear = 1; vehicle.rpm = 900;
  vehicle.airborne = false; vehicle.onRoad = true;
  camRig.reset();
}

function prepareRace(seed: string, info: RaceStartInfo | null) {
  audio.init();
  const rebuilt = world.seedStr !== seed;
  if (rebuilt) makeWorld(seed);
  if (seedInput) seedInput.value = seed;
  // The road network only generates around where you have driven. A race
  // always needs the whole stage from the start line, so restore the window.
  if (!roadCoversCourse()) roads.resetRange();
  disposeRaceVisuals();
  course = new Course(roads, seed, { gateCount: info?.gates ?? 6, spacing: info?.spacing ?? 420 });
  race = new RaceLogic(course);
  raceSeed = seed;
  lobbySeed = seed;
  mode = info ? 'mp' : 'race';
  bestRecord = bestStore.get(seed, course.gates.length);
  ghostFrames = settings.ghost && bestRecord?.ghost?.length ? bestRecord.ghost : [];
  recorder = new GhostRecorder();
  buildGateMeshes();
  ensureGhostCar();
  fleet?.clear();
  spawnAtStart();
  if (!rebuilt) { terrain.refill(vehicle.pos.x, vehicle.pos.z); rebuildRoadMeshes(true); }
  resultsOpen = false; lastResult = null; lastSplit = null;
  countdownActive = true; countdownT = Math.max(0.2, (info?.startInMs ?? 3200) / 1000); countdownShown = '';
  paused = false; running = true;
  ui.screen(null);
  ui.hud(true);
  ui.pauseButton(true);
  ui.raceHud({ cp: 0, total: course.gates.length, timeMs: 0, progress: 0, bestMs: bestRecord?.timeMs ?? null, split: null, splitGood: true, ghost: ghostFrames.length > 0 });
  ui.positions(mode === 'mp' ? positionList() : null);
  ui.toast(`${mode === 'mp' ? 'RACE' : 'STAGE'} · ${seed.toUpperCase()}`);
  updateTouchVisibility();
  lastCarSend = 0;
  lastRaceInfo = 0;
}

function roadCoversCourse(): boolean {
  let mn = Infinity, mx = -Infinity;
  for (const s of roads.segs) if (s.road === 0) { if (s.s < mn) mn = s.s; if (s.s > mx) mx = s.s; }
  return mn <= -80 && mx >= 2700;
}

function startSoloRace(seed: string) {
  prepareRace(seed, null);
}

function startFreeDrive() {
  audio.init();
  const seed = seedInput?.value?.trim() || 'alpine-7';
  if (world.seedStr !== seed) makeWorld(seed);
  disposeRaceVisuals();
  mode = 'free'; race = null; course = null; bestRecord = null; ghostFrames = []; recorder = null;
  vehicle.spawnOnRoad(0);
  running = true; paused = false; countdownActive = false; resultsOpen = false;
  ui.countdown(null);
  ui.screen(null);
  ui.hud(true);
  ui.pauseButton(true);
  ui.raceHud(null);
  ui.positions(null);
  updateTouchVisibility();
  ui.toast('FREE DRIVE · ' + seed.toUpperCase());
}

function finishRace(totalMs: number, splits: number[]) {
  if (!course || !race) return;
  if (ghostCar) ghostCar.group.visible = false;
  const gates = course.gates.length;
  const res = bestStore.submit(raceSeed, gates, totalMs, splits, recorder?.frames ?? []);
  bestRecord = res.best;
  audio.finish();
  if (mode === 'mp' && session) session.reportFinish(totalMs);
  resultsOpen = true;
  lastSplit = null;
  renderResults(res.isBest, totalMs, splits);
  ui.screen('results');
  ui.countdown(null);
  updateHomeBest();
}

function renderResults(isBest: boolean, timeMs: number, splits: number[]) {
  lastResult = { isBest, timeMs, splits };
  const standings = mode === 'mp' && session ? session.standings(timeMs) : [];
  const list: PositionView[] = standings.map((r) => ({ name: r.name, you: r.id === session?.playerId, finished: r.finished, timeMs: r.timeMs }));
  ui.results({
    kicker: mode === 'mp' ? 'ONLINE RACE' : 'STAGE COMPLETE',
    timeMs,
    isBest,
    splits,
    bestMs: bestRecord?.timeMs ?? null,
    list,
    againLabel: mode === 'mp' && session?.online ? (session.isHost ? 'RACE AGAIN' : 'BACK TO LOBBY') : 'RACE AGAIN',
    showList: list.length > 0,
  });
}

function handleRaceEvent(ev: RaceEvent) {
  if (!course) return;
  if (ev.type === 'checkpoint') {
    audio.checkpoint();
    const bestSplit = bestRecord?.splits[ev.gate - 1];
    let text = `CP ${ev.gate}/${course.gates.length}`;
    let good = true;
    if (bestSplit != null) {
      const d = ev.splitMs - bestSplit;
      good = d <= 0;
      text += `  ${formatDelta(d)}`;
    }
    lastSplit = { text, good, until: performance.now() + 4200 };
    ui.toast(text, 2200);
  } else {
    finishRace(ev.totalMs, ev.splits);
  }
}

function positionList(): PositionView[] {
  const list: PositionView[] = [];
  const myProg = race ? race.progress(vehicle.pos) : 0;
  const myFin = race?.status === 'finished';
  list.push({ name: playerName, you: true, finished: myFin, timeMs: myFin ? race!.elapsedMs : null, prog: myProg });
  if (fleet) for (const r of fleet.latest()) {
    list.push({ name: r.name, you: false, finished: !!r.state.fin, timeMs: r.state.t ?? null, prog: r.state.prog });
  }
  list.sort((a, b) => {
    if (a.finished && b.finished) return (a.timeMs ?? 0) - (b.timeMs ?? 0);
    if (a.finished !== b.finished) return a.finished ? -1 : 1;
    return (b.prog ?? 0) - (a.prog ?? 0);
  });
  return list;
}

// ---------------- multiplayer ----------------
let session: MultiplayerSession | null = null;
let fleet: RemoteFleet | null = null;
let lobbyOpen = false;
let lobbySeed = 'alpine-7';
let lastCarSend = 0;
let lastPosUpdate = 0;
let lastRaceInfo = 0;
let pauseStartedAt = 0;

/** Drop the connection and every room-scoped bit of state (lobby/race reuse it). */
function leaveSession() {
  session?.leave();
  session = null;
  fleet?.clear();
  lastCarSend = 0;
  lastRaceInfo = 0;
}

const handlers: SessionHandlers = {
  onRoom: (room: MPRoom) => {
    if (fleet) {
      const ids = new Set(room.players.map((p) => p.id));
      for (const r of fleet.latest()) if (!ids.has(r.id)) fleet.remove(r.id);
    }
    if (lobbyOpen) renderLobby();
    if (mode === 'mp') updatePositionsHud(performance.now(), true);
  },
  onStatus: (s) => {
    if (s.reason) ui.toast('MULTIPLAYER OFFLINE · SOLO STILL WORKS');
    if (s.hostLeft) ui.toast('HOST LEFT · NEW HOST ASSIGNED');
    if (s.closed) {
      ui.toast('ROOM CLOSED');
      // The room is gone: never keep showing its players/code as if it were live.
      leaveSession();
    }
    if (lobbyOpen) renderLobby();
  },
  onRaceStart: (info) => {
    lobbyOpen = false;
    prepareRace(info.seed, info);
  },
  onCar: (id, name, state) => {
    fleet?.ingest(id, name, state, performance.now());
  },
  onPlayerGone: (id) => { fleet?.remove(id); },
  onFinish: () => {
    if (resultsOpen && lastResult) renderResults(lastResult.isBest, lastResult.timeMs, lastResult.splits);
  },
  onResults: (results) => {
    if (session) for (const r of results) if (r.timeMs != null) session.finishes.set(r.id, r.timeMs);
    if (resultsOpen && lastResult) renderResults(lastResult.isBest, lastResult.timeMs, lastResult.splits);
  },
  onSeed: (seed) => {
    lobbySeed = seed;
    if (lobbyOpen) renderLobby();
  },
  onNotice: (text) => ui.toast(text.toUpperCase()),
};

async function openFriends() {
  if (mp.online) { try { mp.client?.leave(); } catch {} mp.client = null; }
  audio.init();
  leaveSession();
  lobbyOpen = true;
  lobbySeed = seedInput?.value?.trim() || world?.seedStr || 'alpine-7';
  ui.screen('lobby');
  renderLobby(true);
  const wmp = await loadWonderMP();
  if (!wmp) { session = null; renderLobby(false); return; }
  session = new MultiplayerSession(handlers);
  try {
    const client = await wmp.join({
      game: 'drive',
      name: playerName,
      maxPlayers: 8,
      onRoom: (r) => session?.handleRoom(r),
      onMsg: (m) => session?.handleMsg(m),
      onStatus: (s) => session?.handleStatus(s),
    });
    session.attach(client);
    if (!fleet) { fleet = new RemoteFleet(); root.add(fleet.group); }
  } catch (e) {
    console.warn('[drive] multiplayer join failed', e);
    session = null;
  }
  renderLobby(false);
}

function renderLobby(connecting = false) {
  const online = !!session?.online;
  const room = session?.room ?? null;
  const players = room?.players?.length
    ? room.players.map((p) => ({ name: cleanName(p.name), you: p.id === session?.playerId, host: !!p.host, ready: !!p.ready, connected: p.connected !== false }))
    : [{ name: playerName, you: true, host: true, ready: true, connected: true }];
  const isHost = room ? room.hostId === session?.playerId : true;
  const me = room?.players?.find((p) => p.id === session?.playerId);
  const allReady = players.filter((p) => !p.host && p.connected).every((p) => p.ready);
  ui.lobby({
    mode: online ? 'MULTIPLAYER' : 'OFFLINE · SOLO',
    online,
    connecting,
    code: room?.code ?? null,
    players,
    isHost,
    seed: lobbySeed,
    gates: 6,
    status: online
      ? `<b>Connected</b> · room ${room?.code ?? ''} · ${players.length} player${players.length === 1 ? '' : 's'}`
      : connecting ? 'Connecting to the Oracle VPS…' : 'VPS unreachable — you can still race solo.',
    statusKind: online ? 'ok' : 'offline',
    startEnabled: online ? (isHost && allReady) : true,
    ready: !!me?.ready,
  });
}

function closeLobby() {
  lobbyOpen = false;
  leaveSession();
  ui.screen('home');
  updateHomeBest();
}

// ---------------- input actions ----------------
function screenVisible(id: string) {
  const el = ui.el(id);
  return !!el && !el.classList.contains('hidden');
}

input.onAction = (action) => {
  if (action === 'pause') {
    // Escape closes the topmost panel first; only then does it pause/resume.
    if (screenVisible('settings')) { ui.screen(running ? 'pause' : 'home'); return; }
    if (screenVisible('lobby')) { closeLobby(); return; }
    togglePause();
    return;
  }
  if (!running) return;
  if (paused) return;
  if (action === 'camera') cycleCamera();
  else if (action === 'recover') respawn();
  else if (action === 'mute') toggleSound();
  else if (action === 'time') { ui.toast('TIME: ' + sky.cycle()); applyNight(); }
  else if (action === 'newSeed') newWorld();
  else if (action === 'ghost') toggleGhost();
};

function cycleCamera() {
  camRig.cycle();
  settings.camera = camRig.mode;
  saveSettings();
  ui.toast('CAMERA: ' + CAM_NAMES[camRig.mode]);
}
function toggleGhost() {
  settings.ghost = !settings.ghost;
  saveSettings();
  ui.setToggle('setGhost', settings.ghost, settings.ghost ? 'ON' : 'OFF');
  ensureGhostCar();
  ui.toast(settings.ghost ? 'GHOST ON' : 'GHOST OFF');
}
function toggleSound() {
  const muted = audio.toggleMute();
  settings.sound = !muted;
  saveSettings();
  ui.setToggle('setSound', settings.sound, settings.sound ? 'ON' : 'OFF');
  ui.toast(muted ? 'AUDIO MUTED' : 'AUDIO ON');
}
function applyNight() {
  const n = sky.nightFactor;
  for (const h of headlights) h.intensity = n > 0.4 ? 140 : 0;
}

function respawn() {
  vehicle.reset();
  vehicle.spawnOnRoad(0, vehicle.pos.x, vehicle.pos.z);
  ui.toast('RECOVERED TO ROAD');
}

function newWorld() {
  const s = randomSeed();
  if (seedInput) seedInput.value = s;
  makeWorld(s);
  mode = 'free'; resultsOpen = false; countdownActive = false;
  ui.countdown(null); ui.raceHud(null); ui.positions(null);
  updateHomeBest();
  ui.toast('NEW WORLD: ' + s.toUpperCase());
}

function pauseGame() {
  if (!running || paused) return;
  paused = true;
  pauseStartedAt = performance.now();
  ui.screen('pause');
}
function resumeGame() {
  if (paused && mode !== 'mp' && race && race.status === 'racing') {
    // Solo: pausing must not add time to the clock.
    race.startedAt += performance.now() - pauseStartedAt;
  }
  paused = false;
  if (resultsOpen) ui.screen('results'); else ui.screen(null);
}
function togglePause() {
  if (!running) return;
  if (paused) { resumeGame(); return; }
  pauseGame();
}

function quitToMenu() {
  running = false; paused = false; countdownActive = false; resultsOpen = false;
  ui.countdown(null);
  ui.screen('home');
  ui.hud(false);
  ui.touch(false);
  ui.pauseButton(false);
  ui.raceHud(null);
  ui.positions(null);
  leaveSession();
  lobbyOpen = false;
  mode = 'free';
  race = null; course = null;
  disposeRaceVisuals();
  updateHomeBest();
}

// ---------------- UI wiring ----------------
function bind(id: string, event: string, fn: (e: Event) => void) {
  const el = ui.el(id);
  if (el && el.addEventListener) el.addEventListener(event, fn);
}

bind('btnRace', 'click', () => startSoloRace(seedInput?.value?.trim() || 'alpine-7'));
bind('btnFree', 'click', () => startFreeDrive());
bind('btnFriends', 'click', () => { void openFriends(); });
bind('newseed', 'click', () => { if (seedInput) seedInput.value = randomSeed(); updateHomeBest(); });
bind('seed', 'input', () => updateHomeBest());
bind('playerName', 'input', () => { playerName = cleanName(nameInput?.value); savePlayerName(playerName); });

bind('pauseBtn', 'click', () => pauseGame());
bind('resumeBtn', 'click', () => resumeGame());
bind('recoverBtn', 'click', () => { respawn(); resumeGame(); });
bind('restartBtn', 'click', () => {
  if (mode === 'mp' && session?.online) {
    if (session.isHost) { ui.screen(null); session.startRace(lobbySeed, 6, 420, 3200); }
    else ui.toast('ONLY THE HOST CAN RESTART');
  } else if (race) { ui.screen(null); startSoloRace(raceSeed); }
  else { respawn(); resumeGame(); }
});
bind('settingsBtn', 'click', () => ui.screen('settings'));
bind('settingsClose', 'click', () => { if (running) ui.screen('pause'); else ui.screen('home'); });
bind('quitBtn', 'click', () => quitToMenu());

bind('setSound', 'click', () => toggleSound());
bind('setGhost', 'click', () => toggleGhost());
bind('setTouch', 'click', () => {
  settings.touch = settings.touch === 'auto' ? 'on' : settings.touch === 'on' ? 'off' : 'auto';
  saveSettings();
  ui.setToggle('setTouch', settings.touch !== 'off', settings.touch.toUpperCase());
  updateTouchVisibility();
});
bind('lobbyClose', 'click', () => closeLobby());
bind('readyBtn', 'click', () => { const me = session?.room?.players?.find((p) => p.id === session?.playerId); session?.setReady(!me?.ready); });
bind('lobbyStart', 'click', () => {
  if (session?.online && session.isHost) session.startRace(lobbySeed, 6, 420, 3200);
  else if (!session?.online) { const s = lobbySeed; closeLobby(); startSoloRace(s); }
});
bind('lobbySolo', 'click', () => { const s = lobbySeed; closeLobby(); startSoloRace(s); });
bind('lobbyShuffle', 'click', () => {
  lobbySeed = randomSeed();
  const el = ui.el<HTMLInputElement>('lobbySeed');
  if (el) el.value = lobbySeed;
  session?.send('lobby:seed', { seed: lobbySeed });
});
bind('lobbySeed', 'input', () => {
  const el = ui.el<HTMLInputElement>('lobbySeed');
  lobbySeed = el?.value?.trim() || lobbySeed;
  if (session?.isHost) session.send('lobby:seed', { seed: lobbySeed });
});
bind('copyLink', 'click', () => copyText(session?.inviteUrl() ?? '', 'LINK COPIED'));
bind('copyCode', 'click', () => copyText(session?.code ?? '', 'ROOM CODE COPIED'));

bind('resultAgain', 'click', () => {
  resultsOpen = false;
  if (mode === 'mp' && session?.online) {
    if (session.isHost) session.startRace(lobbySeed, 6, 420, 3200);
    else { ui.screen('lobby'); lobbyOpen = true; renderLobby(); }
    return;
  }
  startSoloRace(raceSeed || (seedInput?.value?.trim() || 'alpine-7'));
});
bind('resultMenu', 'click', () => quitToMenu());

function copyText(text: string, okMsg: string) {
  if (!text) { ui.toast('NOTHING TO COPY'); return; }
  const done = () => ui.toast(okMsg);
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
  } else fallbackCopy(text, done);
}
function fallbackCopy(text: string, done: () => void) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  } catch { /* ignore */ }
  done();
}

function updateTouchVisibility() {
  const want = settings.touch === 'on' || (settings.touch === 'auto' && coarsePointer());
  ui.touch(running && want);
}

function applySettings() {
  camRig.mode = settings.camera;
  audio.setMuted(!settings.sound);
  ui.setToggle('setSound', settings.sound, settings.sound ? 'ON' : 'OFF');
  ui.setToggle('setGhost', settings.ghost, settings.ghost ? 'ON' : 'OFF');
  ui.setToggle('setTouch', settings.touch !== 'off', settings.touch.toUpperCase());
  ui.setSeg('setQuality', 'q', settings.quality);
  ui.setSeg('setCamera', 'cam', String(settings.camera));
  quality?.set(settings.quality);
}

// settings segmented controls (delegated)
if (typeof document !== 'undefined' && document.querySelectorAll) {
  document.querySelectorAll('#setQuality button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const q = (btn as HTMLElement).dataset?.q as QualityLevel | undefined;
      if (!q) return;
      settings.quality = q; saveSettings();
      ui.setSeg('setQuality', 'q', q);
      quality?.set(q);
    });
  });
  document.querySelectorAll('#setCamera button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const c = Number((btn as HTMLElement).dataset?.cam);
      if (![0, 1, 2, 3].includes(c)) return;
      settings.camera = c as CamMode; saveSettings();
      camRig.mode = settings.camera;
      ui.setSeg('setCamera', 'cam', String(c));
    });
  });
}

// ---------------- minimap ----------------
const minimap = ui.el<HTMLCanvasElement>('minimap');
const mmCtx = minimap?.getContext ? minimap.getContext('2d') : null;

function drawMinimap() {
  if (!mmCtx || !minimap) return;
  const W = minimap.width, H = minimap.height, R = W / 2;
  mmCtx.clearRect(0, 0, W, H);
  mmCtx.save();
  mmCtx.beginPath(); mmCtx.arc(R, R, R - 3, 0, Math.PI * 2); mmCtx.clip();
  mmCtx.fillStyle = '#0a1018'; mmCtx.fillRect(0, 0, W, H);
  const scale = 0.24;
  const px = vehicle.pos.x, pz = vehicle.pos.z;
  const yaw = vehicle.yaw;
  mmCtx.translate(R, R); mmCtx.rotate(-yaw);
  for (const s of roads.segs) {
    const dx = s.x - px, dz = s.z - pz;
    if (dx * dx + dz * dz > 700 * 700) continue;
    mmCtx.fillStyle = s.mode === MODE_SKYWAY ? '#4db2ff' : s.mode === MODE_TUNNEL ? '#ffb02e' : s.road === 0 ? '#cfd8e3' : '#8b9bb0';
    const r = s.mode === MODE_SKYWAY ? 3.2 : 2.6;
    mmCtx.fillRect(dx * scale - r / 2, dz * scale - r / 2, r, r);
  }
  if (course) {
    const next = race?.nextGate ?? 0;
    course.gates.forEach((g, i) => {
      const dx = g.x - px, dz = g.z - pz;
      if (dx * dx + dz * dz > 800 * 800) return;
      mmCtx.fillStyle = i < next ? 'rgba(55,214,122,.55)' : i === next ? '#ffb02e' : '#ffffff';
      mmCtx.beginPath();
      mmCtx.arc(dx * scale, dz * scale, i === next ? 7 : 4.5, 0, Math.PI * 2);
      mmCtx.fill();
      if (i === next) { mmCtx.strokeStyle = '#ffb02e'; mmCtx.lineWidth = 2; mmCtx.beginPath(); mmCtx.arc(dx * scale, dz * scale, 11, 0, Math.PI * 2); mmCtx.stroke(); }
    });
  }
  if (fleet) for (const r of fleet.latest()) {
    const dx = r.state.x - px, dz = r.state.z - pz;
    if (dx * dx + dz * dz > 700 * 700) continue;
    mmCtx.fillStyle = '#4db2ff';
    mmCtx.beginPath(); mmCtx.arc(dx * scale, dz * scale, 4, 0, Math.PI * 2); mmCtx.fill();
  }
  mmCtx.restore();
  mmCtx.save(); mmCtx.translate(R, R);
  mmCtx.fillStyle = '#ff5a2e';
  mmCtx.beginPath(); mmCtx.moveTo(0, -10); mmCtx.lineTo(7, 8); mmCtx.lineTo(0, 4); mmCtx.lineTo(-7, 8); mmCtx.closePath(); mmCtx.fill();
  mmCtx.restore();
  mmCtx.fillStyle = 'rgba(255,255,255,.6)'; mmCtx.font = 'bold 20px sans-serif'; mmCtx.textAlign = 'center';
  const nx = R + Math.sin(-yaw) * (R - 22), ny = R - Math.cos(-yaw) * (R - 22);
  mmCtx.fillText('N', nx, ny + 7);
}

// ---------------- HUD updates ----------------
function updateRaceHud(now: number) {
  if (!race || !course) { ui.raceHud(null); return; }
  const timeMs = race.status === 'racing' ? now - race.startedAt : race.status === 'finished' ? race.elapsedMs : 0;
  const split = lastSplit && now < lastSplit.until ? lastSplit.text : null;
  ui.raceHud({
    cp: race.nextGate,
    total: course.gates.length,
    timeMs,
    progress: race.progress(vehicle.pos) / course.gates.length,
    bestMs: bestRecord?.timeMs ?? null,
    split,
    splitGood: lastSplit?.good ?? true,
    ghost: ghostFrames.length > 0 && settings.ghost,
  });
}

function updatePositionsHud(now: number, force = false) {
  if (mode !== 'mp' || !session) { ui.positions(null); return; }
  if (!force && now - lastPosUpdate < 300) return;
  lastPosUpdate = now;
  ui.positions(positionList());
}

function maybeSendCar(now: number) {
  if (mode !== 'mp' || !session?.online || !race) return;
  // Late joiners only need the "race in progress" hint while it is actually
  // true: after the finish (results open) the heartbeat must stop.
  if (session.isHost && race.status !== 'finished' && now - lastRaceInfo > 3000) {
    lastRaceInfo = now;
    session.send('race:info', { seed: raceSeed });
  }
  if (now - lastCarSend < 66) return;
  lastCarSend = now;
  const finished = race.status === 'finished';
  session.send('car', packCarState(vehicle, race.progress(vehicle.pos), finished, race.elapsedMs));
}

// ---------------- loop ----------------
makeWorld(seedInput?.value?.trim() || 'alpine-7');
camRig.mode = settings.camera;
quality = new QualityManager(renderer, sky, scene, terrain, coarsePointer() ? 'medium' : 'high');
quality.onResolved = () => { /* label could go here */ };
applySettings();
updateTouchVisibility();
ui.screen('home');
ui.hud(false);
ui.pauseButton(false);

let last = performance.now();
let acc = 0;
const STEP = 1 / 240;
let mmTick = 0;
let lastImpactSeen = 0;

function frame(now: number) {
  requestAnimationFrame(frame);
  const rawDt = Math.max(0, (now - last) / 1000);
  last = now;
  const dtReal = Math.min(0.05, rawDt);

  if (running && !paused) {
    // race countdown
    if (countdownActive) {
      countdownT -= dtReal;
      const label = countdownT <= 0 ? 'GO!' : String(Math.max(1, Math.min(3, Math.ceil(countdownT))));
      if (label !== countdownShown) {
        countdownShown = label;
        ui.countdown(label);
        if (label === 'GO!') { /* announced below */ } else audio.beep(Number(label));
      }
      if (countdownT <= 0) {
        countdownActive = false;
        ui.countdown('GO!');
        setTimeout(() => { if (!countdownActive) ui.countdown(null); }, 750);
        race?.start(now);
        audio.go();
      }
    }
    const canDrive = !countdownActive && !resultsOpen;
    const inp = canDrive ? input.read() : { steer: 0, throttle: 0, brake: resultsOpen ? 0.4 : 0, handbrake: false, boost: false };
    const look = input.takeLook();
    if (look.dx || look.dy) {
      camRig.look.x = clamp(camRig.look.x - look.dx * 0.0035, -1.3, 1.3);
      camRig.look.y = clamp(camRig.look.y - look.dy * 0.0025, -0.6, 0.7);
    }
    vehicle.throttle = inp.throttle;
    vehicle.brake = inp.brake;
    vehicle.steer = inp.steer;
    vehicle.handbrake = inp.handbrake;
    if (inp.boost) vehicle.throttle = Math.max(vehicle.throttle, 1);

    acc += dtReal;
    let steps = 0;
    while (acc >= STEP && steps < 12) { vehicle.step(STEP); acc -= STEP; steps++; }
    if (acc > STEP * 12) acc = 0;

    if (Math.abs(vehicle.pos.x - origin.x) > 2200 || Math.abs(vehicle.pos.z - origin.z) > 2200) {
      origin.x = Math.round(vehicle.pos.x / 400) * 400;
      origin.z = Math.round(vehicle.pos.z / 400) * 400;
      root.position.set(-origin.x, 0, -origin.z);
      rebuildRoadMeshes(true);
    }

    terrain.update(vehicle.pos.x, vehicle.pos.z);
    rebuildRoadMeshes();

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

    // race / ghost / remote players
    if (race && race.status === 'racing') {
      const ev = race.update(now, vehicle.pos);
      if (ev) handleRaceEvent(ev);
      if (recorder && race.status === 'racing') recorder.record((now - race.startedAt) / 1000, vehicle.pos.x, vehicle.pos.y, vehicle.pos.z, vehicle.yaw);
    }
    updateGhost(now);
    fleet?.update(now);
    maybeSendCar(now);

    const groundAt = (x: number, z: number) => roads.groundHeight(x, z).h;
    camRig.update(dtReal, vehicle, groundAt, false);
    sky.update(camera.position.x + origin.x, camera.position.y, camera.position.z + origin.z);
    camera.position.x -= origin.x; camera.position.z -= origin.z;

    audio.update(vehicle.rpm, vehicle.throttle, Math.abs(vehicle.speed), vehicle.pos.y,
      clamp(Math.abs(vehicle.accelLat) / 26, 0, 1),
      vehicle.onRoad ? 0 : clamp(Math.abs(vehicle.speed) / 140, 0, 1),
      vehicle.surfaceName === 'TUNNEL' ? 1 : 0, vehicle.boosting);

    // HUD
    ui.el('spd').textContent = String(Math.round(Math.abs(vehicle.speed)));
    ui.el('gear').textContent = (vehicle.speed < -0.5 ? 'R' : 'D' + vehicle.gear) + (vehicle.boosting ? ' ·BOOST' : '');
    ui.el('surf').textContent = vehicle.surfaceName;
    const tod = TIMES[sky.todIndex]?.name ?? '';
    ui.el('sub').textContent = `ALT ${Math.round(vehicle.pos.y)}m · ${CAM_NAMES[camRig.mode]} · ${tod}`;
    updateRaceHud(now);
    updatePositionsHud(now);
    if (now - mmTick > 90) { mmTick = now; drawMinimap(); }
    mp.tick(now, {
      x: vehicle.pos.x, y: vehicle.pos.y - 0.34, z: vehicle.pos.z,
      yaw: vehicle.yaw, pitch: vehicle.pitchAngle, roll: vehicle.rollAngle,
      speed: vehicle.speed, seed: world.seedStr,
    });
  } else if (paused) {
    input.takeLook(); // drop pointer deltas accumulated behind the menu
  } else if (!running) {
    const t = now * 0.00018;
    camRig.orbitAngle = t;
    const v = vehicle;
    camera.position.set(v.pos.x + Math.cos(t) * 22, v.pos.y + 10, v.pos.z + Math.sin(t) * 22);
    camera.lookAt(v.pos.x, v.pos.y + 2, v.pos.z);
    sky.update(camera.position.x, camera.position.y, camera.position.z);
  }

  renderer.render(scene, camera);
  quality.update(rawDt);
}
// ---------- multiplayer (WonderMP ghost racing) ----------
const mp = new DriveMp(root);
const mpStatus = document.getElementById('mp-status')!;
const mpCopy = document.getElementById('mp-copy') as HTMLButtonElement;
mp.onStatus = (t) => { mpStatus.textContent = t; mpCopy.style.display = mp.online ? '' : 'none'; };
mp.onSeed = (seed) => {
  if (seed !== world.seedStr) { if (seedInput) seedInput.value = seed; makeWorld(seed); ui.toast('WORLD SYNCED: ' + seed); }
};
async function mpJoin(code?: string) {
  if (session?.online) { ui.toast('LEAVE THE RACE LOBBY FIRST'); return; }
  mpStatus.textContent = 'Connecting…';
  const ok = await mp.join(seedInput?.value?.trim() || 'alpine-7', code);
  if (!ok) mpStatus.textContent = 'Multiplayer unavailable — solo driving still works';
}
document.getElementById('mp-create')!.addEventListener('click', () => mpJoin());
document.getElementById('mp-join')!.addEventListener('click', () => {
  const code = (document.getElementById('mp-code') as HTMLInputElement).value.trim().toUpperCase();
  if (code) mpJoin(code);
});
mpCopy.addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(mp.inviteUrl()); ui.toast('INVITE LINK COPIED'); }
  catch { ui.toast(mp.inviteUrl()); }
});


requestAnimationFrame(frame);

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// ?room=CODE auto-joins the shared multiplayer room (WonderMP reads the param).
if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('room')) {
  setTimeout(() => { void openFriends(); }, 250);
}

// expose for automated verification
(window as any).DRIVE = {
  get vehicle() { return vehicle; }, get roads() { return roads; }, get world() { return world; },
  get terrain() { return terrain; }, get race() { return race; }, get course() { return course; },
  camera, renderer, scene, sky, ui, bestStore,
  start: () => startFreeDrive(),
  startRace: (seed?: string) => startSoloRace(seed || seedInput?.value?.trim() || 'alpine-7'),
  setSeed: (s: string) => { if (seedInput) seedInput.value = s; makeWorld(s); updateHomeBest(); },
  skipCountdown: () => { if (countdownActive) { countdownT = 0.001; } },
};
