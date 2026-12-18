// tests/hardening-types.test.mjs — Regression tests for the types /
// error-handling hardening mission (B-1..B-7):
//   * save loading validates every field, reports corruption, deep-clones
//     defaults (no shared-mutation), and never silently resets;
//   * missionById throws on unknown ids;
//   * level load validates the Level and the mission's kind-required
//     fields (race timeLimit, collect collectNeed, survive/defend
//     surviveTime) before any engine state mutates;
//   * unknown weapon / hazard / boss ids warn once instead of degrading
//     silently;
//   * the engine exposes a typed snapshotForKillcam() seam (no `as any`);
//   * LevelAdapter logs a missing door loudly and throws on a NaN door.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  newGame, track, flatLevel, installBrowserStubs,
} from './sim-harness.mjs';
import { loadSave, loadSaveDetailed, writeSave, defaultSaveV3 } from '../src/game/save.ts';
import { missionById, MISSIONS } from '../src/game/missions.ts';
import { validateLevelForLoad } from '../src/game/levelValidation.ts';
import { getSectorHazard } from '../src/game/environment/SectorHazards.ts';
import { resolveEngineWeaponDef } from '../src/game/weapons/WeaponRegistry.ts';
import { ExpeditionLevelAdapter } from '../src/game/expedition/LevelAdapter.ts';
import { ROOM_TEMPLATES } from '../src/game/expedition/RoomTemplates.ts';
import { resetWarnOnce } from '../src/game/core/logOnce.ts';

const KEY_V3 = 'stickshot-save-v3';

/** Fresh localStorage store for this test (harness stubs the globals). */
function freshStore() {
  return installBrowserStubs();
}

function storeSave(store, value) {
  store.set(KEY_V3, typeof value === 'string' ? value : JSON.stringify(value));
}

/** Capture console.warn output for the duration of fn. */
function captureWarns(fn) {
  const warns = [];
  const orig = console.warn;
  console.warn = (...args) => { warns.push(args.map(String).join(' ')); };
  try {
    fn();
  } finally {
    console.warn = orig;
  }
  return warns;
}

function baseMission(overrides = {}) {
  return {
    id: 'test-mission', no: 1, name: 'Test', codename: 'Test',
    brief: '', situation: '', goal: '', threat: '',
    kind: 'extract', parTime: 60, build: () => flatLevel(),
    ...overrides,
  };
}

// ─── B-1: save loading ─────────────────────────────────────────────────────

test('save: corrupt JSON is reported corrupt and loads fresh defaults', () => {
  const store = freshStore();
  storeSave(store, '{not json,,,');
  const warns = captureWarns(() => {
    const r = loadSaveDetailed();
    assert.equal(r.corrupt, true);
    assert.match(r.reason ?? '', /not valid JSON/);
    assert.equal(r.save.currencies.credits, 0);
    assert.equal(r.save.settings.masterVolume, 1);
    assert.equal(r.save.selectedOperative, 'assault');
  });
  assert.ok(warns.some((w) => w.includes('[save]')), 'corrupt load must warn');
});

test('save: missing save is NOT corrupt (fresh player)', () => {
  freshStore();
  const r = loadSaveDetailed();
  assert.equal(r.corrupt, false);
  assert.equal(r.save.best, 0);
});

