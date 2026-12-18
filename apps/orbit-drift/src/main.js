// Orbit Drift — UI wiring, game loop, online races, ghosts, leaderboard.
// Pure logic lives in rng/physics/course/ghost/net; this file owns the DOM.
import {
  STEP, SHIP_RADIUS, createShip, stepShip, predictPath, speedOf,
} from './physics.js';
import {
  generateCourse, generateSurvival, dailyCourse, survivalBodyPosition,
  randomFuelCell, makeFuelRng,
} from './course.js';
import { dailySeed, dailyString, hashSeed, normalizeSeed } from './rng.js';
import {
  createRecorder, recordFrame, encodeGhost, decodeGhost, sampleGhost, ghostStorageKey,
} from './ghost.js';
import {
  encodePose, decodePose, encodeFinish, decodeFinish, computeStandings,
  formatMs, cleanPlayerName, colorForId,
} from './net.js';
import { Sfx } from './audio.js';
import { createStarfield, drawScene, cameraFor, clampCamera } from './render.js';

const $ = (id) => document.getElementById(id);
const els = {
  canvas: $('game'), hudStats: $('hudStats'), modeBadge: $('modeBadge'),
  timeVal: $('timeVal'), speedVal: $('speedVal'), gateVal: $('gateVal'), gateLabel: $('gateLabel'),
  fuelFill: $('fuelFill'), fuelText: $('fuelText'),
  countdown: $('countdownText'), toast: $('toast'),
  standingsPanel: $('standingsPanel'), standingsList: $('standingsList'),
  menu: $('menuOverlay'), menuMain: $('menuMain'), lobbyMain: $('lobbyMain'),
  nameInput: $('nameInput'), customSeedInput: $('customSeedInput'), customSeedWrap: $('customSeedWrap'),
  seedInfo: $('seedInfo'), bestInfo: $('bestInfo'), ghostInfo: $('ghostInfo'),
  ghostImportText: $('ghostImportText'),
  howPanel: $('howPanel'), boardPanel: $('boardPanel'), boardList: $('boardList'), boardNote: $('boardNote'),
  roomCodeBig: $('roomCodeBig'), lobbyPlayers: $('lobbyPlayers'), lobbyStatus: $('lobbyStatus'), lobbySeedInfo: $('lobbySeedInfo'),
  pauseOverlay: $('pauseOverlay'), resultOverlay: $('resultOverlay'),
  resultTitle: $('resultTitle'), resultStats: $('resultStats'),
  resultStandingsWrap: $('resultStandingsWrap'), resultStandings: $('resultStandings'),
  touchControls: $('touchControls'),
};

function lsGet(key) { try { return localStorage.getItem(key); } catch { return null; } }
function lsSet(key, value) { try { localStorage.setItem(key, value); } catch {} }
const reducedMotion = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- persistent prefs ----------
let muted = lsGet('orbit-drift:muted') === '1';
const sfx = new Sfx({ muted });
function setMuted(m, save = true) {
  muted = Boolean(m);
  sfx.setMuted(muted);
  if (save) {
    lsSet('orbit-drift:muted', muted ? '1' : '0');
    try {
      if (window.WonderID && WonderID.isLoggedIn && WonderID.isLoggedIn()) {
        WonderID.saveSettings({ muted }).catch(() => {});
      }
    } catch {}
  }
  for (const id of ['muteBtn']) {
    const b = $(id);
    if (b) { b.textContent = muted ? '🔇' : '🔊'; b.setAttribute('aria-pressed', String(muted)); }
  }
}
function playerName() {
  return cleanPlayerName(
    (els.nameInput && els.nameInput.value) || lsGet('orbit-drift:name') || lsGet('wondermp_name') || 'Pilot',
    'Pilot',
  );
}
function saveName() {
  lsSet('orbit-drift:name', playerName());
}

// ---------- WonderID (guarded, offline-first) ----------
async function initWonderID() {
  try {
    if (!window.WonderID) return;
    await WonderID.init({ appId: 'orbit-drift', appName: 'Orbit Drift' });
    try {
      const settings = await WonderID.settings();
      if (settings && typeof settings.muted === 'boolean' && lsGet('orbit-drift:muted') === null) setMuted(settings.muted, false);
      if (settings && settings.name && !lsGet('orbit-drift:name')) {
        els.nameInput.value = String(settings.name).slice(0, 24);
      }
    } catch {}
    try {
      if (WonderID.user && WonderID.user.name && els.nameInput && !els.nameInput.value.trim()) {
        els.nameInput.value = String(WonderID.user.name).slice(0, 24);
      }
    } catch {}
  } catch {}
}

function achieve(id, title) {
  const key = `orbit-drift:ach:${id}`;
  const first = !lsGet(key);
  try { lsSet(key, '1'); } catch {}
  try {
    if (window.WonderID && WonderID.achievement) {
      const p = WonderID.achievement(id, title);
      if (p && p.catch) p.catch(() => {});
    }
  } catch {}
  if (first) toast(`🏆 Achievement — ${title}`);
}

// ---------- toast ----------
let toastTimer = null;
function toast(msg, ms = 3600) {
  if (!els.toast) return;
  els.toast.textContent = msg;
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), ms);
}

