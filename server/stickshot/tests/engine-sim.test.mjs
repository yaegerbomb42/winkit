// tests/engine-sim.test.mjs — Wave 0.6 coverage for the live engine sim.
//
// Drives the real StickshotGame headlessly through tests/sim-harness.mjs:
// simPlayer (run/jump/coyote/wall/dash/slide/drop-through/movers),
// simBullets (all 5 weapons, headshots, bounce, pierce, blast),
// simEnemies (all 11 kinds, shield block, mech phases, separation),
// spikes, plates/gates, pickups, hostages, cores, waves, exits, pits.
//
// Conventions:
//   * One fresh game per test; track(t, game) destroys it afterwards.
//   * Enemy fire timing is Math.random()-seeded in the engine, so tests
//     assert eventual outcomes via stepUntil(), never exact fire times.
//   * sim() is TS-private only; calling it at runtime is the same seam
//     tests/expedition-flow.test.mjs uses.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  STEP,
  PLAYER_HP,
  MAX_RUN,
  INVULN,
  OVERDRIVE_TIME,
  newGame,
  track,
  flatLevel,
  wall,
  loadArena,
  step,
  stepUntil,
  holdKeys,
  releaseKeys,
  pressJump,
  pressDash,
  holdFire,
  releaseFire,
  aimAt,
  fireOnceAt,
  playerSnapshot,
  enemyByKind,
  aliveEnemies,
  aliveBullets,
  enemyBullets,
  playerBullets,
  setWeapon,
  collectPickup,
  pinPlayer,
  walkToExit,
  killAll,
  injectEnemy,
  waitInvuln,
} from './sim-harness.mjs';

/** Fresh game + flat arena loaded and playing. */
function arena(t, levelOverrides = {}, arenaOpts = {}) {
  const game = track(t, newGame());
  const loaded = loadArena(game, flatLevel(levelOverrides), arenaOpts);
  return { game, loaded };
}

/** Settle the player onto the floor (spawn is 0 px above it, so it lands). */
function settle(game, n = 5) {
  step(game, n);
  assert.equal(game.player.grounded, true, 'player should be grounded after settling');
}

// ─── simPlayer: running ────────────────────────────────────────────────────

test('simPlayer: running right accelerates toward MAX_RUN and friction stops it', (t) => {
  const { game } = arena(t);
  settle(game);
  const x0 = game.player.x;
  holdKeys(game, ['KeyD']);
  step(game, 60);
  releaseKeys(game);
  assert.ok(game.player.vx > MAX_RUN * 0.85, `vx should approach MAX_RUN, got ${game.player.vx}`);
  assert.ok(game.player.x - x0 > 200, `player should have run right, dx=${game.player.x - x0}`);
  assert.equal(game.player.facing, 1);
  step(game, 60);
  assert.ok(Math.abs(game.player.vx) < 5, `friction should stop the player, vx=${game.player.vx}`);
});

test('simPlayer: running left mirrors right (facing flips, vx negative)', (t) => {
  // Spawn mid-arena: running left from x=100 hits the wall in ~0.3 s.
  const { game } = arena(t, { spawn: { x: 600, y: 610 } });
  settle(game);
  holdKeys(game, ['KeyA']);
  step(game, 60);
  releaseKeys(game);
  assert.ok(game.player.vx < -MAX_RUN * 0.85, `vx should approach -MAX_RUN, got ${game.player.vx}`);
  assert.equal(game.player.facing, -1);
});

test('simPlayer: full jump rises then lands back on the floor', (t) => {
  const { game } = arena(t);
  settle(game);
  const y0 = game.player.y;
  holdKeys(game, ['Space']);
  pressJump(game);
  step(game, 20);
  assert.ok(game.player.y < y0 - 50, `jump should rise, y=${game.player.y} vs ${y0}`);
  assert.equal(game.player.grounded, false);
  releaseKeys(game);
  assert.ok(stepUntil(game, () => game.player.grounded, 120), 'player should land again');
  assert.ok(Math.abs(game.player.y - y0) < 2, `player should land at spawn height, y=${game.player.y}`);
});

test('simPlayer: coyote time lets you jump just after running off a ledge', (t) => {
  const { game } = arena(t, {
    platforms: [
      { x: 0, y: 656, w: 400, h: 64, oneWay: false },
      { x: 500, y: 656, w: 780, h: 64, oneWay: false },
      { x: -32, y: 0, w: 32, h: 720, oneWay: false },
      { x: 1280, y: 0, w: 32, h: 720, oneWay: false },
      { x: 0, y: -32, w: 1280, h: 32, oneWay: false },
    ],
  });
  settle(game);
  holdKeys(game, ['KeyD']);
  assert.ok(stepUntil(game, () => !game.player.grounded, 120), 'player should run off the ledge');
  pressJump(game);
  step(game, 2);
  releaseKeys(game);
  assert.ok(game.player.vy < -500, `coyote jump should launch upward, vy=${game.player.vy}`);
});

