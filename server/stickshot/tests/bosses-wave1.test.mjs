// tests/bosses-wave1.test.mjs — Wave 1 bosses: slag_colossus, storm_harrier, chronarch (8 -> 11 majors)
// Covers every new boss (patterns, phases, telegraph data, execute behavior),
// roster validity via BossController.validate() for all 26 entries, framework
// helpers (recordAttack / lookup / reset / validate), and distinctness from the
// existing 8 majors + 15 minibosses.
import test from 'node:test';
import assert from 'node:assert/strict';

import { BOSS_ROSTER, WAVE1_MAJOR_BOSS_IDS, BOSS_INTROS } from '../src/game/bosses/BossRoster.ts';
import { BossController, isMinibossId, isMajorBossId } from '../src/game/bosses/BossFramework.ts';

const NEW_IDS = [...WAVE1_MAJOR_BOSS_IDS];
const EXPECTED_NEW = {
  slag_colossus: { name: 'The Slag-Forged Colossus', hp: 2600, movement: 'ground', thresholds: [1.0, 0.6, 0.3] },
  storm_harrier: { name: 'Tempest Sky-Harrier', hp: 2100, movement: 'airborne', thresholds: [1.0, 0.55, 0.25] },
  chronarch: { name: 'The Chronarch, Warden of Broken Time', hp: 2500, movement: 'teleporting', thresholds: [1.0, 0.65, 0.3] },
};

// Known themes (src/game/types.ts + draw.ts) — the flavor table's arena must be one of these.
const THEMES = new Set([
  'city', 'yard', 'sewer', 'archive', 'roof', 'spire', 'keep', 'rain',
  'docks', 'metro', 'chapel', 'ash', 'foundry', 'railyard', 'lab',
]);

function majorBossIds() {
  return Object.keys(BOSS_ROSTER).filter((id) => isMajorBossId(id));
}

function newBoss(id) {
  assert.ok(BOSS_ROSTER[id], `roster must contain ${id}`);
  return BOSS_ROSTER[id]();
}

function mockPlayer(x = 400, y = 500) {
  return { x, y, vx: 0, vy: 0, hp: 100 };
}

function mockArena() {
  return { width: 1280, height: 720 };
}

function runPattern(boss, patternId, player = mockPlayer(), arena = mockArena()) {
  const pattern = boss.getPatternById(patternId);
  assert.ok(pattern, `boss ${boss.id} must have pattern ${patternId}`);
  pattern.execute(boss, player, arena);
  return { pattern, player, arena };
}

// --- Roster counts ---------------------------------------------------------

test('bosses wave 1: roster grows 8 -> 11 majors, 15 minibosses unchanged, 26 total', () => {
  const majors = majorBossIds();
  const minibosses = Object.keys(BOSS_ROSTER).filter((id) => isMinibossId(id));
  assert.equal(majors.length, 11, `majors must be 11, got ${majors.length}: ${majors.join(', ')}`);
  assert.equal(minibosses.length, 15, `minibosses must stay 15, got ${minibosses.length}`);
  assert.equal(Object.keys(BOSS_ROSTER).length, 26);
  for (const id of NEW_IDS) assert.ok(majors.includes(id), `${id} must be a major boss`);
  assert.deepEqual([...WAVE1_MAJOR_BOSS_IDS], ['slag_colossus', 'storm_harrier', 'chronarch']);
});

test('bosses wave 1: every roster factory returns an independent fresh BossController', () => {
  for (const [id, factory] of Object.entries(BOSS_ROSTER)) {
    assert.equal(typeof factory, 'function', `${id} factory must be a function`);
    const a = factory();
    const b = factory();
    assert.ok(a instanceof BossController, `${id} must return a BossController`);
    assert.equal(a.id, id, `${id} controller id must match its roster key`);
    assert.ok(a.name.length > 0, `${id} must have a display name`);
    assert.ok(a.maxHp > 0, `${id} maxHp must be > 0`);
    assert.equal(a.currentHp, a.maxHp, `${id} must start at full HP`);
    assert.equal(a.state, 'idle', `${id} must start idle`);
    assert.notEqual(a, b, `${id} factories must return independent instances`);
    a.takeDamage(10);
    assert.equal(b.currentHp, b.maxHp, `${id} damaging one instance must not affect another`);
  }
});

test('bosses wave 1: every roster entry validates clean via BossController.validate()', () => {
  for (const [id, factory] of Object.entries(BOSS_ROSTER)) {
    const errors = factory().validate();
    assert.deepEqual(errors, [], `${id} must validate clean, got: ${errors.join('; ')}`);
  }
});

