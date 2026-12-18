// tests/sim-harness.mjs — Wave 0.6 shared headless engine-sim harness.
//
// Drives the real StickshotGame (src/game/engine.ts) without a browser:
// stub canvas / document / window / localStorage, load a level through the
// public loadExpeditionLevel entry point, then step the fixed-step sim()
// directly (60 Hz) instead of starting the rAF loop. Every later wave's
// sim tests should build on this file instead of re-stubbing the browser.
//
// How the engine is reached here:
//   * sim() and hurtPlayer() are `private` in TypeScript only — the TS
//     `private` keyword is erased at runtime, so node can call them. That
//     is the same seam tests/expedition-flow.test.mjs already uses.
//   * The engine's sources use Vite-style extensionless imports, so the
//     ts-resolve-hooks.mjs hook is registered first and the engine is then
//     loaded with a dynamic import (a static import would link before the
//     hook is registered). Test files must import ONLY this harness
//     statically and take every engine-adjacent module from its re-exports.
//
// What the harness deliberately does NOT do:
//   * It never calls frame()/start() (no rAF loop, no render loop timing).
//     step() advances game.time by STEP per step to mimic the frame clock
//     that updateMovers()/drone hover read; missionTime advances inside
//     sim() itself.
//   * It does not stub AudioContext: GameAudio only creates one on
//     unlock(), which headless tests never call, so all audio calls are
//     no-ops.
//   * It does not seed Math.random: the engine no longer uses Math.random()
//     in the sim (AI draws take a required seeded RNG, particles use the
//     visual RNG), so tests may assert exact sim outcomes for a fixed seed.
//     Audio is the only Math.random user left, and it never feeds the sim.

import { register } from 'node:module';

register('./helpers/ts-resolve-hooks.mjs', import.meta.url);

// ─── Minimal browser stubs (must exist before importing engine.ts) ────────

export class FakeElement {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.style = {};
    this.dataset = {};
    this._text = '';
    this._cls = new Set();
    this.classList = {
      add: (c) => { this._cls.add(c); },
      remove: (c) => { this._cls.delete(c); },
      contains: (c) => this._cls.has(c),
      toggle: (c) => { this._cls.has(c) ? this._cls.delete(c) : this._cls.add(c); },
    };
    this._listeners = {};
    this.disabled = false;
  }
  set innerHTML(_v) { this.children = []; this._text = ''; }
  get innerHTML() { return ''; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  appendChild(c) { this.children.push(c); return c; }
  addEventListener(type, cb) { (this._listeners[type] ??= []).push(cb); }
  removeEventListener(type, cb) {
    if (!this._listeners[type]) return;
    this._listeners[type] = this._listeners[type].filter((f) => f !== cb);
  }
  click() { (this._listeners.click ?? []).forEach((cb) => cb({})); }
}

export function makeCtx() {
  const gradient = { addColorStop() {} };
  return new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient') return () => gradient;
        if (prop === 'measureText') return () => ({ width: 0 });
        if (prop === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) });
        return () => {};
      },
      set() { return true; },
    },
  );
}

export function makeCanvas() {
  const ctx = makeCtx();
  return {
    width: 1280,
    height: 720,
    clientWidth: 1280,
    clientHeight: 720,
    getContext: () => ctx,
    getBoundingClientRect: () => ({ width: 1280, height: 720, left: 0, top: 0 }),
    addEventListener() {},
    removeEventListener() {},
    setPointerCapture() {},
  };
}

/** Install the browser globals once. Safe to call per test file. */
export function installBrowserStubs() {
  const localStore = new Map();
  globalThis.window = globalThis;
  globalThis.window.matchMedia = () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  });
  globalThis.window.addEventListener = () => {};
  globalThis.window.removeEventListener = () => {};
  globalThis.document = {
    hidden: false,
    fullscreenElement: null,
    documentElement: { requestFullscreen: () => Promise.resolve() },
    exitFullscreen: () => Promise.resolve(),
    addEventListener() {},
    removeEventListener() {},
    createElement: (tag) => new FakeElement(tag),
  };
  globalThis.localStorage = {
    getItem: (k) => (localStore.has(k) ? localStore.get(k) : null),
    setItem: (k, v) => { localStore.set(k, String(v)); },
    removeItem: (k) => { localStore.delete(k); },
  };
  globalThis.requestAnimationFrame = () => 0;
  globalThis.cancelAnimationFrame = () => {};
  return localStore;
}

installBrowserStubs();

