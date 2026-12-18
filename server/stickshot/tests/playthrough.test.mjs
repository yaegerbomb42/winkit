// tests/playthrough.test.mjs — Worker 1 (diagnosis + core bug fixes).
//
// Full-playthrough coverage the earlier sim tests never drove with REAL
// combat: the live frame()/render loop, grenade fuse detonation, SMG
// ricochet bounce accounting, shielded-mech hit credit, and an end-to-end
// expedition run (start -> clear -> draft -> map -> next room -> merchant ->
// boss -> extraction) played with real bullets, not killAll().
//
// Regression context (2026-11-07): the game was unplayable because render()
// looked a ThemeId up in BIOMES (keyed by biome id) with a nonexistent
// `BIOMES.alley` fallback, so the first frame threw, the rAF loop never
// re-registered, and the canvas froze at boot.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  StickshotGame, STEP, PLAYER_HP,
  ExpeditionLevelAdapter, ExpeditionEngine, ROOM_TEMPLATES,
  newGame, loadArena, flatLevel, step, holdKeys, releaseKeys, aimAt, releaseFire,
  playerSnapshot, aliveEnemies, injectEnemy, walkToExit, setWeapon,
  makeCanvas,
} from './sim-harness.mjs';
import { feelDirector } from '../src/game/feel/FeelDirector.ts';

