// Fixed-timestep simulation core. Pure logic (no DOM): step(state, dt) with
// dt = 1/60 gives a fully deterministic run for a given seed + actions.
import { tileKey } from "./grid.js";
import { checkPlacement, findPath, pathLength, pointAt, projectToPath } from "./path.js";
import {
  TOWER_TYPES, createTower, getStats, upgradeCost, sellValue, pickTarget,
  resolveShot, dist, MAX_LEVEL,
} from "./towers.js";
import { createEnemy, applyDamage, applySlow, effectiveSpeed, isAlive } from "./enemies.js";
import { generateWave, isBossWave, BETWEEN_WAVE_SECONDS, CAMPAIGN_WAVES } from "./waves.js";
import {
  createEconomy, spend, awardKill, applyLeak, awardWaveClear, awardSell, earlyCallBonus,
} from "./economy.js";

export const FIXED_DT = 1 / 60;

export function createGame({ grid, seed = "seed-1", mode = "classic", mapName = "Map", autoStart = true } = {}) {
  const path = findPath(grid);
  if (!path) throw new Error("map has no path from entry to exit");
  return {
    grid, path, pathLen: pathLength(path),
    towers: [], enemies: [], projectiles: [],
    eco: createEconomy(),
    wave: 0, wavesCleared: 0,
    waveActive: false,
    spawnQueue: [], spawnClock: 0, waveSpawnedAny: false,
    time: 0,
    betweenTimer: null, autoStart,
    gameOver: false, victory: false, victoryAnnounced: false,
    mode, seed: String(seed), mapName,
    events: [],
    fx: { beams: [], booms: [], sparks: [], texts: [] },
    leaksThisWave: false, cleanStreak: 0, bossKills: 0,
    nextTowerId: 1, nextEnemyId: 1, nextProjId: 1,
    shotsFired: 0,
  };
}

export function occupiedKeys(state) {
  const s = new Set();
  for (const t of state.towers) s.add(tileKey(t.x, t.y));
  return s;
}

export function towerAt(state, x, y) {
  return state.towers.find((t) => t.x === x && t.y === y) || null;
}

function emit(state, ev) { state.events.push(ev); }

// Recompute route after towers change; remap enemy progress onto the new route.
function recomputePath(state) {
  const next = findPath(state.grid, occupiedKeys(state));
  if (!next) return false;
  const same = next.length === state.path.length &&
    next.every((p, i) => p.x === state.path[i].x && p.y === state.path[i].y);
  if (same) return true;
  const oldPath = state.path;
  state.path = next;
  state.pathLen = pathLength(next);
  for (const e of state.enemies) {
    if (!isAlive(e)) continue;
    const pos = pointAt(oldPath, e.progress);
    e.progress = projectToPath(next, pos.x, pos.y);
    const np = pointAt(next, e.progress);
    e.x = np.x; e.y = np.y;
  }
  return true;
}

export function placeTower(state, type, x, y) {
  if (state.gameOver) return { ok: false, reason: "game-over" };
  const def = TOWER_TYPES[type];
  if (!def) return { ok: false, reason: "unknown-tower" };
  const chk = checkPlacement(state.grid, x, y, occupiedKeys(state));
  if (!chk.ok) return { ok: false, reason: chk.reason };
  const cost = def.levels[0].cost;
  if (!spend(state.eco, cost)) return { ok: false, reason: "insufficient-gold" };
  const tower = createTower(type, x, y, state.nextTowerId++);
  state.towers.push(tower);
  recomputePath(state);
  emit(state, { type: "place", towerType: type, x, y });
  return { ok: true, tower };
}

export function upgradeTower(state, id) {
  const tower = state.towers.find((t) => t.id === id);
  if (!tower) return { ok: false, reason: "not-found" };
  if (tower.level >= MAX_LEVEL) return { ok: false, reason: "max-level" };
  const cost = upgradeCost(tower);
  if (!spend(state.eco, cost)) return { ok: false, reason: "insufficient-gold" };
  tower.level += 1;
  tower.invested += cost;
  emit(state, { type: "upgrade", towerId: id, level: tower.level });
  return { ok: true, tower };
}