// Dynamic imports: run after the resolve hook above is registered.
export const { StickshotGame } = await import('../src/game/engine.ts');
export const {
  STEP,
  PLAYER_HP,
  PLAYER_W,
  PLAYER_H,
  MAX_RUN,
  MAX_FALL,
  JUMP_VEL,
  DASH_SPEED,
  DASH_CD,
  SLIDE_H,
  SLIDE_TIME,
  INVULN,
  WEAPONS,
  WEAPON_ORDER,
  OVERDRIVE_TIME,
  MAX_ARMOR,
  SNIPER_AIM,
  SNIPER_LOCK,
} = await import('../src/game/types.ts');
export const { SECTOR_HAZARDS, SECTOR_HAZARD_IDS, getSectorHazard } = await import(
  '../src/game/environment/SectorHazards.ts'
);
export const { ExpeditionLevelAdapter } = await import('../src/game/expedition/LevelAdapter.ts');
export const { ExpeditionEngine } = await import('../src/game/expedition/ExpeditionEngine.ts');
export const { ROOM_TEMPLATES } = await import('../src/game/expedition/RoomTemplates.ts');
export const { ENGINE_ENEMY_STATS: ENEMY_DIMS } = await import('../src/game/enemies/EnemyRegistry.ts');

// ─── Game construction ─────────────────────────────────────────────────────

/** Fresh game on a stub canvas. Pair with game.destroy() (see track()). */
export function newGame() {
  return new StickshotGame(makeCanvas(), () => {});
}

/** Register a game for cleanup when the node:test context ends. */
export function track(t, game) {
  t.after(() => game.destroy());
  return game;
}

// ─── Level builders ────────────────────────────────────────────────────────

/**
 * Flat 1280x720 arena: floor top at y=656, side walls, spawn at (100, 610)
 * standing on the floor, exit at the far right. Overrides replace whole
 * top-level fields (platforms, spikes, enemySpawns, pickups, plates, gates,
 * hostages, core, waves, events, spawn, exit, width, height).
 */
export function flatLevel(overrides = {}) {
  return {
    width: 1280,
    height: 720,
    theme: 'lab',
    platforms: [
      { x: 0, y: 656, w: 1280, h: 64, oneWay: false },
      { x: -32, y: 0, w: 32, h: 720, oneWay: false },
      { x: 1280, y: 0, w: 32, h: 720, oneWay: false },
      { x: 0, y: -32, w: 1280, h: 32, oneWay: false },
    ],
    spikes: [],
    props: [],
    enemySpawns: [],
    pickups: [],
    exit: { x: 1180, y: 592, w: 48, h: 64 },
    spawn: { x: 100, y: 610 },
    ...overrides,
  };
}

/** Solid (non-one-way) platform rect. */
export function wall(x, y, w, h, extra = {}) {
  return { x, y, w, h, oneWay: false, ...extra };
}

/**
 * Load a level as an expedition room and start playing it. Returns live
 * exit/defeat flags so tests can assert the run-layer callbacks fired.
 * Defaults: full HP, no armor, rifle, 'extract' (door open from the start).
 */
export function loadArena(game, level, opts = {}) {
  let exited = false;
  let defeated = false;
  game.loadExpeditionLevel(level, {
    roomName: opts.roomName ?? 'Harness Arena',
    floor: opts.floor ?? 1,
    kind: opts.kind ?? 'extract',
    collectNeed: opts.collectNeed,
    timeLimit: opts.timeLimit,
    surviveTime: opts.surviveTime,
    hp: opts.hp ?? PLAYER_HP,
    maxHp: opts.maxHp ?? PLAYER_HP,
    armor: opts.armor ?? 0,
    weapon: opts.weapon ?? 'rifle',
    onExit: () => { exited = true; },
    onDefeated: () => { defeated = true; },
  });
  return {
    get exited() { return exited; },
    get defeated() { return defeated; },
  };
}

// ─── Stepping ──────────────────────────────────────────────────────────────

/**
 * One fixed 60 Hz sim step. Advances game.time by STEP first, mimicking
 * the frame() clock that moving platforms and drone hover read (sim()
 * itself only advances missionTime).
 */
export function step(game, n = 1) {
  for (let i = 0; i < n; i++) {
    game.time += STEP;
    game.sim(STEP);
  }
}

/** Step until cond() is true or `steps` run out; returns cond() afterwards. */
export function stepUntil(game, cond, steps = 120) {
  for (let i = 0; i < steps; i++) {
    step(game);
    if (cond()) return true;
  }
  return cond();
}

// ─── Input driving ─────────────────────────────────────────────────────────

/**
 * Hold keyboard codes for subsequent steps (Input.setKeys forced list).
 * Codes: 'KeyA'/'KeyD' move, 'Space' jump-held, 'KeyJ'/'KeyK' fire,
 * 'KeyS' down/drop-through, 'ShiftLeft' dash. Call releaseKeys() after.
 */
export function holdKeys(game, codes) {
  game.input.setKeys(codes);
}

export function releaseKeys(game) {
  game.input.clearForced();
}

/** Queue one jump for the next step (consumed by readLocalCtl). */
export function pressJump(game) {
  game.input.jumpQueued = true;
}

/** Queue one air-dash / ground-slide for the next step. */
export function pressDash(game) {
  game.input.touchDash = true;
}

/** Hold the fire button (keyboard path: no mouse aim, fires facing dir). */
export function holdFire(game) {
  game.input.fireHeld = true;
}

export function releaseFire(game) {
  game.input.fireHeld = false;
  game.input.mouseDown = false;
}