test('simPlayer: wall slide caps the fall, wall jump kicks away from the wall', (t) => {
  const { game } = arena(t, {
    platforms: [
      { x: 0, y: 656, w: 1280, h: 64, oneWay: false },
      { x: -32, y: 0, w: 32, h: 720, oneWay: false },
      { x: 1280, y: 0, w: 32, h: 720, oneWay: false },
      { x: 0, y: -32, w: 1280, h: 32, oneWay: false },
      wall(600, 200, 32, 456),
    ],
  });
  // Pin the player against the wall's left face, already falling fast.
  pinPlayer(game, 577, 400);
  game.player.vy = 500;
  holdKeys(game, ['KeyD']);
  step(game, 3);
  assert.equal(game.player.wallSlide, true, 'player should be wall sliding');
  assert.ok(game.player.vy <= 310, `wall slide should cap fall speed, vy=${game.player.vy}`);
  pressJump(game);
  step(game, 2);
  releaseKeys(game);
  assert.ok(game.player.vx < -200, `wall jump should kick left, vx=${game.player.vx}`);
  assert.ok(game.player.vy < -500, `wall jump should launch up, vy=${game.player.vy}`);
});

test('simPlayer: air dash fires at DASH_SPEED and starts the cooldown', (t) => {
  const { game } = arena(t);
  pinPlayer(game, 400, 400);
  game.player.vy = 0;
  pressDash(game);
  step(game, 2);
  assert.ok(game.player.vx > 700, `dash should hit dash speed, vx=${game.player.vx}`);
  assert.ok(game.player.dash > 0, 'dash timer should be running');
  assert.ok(game.player.dashCd > 0.4, `dash cooldown should be set, dashCd=${game.player.dashCd}`);
});

test('simPlayer: ground dash becomes a low slide, jump cancels it keeping speed', (t) => {
  const { game } = arena(t);
  settle(game);
  pressDash(game);
  step(game);
  assert.ok(game.player.slide > 0, 'dash on the ground should start a slide');
  assert.equal(game.player.h, 26, 'slide hitbox should be low');
  assert.ok(game.player.vx > 500, `slide should be fast, vx=${game.player.vx}`);
  pressJump(game);
  step(game, 2);
  assert.equal(game.player.slide, 0, 'jump should cancel the slide');
  assert.equal(game.player.h, 46, 'hitbox should restore after the slide cancel');
  assert.ok(game.player.vy < -500, `slide-cancel jump should launch up, vy=${game.player.vy}`);
});

test('simPlayer: jump + down drops through a one-way platform', (t) => {
  const { game } = arena(t, {
    platforms: [
      { x: 0, y: 656, w: 1280, h: 64, oneWay: false },
      { x: -32, y: 0, w: 32, h: 720, oneWay: false },
      { x: 1280, y: 0, w: 32, h: 720, oneWay: false },
      { x: 0, y: -32, w: 1280, h: 32, oneWay: false },
      { x: 200, y: 500, w: 400, h: 18, oneWay: true },
    ],
    spawn: { x: 300, y: 454 },
  });
  settle(game);
  assert.equal(game.player.y, 454, 'player should start standing on the one-way platform');
  holdKeys(game, ['KeyS']);
  pressJump(game);
  step(game, 15);
  releaseKeys(game);
  assert.ok(game.player.y > 540, `player should have dropped through, y=${game.player.y}`);
  assert.ok(stepUntil(game, () => game.player.grounded, 60), 'player should land on the floor');
  assert.ok(Math.abs(game.player.y - 610) < 2, `player should land on the floor, y=${game.player.y}`);
});

test('simPlayer: moving platform carries a standing player with it', (t) => {
  const mover = { x: 300, y: 600, w: 120, h: 18, oneWay: false, moving: { ax: 60, ay: 0, period: 2, phase: 0 } };
  const { game } = arena(t, {
    platforms: [
      { x: 0, y: 656, w: 1280, h: 64, oneWay: false },
      { x: -32, y: 0, w: 32, h: 720, oneWay: false },
      { x: 1280, y: 0, w: 32, h: 720, oneWay: false },
      { x: 0, y: -32, w: 1280, h: 32, oneWay: false },
      mover,
    ],
    spawn: { x: 330, y: 554 },
  });
  settle(game);
  const px0 = game.player.x;
  step(game, 25);
  const platformDx = mover.x - 300;
  const playerDx = game.player.x - px0;
  assert.ok(platformDx > 40, `mover should have moved right, dx=${platformDx}`);
  assert.ok(playerDx > 30, `player should be carried right, dx=${playerDx}`);
  assert.ok(Math.abs(playerDx - platformDx) < 25, 'player should track the platform');
});