// --- New boss structure: phases, patterns, telegraphs ----------------------

for (const id of NEW_IDS) {
  const expected = EXPECTED_NEW[id];

  test(`bosses wave 1: ${id} has 3 phases x 1 pattern, correct name/HP/thresholds`, () => {
    const boss = newBoss(id);
    assert.equal(boss.name, expected.name);
    assert.equal(boss.maxHp, expected.hp);
    assert.equal(boss.phases.length, 3, `${id} must have 3 phases`);
    assert.deepEqual(
      boss.phases.map((p) => p.phaseNumber),
      [1, 2, 3],
      `${id} phase numbers must be 1, 2, 3`,
    );
    assert.deepEqual(
      boss.phases.map((p) => p.hpThresholdPercent),
      expected.thresholds,
      `${id} thresholds must be ${expected.thresholds.join(', ')}`,
    );
    assert.equal(boss.getAllAttackPatterns().length, 3, `${id} must have 3 attack patterns total`);
    for (const phase of boss.phases) {
      assert.equal(phase.attackPatterns.length, 1, `${id} phase ${phase.phaseNumber} must have exactly 1 pattern`);
    }
  });

  test(`bosses wave 1: ${id} speeds rise and defense falls across phases`, () => {
    const boss = newBoss(id);
    const speeds = boss.phases.map((p) => p.speedMultiplier);
    const defenses = boss.phases.map((p) => p.defenseBuff);
    assert.ok(speeds[0] < speeds[1] && speeds[1] < speeds[2], `${id} speeds must rise: ${speeds.join(', ')}`);
    assert.ok(defenses[0] > defenses[1] && defenses[1] > defenses[2], `${id} defense must fall: ${defenses.join(', ')}`);
    assert.equal(defenses[2], 0, `${id} final phase must drop its defense buff`);
  });

  test(`bosses wave 1: ${id} phases escalate hazards and declare movement + arena demand`, () => {
    const boss = newBoss(id);
    assert.equal(boss.phases[0].environmentalHazardsActive, false, `${id} phase 1 must start without hazards`);
    assert.equal(boss.phases[1].environmentalHazardsActive, true, `${id} phase 2 must activate hazards`);
    assert.equal(boss.phases[2].environmentalHazardsActive, true, `${id} phase 3 must keep hazards active`);
    for (const phase of boss.phases) {
      assert.equal(phase.movementStyle, expected.movement, `${id} phase ${phase.phaseNumber} movement must be ${expected.movement}`);
      assert.ok(
        typeof phase.arenaDemand === 'string' && phase.arenaDemand.length > 20,
        `${id} phase ${phase.phaseNumber} must declare a real arena demand`,
      );
    }
    const demands = new Set(boss.phases.map((p) => p.arenaDemand));
    assert.equal(demands.size, 3, `${id} each phase must demand something different`);
  });

  test(`bosses wave 1: ${id} telegraph data is sane on every pattern`, () => {
    const boss = newBoss(id);
    for (const pattern of boss.getAllAttackPatterns()) {
      assert.ok(pattern.id.startsWith(`${id}_pat_`), `${id} pattern id ${pattern.id} must be namespaced to the boss`);
      assert.ok(pattern.name.length > 0, `${id} pattern must have a name`);
      assert.ok(pattern.cooldown >= 2 && pattern.cooldown <= 7, `${id} ${pattern.id} cooldown ${pattern.cooldown} must be in [2, 7]`);
      assert.ok(pattern.telegraphTime >= 0.4 && pattern.telegraphTime <= 1.5, `${id} ${pattern.id} telegraph ${pattern.telegraphTime} must be in [0.4, 1.5]`);
      assert.ok(pattern.duration > pattern.telegraphTime, `${id} ${pattern.id} duration must exceed its telegraph`);
      assert.ok(pattern.damage > 0, `${id} ${pattern.id} damage must be positive`);
      assert.ok(['player', 'ground', 'arena', 'self'].includes(pattern.targeting), `${id} ${pattern.id} targeting must be a known value`);
      assert.ok(['line', 'circle', 'zone', 'screen', 'self'].includes(pattern.telegraphKind), `${id} ${pattern.id} telegraphKind must be a known value`);
      assert.equal(typeof pattern.execute, 'function', `${id} ${pattern.id} execute must be a function`);
    }
  });

  test(`bosses wave 1: ${id} transitions through all phases and enrages at the end`, () => {
    const boss = newBoss(id);
    const [, t2, t3] = expected.thresholds;
    // Threshold HP values are exact integers for all three bosses; drive the
    // fight in whole-HP steps so float rounding can't blur a threshold.
    const hp2 = Math.round(boss.maxHp * t2);
    const hp3 = Math.round(boss.maxHp * t3);
    assert.equal(boss.getCurrentAttackPattern().id, `${id}_pat_1`);
    // Sit 1 HP above the phase-2 threshold: no transition yet.
    boss.takeDamage(boss.maxHp - (hp2 + 1));
    assert.equal(boss.currentHp, hp2 + 1);
    assert.equal(boss.currentPhaseIndex, 0, `${id} must not transition above its phase-2 threshold`);
    // Cross phase 2, then sit 1 HP above the phase-3 threshold.
    const r1 = boss.takeDamage(1);
    assert.equal(r1.transitioned, true, `${id} must transition into phase 2`);
    assert.equal(boss.currentHp, hp2);
    assert.equal(boss.currentPhaseIndex, 1);
    assert.equal(boss.getCurrentAttackPattern().id, `${id}_pat_2`);
    assert.equal(boss.isEnraged, false, `${id} must not enrage in phase 2`);
    boss.takeDamage(hp2 - (hp3 + 1));
    assert.equal(boss.currentHp, hp3 + 1);
    assert.equal(boss.currentPhaseIndex, 1, `${id} must not transition above its phase-3 threshold`);
    const r2 = boss.takeDamage(1);
    assert.equal(r2.transitioned, true, `${id} must transition into phase 3`);
    assert.equal(boss.currentPhaseIndex, 2);
    assert.equal(boss.isEnraged, true, `${id} must enrage in its final phase`);
    assert.equal(boss.getCurrentAttackPattern().id, `${id}_pat_3`);
    // Dead boss reports no further transition.
    const r3 = boss.takeDamage(boss.maxHp);
    assert.equal(boss.currentHp, 0, `${id} HP must floor at 0`);
    assert.equal(r3.transitioned, false);
  });
}