test('save: null / negative / string fields are sanitized and reported', () => {
  const store = freshStore();
  // Note: JSON cannot carry NaN (it stringifies to null / fails to parse),
  // so the field-level guard is exercised with null, which is what a
  // crafted or truncated save actually delivers for a numeric field.
  storeSave(store, {
    version: 3,
    currencies: { credits: '999999', researchData: -50, prototypeComponents: null, bossCores: 2 },
    settings: { masterVolume: 2, sfxVolume: 'loud', musicVolume: -1, screenShake: 'yes' },
    selectedOperative: 'not_a_class',
    activeCompanion: 'not_a_drone',
    unlockedWeapons: ['rifle', 42, null, 'rail'],
    unlockedCompanions: ['combat_drone', 'ghost_drone'],
    best: -10,
  });
  const r = loadSaveDetailed();
  assert.equal(r.corrupt, true);
  assert.match(r.reason ?? '', /credits/);
  assert.equal(r.save.currencies.credits, 0, 'string credits must not pass through');
  assert.equal(r.save.currencies.researchData, 0, 'negative research must not pass through');
  assert.equal(r.save.currencies.prototypeComponents, 0, 'null components must not pass through');
  assert.equal(r.save.currencies.bossCores, 2, 'valid bossCores survive');
  assert.equal(r.save.settings.masterVolume, 1, 'volume > 1 falls back to default');
  assert.equal(r.save.settings.sfxVolume, 1, 'string volume falls back to default');
  assert.equal(r.save.settings.musicVolume, 0.8, 'negative volume falls back to default');
  assert.equal(r.save.settings.screenShake, true, 'non-boolean falls back to default');
  assert.equal(r.save.selectedOperative, 'assault', 'unknown operative falls back');
  assert.equal(r.save.activeCompanion, null, 'unknown companion falls back to null');
  assert.deepEqual(
    r.save.unlockedWeapons.filter((w) => w === 'rail'),
    ['rail'],
    'string weapon ids survive; non-strings are dropped',
  );
  assert.ok(!r.save.unlockedWeapons.includes(42), 'non-string weapon entries are dropped');
  assert.deepEqual(r.save.unlockedCompanions, ['combat_drone'], 'unknown companions are dropped');
  assert.equal(r.save.best, 0, 'negative best falls back to 0');
});

test('save: unsupported version is reported but still migrates', () => {
  const store = freshStore();
  storeSave(store, { version: 99, best: 7 });
  const r = loadSaveDetailed();
  assert.equal(r.corrupt, true);
  assert.match(r.reason ?? '', /version/);
  assert.equal(r.save.best, 7, 'good fields survive a version-flagged load');
});

test('save: valid v3 round-trips untouched', () => {
  const store = freshStore();
  const save = loadSave();
  save.currencies.credits = 123;
  save.settings.masterVolume = 0.5;
  save.activeCompanion = 'shield_drone';
  save.selectedOperative = 'ghost';
  writeSave(save);
  assert.ok(store.get(KEY_V3), 'writeSave must persist');
  const r = loadSaveDetailed();
  assert.equal(r.corrupt, false);
  assert.equal(r.save.currencies.credits, 123);
  assert.equal(r.save.settings.masterVolume, 0.5);
  assert.equal(r.save.activeCompanion, 'shield_drone');
  assert.equal(r.save.selectedOperative, 'ghost');
});

test('save: mutating a loaded save never mutates the default (deep clone)', () => {
  freshStore();
  const a = loadSave();
  a.currencies.credits += 500;
  a.settings.masterVolume = 0.25;
  a.operatives.assault.level = 99;
  a.headquartersUpgrades.armory = 9;
  const b = loadSave();
  assert.equal(b.currencies.credits, 0, 'second load must see fresh defaults');
  assert.equal(b.settings.masterVolume, 1, 'settings must not be shared with the first load');
  assert.equal(b.operatives.assault.level, 1);
  assert.equal(b.headquartersUpgrades.armory, 1);
  assert.equal(defaultSaveV3.currencies.credits, 0, 'module default must never be mutated');
  assert.equal(defaultSaveV3.settings.masterVolume, 1);
  assert.equal(defaultSaveV3.operatives.assault.level, 1);
  assert.equal(defaultSaveV3.headquartersUpgrades.armory, 1);
});

// ─── B-2: missionById ──────────────────────────────────────────────────────

test('missions: missionById throws on an unknown id instead of loading op 1', () => {
  assert.throws(() => missionById('no_such_mission'), /unknown mission id/);
  assert.throws(() => missionById(''), /unknown mission id/);
  const m = missionById('alley');
  assert.equal(m.id, 'alley');
  assert.equal(MISSIONS.length, 64);
});

// ─── B-3: level-load validation ────────────────────────────────────────────