test('simPlayer: falling below the world kills the player (pit)', (t) => {
  const { game, loaded } = arena(t);
  settle(game);
  pinPlayer(game, 400, 810);
  step(game);
  assert.equal(game.player.hp, 0);
  assert.equal(game.mode, 'dead');
  assert.equal(loaded.defeated, false, 'die() itself does not fire onDefeated (retry() does)');
});

// ─── Determinism ───────────────────────────────────────────────────────────

test('sim: a player-only run is deterministic across two fresh games', (t) => {
  const run = () => {
    const game = track(t, newGame());
    loadArena(game, flatLevel());
    step(game, 5);
    holdKeys(game, ['KeyD']);
    step(game, 30);
    pressJump(game);
    step(game, 30);
    releaseKeys(game);
    step(game, 25);
    return playerSnapshot(game);
  };
  assert.deepEqual(run(), run(), 'identical inputs should give identical player state');
});

// ─── simBullets: player weapons ────────────────────────────────────────────

test('simBullets: rifle body shot deals 3 damage to a brute', (t) => {
  const { game } = arena(t, { enemySpawns: [{ kind: 'brute', x: 400, y: 598 }] });
  settle(game);
  const brute = enemyByKind(game, 'brute');
  holdFire(game);
  step(game);
  releaseFire(game);
  assert.equal(game.shotsFired, 1, 'one trigger pull should fire one rifle round');
  assert.ok(stepUntil(game, () => brute.hp < 10, 60), 'rifle round should reach the brute');
  assert.equal(brute.hp, 7, 'rifle body hit should deal exactly 3 damage');
  assert.equal(game.shotsHit, 1);
});

test('simBullets: rifle headshot on a walker doubles damage and counts', (t) => {
  const { game } = arena(t, { enemySpawns: [{ kind: 'walker', x: 260, y: 614 }] });
  settle(game);
  const walker = enemyByKind(game, 'walker');
  // Aim at the walker's head (top 30% of its 42 px body).
  fireOnceAt(game, walker.x + walker.w / 2, walker.y + 8);
  assert.ok(stepUntil(game, () => !walker.alive, 60), 'headshot should kill the 2 HP walker');
  assert.equal(game.headshots, 1, 'the killing shot should count as a headshot');
  assert.equal(game.kills, 1);
});

test('simBullets: shotgun fires 7 pellets and kills a close brute', (t) => {
  const { game } = arena(t, { enemySpawns: [{ kind: 'brute', x: 250, y: 598 }] });
  settle(game);
  setWeapon(game, 'shotgun');
  const brute = enemyByKind(game, 'brute');
  holdFire(game);
  step(game);
  releaseFire(game);
  assert.equal(game.shotsFired, 7, 'one shotgun blast should fire 7 pellets');
  assert.equal(playerBullets(game).length, 7, 'all 7 pellets should be live after one step');
  assert.ok(stepUntil(game, () => !brute.alive, 40), 'close-range blast should kill the brute');
  assert.equal(game.kills, 1);
});

test('simBullets: SMG round bounces off a wall and reverses', (t) => {
  const { game } = arena(t, {
    platforms: [
      { x: 0, y: 656, w: 1280, h: 64, oneWay: false },
      { x: -32, y: 0, w: 32, h: 720, oneWay: false },
      { x: 1280, y: 0, w: 32, h: 720, oneWay: false },
      { x: 0, y: -32, w: 1280, h: 32, oneWay: false },
      wall(400, 500, 32, 156),
    ],
  });
  settle(game);
  setWeapon(game, 'smg');
  holdFire(game);
  step(game);
  releaseFire(game);
  const bullet = playerBullets(game)[0];
  assert.ok(bullet, 'SMG should have fired');
  assert.equal(bullet.bounces, 3, 'SMG round starts with 3 bounces');
  assert.ok(stepUntil(game, () => bullet.bounces < 3, 60), 'round should bounce off the wall');
  // Fixed (2026-11-07): one wall hit costs exactly one bounce. The old
  // code reused the pre-bounce sx/sy for the remaining substeps, so the
  // round re-entered the wall and burned a second bounce (and flipped vx
  // back right) on the same impact.
  assert.equal(bullet.bounces, 2, 'one wall hit should spend exactly 1 bounce');
  assert.ok(bullet.vx < 0, `vx should reverse after the bounce, vx=${bullet.vx}`);
  assert.equal(bullet.alive, true, 'round should survive its first bounce');
});