// --- Slag Colossus execute behavior ----------------------------------------

test('bosses wave 1: slag_colossus molten wake trails 3 persistent pools behind it', () => {
  const boss = newBoss('slag_colossus');
  const { arena } = runPattern(boss, 'slag_colossus_pat_1', mockPlayer(400, 500));
  assert.deepEqual(boss.attackLog, ['slag_colossus_pat_1']);
  assert.equal(boss.state, 'telegraphing');
  assert.equal(boss.activeTelegraph.name, 'Molten Wake');
  assert.equal(boss.activeTelegraph.maxTimer, 1.1);
  assert.equal(arena.moltenPools.length, 3, 'wake must leave 3 pools');
  assert.deepEqual(arena.moltenPools.map((z) => z.x), [310, 220, 130], 'pools trail behind the boss');
  for (const pool of arena.moltenPools) {
    assert.equal(pool.kind, 'molten_pool');
    assert.equal(pool.y, 500);
    assert.equal(pool.radius, 46);
    assert.equal(pool.damage, 18);
    assert.equal(pool.durationMs, 12000, 'pools must persist, not flash');
  }
  // Telegraph expiry moves the boss into its attacking state.
  boss.update(1.2);
  assert.equal(boss.state, 'attacking');
  assert.equal(boss.activeTelegraph, null);
});

test('bosses wave 1: slag_colossus molten wake adds a 4th pool while enraged', () => {
  const boss = newBoss('slag_colossus');
  boss.isEnraged = true;
  const { arena } = runPattern(boss, 'slag_colossus_pat_1', mockPlayer(400, 500));
  assert.equal(arena.moltenPools.length, 4, 'enraged wake must add a pool under the boss');
  assert.equal(arena.moltenPools[3].x, 400);
});

test('bosses wave 1: slag_colossus eruption pillars bracket the player and open a pool', () => {
  const boss = newBoss('slag_colossus');
  const { arena } = runPattern(boss, 'slag_colossus_pat_2', mockPlayer(400, 500));
  assert.deepEqual(boss.attackLog, ['slag_colossus_pat_2']);
  assert.equal(boss.activeTelegraph.name, 'Eruption Pillars');
  assert.equal(arena.eruptionPillars.length, 3, 'must erupt 3 pillars');
  assert.deepEqual(arena.eruptionPillars.map((z) => z.x), [260, 400, 540], 'pillars bracket the player position');
  for (const pillar of arena.eruptionPillars) {
    assert.equal(pillar.kind, 'eruption_pillar');
    assert.equal(pillar.y, 500);
    assert.equal(pillar.radius, 52);
    assert.equal(pillar.damage, 26);
    assert.equal(pillar.telegraphMs, 900);
  }
  assert.equal(arena.moltenPools.length, 1, 'each eruption must open one pool under the boss');
  assert.equal(arena.moltenPools[0].kind, 'molten_pool');
});