export function sellTower(state, id) {
  const idx = state.towers.findIndex((t) => t.id === id);
  if (idx < 0) return { ok: false, reason: "not-found" };
  const tower = state.towers[idx];
  const refund = awardSell(state.eco, tower);
  state.towers.splice(idx, 1);
  recomputePath(state);
  emit(state, { type: "sell", towerId: id, refund });
  return { ok: true, refund };
}

export function cycleTargeting(state, id) {
  const tower = state.towers.find((t) => t.id === id);
  if (!tower) return { ok: false, reason: "not-found" };
  const order = ["first", "last", "strongest", "closest"];
  tower.targetMode = order[(order.indexOf(tower.targetMode) + 1) % order.length];
  return { ok: true, mode: tower.targetMode };
}

export function startNextWave(state, opts = {}) {
  if (state.gameOver || state.waveActive) return { ok: false, reason: state.gameOver ? "game-over" : "wave-active" };
  let bonus = 0;
  if (opts.early && state.betweenTimer !== null && state.time > 0) {
    bonus = earlyCallBonus(state.betweenTimer);
    if (bonus > 0) { state.eco.gold += bonus; state.eco.score += bonus * 2; }
  }
  state.wave += 1;
  state.spawnQueue = generateWave(state.wave, state.seed).slice();
  state.spawnClock = 0;
  state.waveActive = true;
  state.waveSpawnedAny = false;
  state.leaksThisWave = false;
  state.betweenTimer = null;
  emit(state, { type: "waveStart", wave: state.wave, boss: isBossWave(state.wave), earlyBonus: bonus });
  return { ok: true, wave: state.wave, bonus };
}

function addText(state, x, y, text, color) {
  state.fx.texts.push({ x, y, text, color: color || "#ffe082", ttl: 0.9, maxTtl: 0.9 });
  if (state.fx.texts.length > 40) state.fx.texts.shift();
}

function addSparks(state, x, y, color, n = 6) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2; // fx only; never affects sim outcomes
    const sp = 0.6 + Math.random() * 1.8;
    state.fx.sparks.push({
      x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
      ttl: 0.25 + Math.random() * 0.25, color,
    });
  }
  if (state.fx.sparks.length > 400) state.fx.sparks.splice(0, state.fx.sparks.length - 400);
}

function damageEnemy(state, enemy, raw, sourceTower) {
  if (!isAlive(enemy)) return false;
  const res = applyDamage(enemy, raw, state.time);
  if (res.hpDamage > 0) addSparks(state, enemy.x, enemy.y, enemy.color, 3);
  if (res.killed) {
    const pts = awardKill(state.eco, enemy, state.wave);
    if (sourceTower) sourceTower.kills += 1;
    if (enemy.type === "boss") state.bossKills += 1;
    addSparks(state, enemy.x, enemy.y, enemy.color, enemy.type === "boss" ? 30 : 8);
    if (enemy.type === "boss") {
      state.fx.booms.push({ x: enemy.x, y: enemy.y, r: 1.6, ttl: 0.5, maxTtl: 0.5, color: enemy.color });
      addText(state, enemy.x, enemy.y - 0.5, "BOSS DOWN +" + pts, "#ff3df0");
      emit(state, { type: "bossKill", x: enemy.x, y: enemy.y });
    }
    emit(state, { type: "kill", enemyType: enemy.type, bounty: enemy.bounty, score: pts });
  }
  return res.killed;
}