test('simBullets: charged rail pierces a wall and deals 9 damage', (t) => {
  const { game } = arena(t, {
    platforms: [
      { x: 0, y: 656, w: 1280, h: 64, oneWay: false },
      { x: -32, y: 0, w: 32, h: 720, oneWay: false },
      { x: 1280, y: 0, w: 32, h: 720, oneWay: false },
      { x: 0, y: -32, w: 1280, h: 32, oneWay: false },
      wall(300, 500, 32, 156),
    ],
    enemySpawns: [{ kind: 'brute', x: 500, y: 598 }],
  });
  settle(game);
  setWeapon(game, 'rail');
  const brute = enemyByKind(game, 'brute');
  // Rail needs 0.42 s of held fire to charge; holding the trigger early
  // must not spend a shot.
  holdFire(game);
  step(game, 10);
  assert.equal(playerBullets(game).length, 0, 'rail should not fire before the charge completes');
  assert.ok(stepUntil(game, () => brute.hp < 10, 60), 'charged rail should reach the brute');
  releaseFire(game);
  assert.equal(brute.hp, 1, 'rail body hit should deal exactly 9 damage through the wall');
});

test('simBullets: grenade fuse expiry detonates the round', (t) => {
  // Brute parked far away so nothing can impact-detonate the grenade.
  const { game } = arena(t, { enemySpawns: [{ kind: 'brute', x: 600, y: 598 }] });
  settle(game);
  setWeapon(game, 'grenade');
  const brute = enemyByKind(game, 'brute');
  aimAt(game, game.player.x + 10, game.player.y - 200);
  step(game);
  releaseFire(game);
  const grenade = playerBullets(game)[0];
  assert.ok(grenade, 'grenade should have fired');
  assert.equal(grenade.blast, 82, 'grenade should carry its blast radius');
  step(game, 60); // 1.0 s: fuse (1.25 s) not yet expired
  assert.equal(grenade.alive, true, 'grenade should still be live before the fuse expires');
  // Fixed (2026-11-07): the fuse check `fuse > 0 && fuse <= 0` could never
  // be true, so the round never airburst. It must detonate at the fuse.
  assert.ok(stepUntil(game, () => !grenade.alive, 30), 'round should detonate when the fuse expires');
  assert.ok(grenade.life > 0, 'detonation must be the fuse, not life expiry');
  assert.equal(brute.hp, 10, 'distant brute should be unharmed');
});

test('simBullets: grenade detonates on enemy impact and blasts the brute', (t) => {
  const { game } = arena(t, { enemySpawns: [{ kind: 'brute', x: 140, y: 598 }] });
  settle(game);
  setWeapon(game, 'grenade');
  const brute = enemyByKind(game, 'brute');
  // Lob straight up; the brute walks into the falling round.
  aimAt(game, game.player.x + 10, game.player.y - 200);
  step(game);
  releaseFire(game);
  const grenade = playerBullets(game)[0];
  assert.ok(grenade, 'grenade should have fired');
  assert.ok(stepUntil(game, () => brute.hp < 10, 120), 'impact should blast the brute');
  assert.equal(grenade.alive, false, 'grenade should be spent after the blast');
});

test('simBullets: enemy bullet hurts the player on contact', (t) => {
  const { game } = arena(t, { enemySpawns: [{ kind: 'shooter', x: 350, y: 612 }] });
  settle(game);
  assert.ok(stepUntil(game, () => enemyBullets(game).length > 0, 150), 'shooter should fire');
  assert.ok(stepUntil(game, () => game.player.hp < PLAYER_HP, 300), 'enemy round should hit the player');
  assert.equal(game.player.hp, PLAYER_HP - 1, 'one enemy round should deal exactly 1 damage');
  assert.ok(game.player.invuln > 0, 'hit should grant invulnerability frames');
});

// ─── simEnemies: walkers / jumpers / drones / turrets ─────────────────────

test('simEnemies: walker patrols at 70 when the player is out of sight', (t) => {
  const { game } = arena(t);
  settle(game);
  const walker = injectEnemy(game, 'walker', 800, 614, { patrolDir: 1 });
  step(game);
  assert.equal(walker.vx, 70, 'unseeing walker should patrol at 70 px/s');
  const x0 = walker.x;
  step(game, 30);
  assert.ok(walker.x > x0 + 20, 'walker should have patrolled right');
});