test('bosses wave 1: slag_colossus foundry collapse rains slag across the arena width', () => {
  const boss = newBoss('slag_colossus');
  const { arena } = runPattern(boss, 'slag_colossus_pat_3');
  assert.deepEqual(boss.attackLog, ['slag_colossus_pat_3']);
  assert.equal(arena.slagRain.length, 5, 'collapse must rain 5 lanes');
  assert.deepEqual(arena.slagRain.map((z) => z.x), [213, 427, 640, 853, 1067], 'lanes must span the 1280-wide arena evenly');
  for (const lane of arena.slagRain) {
    assert.equal(lane.kind, 'slag_rain');
    assert.equal(lane.damage, 34);
    assert.equal(lane.telegraphMs, 1400);
  }
  assert.equal(arena.slagRainActive, true);
  // Enraged collapse adds two more lanes.
  const boss2 = newBoss('slag_colossus');
  boss2.isEnraged = true;
  const { arena: arena2 } = runPattern(boss2, 'slag_colossus_pat_3');
  assert.equal(arena2.slagRain.length, 7, 'enraged collapse must rain 7 lanes');
  assert.deepEqual(arena2.slagRain.map((z) => z.x), [160, 320, 480, 640, 800, 960, 1120]);
});

// --- Storm Harrier execute behavior ----------------------------------------

test('bosses wave 1: storm_harrier gale shear shoves the player away from it', () => {
  const boss = newBoss('storm_harrier');
  // Boss position unknown to a fresh controller -> anchors at x 640, player at 200 is left of it.
  const { player, arena } = runPattern(boss, 'storm_harrier_pat_1', mockPlayer(200, 400));
  assert.deepEqual(boss.attackLog, ['storm_harrier_pat_1']);
  assert.equal(boss.activeTelegraph.name, 'Gale Shear');
  assert.equal(player.vx, -260, 'gust must shove the player away from the Harrier');
  assert.equal(arena.galeGusts.length, 1);
  assert.equal(arena.galeGusts[0].kind, 'gale_gust');
  assert.equal(arena.galeGusts[0].vx, -260);
  assert.equal(arena.galeGusts[0].x, 200);
  // With the Harrier to the player's left, the shove goes right instead.
  const boss2 = newBoss('storm_harrier');
  boss2.x = 100;
  const { player: player2 } = runPattern(boss2, 'storm_harrier_pat_1', mockPlayer(200, 400));
  assert.equal(player2.vx, 260, 'gust direction must follow the Harrier/player geometry');
});

test('bosses wave 1: storm_harrier dive-bomb marks the player and rings a shockwave', () => {
  const boss = newBoss('storm_harrier');
  const { arena } = runPattern(boss, 'storm_harrier_pat_2', mockPlayer(500, 500));
  assert.deepEqual(boss.attackLog, ['storm_harrier_pat_2']);
  assert.equal(arena.diveMarkers.length, 1);
  assert.deepEqual(
    { x: arena.diveMarkers[0].x, y: arena.diveMarkers[0].y, radius: arena.diveMarkers[0].radius, damage: arena.diveMarkers[0].damage },
    { x: 500, y: 500, radius: 90, damage: 30 },
    'dive must target the player position',
  );
  assert.equal(arena.shockwaves.length, 1, 'impact must ring a shockwave');
  assert.equal(arena.shockwaves[0].kind, 'cyclone_shockwave');
  assert.equal(arena.shockwaves[0].radius, 180);
  assert.equal(arena.shockwaves[0].damage, 12);
  // Enraged dive chains a second impact nearby.
  const boss2 = newBoss('storm_harrier');
  boss2.isEnraged = true;
  const { arena: arena2 } = runPattern(boss2, 'storm_harrier_pat_2', mockPlayer(500, 500));
  assert.equal(arena2.diveMarkers.length, 2, 'enraged dive must chain a second impact');
  assert.equal(arena2.diveMarkers[1].x, 720);
});

test('bosses wave 1: storm_harrier storm surge spans the arena with lightning tethers', () => {
  const boss = newBoss('storm_harrier');
  const { arena } = runPattern(boss, 'storm_harrier_pat_3', mockPlayer(640, 400));
  assert.deepEqual(boss.attackLog, ['storm_harrier_pat_3']);
  assert.equal(arena.lightningTethers.length, 3, 'surge must place 3 tethers');
  assert.deepEqual(arena.lightningTethers.map((z) => z.x), [320, 640, 960], 'tethers must span the arena width');
  for (const tether of arena.lightningTethers) {
    assert.equal(tether.kind, 'lightning_tether');
    assert.equal(tether.damage, 22);
    assert.equal(tether.telegraphMs, 1200);
  }
  assert.equal(arena.galeGusts.length, 1, 'surge must end with a shoving gust');
  assert.equal(arena.galeGusts[0].vx, 300);
  assert.equal(arena.stormSurgeActive, true);
});