// Apply a resolved shot to the live enemy list.
function applyHits(state, tower, hits, primaryPos) {
  const byId = new Map(state.enemies.map((e) => [e.id, e]));
  const beamPts = [{ x: tower.x, y: tower.y }];
  for (const hit of hits) {
    const e = byId.get(hit.enemyId);
    if (!e || !isAlive(e)) continue;
    if (hit.slowFactor) applySlow(e, hit.slowFactor, hit.slowDuration, state.time);
    if (hit.damage > 0) damageEnemy(state, e, hit.damage, tower);
    beamPts.push({ x: e.x, y: e.y });
  }
  if (tower.type === "arc" && beamPts.length > 1) {
    for (let i = 1; i < beamPts.length; i++) {
      state.fx.beams.push({ x1: beamPts[i - 1].x, y1: beamPts[i - 1].y, x2: beamPts[i].x, y2: beamPts[i].y, ttl: 0.18, maxTtl: 0.18 });
    }
  }
  if (tower.type === "nova" && primaryPos) {
    const s = getStats(tower);
    state.fx.booms.push({ x: primaryPos.x, y: primaryPos.y, r: s.splashRadius, ttl: 0.35, maxTtl: 0.35, color: "#ff9a3d" });
  }
  if (tower.type === "frost" && primaryPos) {
    state.fx.booms.push({ x: primaryPos.x, y: primaryPos.y, r: getStats(tower).slowRadius, ttl: 0.3, maxTtl: 0.3, color: "#5cc8ff" });
  }
}

function fireTower(state, tower, target) {
  const s = getStats(tower);
  tower.cooldown = 1 / s.rate;
  state.shotsFired += 1;
  emit(state, { type: "shot", towerType: tower.type });
  if (tower.type === "arc") {
    const res = resolveShot(tower, target, state.enemies);
    applyHits(state, tower, res.hits, { x: target.x, y: target.y });
    return;
  }
  state.projectiles.push({
    id: state.nextProjId++,
    towerType: tower.type,
    tower,
    x: tower.x, y: tower.y,
    targetId: target.id,
    tx: target.x, ty: target.y,
    speed: s.projSpeed || 10,
    trail: [],
  });
}

function hitProjectile(state, proj) {
  const tower = proj.tower;
  const byId = new Map(state.enemies.map((e) => [e.id, e]));
  const target = byId.get(proj.targetId);
  const impact = target && isAlive(target) ? { x: target.x, y: target.y } : { x: proj.tx, y: proj.ty };
  if (target && isAlive(target)) {
    const res = resolveShot(tower, target, state.enemies);
    applyHits(state, tower, res.hits, impact);
  } else if (tower.type === "nova" || tower.type === "frost") {
    // Target died en route: still splash/slow around the impact point.
    const s = getStats(tower);
    const radius = tower.type === "nova" ? s.splashRadius : s.slowRadius;
    const hits = [];
    for (const e of state.enemies) {
      if (!isAlive(e)) continue;
      if (dist(impact.x, impact.y, e.x, e.y) <= radius) {
        hits.push(tower.type === "frost"
          ? { enemyId: e.id, damage: 0, slowFactor: s.slowFactor, slowDuration: s.slowDuration }
          : { enemyId: e.id, damage: s.damage });
      }
    }
    applyHits(state, tower, hits, impact);
  }
  if (proj.towerType === "nova") emit(state, { type: "explosion", x: impact.x, y: impact.y });
}