test('simEnemies: walker chases the player at 110 once seen', (t) => {
  const { game } = arena(t);
  settle(game);
  const walker = injectEnemy(game, 'walker', 400, 614);
  step(game);
  assert.equal(walker.vx, -110, 'seeing walker should chase left toward the player');
  assert.equal(walker.facing, -1);
});

test('simEnemies: walker turns around at a wall while patrolling', (t) => {
  const { game } = arena(t);
  settle(game);
  const walker = injectEnemy(game, 'walker', 1200, 614, { patrolDir: 1 });
  assert.ok(stepUntil(game, () => walker.patrolDir === -1, 180), 'walker should turn at the wall');
  assert.equal(walker.vx, -70, 'walker should patrol back left after turning');
});

test('simEnemies: walker touching the player deals contact damage once per invuln window', (t) => {
  const { game } = arena(t);
  settle(game);
  injectEnemy(game, 'walker', 160, 614);
  assert.ok(stepUntil(game, () => game.player.hp < PLAYER_HP, 120), 'walker should reach and hit the player');
  assert.equal(game.player.hp, PLAYER_HP - 1);
  assert.ok(game.player.invuln > 0, 'contact should grant invulnerability frames');
});

test('simEnemies: jumper hops when grounded and its hop cooldown resets', (t) => {
  const { game } = arena(t);
  settle(game);
  const jumper = injectEnemy(game, 'jumper', 400, 620, { hopCd: 0 });
  step(game, 3);
  assert.ok(jumper.vy < -500, `jumper should hop upward, vy=${jumper.vy}`);
  assert.equal(jumper.grounded, false);
  assert.ok(jumper.hopCd > 0.5, `hop should set the cooldown, hopCd=${jumper.hopCd}`);
});

test('simEnemies: drone hovers around home height and never falls', (t) => {
  const { game } = arena(t);
  settle(game);
  const drone = injectEnemy(game, 'drone', 400, 300);
  step(game, 60);
  assert.equal(drone.vy, 0, 'drone should have no vertical velocity');
  assert.ok(Math.abs(drone.y - 300) < 20, `drone should hover near homeY, y=${drone.y}`);
  assert.notEqual(drone.x, 400, 'drone should drift horizontally');
});

test('simEnemies: turret stays planted and shoots the player in range', (t) => {
  const { game } = arena(t);
  settle(game);
  const turret = injectEnemy(game, 'turret', 400, 626, { fireCd: 0.5 });
  step(game, 30);
  assert.equal(turret.vx, 0, 'turret should never move');
  assert.equal(turret.x, 400, 'turret should stay planted');
  assert.ok(stepUntil(game, () => enemyBullets(game).length > 0, 120), 'turret should fire');
});

test('simEnemies: gunner fires a three-round spread', (t) => {
  const { game } = arena(t);
  settle(game);
  injectEnemy(game, 'gunner', 400, 610, { fireCd: 0.5 });
  assert.ok(stepUntil(game, () => enemyBullets(game).length >= 3, 150), 'gunner volley should be 3 rounds');
});

test('simEnemies: sniper tracks the player with its laser, then fires', (t) => {
  const { game } = arena(t);
  settle(game);
  const sniper = injectEnemy(game, 'sniper', 500, 612, { fireCd: 0.5 });
  step(game, 30);
  assert.ok(sniper.aimT > 0.4, `sniper should charge its aim, aimT=${sniper.aimT}`);
  assert.ok(sniper.lx < 400, `laser should track toward the player, lx=${sniper.lx}`);
  assert.ok(stepUntil(game, () => enemyBullets(game).length > 0, 150), 'sniper should fire after lock');
});

test('simEnemies: brute runs at 90 when seen and shoots under 460 px', (t) => {
  const { game } = arena(t);
  settle(game);
  const brute = injectEnemy(game, 'brute', 400, 598, { fireCd: 0.5 });
  step(game);
  assert.equal(brute.vx, -90, 'seeing brute should charge left at 90 px/s toward the player');
  assert.ok(stepUntil(game, () => enemyBullets(game).length > 0, 150), 'brute should shoot in range');
});