// --- Chronarch execute behavior --------------------------------------------

test('bosses wave 1: chronarch stasis snare opens a freezing ring on the player', () => {
  const boss = newBoss('chronarch');
  const { arena } = runPattern(boss, 'chronarch_pat_1', mockPlayer(400, 500));
  assert.deepEqual(boss.attackLog, ['chronarch_pat_1']);
  assert.equal(boss.activeTelegraph.name, 'Stasis Snare');
  assert.equal(arena.stasisSnares.length, 1);
  assert.deepEqual(
    {
      kind: arena.stasisSnares[0].kind, x: arena.stasisSnares[0].x, y: arena.stasisSnares[0].y,
      radius: arena.stasisSnares[0].radius, freezeMs: arena.stasisSnares[0].freezeMs,
    },
    { kind: 'stasis_circle', x: 400, y: 500, radius: 90, freezeMs: 1500 },
  );
  // Enraged snare doubles up.
  const boss2 = newBoss('chronarch');
  boss2.isEnraged = true;
  const { arena: arena2 } = runPattern(boss2, 'chronarch_pat_1', mockPlayer(400, 500));
  assert.equal(arena2.stasisSnares.length, 2);
  assert.equal(arena2.stasisSnares[1].x, 580);
});

test('bosses wave 1: chronarch echo rewind restores 400 HP exactly once per fight', () => {
  const boss = newBoss('chronarch');
  boss.takeDamage(1000); // 2500 -> 1500, into phase 2 (threshold 0.65)
  assert.equal(boss.currentPhaseIndex, 1);
  const { arena } = runPattern(boss, 'chronarch_pat_2', mockPlayer(400, 500));
  assert.equal(boss.currentHp, 1900, 'first rewind must restore 400 HP');
  assert.equal(boss.flags.rewindUsed, true);
  assert.equal(boss.flags.rewindAmount, 400);
  assert.equal(arena.echoAfterimages.length, 2, 'rewind must leave two afterimages');
  assert.deepEqual(arena.echoAfterimages.map((z) => z.x), [320, 480], 'afterimages flank the Chronarch');
  for (const echo of arena.echoAfterimages) {
    assert.equal(echo.kind, 'echo_afterimage');
    assert.equal(echo.damage, 16);
  }
  // Second cast: afterimages again, but no second heal.
  runPattern(boss, 'chronarch_pat_2', mockPlayer(400, 500), arena);
  assert.equal(boss.currentHp, 1900, 'rewind must not heal twice');
  assert.equal(arena.echoAfterimages.length, 4, 'afterimages still spawn on later casts');
});

test('bosses wave 1: chronarch echo rewind caps the heal at max HP', () => {
  const boss = newBoss('chronarch');
  boss.takeDamage(100); // 2500 -> 2400
  runPattern(boss, 'chronarch_pat_2');
  assert.equal(boss.currentHp, 2500, 'rewind must not overheal past max HP');
  assert.equal(boss.flags.rewindUsed, true);
});

test('bosses wave 1: chronarch temporal collapse slows the whole arena and blink-strikes the player', () => {
  const boss = newBoss('chronarch');
  const { arena } = runPattern(boss, 'chronarch_pat_3', mockPlayer(640, 500));
  assert.deepEqual(boss.attackLog, ['chronarch_pat_3']);
  assert.equal(arena.slowFields.length, 1);
  assert.deepEqual(
    {
      kind: arena.slowFields[0].kind, x: arena.slowFields[0].x, y: arena.slowFields[0].y,
      width: arena.slowFields[0].width, height: arena.slowFields[0].height,
      slowFactor: arena.slowFields[0].slowFactor, durationMs: arena.slowFields[0].durationMs,
    },
    { kind: 'temporal_slow_field', x: 640, y: 360, width: 1280, height: 720, slowFactor: 0.5, durationMs: 3200 },
    'slow field must cover the whole arena at half speed',
  );
  assert.equal(arena.blinkStrikes.length, 3, 'collapse must blink-strike 3 points');
  assert.deepEqual(arena.blinkStrikes.map((z) => z.x), [480, 640, 800], 'strikes bracket the player');
  for (const strike of arena.blinkStrikes) {
    assert.equal(strike.kind, 'blink_strike');
    assert.equal(strike.damage, 28);
    assert.equal(strike.telegraphMs, 1200);
  }
  assert.equal(arena.timeDilationActive, true);
});