export function step(state, dt) {
  if (state.gameOver) { decayFx(state, dt); return state; }
  state.time += dt;

  // Between-wave countdown -> auto start.
  if (!state.waveActive && state.betweenTimer !== null && state.autoStart) {
    state.betweenTimer -= dt;
    if (state.betweenTimer <= 0) startNextWave(state);
  }

  // Spawning.
  if (state.waveActive && state.spawnQueue.length) {
    state.spawnClock += dt;
    while (state.spawnQueue.length && state.spawnQueue[0].spawnAt <= state.spawnClock) {
      const sp = state.spawnQueue.shift();
      const e = createEnemy(sp.type, state.wave, { id: state.nextEnemyId++ });
      const p = pointAt(state.path, 0);
      e.x = p.x; e.y = p.y; e.progress = 0;
      state.enemies.push(e);
      state.waveSpawnedAny = true;
    }
  }

  // Enemy movement + leaks.
  for (const e of state.enemies) {
    if (!isAlive(e)) continue;
    e.progress += effectiveSpeed(e, state.time) * dt;
    if (e.progress >= state.pathLen) {
      e.leaked = true;
      e.progress = state.pathLen;
      const pos = pointAt(state.path, state.pathLen);
      e.x = pos.x; e.y = pos.y;
      applyLeak(state.eco, e);
      state.leaksThisWave = true;
      emit(state, { type: "leak", damage: e.damage, lives: state.eco.lives, enemyType: e.type });
      if (state.eco.lives <= 0) {
        state.gameOver = true;
        emit(state, { type: "gameOver", wave: state.wave, score: state.eco.score });
      }
    } else {
      const pos = pointAt(state.path, e.progress);
      e.x = pos.x; e.y = pos.y;
    }
  }
  if (state.gameOver) { cleanup(state); decayFx(state, dt); return state; }

  // Towers fire.
  for (const tower of state.towers) {
    tower.cooldown -= dt;
    const target = pickTarget(tower, state.enemies);
    tower.targetId = target ? target.id : null;
    if (target) {
      tower.angle = Math.atan2(target.y - tower.y, target.x - tower.x);
      if (tower.cooldown <= 0) fireTower(state, tower, target);
    }
  }

  // Projectiles.
  const byId = new Map(state.enemies.map((e) => [e.id, e]));
  for (const proj of state.projectiles) {
    const target = byId.get(proj.targetId);
    if (target && isAlive(target)) { proj.tx = target.x; proj.ty = target.y; }
    const d = dist(proj.x, proj.y, proj.tx, proj.ty);
    const stepLen = proj.speed * dt;
    proj.trail.push({ x: proj.x, y: proj.y });
    if (proj.trail.length > 10) proj.trail.shift();
    if (d <= Math.max(stepLen, 0.08)) {
      proj.x = proj.tx; proj.y = proj.ty;
      proj.done = true;
      hitProjectile(state, proj);
    } else {
      proj.x += ((proj.tx - proj.x) / d) * stepLen;
      proj.y += ((proj.ty - proj.y) / d) * stepLen;
    }
  }
  state.projectiles = state.projectiles.filter((p) => !p.done);

  // Wave clear?
  if (state.waveActive && state.spawnQueue.length === 0 && state.waveSpawnedAny &&
      !state.enemies.some(isAlive)) {
    state.waveActive = false;
    state.wavesCleared = state.wave;
    if (state.leaksThisWave) state.cleanStreak = 0; else state.cleanStreak += 1;
    const { bonus, interest } = awardWaveClear(state.eco, state.wave);
    emit(state, { type: "waveClear", wave: state.wave, bonus, interest, cleanStreak: state.cleanStreak });
    if (state.wave >= CAMPAIGN_WAVES && !state.victoryAnnounced) {
      state.victory = true;
      state.victoryAnnounced = true;
      emit(state, { type: "victory", wave: state.wave, score: state.eco.score });
    }
    if (state.autoStart) state.betweenTimer = BETWEEN_WAVE_SECONDS;
  }

  cleanup(state);
  decayFx(state, dt);
  return state;
}

function cleanup(state) {
  if (state.enemies.some((e) => e.dead || e.leaked)) {
    state.enemies = state.enemies.filter((e) => isAlive(e));
  }
}

function decayFx(state, dt) {
  const fx = state.fx;
  for (const arrName of ["beams", "booms", "texts"]) {
    const arr = fx[arrName];
    for (const f of arr) f.ttl -= dt;
    fx[arrName] = arr.filter((f) => f.ttl > 0);
  }
  for (const sp of fx.sparks) { sp.ttl -= dt; sp.x += sp.vx * dt; sp.y += sp.vy * dt; }
  fx.sparks = fx.sparks.filter((s) => s.ttl > 0);
  for (const e of state.enemies) if (e.flash > 0) e.flash = Math.max(0, e.flash - dt * 5);
}

// Advance the sim by `seconds` in fixed steps. Returns the state.
export function simulate(state, seconds, dt = FIXED_DT) {
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) step(state, dt);
  return state;
}

export function enemiesRemaining(state) {
  return state.spawnQueue.length + state.enemies.filter(isAlive).length;
}

export function sellValueOf(tower) { return sellValue(tower); }