test('simEnemies: shield blocks a rear shot but dies to a frontal one', (t) => {
  // Rear shot: shield faces away from the player (patrolling right, player
  // 600 px left, out of sight) — bullet direction matches shield facing.
  const rear = arena(t);
  settle(rear.game);
  const shieldRear = injectEnemy(rear.game, 'shield', 700, 610, { patrolDir: 1, facing: 1, fireCd: 99 });
  holdFire(rear.game);
  step(rear.game);
  releaseFire(rear.game);
  assert.ok(stepUntil(rear.game, () => playerBullets(rear.game).length === 0, 90), 'round should reach the shield');
  assert.equal(shieldRear.hp, 3, 'blocked rear shot should deal no damage');
  assert.equal(rear.game.shotsHit, 0, 'blocked shot should not count as a hit');

  // Frontal shot: shield sees the player and faces it — the round lands.
  const front = arena(t);
  settle(front.game);
  const shieldFront = injectEnemy(front.game, 'shield', 300, 610, { fireCd: 99 });
  holdFire(front.game);
  step(front.game);
  releaseFire(front.game);
  assert.ok(stepUntil(front.game, () => !shieldFront.alive, 60), 'frontal rifle shot should kill the shield');
  assert.equal(front.game.kills, 1);
});

test('simEnemies: generator pylon holds station and hovers in place', (t) => {
  const { game } = arena(t);
  settle(game);
  const gen = injectEnemy(game, 'gen', 800, 620);
  step(game, 60);
  assert.equal(gen.x, 800, 'pylon should never move horizontally');
  assert.ok(Math.abs(gen.y - 620) <= 3.5, `pylon should hover within 3 px, y=${gen.y}`);
});

test('simEnemies: overlapping enemies are pushed apart by separation', (t) => {
  const { game } = arena(t);
  settle(game);
  const a = injectEnemy(game, 'walker', 400, 614);
  const b = injectEnemy(game, 'walker', 400, 614);
  step(game);
  assert.ok(Math.abs(a.vx - b.vx) >= 80, `separation should split velocities, ${a.vx} vs ${b.vx}`);
});

// ─── simEnemies: mech boss ─────────────────────────────────────────────────

test('simEnemies: mech barrier eats rifle fire while a generator lives', (t) => {
  const { game } = arena(t);
  settle(game);
  const mech = injectEnemy(game, 'mech', 600, 558, { fireCd: 99 });
  injectEnemy(game, 'gen', 800, 620, { fireCd: 99 });
  step(game, 2);
  assert.equal(mech.shieldUp, true, 'mech shield should be up with a live generator');
  fireOnceAt(game, mech.x + mech.w / 2, mech.y + 42);
  assert.ok(stepUntil(game, () => playerBullets(game).length === 0, 90), 'round should reach the mech');
  assert.equal(mech.hp, 64, 'shielded mech should take no damage');
  // Fixed (2026-11-07): the hit used to count (shotsHit incremented in
  // hitEnemyWithBullet before damageEnemy ate the damage on the shield),
  // so blocked shots inflated accuracy and headshot totals. The barrier
  // blocks damage and the hit itself.
  assert.equal(game.shotsHit, 0, 'shielded hit should not count as a hit');
});

test('simEnemies: killing the generator drops the shield and the mech takes damage', (t) => {
  const { game } = arena(t);
  settle(game);
  const mech = injectEnemy(game, 'mech', 600, 558, { fireCd: 99 });
  // Pylon floats above the mech so rifle rounds arc over the mech's body
  // to reach it (a ground-level pylon behind the mech would eat the shots
  // meant for the mech, and vice versa).
  const gen = injectEnemy(game, 'gen', 800, 400, { fireCd: 99 });
  // Three rifle body shots (3 dmg each) kill the 9 HP pylon.
  for (let i = 0; i < 3; i++) {
    fireOnceAt(game, gen.x + gen.w / 2, gen.y + gen.h / 2);
    assert.ok(stepUntil(game, () => playerBullets(game).length === 0, 90), 'round should reach the pylon');
  }
  assert.equal(gen.alive, false, 'pylon should be dead after 3 rifle hits');
  step(game, 2);
  assert.equal(mech.shieldUp, false, 'mech shield should drop with the last pylon');
  fireOnceAt(game, mech.x + mech.w / 2, mech.y + 42);
  assert.ok(stepUntil(game, () => playerBullets(game).length === 0, 90), 'round should reach the mech');
  assert.equal(mech.hp, 61, 'unshielded mech should take 3 rifle damage');
  assert.equal(game.shotsHit, 4, '3 pylon hits + 1 mech hit should count');
});

test('simEnemies: mech phase follows HP fraction (64 -> 20 HP is phase 3)', (t) => {
  const { game } = arena(t);
  settle(game);
  const mech = injectEnemy(game, 'mech', 600, 558, { fireCd: 99 });
  mech.hp = 20;
  step(game, 2);
  assert.equal(mech.phase, 3, 'mech at 20/64 HP should be in phase 3');
});