// --- Execute safety: plain-object bosses/arenas must not throw -------------

test('bosses wave 1: new pattern executes tolerate plain-object boss/player/arena', () => {
  for (const id of NEW_IDS) {
    const boss = newBoss(id);
    for (const pattern of boss.getAllAttackPatterns()) {
      const arena = {};
      assert.doesNotThrow(
        () => pattern.execute({}, { x: 100, y: 100 }, arena),
        `${id} ${pattern.id} must not throw with a bare-bones boss`,
      );
      assert.doesNotThrow(
        () => pattern.execute(boss, {}, {}),
        `${id} ${pattern.id} must not throw with a bare-bones player and arena`,
      );
      assert.doesNotThrow(
        () => pattern.execute(boss, mockPlayer(), null),
        `${id} ${pattern.id} must not throw with a null arena`,
      );
      // The real controller still logged the pattern on the non-null runs.
      assert.ok(boss.attackLog.includes(pattern.id), `${id} ${pattern.id} must log on a real controller`);
    }
  }
});

// --- Distinctness from the existing 8 majors -------------------------------

test('bosses wave 1: new bosses have distinct HP from every existing major', () => {
  const hps = majorBossIds().map((id) => BOSS_ROSTER[id]().maxHp);
  assert.equal(new Set(hps).size, hps.length, `major HP values must all differ, got ${hps.join(', ')}`);
  for (const id of NEW_IDS) {
    assert.ok(![1200, 1500, 1600, 1800, 2000, 2200, 2400, 2800].includes(EXPECTED_NEW[id].hp), `${id} HP must not clone an existing boss`);
  }
});

test('bosses wave 1: pattern ids and names are globally unique across the whole roster', () => {
  const ids = [];
  const names = [];
  for (const factory of Object.values(BOSS_ROSTER)) {
    for (const pattern of factory().getAllAttackPatterns()) {
      ids.push(pattern.id);
      names.push(pattern.name);
    }
  }
  assert.equal(new Set(ids).size, ids.length, 'pattern ids must be unique roster-wide');
  assert.equal(new Set(names).size, names.length, 'pattern names must be unique roster-wide');
  const newIds = NEW_IDS.flatMap((id) => newBoss(id).getAllAttackPatterns().map((p) => p.id));
  assert.equal(new Set(newIds).size, 9, 'the 3 new bosses must contribute 9 distinct pattern ids');
});

test('bosses wave 1: each new boss moves differently — ground vs airborne vs teleporting', () => {
  const styles = NEW_IDS.map((id) => newBoss(id).phases[0].movementStyle);
  assert.deepEqual(styles, ['ground', 'airborne', 'teleporting']);
  assert.equal(new Set(styles).size, 3, 'the three new bosses must each move differently');
  // No legacy major declares a movement style, so none of the new ones clone a legacy style.
  for (const id of majorBossIds()) {
    if (NEW_IDS.includes(id)) continue;
    for (const phase of BOSS_ROSTER[id]().phases) {
      assert.equal(phase.movementStyle, undefined, `legacy boss ${id} must not already use a movement style`);
    }
  }
});

test('bosses wave 1: pattern timing triples differ between the three new bosses', () => {
  const signatures = NEW_IDS.map((id) =>
    newBoss(id).getAllAttackPatterns().map((p) => `${p.cooldown}/${p.telegraphTime}/${p.duration}`).join('|'),
  );
  assert.equal(new Set(signatures).size, 3, 'no two new bosses may share a timing signature');
  // And no new boss reuses the legacy all-4.0/0.8/2.0 timing either.
  for (const sig of signatures) {
    assert.ok(!sig.includes('4/0.8/2'), `new boss timing must not be the legacy 4.0/0.8/2.0 triple: ${sig}`);
  }
});

test('bosses wave 1: new bosses demand different arena play — distinct arena zones per boss', () => {
  const zoneKeys = NEW_IDS.map((id) => {
    const boss = newBoss(id);
    const arena = mockArena();
    for (const pattern of boss.getAllAttackPatterns()) pattern.execute(boss, mockPlayer(), arena);
    return new Set(Object.keys(arena).filter((k) => Array.isArray(arena[k])));
  });
  // Colossus: molten pools / pillars / slag rain. Harrier: gusts / dives / shockwaves / tethers.
  // Chronarch: snares / echoes / slow fields / blink strikes. No overlap at all.
  assert.ok(zoneKeys[0].has('moltenPools') && zoneKeys[0].has('eruptionPillars') && zoneKeys[0].has('slagRain'));
  assert.ok(zoneKeys[1].has('galeGusts') && zoneKeys[1].has('diveMarkers') && zoneKeys[1].has('lightningTethers'));
  assert.ok(zoneKeys[2].has('stasisSnares') && zoneKeys[2].has('echoAfterimages') && zoneKeys[2].has('slowFields'));
  const all = [...zoneKeys[0], ...zoneKeys[1], ...zoneKeys[2]];
  assert.equal(new Set(all).size, all.length, 'the three bosses must not share an arena-zone vocabulary');
});