// ---------- leaderboard (API + localStorage fallback) ----------
const LOCAL_SCORES_KEY = 'orbit-drift:scores-local';
function loadLocalScores() {
  try {
    const raw = JSON.parse(lsGet(LOCAL_SCORES_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((e) => e && Number.isFinite(e.score)) : [];
  } catch { return []; }
}
function saveLocalScore(entry) {
  const list = loadLocalScores();
  list.unshift(entry);
  list.sort((a, b) => b.score - a.score);
  lsSet(LOCAL_SCORES_KEY, JSON.stringify(list.slice(0, 30)));
  return list.slice(0, 30);
}
function apiBase() {
  return (typeof window !== 'undefined' && window.YAEGER_API) || 'https://147-224-158-118.sslip.io/api';
}
async function fetchScores(timeoutMs = 4000) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetch(`${apiBase()}/games/scores?game=orbit-drift`, { signal: ctrl ? ctrl.signal : undefined });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const scores = Array.isArray(data && data.scores) ? data.scores : [];
    return scores
      .filter((s) => s && Number.isFinite(Number(s.score)))
      .map((s) => ({ player: cleanPlayerName(s.player || 'Pilot'), score: Math.round(Number(s.score)), meta: String(s.meta || '').slice(0, 40) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 10);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
async function postScore(entry) {
  saveLocalScore(entry);
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 4000) : null;
  try {
    await fetch(`${apiBase()}/games/scores`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(entry),
      signal: ctrl ? ctrl.signal : undefined,
    });
  } catch {
    // Offline: the localStorage copy above is the fallback board.
  } finally {
    if (timer) clearTimeout(timer);
  }
}
function renderBoard(entries, note) {
  if (!els.boardList) return;
  els.boardList.innerHTML = '';
  if (!entries.length) {
    const li = document.createElement('li');
    li.textContent = 'No scores yet — be the first pilot.';
    els.boardList.appendChild(li);
  } else {
    entries.slice(0, 10).forEach((e, i) => {
      const li = document.createElement('li');
      const left = document.createElement('span');
      left.textContent = `${i + 1}. ${e.player}`;
      const right = document.createElement('span');
      right.textContent = `${e.score.toLocaleString()} · ${e.meta || ''}`;
      li.append(left, right);
      els.boardList.appendChild(li);
    });
  }
  if (els.boardNote) els.boardNote.textContent = note || '';
}
async function refreshBoard() {
  renderBoard(loadLocalScores(), 'Offline / local scores (below).');
  try {
    const remote = await fetchScores();
    if (remote.length) renderBoard(remote, 'Live Wonderments leaderboard.');
    else renderBoard(loadLocalScores(), 'No live scores yet — showing local scores.');
  } catch {
    renderBoard(loadLocalScores(), 'Offline — showing local scores.');
  }
}

// ---------- ghosts & best times ----------
function loadGhostString(seedLabel) {
  return lsGet(ghostStorageKey(seedLabel));
}
function loadGhost(seedLabel) {
  const raw = loadGhostString(seedLabel);
  return raw ? decodeGhost(raw) : null;
}
function bestMsFor(seedLabel) {
  try {
    const v = Number(lsGet(`orbit-drift:best:${seedLabel}`));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch { return null; }
}
function saveBest(seedLabel, ms) {
  lsSet(`orbit-drift:best:${seedLabel}`, String(Math.round(ms)));
}

// ---------- course selection ----------
const selection = { mode: 'tt', kind: 'daily', randomSeed: null };
function selectionSeed() {
  if (selection.kind === 'daily') {
    const d = new Date();
    return { seed: dailySeed(d), label: `daily:${dailyString(d)}` };
  }
  if (selection.kind === 'custom') {
    const text = (els.customSeedInput.value || '').trim() || 'orbit-drift';
    return { seed: hashSeed(text), label: `custom:${text}`.slice(0, 40) };
  }
  if (!selection.randomSeed) {
    selection.randomSeed = (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
  }
  return { seed: selection.randomSeed, label: `random:${selection.randomSeed.toString(36)}` };
}
function refreshSelectionUI() {
  const map = { daily: $('courseDailyBtn'), random: $('courseRandomBtn'), custom: $('courseCustomBtn') };
  for (const [k, btn] of Object.entries(map)) {
    if (btn) btn.setAttribute('aria-pressed', String(selection.kind === k));
  }
  if (els.customSeedWrap) els.customSeedWrap.hidden = selection.kind !== 'custom';
  const ttBtn = $('modeTTBtn');
  const svBtn = $('modeSurvBtn');
  if (ttBtn) ttBtn.setAttribute('aria-pressed', String(selection.mode === 'tt'));
  if (svBtn) svBtn.setAttribute('aria-pressed', String(selection.mode === 'surv'));
  if ($('onlineBtn')) $('onlineBtn').hidden = selection.mode !== 'tt';
  const { label } = selectionSeed();
  const course = selection.mode === 'tt' ? generateCourse(selectionSeed().seed, { label }) : generateSurvival(selectionSeed().seed, { label });
  if (els.seedInfo) els.seedInfo.textContent = `${course.name} · ${label} · ${course.planets.length} gravity wells${selection.mode === 'tt' ? ` · ${course.gates.length} gates` : ''}`;
  updateBestAndGhostInfo(label);
  preview = selection.mode === 'tt' ? course : dailyCourse();
  previewSeedLabel = label;
}
function updateBestAndGhostInfo(label = selectionSeed().label) {
  const best = bestMsFor(label);
  if (els.bestInfo) els.bestInfo.textContent = best ? `Personal best on this course: ${formatMs(best)}` : 'No finish yet on this course.';
  const ghost = loadGhost(label);
  if (els.ghostInfo) {
    els.ghostInfo.textContent = ghost
      ? `Ghost saved (${formatMs(ghost.timeMs)}, ${ghost.frames.length} frames). It will race you translucent cyan.`
      : 'No ghost for this course yet — finish a run to record one.';
  }
}

// ---------- game state ----------
let state = 'menu'; // menu | countdown | playing | paused | finished | crashed
let preview = dailyCourse();
let previewSeedLabel = `daily:${dailyString(new Date())}`;
let starfield = createStarfield(987654);
let run = null;
let cam = { x: 0, y: 0 };
let shake = 0;
let menuT = 0;
const particles = [];
const input = { left: false, right: false, thrust: false, boost: false };
const touch = { left: false, right: false, thrust: false, boost: false };

function resetShipFromCourse(course) {
  const ship = createShip(course.start.x, course.start.y, course.start.angle || 0);
  ship.vx = course.start.vx || 0;
  ship.vy = course.start.vy || 0;
  return ship;
}

function buildRun(mode, seed, label, courseOverride = null) {
  const course = courseOverride || (mode === 'tt'
    ? generateCourse(seed, { label })
    : generateSurvival(seed, { label }));
  const planets = course.planets.map((p) => ({ ...p }));
  return {
    mode,
    seed,
    label,
    course,
    planets,
    gates: (course.gates || []).map((g) => ({ ...g })),
    ship: resetShipFromCourse(course),
    debris: (course.debris || []).map((d) => ({ ...d })),
    fuelCells: (course.fuelCells || []).map((c) => ({ ...c })),
    fuelRng: makeFuelRng(seed),
    nextGate: 0,
    elapsed: 0,
    fuelCollected: 0,
    maxSpeed: 0,
    recorder: createRecorder(),
    ghost: mode === 'tt' ? loadGhost(label) : null,
    ghostPose: null,
    thrusting: false,
    boosting: false,
    trajectory: [],
    poseTimer: 0,
    standingsTimer: 0,
    finishedTimeMs: null,
    crashTimer: null,
    runId: Math.random().toString(36).slice(2),
    world: course.world,
  };
}

function showOverlay(which) {
  els.menu.hidden = which !== 'menu';
  els.pauseOverlay.hidden = which !== 'paused';
  els.resultOverlay.hidden = which !== 'result';
  const inRun = ['countdown', 'playing', 'paused', 'finished', 'crashed'].includes(state);
  document.body.classList.toggle('in-run', inRun);
  if (els.touchControls) els.touchControls.hidden = !inRun;
}

function startRun(mode, seed, label, courseOverride = null, opts = {}) {
  if (run && run.crashTimer) clearTimeout(run.crashTimer);
  if (!opts.keepOnline) disposeOnlineRace(false);
  run = buildRun(mode, seed, label, courseOverride);
  state = 'countdown';
  run.countdownT = opts.quick ? 1.2 : 3.2;
  run.lastCount = 4;
  particles.length = 0;
  shake = 0;
  cam = cameraFor(run.ship, view.w, view.h, run.world);
  els.modeBadge.textContent = `${mode === 'tt' ? 'Time Trial' : 'Survival'} · ${run.course.name}`;
  els.gateLabel.textContent = mode === 'tt' ? 'Gate' : 'Cells';
  if (els.standingsPanel) els.standingsPanel.hidden = !(raceMp && raceMp.online);
  showOverlay('none');
  updateHud(true);
}

function restartRun() {
  if (!run) return;
  const { mode, seed, label } = run;
  const wasOnline = Boolean(raceMp && raceMp.online);
  startRun(mode, seed, label, null, { keepOnline: wasOnline });
  if (wasOnline && raceMp) {
    // Rejoin as a fresh solo attempt on the same seed; host re-syncs on demand.
    toast('Restarted — same course.');
  }
}

function toMenu() {
  if (run && run.crashTimer) clearTimeout(run.crashTimer);
  sfx.stopThrust();
  run = null;
  state = 'menu';
  disposeOnlineRace(true);
  if (els.standingsPanel) els.standingsPanel.hidden = true;
  showLobby(false);
  refreshSelectionUI();
  showOverlay('menu');
  updateHud(true);
}

function pauseGame() {
  if (state !== 'playing' && state !== 'countdown') return;
  state = 'paused';
  sfx.stopThrust();
  showOverlay('paused');
}
function resumeGame() {
  if (state !== 'paused') return;
  state = run && run.countdownT != null && run.elapsed === 0 && run.lastCount !== undefined && !run.started ? 'countdown' : 'playing';
  // Simpler: if we paused during countdown the run has not started yet.
  if (run && !run.started) state = 'countdown';
  showOverlay('none');
}

// ---------- particles ----------
function spawnParticles(x, y, count, colors, speed = 180, life = 0.7, size = 3) {
  for (let i = 0; i < count; i++) {
    if (particles.length > 520) return;
    const a = Math.random() * Math.PI * 2;
    const sp = speed * (0.25 + Math.random() * 0.95);
    particles.push({
      x, y,
      vx: Math.cos(a) * sp,
      vy: Math.sin(a) * sp,
      life: life * (0.5 + Math.random() * 0.8),
      maxLife: life,
      size: size * (0.6 + Math.random() * 0.8),
      color: colors[Math.floor(Math.random() * colors.length)],
    });
  }
}
function updateParticles(dt) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.life -= dt;
    if (p.life <= 0) { particles.splice(i, 1); continue; }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vx *= 0.985;
    p.vy *= 0.985;
  }
}
function thrusterParticles() {
  const ship = run.ship;
  const bx = ship.x - Math.cos(ship.angle) * 12;
  const by = ship.y - Math.sin(ship.angle) * 12;
  const spread = 0.5;
  const a = ship.angle + Math.PI + (Math.random() - 0.5) * spread;
  const sp = run.boosting ? 240 : 150;
  particles.push({
    x: bx, y: by,
    vx: Math.cos(a) * sp - run.ship.vx * 0.15,
    vy: Math.sin(a) * sp - run.ship.vy * 0.15,
    life: 0.35 + Math.random() * 0.25,
    maxLife: 0.55,
    size: run.boosting ? 3.6 : 2.8,
    color: run.boosting ? '#7dd3fc' : (Math.random() < 0.6 ? '#fbbf24' : '#fb923c'),
  });
}

// ---------- core step ----------
function currentInput() {
  return {
    left: input.left || touch.left,
    right: input.right || touch.right,
    thrust: input.thrust || touch.thrust || input.boost || touch.boost,
    boost: input.boost || touch.boost,
  };
}

function finishRun() {
  if (!run || state !== 'playing') return;
  state = 'finished';
  run.started = true;
  const timeMs = Math.round(run.elapsed * 1000);
  run.finishedTimeMs = timeMs;
  sfx.stopThrust();
  sfx.finish();
  spawnParticles(run.ship.x, run.ship.y, 70, ['#fbbf24', '#34d399', '#7dd3fc', '#f9a8d4'], 260, 1.1, 3.4);

  const isNewBest = !bestMsFor(run.label) || timeMs < bestMsFor(run.label);
  if (isNewBest) {
    saveBest(run.label, timeMs);
    const encoded = encodeGhost({ seed: run.label, timeMs, frames: run.recorder.frames });
    lsSet(ghostStorageKey(run.label), encoded);
    run.ghost = decodeGhost(encoded);
  }
  const score = Math.max(1, Math.round(6000000 / Math.max(1, run.elapsed)));
  postScore({
    game: 'orbit-drift',
    player: playerName(),
    score,
    meta: `tt:${run.label}`.slice(0, 40),
  }).catch(() => {});
  achieve('first-finish', 'First Finish');
  if (run.label.startsWith('daily:')) achieve('daily-runner', 'Daily Runner');

  if (raceMp && raceMp.online) {
    try { raceMp.send('finish', encodeFinish({ timeMs, gate: run.nextGate })); } catch {}
    broadcastPose(true);
  }

  els.resultTitle.textContent = '🏁 Course Complete!';
  els.resultStats.innerHTML = '';
  addResultLine(`Time — ${formatMs(timeMs)}${isNewBest ? ' · new personal best!' : ''}`);
  addResultLine(`Top speed — ${Math.round(run.maxSpeed)} px/s`);
  addResultLine(`Score — ${score.toLocaleString()} (posted to the leaderboard)`);
  if (run.ghost) addResultLine('Your ghost is saved for this course — copy it from the menu to share.');
  showResultStandings();
  if ($('resultCopyGhostBtn')) $('resultCopyGhostBtn').hidden = !loadGhostString(run.label);
  showOverlay('result');
  updateHud(true);
}

function crashRun(hitBody) {
  if (!run || state !== 'playing') return;
  state = 'crashed';
  run.started = true;
  sfx.stopThrust();
  sfx.crash();
  if (!reducedMotion) shake = Math.min(26, 14 + speedOf(run.ship) * 0.02);
  spawnParticles(run.ship.x, run.ship.y, 80, ['#f87171', '#fb923c', '#fbbf24', '#e2e8f0'], 320, 1.2, 4);
  if (raceMp && raceMp.online) {
    try { raceMp.send('crash', { gate: run.nextGate, timeMs: Math.round(run.elapsed * 1000) }); } catch {}
    broadcastPose(false);
  }
  const myRun = run;
  run.crashTimer = setTimeout(() => {
    if (!run || run !== myRun || state !== 'crashed') return;
    if (myRun.mode === 'surv') {
      const secs = Math.floor(myRun.elapsed);
      const score = secs * 10 + myRun.fuelCollected * 25;
      postScore({
        game: 'orbit-drift',
        player: playerName(),
        score,
        meta: `surv:${myRun.label}`.slice(0, 40),
      }).catch(() => {});
      if (secs >= 60) achieve('survivor-60', 'Sixty-Second Survivor');
      els.resultTitle.textContent = '💥 Signal Lost';
      els.resultStats.innerHTML = '';
      addResultLine(`Survived — ${formatMs(myRun.elapsed * 1000)} (${secs}s)`);
      addResultLine(`Fuel cells — ${myRun.fuelCollected} · Score — ${score.toLocaleString()}`);
      addResultLine(`Top speed — ${Math.round(myRun.maxSpeed)} px/s`);
    } else {
      els.resultTitle.textContent = '💥 Crashed';
      els.resultStats.innerHTML = '';
      addResultLine(`Reached gate ${myRun.nextGate} of ${myRun.gates.length} in ${formatMs(myRun.elapsed * 1000)}`);
      addResultLine(`Top speed — ${Math.round(myRun.maxSpeed)} px/s`);
      addResultLine('Tip: feather the thruster near planets and slingshot around their curves.');
    }
    if ($('resultCopyGhostBtn')) $('resultCopyGhostBtn').hidden = true;
    showResultStandings();
    showOverlay('result');
  }, 950);
}

function addResultLine(text) {
  const p = document.createElement('p');
  p.textContent = text;
  els.resultStats.appendChild(p);
}

function stepGame(dt) {
  if (!run || state !== 'playing') return;
  run.elapsed += dt;
  const ship = run.ship;

  // Survival moving wells + debris.
  if (run.mode === 'surv') {
    for (const body of run.planets) {
      if (body.moving) {
        const pos = survivalBodyPosition(body, run.elapsed);
        body.x = pos.x;
        body.y = pos.y;
      }
    }
    for (const rock of run.debris) {
      rock.x += rock.vx * dt;
      rock.y += rock.vy * dt;
      rock.rot += rock.vr * dt;
      if (rock.x < rock.radius + 4 || rock.x > run.world.width - rock.radius - 4) rock.vx *= -1;
      if (rock.y < rock.radius + 4 || rock.y > run.world.height - rock.radius - 4) rock.vy *= -1;
      rock.x = Math.max(rock.radius + 4, Math.min(run.world.width - rock.radius - 4, rock.x));
      rock.y = Math.max(rock.radius + 4, Math.min(run.world.height - rock.radius - 4, rock.y));
      if (Math.hypot(rock.x - ship.x, rock.y - ship.y) < rock.radius + SHIP_RADIUS - 2) {
        crashRun({ kind: 'debris' });
        return;
      }
    }
  }

  const inp = currentInput();
  const ev = stepShip(ship, run.planets, inp, dt, { world: run.world });
  run.thrusting = ev.thrusting;
  run.boosting = ev.boosting;
  const spd = ev.speed;
  if (spd > run.maxSpeed) run.maxSpeed = spd;
  if (ev.thrusting) {
    thrusterParticles();
    if (!sfx.thrustOsc) sfx.startThrust(ev.boosting);
    else sfx.setBoost(ev.boosting);
  } else {
    sfx.stopThrust();
  }
  // High-speed gravity assist.
  if (spd > 520 && ev.accelMag > 130) achieve('slingshot-master', 'Slingshot Master');

  if (ev.crashed) {
    crashRun(ev.crashed);
    return;
  }

  if (run.mode === 'tt') {
    recordFrame(run.recorder, ship, run.elapsed);
    const gate = run.gates[run.nextGate];
    if (gate && Math.hypot(gate.x - ship.x, gate.y - ship.y) <= gate.radius) {
      run.nextGate += 1;
      ship.fuel = Math.min(100, ship.fuel + 22);
      sfx.checkpoint();
      if (!reducedMotion) shake = Math.max(shake, 3);
      spawnParticles(gate.x, gate.y, 36, gate.isFinish ? ['#fbbf24', '#fde68a'] : ['#34d399', '#6ee7b7'], 200, 0.8, 3);
      if (gate.isFinish) {
        finishRun();
        return;
      }
      toast(`Gate ${run.nextGate}/${run.gates.length} ✓`, 1400);
    }
  } else {
    // Survival fuel cells.
    for (let i = run.fuelCells.length - 1; i >= 0; i--) {
      const cell = run.fuelCells[i];
      if (Math.hypot(cell.x - ship.x, cell.y - ship.y) < cell.radius + 20) {
        ship.fuel = Math.min(100, ship.fuel + 35);
        run.fuelCollected += 1;
        sfx.fuel();
        spawnParticles(cell.x, cell.y, 24, ['#facc15', '#fef08a'], 170, 0.6, 3);
        run.fuelCells[i] = randomFuelCell(run.fuelRng, run.planets, run.world);
        toast(`Fuel cell +35 ⛽ (${run.fuelCollected})`, 1300);
      }
    }
    if (run.elapsed >= 60) achieve('survivor-60', 'Sixty-Second Survivor');
  }

  // Online pose broadcast ~15 Hz.
  if (raceMp && raceMp.online) {
    run.poseTimer += dt;
    if (run.poseTimer >= 1 / 15) {
      run.poseTimer = 0;
      broadcastPose(false);
    }
  }
  run.standingsTimer += dt;
  if (run.standingsTimer > 0.25) {
    run.standingsTimer = 0;
    renderStandings();
  }
}

function localStandingEntry() {
  return {
    id: (raceMp && raceMp.playerId) || 'me',
    name: playerName(),
    gate: run ? run.nextGate : 0,
    finished: state === 'finished',
    timeMs: run ? (run.finishedTimeMs ?? Math.round(run.elapsed * 1000)) : 0,
    crashed: state === 'crashed',
  };
}
function standingsEntries() {
  const entries = [];
  const seen = new Map();
  for (const remote of remotePoses.values()) {
    const fin = remoteFinishes.get(remote.id);
    seen.set(remote.id, {
      id: remote.id,
      name: remote.name || 'Pilot',
      gate: fin ? fin.gate : remote.gate || 0,
      finished: fin ? true : Boolean(remote.finished),
      timeMs: fin ? fin.timeMs : remote.timeMs || 0,
      crashed: Boolean(remote.crashed),
    });
  }
  const me = localStandingEntry();
  if (!seen.has(me.id)) seen.set(me.id, me);
  else seen.set(me.id, { ...seen.get(me.id), ...me });
  return [...seen.values()];
}
function renderRowsInto(ol, entries) {
  ol.innerHTML = '';
  const ranked = computeStandings(entries);
  for (const e of ranked) {
    const li = document.createElement('li');
    const left = document.createElement('span');
    left.textContent = `${e.rank}. ${e.name}`;
    const right = document.createElement('span');
    right.textContent = e.finished ? `🏁 ${formatMs(e.timeMs)}` : e.crashed ? `✕ gate ${e.gate}` : `gate ${e.gate}`;
    li.append(left, right);
    if (e.id === localStandingEntry().id) li.classList.add('me');
    ol.appendChild(li);
  }
}
function renderStandings() {
  if (els.standingsList && raceMp && raceMp.online) renderRowsInto(els.standingsList, standingsEntries());
}
function showResultStandings() {
  const wrap = els.resultStandingsWrap;
  if (!wrap) return;
  const online = raceMp && raceMp.online;
  wrap.hidden = !online;
  if (online && els.resultStandings) renderRowsInto(els.resultStandings, standingsEntries());
}

// ---------- HUD ----------
let hudClock = 0;
function updateHud(force = false) {
  if (!run) {
    if (els.hudStats) els.hudStats.hidden = true;
    return;
  }
  if (els.hudStats) els.hudStats.hidden = false;
  els.timeVal.textContent = formatMs(run.elapsed * 1000);
  els.speedVal.textContent = `${Math.round(speedOf(run.ship))} px/s`;
  els.gateVal.textContent = run.mode === 'tt' ? `${run.nextGate}/${run.gates.length}` : String(run.fuelCollected);
  const fuel = Math.round(run.ship.fuel);
  if (els.fuelFill) {
    els.fuelFill.style.width = `${fuel}%`;
    els.fuelFill.classList.toggle('low', fuel <= 20);
  }
  if (els.fuelText) els.fuelText.textContent = `⛽ ${fuel}`;
  if (force) hudClock = 0;
}

// ---------- canvas/view ----------
const view = { w: 0, h: 0, dpr: 1 };
const canvas = els.canvas;
const ctx = canvas.getContext('2d');
function resize() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  view.dpr = dpr;
  view.w = window.innerWidth;
  view.h = window.innerHeight;
  canvas.width = Math.round(view.w * dpr);
  canvas.height = Math.round(view.h * dpr);
  canvas.style.width = `${view.w}px`;
  canvas.style.height = `${view.h}px`;
}
window.addEventListener('resize', resize);
resize();

// ---------- multiplayer ----------
let raceMp = null;
let pillMountedFor = null;
const remotePoses = new Map();
const remoteFinishes = new Map();
let lobbyReady = false;

function showLobby(on) {
  if (els.menuMain) els.menuMain.hidden = on;
  if (els.lobbyMain) els.lobbyMain.hidden = !on;
}
function renderLobbyRoom(room) {
  if (!raceMp) return;
  if (els.roomCodeBig) els.roomCodeBig.textContent = raceMp.code || room?.code || '····';
  if (els.lobbyPlayers) {
    els.lobbyPlayers.innerHTML = '';
    const players = (room && room.players) || raceMp.players || [];
    for (const p of players) {
      const li = document.createElement('li');
      li.textContent = `${p.host ? '👑 ' : ''}${p.name || 'Pilot'}${p.ready ? ' · ready ✓' : ''}${p.connected === false ? ' · away' : ''}`;
      els.lobbyPlayers.appendChild(li);
    }
    if (!players.length && raceMp.code) {
      const li = document.createElement('li');
      li.textContent = playerName();
      els.lobbyPlayers.appendChild(li);
    }
  }
  if (els.lobbyStatus) {
    els.lobbyStatus.textContent = raceMp.isHost
      ? 'You are the host — pick Start race when everyone is in.'
      : 'Waiting for the host to start the race…';
  }
  const startBtn = $('startRaceBtn');
  if (startBtn) startBtn.hidden = !raceMp.isHost;
  const readyBtn = $('readyBtn');
  if (readyBtn) readyBtn.textContent = lobbyReady ? 'Not ready' : 'Ready ✓';
}
function onRemotePose(from, fromName, data) {
  const pose = decodePose(data);
  if (!pose || !from) return;
  const prev = remotePoses.get(from) || {};
  remotePoses.set(from, {
    ...prev,
    id: from,
    name: fromName || prev.name || 'Pilot',
    x: pose.x, y: pose.y, angle: pose.angle,
    gate: pose.gate, finished: pose.finished, timeMs: pose.timeMs, fuel: pose.fuel,
    color: colorForId(from),
    crashed: prev.crashed && !pose.finished ? prev.crashed : false,
    lastSeen: performance.now(),
  });
  renderStandings();
}
function handleMpMsg({ event, data, from, fromName }) {
  try {
    if (event === 'pose') onRemotePose(from, fromName, data);
    else if (event === 'finish') {
      const fin = decodeFinish(data);
      if (fin && from) {
        remoteFinishes.set(from, fin);
        const prev = remotePoses.get(from);
        if (prev) remotePoses.set(from, { ...prev, finished: true, timeMs: fin.timeMs, gate: fin.gate });
        toast(`${fromName || 'Racer'} finished — ${formatMs(fin.timeMs)} 🏁`);
        renderStandings();
      }
    } else if (event === 'crash') {
      if (from && remotePoses.has(from)) {
        const prev = remotePoses.get(from);
        remotePoses.set(from, { ...prev, crashed: true });
      }
      toast(`${fromName || 'Racer'} crashed 💥`);
      renderStandings();
    } else if (event === 'start') {
      beginRaceFromHost(data || {});
    }
  } catch {}
}
function handleMpState(incoming) {
  try {
    if (!incoming || typeof incoming !== 'object') return;
    if (incoming.type === 'race-seed') {
      if (els.lobbySeedInfo) els.lobbySeedInfo.textContent = `Course: ${incoming.seedLabel || incoming.seed}`;
      pendingRace = { seed: incoming.seed, seedLabel: incoming.seedLabel };
    } else if (incoming.type === 'race-start') {
      beginRaceFromHost(incoming);
    }
  } catch {}
}
let pendingRace = null;
function beginRaceFromHost(data) {
  const seed = normalizeSeed(data.seed ?? selectionSeed().seed);
  const label = String(data.seedLabel || selectionSeed().label);
  pendingRace = { seed, label };
  if (els.lobbySeedInfo) els.lobbySeedInfo.textContent = `Course: ${label}`;
  // Host may send state + msg; guard against double-start for the same run.
  if (run && run.label === label && ['countdown', 'playing', 'paused'].includes(state) && run.fromHost) return;
  startRun('tt', seed, label, null, { keepOnline: true });
  if (run) run.fromHost = true;
  if (els.standingsPanel) els.standingsPanel.hidden = false;
}
function handleMpStatus(status) {
  try {
    if (!status) return;
    if (status.hostLeft) {
      toast('Host left — you may be promoted. Check the lobby.');
      renderLobbyRoom(raceMp && raceMp.room);
    } else if (status.closed) {
      toast('Room closed by the host.');
    } else if (status.online && status.code) {
      renderLobbyRoom(raceMp && raceMp.room);
    }
  } catch {}
}
function broadcastPose(finished) {
  if (!raceMp || !raceMp.online || !run) return;
  try {
    raceMp.send('pose', encodePose({
      x: run.ship.x, y: run.ship.y, vx: run.ship.vx, vy: run.ship.vy,
      angle: run.ship.angle, gate: run.nextGate, finished,
      timeMs: run.finishedTimeMs ?? Math.round(run.elapsed * 1000),
      fuel: run.ship.fuel,
    }));
  } catch {}
}
function mountPillOnce(mp) {
  try {
    if (window.WonderMP && WonderMP.mountPill && pillMountedFor !== mp) {
      WonderMP.mountPill(mp, { label: 'Orbit Drift' });
      pillMountedFor = mp;
    }
  } catch {}
}
function disposeOnlineRace(showMenuToast) {
  if (run && run.crashTimer) { /* crash timer handled by caller transitions */ }
  remotePoses.clear();
  remoteFinishes.clear();
  lobbyReady = false;
  if (raceMp) {
    try { raceMp.leave(); } catch {}
    raceMp = null;
    pillMountedFor = null;
  }
}
async function joinRace(create) {
  const name = playerName();
  saveName();
  if (!window.WonderMP || !WonderMP.join) {
    toast('Multiplayer unavailable here — racing solo.');
    const s = selectionSeed();
    startRun('tt', s.seed, s.label);
    return;
  }
  const btn = $('onlineBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Connecting…'; }
  let mp = null;
  try {
    const opts = {
      game: 'orbit-drift',
      name,
      maxPlayers: 4,
      onRoom: (room) => renderLobbyRoom(room),
      onMsg: handleMpMsg,
      onState: handleMpState,
      onStatus: handleMpStatus,
    };
    mp = create ? await WonderMP.create(opts) : await WonderMP.join(opts);
  } catch {
    mp = null;
  }
  if (btn) { btn.disabled = false; btn.textContent = '🌐 Race online'; }
  if (!mp || !mp.online) {
    toast('Online unreachable — racing solo on the selected course.');
    const s = selectionSeed();
    startRun('tt', s.seed, s.label);
    return;
  }
  raceMp = mp;
  mountPillOnce(mp);
  remotePoses.clear();
  remoteFinishes.clear();
  showOverlay('menu');
  showLobby(true);
  renderLobbyRoom(mp.room);
  const s = selectionSeed();
  pendingRace = { seed: s.seed, seedLabel: s.label };
  if (els.lobbySeedInfo) els.lobbySeedInfo.textContent = `Course: ${s.label}`;
  if (mp.isHost) {
    try { mp.setState({ type: 'race-seed', seed: s.seed, seedLabel: s.label, mode: 'tt' }); } catch {}
  }
  toast(`Room ${mp.code || ''} created — share the invite link!`);
}

// ---------- input: keyboard ----------
const keyMap = {
  ArrowLeft: 'left', KeyA: 'left',
  ArrowRight: 'right', KeyD: 'right',
  ArrowUp: 'thrust', KeyW: 'thrust',
  ShiftLeft: 'boost', ShiftRight: 'boost', Space: 'boost',
};
window.addEventListener('keydown', (e) => {
  const tag = (e.target && e.target.tagName) || '';
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  const mapped = keyMap[e.code];
  if (mapped && !typing) {
    input[mapped] = true;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].includes(e.code)) e.preventDefault();
    sfx.ensure();
  }
  if (typing) return;
  if (e.code === 'KeyM') { setMuted(!muted); toast(muted ? 'Sound off 🔇' : 'Sound on 🔊', 1200); }
  if (e.code === 'KeyR' && run && ['playing', 'paused', 'countdown', 'finished', 'crashed'].includes(state)) {
    if (run.crashTimer) clearTimeout(run.crashTimer);
    restartRun();
  }
  if (e.code === 'KeyP' || e.code === 'Escape') {
    if (state === 'playing' || state === 'countdown') pauseGame();
    else if (state === 'paused') resumeGame();
  }
  if (e.code === 'Enter' && state === 'menu' && !raceMp) {
    const s = selectionSeed();
    startRun(selection.mode, s.seed, s.label);
  }
});
window.addEventListener('keyup', (e) => {
  const mapped = keyMap[e.code];
  if (mapped) input[mapped] = false;
});
window.addEventListener('blur', () => {
  input.left = input.right = input.thrust = input.boost = false;
  touch.left = touch.right = touch.thrust = touch.boost = false;
  sfx.stopThrust();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && state === 'playing') pauseGame();
});