test('simEnemies: unshielded phase-1 mech fires a 3-missile volley', (t) => {
  const { game } = arena(t);
  settle(game);
  const mech = injectEnemy(game, 'mech', 600, 558, { fireCd: 0 });
  step(game, 2);
  assert.ok(
    stepUntil(game, () => game.bullets.filter((b) => b.alive && b.kind === 'missile').length >= 3, 30),
    'mech should volley at least 3 missiles',
  );
});

test('simEnemies: mech stomp triggers up close and throws shockwave rounds', (t) => {
  const { game } = arena(t);
  settle(game);
  const mech = injectEnemy(game, 'mech', 600, 558, { fireCd: 99, hopCd: 0 });
  pinPlayer(game, 450, 610);
  step(game, 3);
  assert.ok(mech.hopCd > 1.5, `stomp should set the hop cooldown, hopCd=${mech.hopCd}`);
  assert.ok(mech.vy < 0, 'stomp should launch the mech upward');
  assert.ok(enemyBullets(game).length >= 4, 'stomp should throw shockwave rounds');
});

// ─── Spikes ────────────────────────────────────────────────────────────────

test('spikes: standing on spikes deals 1 damage with knockback', (t) => {
  const { game } = arena(t, { spikes: [{ x: 300, y: 616, w: 120, h: 40 }] });
  settle(game);
  pinPlayer(game, 320, 610);
  step(game);
  assert.equal(game.player.hp, PLAYER_HP - 1, 'spike contact should deal exactly 1 damage');
  assert.equal(game.player.vx, -220, 'spike knockback should push left (player left of spike center)');
  assert.equal(game.player.vy, -240, 'spike knockback should pop the player up');
  assert.ok(game.player.invuln > 0, 'spike hit should grant invulnerability frames');
});

test('spikes: invulnerability gates repeat hits while standing on spikes', (t) => {
  const { game } = arena(t, { spikes: [{ x: 300, y: 616, w: 120, h: 40 }] });
  settle(game);
  pinPlayer(game, 320, 610);
  step(game);
  assert.equal(game.player.hp, PLAYER_HP - 1);
  for (let i = 0; i < 30; i++) {
    pinPlayer(game, 320, 610);
    step(game);
  }
  assert.equal(game.player.hp, PLAYER_HP - 1, 'no second hit should land inside the invuln window');
  waitInvuln(game);
  pinPlayer(game, 320, 610);
  step(game);
  assert.equal(game.player.hp, PLAYER_HP - 2, 'a hit should land once invulnerability lapses');
});

test('spikes: an armor plate eats the spike hit instead of health', (t) => {
  const { game } = arena(t, { spikes: [{ x: 300, y: 616, w: 120, h: 40 }] }, { armor: 1 });
  settle(game);
  assert.equal(game.player.armor, 1);
  pinPlayer(game, 320, 610);
  step(game);
  assert.equal(game.player.hp, PLAYER_HP, 'armor should absorb the spike hit');
  assert.equal(game.player.armor, 0, 'the plate should be spent');
});

// ─── Plates / gates ────────────────────────────────────────────────────────

test('plates: standing on the plate opens its gate', (t) => {
  const gate = wall(600, 500, 24, 156, { gateGroup: 0 });
  const { game } = arena(t, {
    plates: [{ x: 90, y: 640, w: 40, h: 16, group: 0 }],
    gates: [gate],
  });
  assert.ok(game.level.platforms.includes(gate), 'gate should start solid');
  settle(game);
  step(game, 3);
  assert.ok(!game.level.platforms.includes(gate), 'gate should be removed once the plate is held');
});

test('plates: a two-plate gate stays shut until both plates are held at once', (t) => {
  const gate = wall(600, 500, 24, 156, { gateGroup: 0 });
  const { game } = arena(t, {
    plates: [
      { x: 90, y: 640, w: 40, h: 16, group: 0 },
      { x: 500, y: 640, w: 40, h: 16, group: 0 },
    ],
    gates: [gate],
  });
  settle(game);
  step(game, 3);
  assert.ok(game.level.platforms.includes(gate), 'gate should stay shut with only one plate held');
});

test('plates: co-op partner on the second plate opens the two-plate gate', (t) => {
  const gate = wall(600, 500, 24, 156, { gateGroup: 0 });
  const game = track(t, newGame());
  game.setCoopPartner(true);
  loadArena(game, flatLevel({
    plates: [
      { x: 90, y: 640, w: 40, h: 16, group: 0 },
      { x: 130, y: 640, w: 40, h: 16, group: 0 },
    ],
    gates: [gate],
  }));
  assert.ok(game.p2, 'co-op partner should exist');
  settle(game);
  step(game, 3);
  assert.ok(!game.level.platforms.includes(gate), 'gate should open with both players on plates');
});