// ─── Minimal AudioContext (headless has none; browsers have a real one) ──
// GameAudio only creates one on unlock(), and its shoot/noise path needs a
// buffer with getChannelData. This stub exists so frame() can be driven
// headlessly; it is not a stand-in for real browser audio.
class FakeGain {
  constructor() {
    this.gain = {
      value: 0, setValueAtTime() {}, setTargetAtTime() {},
      linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {},
    };
  }
  connect() {}
}
class FakeBuffer {
  constructor(len) { this.length = len; this._ch = [new Float32Array(len), new Float32Array(len)]; }
  getChannelData(i) { return this._ch[i] ?? this._ch[0]; }
  copyToChannel() {}
}
class FakeAudioContext {
  constructor() {
    this.state = 'running'; this.currentTime = 0;
    this.destination = {}; this.sampleRate = 44100;
  }
  createGain() { return new FakeGain(); }
  createDynamicsCompressor() { return { connect() {}, threshold: { value: 0 }, ratio: { value: 0 } }; }
  createBuffer(_ch, len) { return new FakeBuffer(len); }
  createBufferSource() {
    return {
      connect() {}, start() {}, stop() {}, buffer: null, loop: false,
      playbackRate: { value: 1, setValueAtTime() {} },
    };
  }
  createOscillator() {
    return {
      connect() {}, start() {}, stop() {}, type: '',
      frequency: { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
    };
  }
  createBiquadFilter() {
    return {
      connect() {}, type: '', frequency: { value: 0, setValueAtTime() {} },
      Q: { value: 0 }, gain: { value: 0 },
    };
  }
  createDelay() { return { connect() {}, delayTime: { value: 0 } }; }
  createStereoPanner() { return { connect() {}, pan: { value: 0 } }; }
  resume() { return Promise.resolve(); }
  close() { return Promise.resolve(); }
}
globalThis.window.AudioContext = FakeAudioContext;
globalThis.AudioContext = FakeAudioContext;

// ─── Combat bot ────────────────────────────────────────────────────────────
// Nearest-target rifle bot that climbs (ground jump chained into wall kicks)
// and, on boss rooms, kills the shield pylons before engaging the mech.

function pickTarget(game) {
  const p = game.player;
  const alive = aliveEnemies(game);
  const mech = alive.find((e) => e.kind === 'mech');
  const gens = alive.filter((e) => e.kind === 'gen');
  const pool = mech && gens.length > 0 ? gens : alive.filter((e) => e.kind !== 'gen');
  const cands = (pool.length > 0 ? pool : alive).map((e) => ({
    e, d: Math.hypot(e.x + e.w / 2 - (p.x + p.w / 2), e.y + e.h / 2 - (p.y + p.h / 2)),
  }));
  cands.sort((a, b) => a.d - b.d);
  return cands.length > 0 ? { target: cands[0].e, dist: cands[0].d } : null;
}

function botStep(game) {
  const p = game.player;
  const pick = pickTarget(game);
  if (!pick) {
    releaseFire(game);
    releaseKeys(game);
    walkToExit(game);
    return;
  }
  const { target, dist } = pick;
  aimAt(game, target.x + target.w / 2, target.y + target.h / 2);
  const dx = target.x + target.w / 2 - (p.x + p.w / 2);
  const dy = target.y + target.h / 2 - (p.y + p.h / 2);
  let move = 0;
  if (target.kind === 'mech' && dist < 260) move = dx > 0 ? -1 : 1;
  else if (Math.abs(dx) > 60) move = dx > 0 ? 1 : -1;
  if (move !== 0) holdKeys(game, [move > 0 ? 'KeyD' : 'KeyA']);
  else releaseKeys(game);
  const blocked = Math.abs(dx) > 60 || dy < -40;
  if (blocked && (p.grounded || (p.wallDir !== 0 && p.vy > 0))) game.input.jumpQueued = true;
  if (target.kind === 'mech' && dist < 200 && p.grounded) game.input.jumpQueued = true;
}

function loadRunRoom(game, run, node) {
  const level = ExpeditionLevelAdapter.nodeToLevel(node, 'lab');
  const kind = node.category === 'boss' ? 'boss' : node.template.spawns.length > 0 ? 'exterminate' : 'extract';
  const carry = run.playerStateForEngine();
  let exited = false;
  game.loadExpeditionLevel(level, {
    roomName: node.template.name, floor: node.floor, kind,
    hp: carry.hp, maxHp: carry.maxHp, armor: carry.armor, weapon: 'rifle',
    onExit: () => { exited = true; }, onDefeated: () => {},
  });
  if (node.category === 'boss') game.spawnBoss('siege_mech');
  return { kind, get exited() { return exited; } };
}

// ─── 1. The frame/render loop (boot-freeze regression) ─────────────────────

test('playthrough: frame loop runs title -> select -> deploy -> playing without throwing', () => {
  let hudCalls = 0;
  const game = new StickshotGame(makeCanvas(), () => { hudCalls++; });
  try {
    game.start(); // rAF is stubbed headless; frames are driven manually below
    game.resize();
    game.unlock();
    for (let i = 0; i < 120; i++) game.frame(1 / 60);
    assert.equal(game.mode, 'title');
    game.openSelect();
    for (let i = 0; i < 30; i++) game.frame(1 / 60);
    assert.equal(game.mode, 'select');
    game.deploy();
    assert.equal(game.mode, 'playing');
    assert.ok(game.enemies.length > 0, 'campaign mission 1 must spawn enemies');
    holdKeys(game, ['KeyD']);
    game.input.mouseDown = true;
    game.input.mouseX = 400;
    game.input.mouseY = 200;
    for (let i = 0; i < 600; i++) game.frame(1 / 60);
    releaseKeys(game);
    game.input.mouseDown = false;
    assert.ok(['playing', 'won', 'dead'].includes(game.mode), `mode=${game.mode}`);
    assert.ok(game.shotsFired > 0, 'held trigger must have fired during the frames');
    assert.ok(hudCalls > 0, 'hud snapshots must be emitted by the frame loop');
  } finally {
    game.destroy();
  }
});

// ─── 2. Grenade fuse ───────────────────────────────────────────────────────

test('playthrough: grenade fuse detonates mid-air at fuse time, not life expiry', () => {
  const game = newGame();
  try {
    // Tall empty shaft: no wall within reach before the 1.25 s fuse runs out.
    loadArena(game, flatLevel({
      width: 4000, height: 3000,
      platforms: [{ x: 0, y: 2900, w: 4000, h: 100, oneWay: false }],
      spawn: { x: 500, y: 2800 },
    }));
    game.spawnBullet(500, 1700, 0, 0, true, 5, 7, 'grenade');
    const b = game.bullets.find((x) => x.alive && x.blast > 0);
    assert.ok(b, 'a fused grenade round must be in flight');
    assert.equal(b.fuse, 1.25);
    assert.equal(b.blast, 82);
    const decals0 = game.decals.filter((d) => d.alive).length;
    step(game, 60); // 1.0 s: fuse not yet expired
    assert.equal(b.alive, true, 'grenade must still be flying at 1.0 s');
    step(game, 30); // 1.5 s total: past the 1.25 s fuse, before the 2.4 s life
    assert.equal(b.alive, false, 'grenade must have detonated by 1.5 s');
    assert.ok(b.life > 0.5, `death must be the fuse, not life expiry (life left ${b.life.toFixed(2)})`);
    assert.ok(
      game.decals.filter((d) => d.alive).length > decals0,
      'detonation must leave the explosion decal',
    );
  } finally {
    game.destroy();
  }
});

test('playthrough: grenade airburst damages an enemy inside the blast radius', () => {
  const game = newGame();
  try {
    loadArena(game, flatLevel({
      width: 4000, height: 3000,
      platforms: [{ x: 0, y: 2900, w: 4000, h: 100, oneWay: false }],
      spawn: { x: 500, y: 2800 },
    }));
    // Walker grounded on the floor; the round falls 60 px to its side so it
    // never touches the walker, and the 1.25 s fuse expires beside it.
    // (The walker is pinned: its patrol walk would otherwise wander it out
    // of the blast radius before the fuse runs out.)
    const e = injectEnemy(game, 'walker', 500, 2858);
    game.spawnBullet(e.x + 60, e.y - 1151, 0, 0, true, 5, 7, 'grenade');
    const hp0 = e.hp;
    for (let i = 0; i < 90; i++) {
      e.x = 500; e.y = 2858; e.vx = 0; e.vy = 0;
      step(game);
    }
    assert.ok(e.hp < hp0, `airburst must damage the walker (hp ${hp0} -> ${e.hp})`);
  } finally {
    game.destroy();
  }
});

// ─── 3. SMG ricochet accounting ────────────────────────────────────────────

test('playthrough: damaging an enemy spawns a live floating damage number', () => {
  const game = newGame();
  try {
    loadArena(game, flatLevel());
    const e = injectEnemy(game, 'walker', 500, 558);
    step(game, 5);
    feelDirector.reset();
    aimAt(game, e.x + e.w / 2, e.y + e.h / 2);
    let shown = false;
    for (let i = 0; i < 120 && !shown; i++) {
      step(game);
      if (feelDirector.getDamageNumbers().length > 0) shown = true;
    }
    assert.ok(shown, 'a hit must spawn a floating damage number');
    assert.ok(
      feelDirector.getDamageNumbers().some((n) => n.amount > 0),
      'damage number must carry the damage dealt',
    );
  } finally {
    game.destroy();
  }
});

test('playthrough: one SMG wall hit costs exactly one bounce at every angle', () => {
  const game = newGame();
  try {
    loadArena(game, flatLevel({ platforms: [
      { x: 0, y: 656, w: 1280, h: 64, oneWay: false },
      { x: 600, y: 200, w: 24, h: 456, oneWay: false },
      { x: -32, y: 0, w: 32, h: 720, oneWay: false },
      { x: 1280, y: 0, w: 32, h: 720, oneWay: false },
      { x: 0, y: -32, w: 1280, h: 32, oneWay: false },
    ] }));
    for (const thetaDeg of [0, 5, 10, 20, 30, 45]) {
      const th = (thetaDeg * Math.PI) / 180;
      game.spawnBullet(150, 600, Math.cos(th) * 980, Math.sin(th) * 980, true, 2.4, 1, 'smg');
      const b = game.bullets.find((x) => x.alive);
      assert.ok(b, `theta=${thetaDeg}: bullet must spawn`);
      let lastB = b.bounces;
      let inImpact = false;
      let cur = 0;
      const costs = [];
      for (let i = 0; i < 240 && b.alive; i++) {
        step(game);
        if (b.bounces < lastB) { cur += lastB - b.bounces; inImpact = true; }
        else if (inImpact) { costs.push(cur); cur = 0; inImpact = false; }
        lastB = b.bounces;
      }
      if (inImpact) costs.push(cur);
      assert.ok(costs.length > 0, `theta=${thetaDeg}: the round must hit something`);
      for (const c of costs) assert.equal(c, 1, `theta=${thetaDeg}: one impact must cost 1 bounce, cost ${c} in [${costs.join(',')}]`);
    }
  } finally {
    game.destroy();
  }
});

// ─── 4. Shielded mech hit credit ───────────────────────────────────────────

test('playthrough: hits blocked by the mech shield count as neither hits nor headshots', () => {
  const game = newGame();
  try {
    loadArena(game, flatLevel());
    const mech = injectEnemy(game, 'mech', 500, 558, { shieldUp: true });
    const gen = injectEnemy(game, 'gen', 700, 620);
    step(game, 5);
    assert.equal(mech.shieldUp, true, 'shield must be up while a pylon lives');
    const h0 = game.shotsHit, hs0 = game.headshots, hp0 = mech.hp;
    aimAt(game, mech.x + mech.w / 2, mech.y + mech.h * 0.3);
    step(game, 30);
    releaseFire(game);
    assert.equal(game.shotsHit, h0, `blocked shots must not count as hits (Δ=${game.shotsHit - h0})`);
    assert.equal(game.headshots, hs0, `blocked shots must not count as headshots (Δ=${game.headshots - hs0})`);
    assert.equal(mech.hp, hp0, 'blocked shots must deal no damage');
    // Pylons down: the same shots must count again.
    gen.alive = false;
    step(game, 5);
    assert.equal(mech.shieldUp, false, 'shield must drop when the pylons die');
    const h1 = game.shotsHit;
    aimAt(game, mech.x + mech.w / 2, mech.y + mech.h * 0.3);
    step(game, 30);
    releaseFire(game);
    assert.ok(game.shotsHit > h1, 'unshielded hits must count again');
    assert.ok(mech.hp < hp0, 'unshielded hits must deal damage');
  } finally {
    game.destroy();
  }
});

// ─── 5. Merchant interstitial ──────────────────────────────────────────────

test('playthrough: merchant room pauses for the shop and resumes into play', () => {
  const game = newGame();
  const run = new ExpeditionEngine();
  run.startRun(4242, 'rifle');
  try {
    const merchant = Object.values(run.run.graph.nodes).find((n) => n.category === 'merchant');
    assert.ok(merchant, 'seed 4242 graph must have a merchant node');
    const loaded = loadRunRoom(game, run, merchant);
    game.pauseForInterstitial();
    assert.equal(game.mode, 'paused');
    game.resumeExpedition();
    assert.equal(game.mode, 'playing');
    walkToExit(game);
    let left = false;
    for (let i = 0; i < 120; i++) { step(game); if (loaded.exited) { left = true; break; } }
    assert.equal(left, true, 'player must be able to leave the merchant room');
  } finally {
    game.destroy();
  }
});

// ─── 6. Full expedition run with real combat ───────────────────────────────

test('playthrough: start -> clear -> draft -> map -> rooms -> boss -> extraction with real fire', () => {
  const game = newGame();
  const run = new ExpeditionEngine();
  run.startRun(777, 'rifle');
  let roomsCleared = 0;
  let draftsTaken = 0;
  let bossExited = false;
  try {
    let node = run.getCurrentRoom();
    assert.ok(node, 'run must start on a node');
    assert.equal(node.category, 'start');
    for (let room = 0; room < 8 && node; room++) {
      const loaded = loadRunRoom(game, run, node);
      assert.equal(game.mode, 'playing', `room ${room} (${node.template.name}) must start playing`);
      let t = 0;
      for (; t < 60 * 150 && !loaded.exited && game.mode === 'playing'; t++) {
        botStep(game);
        step(game);
        if (game.player.hp <= 0) break;
      }
      releaseFire(game);
      releaseKeys(game);
      assert.equal(loaded.exited, true, `room ${room} (${node.template.name}) must be exited by real play, t=${t} mode=${game.mode} hp=${game.player.hp} kills=${game.kills}`);
      roomsCleared++;
      if (node.category === 'boss') bossExited = true;
      const st = game.getExpeditionPlayerState();
      run.syncFromEnginePlayer(st.hp, st.maxHp, st.armor);
      const cleared = run.onRoomCleared();
      if (cleared.draftAvailable && run.run.draftOptions) {
        run.selectDraftAugmentation(run.run.draftOptions[0].id);
        draftsTaken++;
      }
      const exits = run.getAvailableExits();
      if (!exits.length) break;
      node = run.moveToNextRoom(exits[0].id);
    }
    assert.ok(roomsCleared >= 5, `must clear at least 5 rooms, cleared ${roomsCleared}`);
    assert.equal(bossExited, true, 'the run must reach and clear the boss room');
    assert.ok(draftsTaken >= 1, `at least one draft must be taken, took ${draftsTaken}`);
    assert.ok(Object.keys(run.run.activeAugmentations).length >= 1, 'drafted augment must be installed');
    const banked = run.extractRun();
    assert.equal(run.run.status, 'extracted');
    assert.ok(banked.credits >= 0 && banked.research >= 0, 'extraction must bank the run earnings');
  } finally {
    game.destroy();
  }
});