// --- Flavor table ----------------------------------------------------------

test('bosses wave 1: BOSS_INTROS covers the 3 new bosses with real lines and valid arenas', () => {
  for (const id of NEW_IDS) {
    const entry = BOSS_INTROS[id];
    assert.ok(entry, `BOSS_INTROS must cover ${id}`);
    assert.ok(entry.intro.length > 20, `${id} intro must be a real line`);
    assert.ok(entry.defeat.length > 20, `${id} defeat line must be a real line`);
    assert.ok(THEMES.has(entry.arena), `${id} arena '${entry.arena}' must be a known theme`);
    assert.notEqual(entry.intro, entry.defeat, `${id} intro and defeat lines must differ`);
  }
  assert.deepEqual(
    { slag_colossus: BOSS_INTROS.slag_colossus.arena, storm_harrier: BOSS_INTROS.storm_harrier.arena, chronarch: BOSS_INTROS.chronarch.arena },
    { slag_colossus: 'foundry', storm_harrier: 'spire', chronarch: 'archive' },
  );
});

// --- Framework helpers -----------------------------------------------------

test('bosses wave 1 framework: recordAttack logs patterns and caps the log at 50', () => {
  const boss = newBoss('slag_colossus');
  for (let i = 0; i < 55; i += 1) boss.recordAttack(`slag_colossus_pat_${(i % 3) + 1}`);
  assert.equal(boss.attackLog.length, 50, 'attack log must cap at 50 entries');
  assert.equal(boss.attackLog[0], 'slag_colossus_pat_3', 'oldest entries must roll off first');
  assert.equal(boss.attackLog[49], 'slag_colossus_pat_1');
});

test('bosses wave 1 framework: pattern lookup, current-pattern tracking, and reset', () => {
  const boss = newBoss('chronarch');
  assert.equal(boss.getAllAttackPatterns().length, 3);
  assert.equal(boss.getPatternById('chronarch_pat_2').name, 'Echo Rewind');
  assert.equal(boss.getPatternById('no_such_pattern'), undefined);
  assert.equal(boss.getCurrentAttackPattern().id, 'chronarch_pat_1');
  boss.takeDamage(900); // into phase 2
  assert.equal(boss.getCurrentAttackPattern().id, 'chronarch_pat_2');
  // Drive the boss into a dirty state, then reset to a fresh fight.
  boss.recordAttack('chronarch_pat_2');
  boss.triggerTelegraph('Echo Rewind', 1.3);
  boss.flags.rewindUsed = true;
  boss.reset();
  assert.equal(boss.currentHp, boss.maxHp);
  assert.equal(boss.currentPhaseIndex, 0);
  assert.equal(boss.isEnraged, false);
  assert.equal(boss.state, 'idle');
  assert.equal(boss.activeTelegraph, null);
  assert.deepEqual(boss.attackLog, []);
  assert.deepEqual(boss.flags, {}, 'reset must clear once-per-fight flags like the rewind');
  assert.equal(boss.getCurrentAttackPattern().id, 'chronarch_pat_1');
});

test('bosses wave 1 framework: isMinibossId / isMajorBossId split the roster', () => {
  assert.equal(isMinibossId('miniboss_dread_walker'), true);
  assert.equal(isMinibossId('siege_mech'), false);
  assert.equal(isMajorBossId('chronarch'), true);
  assert.equal(isMajorBossId('miniboss_cryo_stalker'), false);
  assert.equal(majorBossIds().length, 11);
});