// ---------- input: touch buttons ----------
function bindHold(id, prop) {
  const btn = $(id);
  if (!btn) return;
  const on = (e) => {
    e.preventDefault();
    touch[prop] = true;
    btn.classList.add('held');
    sfx.ensure();
    document.body.classList.add('touch-on');
  };
  const off = (e) => {
    if (e) e.preventDefault();
    touch[prop] = false;
    btn.classList.remove('held');
  };
  btn.addEventListener('pointerdown', on);
  btn.addEventListener('pointerup', off);
  btn.addEventListener('pointercancel', off);
  btn.addEventListener('pointerleave', off);
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
}
bindHold('btnLeft', 'left');
bindHold('btnRight', 'right');
bindHold('btnThrust', 'thrust');
bindHold('btnBoost', 'boost');
window.addEventListener('touchstart', () => document.body.classList.add('touch-on'), { passive: true });
window.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'touch') document.body.classList.add('touch-on');
}, { passive: true });

// ---------- UI wiring ----------
function segWire(ids, fn) {
  for (const id of ids) {
    const b = $(id);
    if (b) b.addEventListener('click', () => { sfx.ensure(); sfx.click(); fn(); });
  }
}
segWire(['modeTTBtn'], () => { selection.mode = 'tt'; refreshSelectionUI(); });
segWire(['modeSurvBtn'], () => { selection.mode = 'surv'; refreshSelectionUI(); });
segWire(['courseDailyBtn'], () => { selection.kind = 'daily'; refreshSelectionUI(); });
segWire(['courseRandomBtn'], () => {
  selection.kind = 'random';
  selection.randomSeed = (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
  refreshSelectionUI();
});
segWire(['courseCustomBtn'], () => { selection.kind = 'custom'; refreshSelectionUI(); });
if (els.customSeedInput) els.customSeedInput.addEventListener('input', () => { if (selection.kind === 'custom') refreshSelectionUI(); });
if (els.nameInput) {
  els.nameInput.value = lsGet('orbit-drift:name') || lsGet('wondermp_name') || '';
  els.nameInput.addEventListener('input', saveName);
  els.nameInput.addEventListener('blur', saveName);
}
$('launchBtn').addEventListener('click', () => {
  sfx.ensure(); sfx.click(); saveName();
  const s = selectionSeed();
  startRun(selection.mode, s.seed, s.label);
});
$('onlineBtn').addEventListener('click', () => { sfx.ensure(); sfx.click(); joinRace(true); });
$('howBtn').addEventListener('click', () => {
  if (els.howPanel) els.howPanel.hidden = !els.howPanel.hidden;
});
$('boardBtn2').addEventListener('click', async () => {
  if (els.boardPanel) els.boardPanel.hidden = false;
  await refreshBoard();
});
$('leaderboardBtn').addEventListener('click', async () => {
  if (state === 'menu') {
    if (els.boardPanel) els.boardPanel.hidden = false;
    await refreshBoard();
  } else {
    toast('Finish a run, then open the leaderboard from the results — or pause to the menu.', 2600);
  }
});
$('boardCloseBtn').addEventListener('click', () => { if (els.boardPanel) els.boardPanel.hidden = true; });
$('boardRefreshBtn').addEventListener('click', () => { refreshBoard().catch(() => {}); });
$('muteBtn').addEventListener('click', () => { sfx.ensure(); setMuted(!muted); toast(muted ? 'Sound off 🔇' : 'Sound on 🔊', 1200); });
$('pauseBtn').addEventListener('click', () => {
  if (state === 'playing' || state === 'countdown') pauseGame();
  else if (state === 'paused') resumeGame();
});
$('restartBtn').addEventListener('click', () => {
  if (run) { if (run.crashTimer) clearTimeout(run.crashTimer); restartRun(); }
});
$('resumeBtn').addEventListener('click', resumeGame);
$('pauseRestartBtn').addEventListener('click', () => { if (run) restartRun(); });
$('pauseMenuBtn').addEventListener('click', toMenu);
$('retryBtn').addEventListener('click', () => { if (run) restartRun(); });
$('resultMenuBtn').addEventListener('click', toMenu);
$('resultBoardBtn').addEventListener('click', async () => {
  toMenu();
  if (els.boardPanel) els.boardPanel.hidden = false;
  await refreshBoard();
});
$('accountBtn').addEventListener('click', () => {
  try {
    if (window.WonderID && WonderID.openAuthModal) WonderID.openAuthModal();
    else toast('Sign-in is unavailable offline — you can still race as a guest.');
  } catch { toast('Sign-in is unavailable right now.'); }
});
$('copyInviteBtn').addEventListener('click', async () => {
  const url = raceMp && raceMp.inviteUrl ? raceMp.inviteUrl() : location.href;
  try { await navigator.clipboard.writeText(url); toast('Invite link copied ✓'); }
  catch { toast(`Invite: ${url}`); }
});
$('readyBtn').addEventListener('click', () => {
  lobbyReady = !lobbyReady;
  try { if (raceMp) raceMp.setReady(lobbyReady); } catch {}
  renderLobbyRoom(raceMp && raceMp.room);
});
$('startRaceBtn').addEventListener('click', () => {
  if (!raceMp || !raceMp.isHost) return;
  const s = pendingRace || selectionSeed();
  try {
    raceMp.setState({ type: 'race-start', seed: s.seed, seedLabel: s.seedLabel, mode: 'tt' });
    raceMp.send('start', { seed: s.seed, seedLabel: s.seedLabel });
  } catch {}
  beginRaceFromHost({ seed: s.seed, seedLabel: s.seedLabel });
});
$('leaveLobbyBtn').addEventListener('click', () => {
  disposeOnlineRace(true);
  showLobby(false);
  toast('Left the online room.');
});
$('ghostCopyBtn').addEventListener('click', async () => {
  const label = selectionSeed().label;
  const raw = loadGhostString(label);
  if (!raw) { toast('No ghost for this course yet — finish a run first.'); return; }
  try { await navigator.clipboard.writeText(raw); toast('Ghost copied ✓'); }
  catch {
    if (els.ghostImportText) { els.ghostImportText.value = raw; els.ghostImportText.select(); }
    toast('Ghost is in the import box — copy it manually.');
  }
});
$('ghostImportBtn').addEventListener('click', () => {
  const text = (els.ghostImportText.value || '').trim();
  const ghost = decodeGhost(text);
  if (!ghost) { toast('That does not look like an Orbit Drift ghost string.'); return; }
  const label = ghost.seed || selectionSeed().label;
  if (!ghost.seed) ghost.seed = label;
  const encoded = encodeGhost(ghost);
  lsSet(ghostStorageKey(label), encoded);
  toast(`Ghost imported for ${label} (${formatMs(ghost.timeMs)}).`);
  refreshSelectionUI();
});
$('resultCopyGhostBtn').addEventListener('click', async () => {
  if (!run) return;
  const raw = loadGhostString(run.label);
  if (!raw) { toast('No saved ghost for this course.'); return; }
  try { await navigator.clipboard.writeText(raw); toast('Ghost copied ✓'); }
  catch { toast('Copy blocked by the browser — use the menu ghost tools.'); }
});

// ---------- main loop ----------
let lastNow = performance.now();
let accumulator = 0;
let frameCount = 0;

function menuCameraPoint(t) {
  const course = preview;
  const gates = course.gates && course.gates.length ? [...course.gates, course.start] : [course.start];
  const seg = Math.floor(t / 4) % gates.length;
  const frac = (t / 4) % 1;
  const a = gates[seg];
  const b = gates[(seg + 1) % gates.length];
  return { x: a.x + (b.x - a.x) * frac, y: a.y + (b.y - a.y) * frac };
}

function tick(now) {
  requestAnimationFrame(tick);
  const delta = Math.min(0.1, Math.max(0, (now - lastNow) / 1000));
  lastNow = now;
  frameCount += 1;

  if (state === 'playing' && run) {
    accumulator += delta;
    let steps = 0;
    while (accumulator >= STEP && steps < 5) {
      stepGame(STEP);
      accumulator -= STEP;
      steps += 1;
      if (state !== 'playing') break;
    }
    if (steps >= 5) accumulator = 0;
  } else if (state === 'countdown' && run) {
    run.countdownT -= delta;
    const n = Math.ceil(run.countdownT);
    if (n !== run.lastCount && n >= 1 && n <= 3) {
      run.lastCount = n;
      sfx.countdown(false);
    }
    if (els.countdown) {
      els.countdown.hidden = false;
      els.countdown.textContent = run.countdownT > 0 ? String(Math.max(1, Math.ceil(run.countdownT))) : 'GO!';
    }
    if (run.countdownT <= 0) {
      state = 'playing';
      run.started = true;
      sfx.countdown(true);
      if (els.countdown) els.countdown.hidden = true;
      accumulator = 0;
    }
  }
  if (state !== 'paused') updateParticles(delta);
  if (shake > 0) shake = Math.max(0, shake - delta * 30);

  // Remote pose expiry (stale peers fade out).
  if (frameCount % 90 === 0) {
    const nowMs = performance.now();
    for (const [id, p] of remotePoses) {
      if (nowMs - (p.lastSeen || 0) > 9000) remotePoses.delete(id);
    }
  }

  hudClock += delta;
  if (hudClock > 0.12) { hudClock = 0; updateHud(); }

  // Camera.
  if (run && ['countdown', 'playing', 'paused', 'finished', 'crashed'].includes(state)) {
    const target = cameraFor(run.ship, view.w, view.h, run.world);
    const k = state === 'paused' ? 1 : 1 - Math.exp(-delta * 5.5);
    cam.x += (target.x - cam.x) * k;
    cam.y += (target.y - cam.y) * k;
    cam = clampCamera(cam.x, cam.y, view.w, view.h, run.world);
  } else {
    menuT += delta;
    const pt = menuCameraPoint(menuT);
    const target = cameraFor(pt, view.w, view.h, preview.world);
    const k = 1 - Math.exp(-delta * 1.2);
    cam.x += (target.x - cam.x) * k;
    cam.y += (target.y - cam.y) * k;
    cam = clampCamera(cam.x, cam.y, view.w, view.h, preview.world);
  }

  ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);

  // Build scene.
  let sceneState;
  if (run && state !== 'menu') {
    if ((state === 'playing') && frameCount % 2 === 0) {
      run.trajectory = predictPath(run.ship, run.planets, { world: run.world, steps: 64 });
    }
    if (run.mode === 'tt' && run.ghost && state !== 'finished') {
      run.ghostPose = sampleGhost(run.ghost, run.elapsed);
    } else {
      run.ghostPose = null;
    }
    const shakeX = shake ? (Math.random() - 0.5) * shake : 0;
    const shakeY = shake ? (Math.random() - 0.5) * shake : 0;
    sceneState = {
      viewW: view.w, viewH: view.h, world: run.world,
      cam: { x: cam.x + shakeX, y: cam.y + shakeY },
      planets: run.planets, gates: run.gates, nextGate: run.nextGate,
      finished: state === 'finished',
      ship: run.ship, hideShip: state === 'crashed',
      ghostPose: run.ghostPose,
      remotes: [...remotePoses.values()],
      particles,
      trajectory: run.trajectory,
      showTrajectory: state === 'playing',
      fuelCells: run.mode === 'surv' ? run.fuelCells : [],
      debris: run.mode === 'surv' ? run.debris : [],
      starfield,
      startMark: { x: run.course.start.x, y: run.course.start.y },
      time: performance.now() / 1000,
      thrusting: run.thrusting, boosting: run.boosting,
    };
  } else {
    sceneState = {
      viewW: view.w, viewH: view.h, world: preview.world,
      cam,
      planets: preview.planets, gates: preview.gates || [], nextGate: 0,
      finished: false,
      ship: null, ghostPose: null, remotes: [],
      particles: [], trajectory: [], showTrajectory: false,
      fuelCells: [], debris: [], starfield,
      startMark: { x: preview.start.x, y: preview.start.y },
      time: performance.now() / 1000,
      thrusting: false, boosting: false,
    };
  }
  drawScene(ctx, sceneState);
}

// ---------- boot ----------
setMuted(muted, false);
refreshSelectionUI();
renderBoard(loadLocalScores(), loadLocalScores().length ? 'Local scores on this device.' : '');
showOverlay('menu');
updateHud(true);
initWonderID().catch(() => {});
requestAnimationFrame(tick);

const urlRoom = new URLSearchParams(location.search).get('room');
if (urlRoom && typeof window !== 'undefined' && window.WonderMP) {
  // Auto-join an invited room on load (the one exception to click-to-join).
  setTimeout(() => { joinRace(false).catch(() => {}); }, 250);
}