/**
 * Point the mouse at a world-space target and hold the trigger. The engine
 * resolves aim from cam + mouse/zoom, so the conversion is recomputed from
 * the live camera each call — call it again if the camera moved.
 */
export function aimAt(game, worldX, worldY) {
  game.input.mouseX = (worldX - game.cam.x) * game.zoom;
  game.input.mouseY = (worldY - game.cam.y) * game.zoom;
  game.input.mouseDown = true;
}

/** Fire exactly one shot at a world-space target, then release. */
export function fireOnceAt(game, worldX, worldY) {
  aimAt(game, worldX, worldY);
  step(game);
  releaseFire(game);
}

// ─── State inspection / manipulation ──────────────────────────────────────

/** Plain snapshot of the player's sim state (no methods, safe to compare). */
export function playerSnapshot(game) {
  const p = game.player;
  return {
    x: p.x, y: p.y, vx: p.vx, vy: p.vy,
    hp: p.hp, armor: p.armor, invuln: p.invuln,
    grounded: p.grounded, facing: p.facing,
    dash: p.dash, dashCd: p.dashCd, slide: p.slide,
    h: p.h, weapon: p.weapon, alive: p.alive,
  };
}

export function enemyByKind(game, kind) {
  return game.enemies.find((e) => e.kind === kind);
}

export function aliveEnemies(game) {
  return game.enemies.filter((e) => e.alive);
}

export function aliveBullets(game) {
  return game.bullets.filter((b) => b.alive);
}

export function enemyBullets(game) {
  return game.bullets.filter((b) => b.alive && !b.fromPlayer);
}

export function playerBullets(game) {
  return game.bullets.filter((b) => b.alive && b.fromPlayer);
}

/** Set the player's weapon and clear any fire/charge state. */
export function setWeapon(game, id) {
  game.player.weapon = id;
  // Wave 0.4: playerShoot resolves the firing def through
  // activeWeaponDefId (set by loadExpeditionLevel / switchWeapon), NOT
  // through player.weapon — setting weapon alone still fires the rifle.
  game.activeWeaponDefId = id;
  game.player.fireCd = 0;
  game.player.charge = 0;
  game.player.heat = 0;
}

/** Teleport the first untaken pickup of a kind onto the player (collects it next step). */
export function collectPickup(game, kind) {
  const pickup = game.pickups.find((k) => k.kind === kind && !k.taken);
  if (!pickup) throw new Error(`collectPickup: no live ${kind} pickup`);
  pickup.x = game.player.x;
  pickup.y = game.player.y;
  return pickup;
}

/** Teleport the player (and zero velocity) — used to place them on spikes, plates, exits. */
export function pinPlayer(game, x, y) {
  game.player.x = x;
  game.player.y = y;
  game.player.vx = 0;
  game.player.vy = 0;
}

/** Teleport the player to the level exit rect (pinned overlapping its top edge). */
export function walkToExit(game) {
  // Pinning inside the exit rect embeds the player in the floor when the
  // exit overlaps the floor top (e.g. merchant_refuge): the axis-separated
  // collision then ejects them horizontally instead of letting them exit.
  // Pinning ABOVE the rect fails too — the bot calls this every step, so a
  // falling player is re-pinned to the same height and never descends into
  // the rect. Pin with the feet 10px inside the exit's top edge: the player
  // overlaps the rect on the very first step (no fall needed, so repeated
  // pins are harmless) and never touches the floor.
  pinPlayer(game, game.level.exit.x + 2, game.level.exit.y - game.player.h + 10);
}

/** Kill every spawned enemy without going through combat. */
export function killAll(game) {
  for (const e of game.enemies) e.alive = false;
}

/**
 * Inject an enemy mid-test without reloading the level. Dimensions are the
 * single-owner ENGINE_ENEMY_STATS table (not a copy) — if that table
 * changes, the hp/size assertions in engine-sim.test.mjs catch the drift.
 */

export function injectEnemy(game, kind, x, y, overrides = {}) {
  const dims = ENEMY_DIMS[kind];
  if (!dims) throw new Error(`injectEnemy: unknown kind ${kind}`);
  const enemy = {
    id: 9000 + game.enemies.length,
    kind,
    x, y,
    w: dims.w, h: dims.h,
    vx: 0, vy: 0,
    facing: -1,
    hp: dims.hp, maxHp: dims.hp,
    grounded: false,
    walk: 0,
    fireCd: 0.5,
    hopCd: 0,
    flash: 0,
    alive: true,
    patrolDir: 1,
    squash: 1,
    stun: 0,
    homeX: x, homeY: y,
    isTarget: false,
    aimT: 0,
    lx: x, ly: y,
    phase: 1,
    shieldUp: kind === 'mech',
    ...overrides,
  };
  game.enemies.push(enemy);
  return enemy;
}

/** Wait out the player's invulnerability window (INVULN = 0.85 s). */
export function waitInvuln(game) {
  game.player.invuln = 0;
}