test('bosses wave 1 framework: validate() catches every class of malformed boss', () => {
  const badCases = [
    {
      label: 'no phases',
      boss: new BossController('bad', 'Bad', 100, []),
      match: /at least one phase/,
    },
    {
      label: 'first threshold not 1.0',
      boss: new BossController('bad', 'Bad', 100, [
        { phaseNumber: 1, hpThresholdPercent: 0.9, name: 'P1', attackPatterns: [], speedMultiplier: 1, defenseBuff: 0, environmentalHazardsActive: false },
      ]),
      match: /first phase.*1\.0/,
    },
    {
      label: 'phase numbers not sequential',
      boss: new BossController('bad', 'Bad', 100, [
        { phaseNumber: 1, hpThresholdPercent: 1.0, name: 'P1', attackPatterns: [{ id: 'a', name: 'A', cooldown: 1, telegraphTime: 0.5, duration: 1, execute: () => {} }], speedMultiplier: 1, defenseBuff: 0, environmentalHazardsActive: false },
        { phaseNumber: 3, hpThresholdPercent: 0.5, name: 'P3', attackPatterns: [{ id: 'b', name: 'B', cooldown: 1, telegraphTime: 0.5, duration: 1, execute: () => {} }], speedMultiplier: 1, defenseBuff: 0, environmentalHazardsActive: false },
      ]),
      match: /phaseNumber must be 2/,
    },
    {
      label: 'thresholds not decreasing',
      boss: new BossController('bad', 'Bad', 100, [
        { phaseNumber: 1, hpThresholdPercent: 1.0, name: 'P1', attackPatterns: [{ id: 'a', name: 'A', cooldown: 1, telegraphTime: 0.5, duration: 1, execute: () => {} }], speedMultiplier: 1, defenseBuff: 0, environmentalHazardsActive: false },
        { phaseNumber: 2, hpThresholdPercent: 1.0, name: 'P2', attackPatterns: [{ id: 'b', name: 'B', cooldown: 1, telegraphTime: 0.5, duration: 1, execute: () => {} }], speedMultiplier: 1, defenseBuff: 0, environmentalHazardsActive: false },
      ]),
      match: /must decrease/,
    },
    {
      label: 'duplicate pattern ids',
      boss: new BossController('bad', 'Bad', 100, [
        { phaseNumber: 1, hpThresholdPercent: 1.0, name: 'P1', attackPatterns: [{ id: 'dup', name: 'A', cooldown: 1, telegraphTime: 0.5, duration: 1, execute: () => {} }], speedMultiplier: 1, defenseBuff: 0, environmentalHazardsActive: false },
        { phaseNumber: 2, hpThresholdPercent: 0.5, name: 'P2', attackPatterns: [{ id: 'dup', name: 'B', cooldown: 1, telegraphTime: 0.5, duration: 1, execute: () => {} }], speedMultiplier: 1, defenseBuff: 0, environmentalHazardsActive: false },
      ]),
      match: /duplicate pattern id 'dup'/,
    },
    {
      label: 'duration not longer than telegraph',
      boss: new BossController('bad', 'Bad', 100, [
        { phaseNumber: 1, hpThresholdPercent: 1.0, name: 'P1', attackPatterns: [{ id: 'a', name: 'A', cooldown: 1, telegraphTime: 1.0, duration: 1.0, execute: () => {} }], speedMultiplier: 1, defenseBuff: 0, environmentalHazardsActive: false },
      ]),
      match: /must exceed telegraphTime/,
    },
    {
      label: 'zero cooldown and negative damage',
      boss: new BossController('bad', 'Bad', 100, [
        { phaseNumber: 1, hpThresholdPercent: 1.0, name: 'P1', attackPatterns: [{ id: 'a', name: 'A', cooldown: 0, telegraphTime: 0.5, duration: 1, damage: -5, execute: () => {} }], speedMultiplier: 1, defenseBuff: 0, environmentalHazardsActive: false },
      ]),
      match: /cooldown must be > 0/,
    },
    {
      label: 'phase with no patterns',
      boss: new BossController('bad', 'Bad', 100, [
        { phaseNumber: 1, hpThresholdPercent: 1.0, name: 'P1', attackPatterns: [], speedMultiplier: 1, defenseBuff: 0, environmentalHazardsActive: false },
      ]),
      match: /at least one attack pattern/,
    },
    {
      label: 'non-positive maxHp',
      boss: new BossController('bad', 'Bad', 0, [
        { phaseNumber: 1, hpThresholdPercent: 1.0, name: 'P1', attackPatterns: [{ id: 'a', name: 'A', cooldown: 1, telegraphTime: 0.5, duration: 1, execute: () => {} }], speedMultiplier: 1, defenseBuff: 0, environmentalHazardsActive: false },
      ]),
      match: /maxHp must be > 0/,
    },
  ];
  for (const { label, boss, match } of badCases) {
    const errors = boss.validate();
    assert.ok(errors.length > 0, `validate() must flag: ${label}`);
    assert.ok(errors.some((e) => match.test(e)), `validate() must match ${match} for ${label}, got: ${errors.join('; ')}`);
  }
});