// ─── Pickups / hostages / core / waves / exits ─────────────────────────────

test('pickups: health pickup restores 1 HP', (t) => {
  // Pickup starts away from spawn so settle() cannot collect it early.
  const { game } = arena(t, { pickups: [{ kind: 'health', x: 600, y: 620 }] });
  settle(game);
  assert.equal(game.pickups[0].taken, false, 'pickup should be untouched after settling');
  game.hurtPlayer(2, 1);
  assert.equal(game.player.hp, PLAYER_HP - 2);
  waitInvuln(game);
  collectPickup(game, 'health');
  step(game);
  assert.equal(game.player.hp, PLAYER_HP - 1, 'health pickup should restore 1 HP');
});

test('pickups: intel cache scores 150', (t) => {
  const { game } = arena(t, { pickups: [{ kind: 'intel', x: 600, y: 620 }] });
  settle(game);
  assert.equal(game.score, 0, 'no score before the pickup');
  collectPickup(game, 'intel');
  step(game);
  assert.equal(game.score, 150, 'intel pickup should score 150');
});

test('pickups: armor pickup adds a plate', (t) => {
  const { game } = arena(t, { pickups: [{ kind: 'armor', x: 600, y: 620 }] });
  settle(game);
  assert.equal(game.player.armor, 0);
  collectPickup(game, 'armor');
  step(game);
  assert.equal(game.player.armor, 1, 'armor pickup should add one plate');
});

test('pickups: overdrive pickup sets the full overdrive timer', (t) => {
  const { game } = arena(t, { pickups: [{ kind: 'overdrive', x: 600, y: 620 }] });
  settle(game);
  assert.equal(game.player.overdrive, 0);
  collectPickup(game, 'overdrive');
  step(game);
  assert.equal(game.player.overdrive, OVERDRIVE_TIME, 'overdrive pickup should set the full timer');
});

test('hostages: touching a hostage frees it and scores 300', (t) => {
  const { game } = arena(t, { hostages: [{ x: 110, y: 614 }] });
  settle(game);
  step(game);
  assert.equal(game.hostageList[0].freed, true, 'hostage should be freed on contact');
  assert.equal(game.score, 300, 'freed hostage should score 300');
});

test('core: an enemy on the core chips its HP on the core-hit cooldown', (t) => {
  const { game } = arena(t, { core: { x: 600, y: 600, w: 40, h: 56, hp: 5 } });
  settle(game);
  injectEnemy(game, 'turret', 600, 626, { fireCd: 99 });
  assert.ok(stepUntil(game, () => game.coreObj.hp < 5, 120), 'turret on the core should damage it');
  assert.equal(game.coreObj.hp, 4, 'one core hit should deal exactly 1 damage');
});

test('waves: a timed wave spawns its foes at the scheduled mission time', (t) => {
  const { game } = arena(t, { waves: [{ at: 0.5, foes: [{ kind: 'walker', x: 600, y: 614 }] }] });
  settle(game);
  assert.equal(game.enemies.length, 0, 'no wave foes before the scheduled time');
  step(game, 40);
  assert.equal(game.enemies.length, 1, 'wave should have spawned one walker');
  assert.equal(game.enemies[0].kind, 'walker');
});

test('exits: extract door is open from the start and fires onExit', (t) => {
  const { game, loaded } = arena(t);
  settle(game);
  assert.equal(game.exitOpen, true, 'extract exit should start open');
  walkToExit(game);
  assert.ok(stepUntil(game, () => loaded.exited, 30), 'reaching the door should fire onExit');
  assert.equal(game.mode, 'paused', 'expedition exit should halt the sim');
});

test('exits: exterminate door stays shut until the roster is clear', (t) => {
  const { game, loaded } = arena(
    t,
    { enemySpawns: [{ kind: 'walker', x: 600, y: 614 }] },
    { kind: 'exterminate' },
  );
  settle(game);
  assert.equal(game.exitOpen, false, 'exterminate exit should start shut');
  walkToExit(game);
  step(game);
  assert.equal(loaded.exited, false, 'shut door should not fire onExit');
  assert.equal(game.mode, 'playing');
  killAll(game);
  assert.ok(stepUntil(game, () => game.exitOpen, 30), 'door should open once the roster is clear');
  walkToExit(game);
  assert.ok(stepUntil(game, () => loaded.exited, 30), 'open door should fire onExit');
});