test('validation: malformed levels throw with a clear message', () => {
  assert.throws(() => validateLevelForLoad(null, baseMission()), /level must be a non-null object/);
  assert.throws(() => validateLevelForLoad({ ...flatLevel(), spawn: undefined }, baseMission()), /spawn/);
  assert.throws(() => validateLevelForLoad({ ...flatLevel(), exit: { x: 1, y: 2, w: 0, h: 5 } }, baseMission()), /exit/);
  const badPlatform = flatLevel();
  badPlatform.platforms = [{ x: Number.NaN, y: 656, w: 1280, h: 64, oneWay: false }];
  assert.throws(() => validateLevelForLoad(badPlatform, baseMission()), /platforms\[0\]\.x/);
  const badHeight = flatLevel({ height: Number.POSITIVE_INFINITY });
  assert.throws(() => validateLevelForLoad(badHeight, baseMission()), /height/);
  // A well-formed level passes.
  validateLevelForLoad(flatLevel(), baseMission());
});

test('validation: missing kind-required mission fields fail at load', () => {
  assert.throws(
    () => validateLevelForLoad(flatLevel(), baseMission({ kind: 'race' })),
    /timeLimit/,
    'race without timeLimit must fail load, not instant-fail in sim',
  );
  assert.throws(
    () => validateLevelForLoad(flatLevel(), baseMission({ kind: 'collect' })),
    /collectNeed/,
    'collect without collectNeed must fail load, not open the door at t=0',
  );
  assert.throws(
    () => validateLevelForLoad(flatLevel(), baseMission({ kind: 'survive' })),
    /surviveTime/,
  );
  assert.throws(
    () => validateLevelForLoad(flatLevel(), baseMission({ kind: 'defend' })),
    /surviveTime/,
  );
  // Present fields pass.
  validateLevelForLoad(flatLevel(), baseMission({ kind: 'race', timeLimit: 55 }));
  validateLevelForLoad(flatLevel(), baseMission({ kind: 'collect', collectNeed: 3 }));
  validateLevelForLoad(flatLevel(), baseMission({ kind: 'survive', surviveTime: 45 }));
  validateLevelForLoad(flatLevel(), baseMission({ kind: 'defend', surviveTime: 60 }));
});

test('validation: all 14 expanded race/defend ops now carry their required field and load', (t) => {
  // Was a shipped data bug (2026-11-07): the 7 expanded race ops had no
  // timeLimit (they instant-failed on the first sim tick) and the 7
  // expanded defend ops had no surviveTime (exit opened at t=0). The load
  // guard failed loudly instead; the fields are now authored from each
  // op's parTime (race: par x 1.1; defend: round(par x 2/3)) — see
  // tests/op-defaults.test.mjs for the rule and the winnability probes.
  const race = ['op_26_metro', 'op_32_metro', 'op_38_metro', 'op_44_metro', 'op_50_metro', 'op_56_metro', 'op_62_metro'];
  const defend = ['op_27_pipes', 'op_33_pipes', 'op_39_pipes', 'op_45_pipes', 'op_51_pipes', 'op_57_pipes', 'op_63_pipes'];
  for (const id of race) {
    const m = missionById(id);
    assert.equal(m.timeLimit, Math.round(m.parTime * 1.1), `${id} timeLimit`);
    validateLevelForLoad(m.build(), m);
  }
  for (const id of defend) {
    const m = missionById(id);
    assert.equal(m.surviveTime, Math.round((m.parTime * 2) / 3), `${id} surviveTime`);
    validateLevelForLoad(m.build(), m);
  }
  // Every other shipped mission loads.
  for (const m of MISSIONS) {
    validateLevelForLoad(m.build(), m);
  }
});

test('validation: loadExpeditionLevel rejects a malformed level before mutating state', (t) => {
  const game = track(t, newGame());
  const modeBefore = game.mode;
  const bad = flatLevel({ spawn: { x: Number.NaN, y: 610 } });
  assert.throws(() => game.loadExpeditionLevel(bad, {
    roomName: 'bad', floor: 1, kind: 'extract',
    hp: 5, maxHp: 5, armor: 0, weapon: 'rifle',
    onExit: () => {}, onDefeated: () => {},
  }), /spawn/);
  assert.equal(game.mode, modeBefore, 'failed load must leave the previous world intact');
  // A good level still loads after the failed one.
  game.loadExpeditionLevel(flatLevel(), {
    roomName: 'good', floor: 1, kind: 'extract',
    hp: 5, maxHp: 5, armor: 0, weapon: 'rifle',
    onExit: () => {}, onDefeated: () => {},
  });
  assert.equal(game.mode, 'playing');
});

// ─── B-7: unknown ids warn once ────────────────────────────────────────────

test('registry: unknown weapon / hazard / boss ids warn once per id', (t) => {
  resetWarnOnce();
  const warns = captureWarns(() => {
    assert.equal(resolveEngineWeaponDef('no_such_weapon'), undefined);
    assert.equal(resolveEngineWeaponDef('no_such_weapon'), undefined);
    assert.equal(resolveEngineWeaponDef('also_missing'), undefined);
    assert.equal(getSectorHazard('no_such_hazard'), undefined);
    assert.equal(getSectorHazard('no_such_hazard'), undefined);
    const game = track(t, newGame());
    assert.equal(game.spawnBoss('no_such_boss'), null);
    assert.equal(game.spawnBoss('no_such_boss'), null);
  });
  const weaponWarns = warns.filter((w) => w.includes('no_such_weapon'));
  const hazardWarns = warns.filter((w) => w.includes('no_such_hazard'));
  const bossWarns = warns.filter((w) => w.includes('no_such_boss'));
  assert.equal(weaponWarns.length, 1, 'one warning for the repeated unknown weapon id');
  assert.equal(warns.filter((w) => w.includes('also_missing')).length, 1, 'a different id warns separately');
  assert.equal(hazardWarns.length, 1, 'one warning for the repeated unknown hazard id');
  assert.equal(bossWarns.length, 1, 'one warning for the repeated unknown boss id');
  // Known ids stay silent.
  resetWarnOnce();
  const quiet = captureWarns(() => {
    assert.ok(resolveEngineWeaponDef('rifle'));
    assert.ok(getSectorHazard('toxic_sludge'));
  });
  assert.equal(quiet.length, 0);
});

// ─── B-4: typed killcam snapshot seam ──────────────────────────────────────

test('engine: snapshotForKillcam returns the typed co-op snapshot', (t) => {
  const game = track(t, newGame());
  game.loadExpeditionLevel(flatLevel(), {
    roomName: 'snap', floor: 1, kind: 'extract',
    hp: 5, maxHp: 5, armor: 0, weapon: 'rifle',
    onExit: () => {}, onDefeated: () => {},
  });
  const snap = game.snapshotForKillcam();
  assert.equal(snap.mode, 'playing');
  assert.equal(typeof snap.p1.x, 'number');
  assert.equal(snap.p1.alive, true);
  assert.equal(snap.p2, null);
  assert.ok(Array.isArray(snap.enemies));
  assert.ok(Array.isArray(snap.bullets));
  assert.ok(Array.isArray(snap.platforms));
  assert.ok(snap.platforms.length > 0);
  assert.equal(snap.theme, 'lab');
  assert.equal(snap.missionName, 'snap');
  assert.equal(snap.levelW, 1280);
  assert.equal(snap.levelH, 720);
});

// ─── B-2: LevelAdapter doors ───────────────────────────────────────────────

test('adapter: missing door warns loudly; NaN door throws', () => {
  resetWarnOnce();
  const warns = captureWarns(() => {
    const level = ExpeditionLevelAdapter.templateToLevel(ROOM_TEMPLATES.start_1, 'lab');
    assert.ok(level.spawn, 'start room still loads with the default entry');
    assert.ok(level.exit, 'start room still loads with the default exit');
  });
  assert.ok(
    warns.some((w) => w.includes('start_1') && w.includes('left door')),
    `missing left door must warn, got: ${warns.join(' | ')}`,
  );
  const bad = {
    ...ROOM_TEMPLATES.start_1,
    id: 'bad-door-room',
    doors: [{ side: 'right', x: Number.NaN, y: 440, w: 40, h: 80 }],
  };
  assert.throws(
    () => ExpeditionLevelAdapter.templateToLevel(bad, 'lab'),
    /non-finite/,
    'a present door with NaN coordinates must throw',
  );
});
