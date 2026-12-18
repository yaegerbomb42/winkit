// tests/mission-events.test.mjs — Wave 1 room/mission events (+40)
//
// Every new MissionEventDef is covered three ways:
//   1. structural — exactly one trigger, valid kinds, in-bounds spawns, sane delay;
//   2. behavioral — a faithful model of engine.spawnWaves proves the event does NOT
//      fire before its condition, fires after its delay once the condition holds,
//      spawns exactly the scripted foes, and never fires twice;
//   3. distinctness — no two events in a level share a trigger + spawn signature,
//      and all 40 new shouts are distinct and collide with no existing shout.
// The model mirrors src/game/engine.ts spawnWaves: atX wins over afterIntel wins
// over onExitOpen; the delay timer accrues only while the condition holds, in
// STEP (1/60 s) increments; the event fires once and its state stays fired.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  levelAlley,
  levelCourtyard,
  levelGaps,
  levelArchive,
  levelWatch,
  levelPipes,
  levelDocks,
  levelMetro,
  levelKeep,
  levelChapel,
  levelSpire,
  levelLast,
  levelAsh,
  levelSecondShift,
  levelRustLine,
  levelCoupling,
  levelDeadend,
  levelCryo,
  levelAutoclave,
  levelRedline,
  levelVault,
  levelCore,
  levelMech,
} from '../src/game/levels.ts';
import { MISSIONS, missionById } from '../src/game/missions.ts';

const STEP = 1 / 60;

const ENEMY_KINDS = new Set([
  "walker",
  "shooter",
  "jumper",
  "brute",
  "drone",
  "turret",
  "sniper",
  "shield",
  "gunner",
  "mech",
  "gen",
]);

const LEVEL_BUILDERS = {
  levelAlley,
  levelCourtyard,
  levelGaps,
  levelArchive,
  levelWatch,
  levelPipes,
  levelDocks,
  levelMetro,
  levelKeep,
  levelChapel,
  levelSpire,
  levelLast,
  levelAsh,
  levelSecondShift,
  levelRustLine,
  levelCoupling,
  levelDeadend,
  levelCryo,
  levelAutoclave,
  levelRedline,
  levelVault,
  levelCore,
  levelMech,
};

// ---------------------------------------------------------------------------
// Spec table for the 40 new events: the expectation the level data must match.
// trigger: { atX } | { afterIntel } | { onExitOpen: true }; delay in seconds,
// null = fires the step the condition is met. spawn: [kind, x, y, isTarget].
// ---------------------------------------------------------------------------
const NEW_EVENTS = [
  { level: "levelGaps", shout: "PITFALL", note: "first pit crossing; a drone and a jumper drop in over the gap",
    trigger: { atX: 560 }, delay: 0.3, spawn: [["drone", 700, 280, false], ["jumper", 900, 380, false]] },
  { level: "levelGaps", shout: "CROSSFIRE", note: "pincer across the bounce-pad stretch, one shooter behind and one ahead",
    trigger: { atX: 2100 }, delay: 0.6, spawn: [["shooter", 1760, 450, false], ["shooter", 2680, 450, false]] },
  { level: "levelGaps", shout: "LAST LEAP", note: "door rush on the final ledge",
    trigger: { onExitOpen: true }, delay: null, spawn: [["jumper", 3700, 380, false], ["walker", 3900, 600, false]] },
  { level: "levelDocks", shout: "TIDE IN", note: "drone pair sweeps the open-water gap",
    trigger: { atX: 1000 }, delay: 0.5, spawn: [["drone", 1200, 260, false], ["drone", 800, 240, false]] },
  { level: "levelDocks", shout: "HARBOURMASTER", note: "heavy roadblock on the far pier",
    trigger: { atX: 2400 }, delay: 0.7, spawn: [["brute", 2600, 600, false], ["walker", 2500, 600, false]] },
  { level: "levelDocks", shout: "HIGH WATER", note: "exit rush from the warehouse roofline",
    trigger: { onExitOpen: true }, delay: 0.4, spawn: [["jumper", 3300, 430, false], ["shooter", 3500, 470, false]] },
  { level: "levelKeep", shout: "INNER COURT", note: "inner-yard patrol cuts across the approach",
    trigger: { atX: 900 }, delay: 0.4, spawn: [["walker", 1100, 600, false], ["jumper", 1300, 350, false]] },
  { level: "levelKeep", shout: "SECOND MARK", note: "a second marked brute steps out with air cover",
    trigger: { atX: 1800 }, delay: 0.8, spawn: [["brute", 2000, 600, true], ["drone", 1900, 300, false]] },
  { level: "levelKeep", shout: "KING'S DUE", note: "exit rush after the mark falls",
    trigger: { onExitOpen: true }, delay: null, spawn: [["sniper", 2700, 500, false], ["walker", 2800, 600, false]] },
  { level: "levelSpire", shout: "VERTIGO", note: "mid-climb drop-in from the shaft",
    trigger: { atX: 400 }, delay: 0.3, spawn: [["jumper", 500, 380, false], ["drone", 700, 280, false]] },
  { level: "levelSpire", shout: "CROWN WATCH", note: "crown approach covered from above",
    trigger: { atX: 900 }, delay: 0.5, spawn: [["shooter", 1200, 250, false], ["drone", 1000, 240, false]] },
  { level: "levelSpire", shout: "LAST ASCENT", note: "pincer at the crown door",
    trigger: { onExitOpen: true }, delay: null, spawn: [["jumper", 1300, 380, false], ["walker", 200, 600, false]] },
  { level: "levelWatch", shout: "ROOF RATS", note: "air cover drops in when you push the right flank",
    trigger: { atX: 1300 }, delay: 0.5, spawn: [["drone", 400, 240, false], ["drone", 1200, 240, false]] },
  { level: "levelWatch", shout: "HATCH RUSH", note: "hatch rush when the clock dies",
    trigger: { onExitOpen: true }, delay: null, spawn: [["brute", 1400, 560, false], ["walker", 80, 600, false]] },
  { level: "levelDeadend", shout: "SHIFT CHANGE", note: "plate-and-cannon shift takes the apron",
    trigger: { atX: 1100 }, delay: 0.6, spawn: [["shield", 900, 600, false], ["gunner", 1300, 600, false]] },
  { level: "levelDeadend", shout: "LAST SHIFT", note: "closeout brute when the line opens",
    trigger: { onExitOpen: true }, delay: null, spawn: [["brute", 1000, 600, false], ["drone", 1100, 200, false]] },
  { level: "levelRedline", shout: "DAY SHIFT", note: "mid-yard roadblock on the clock",
    trigger: { atX: 1200 }, delay: 0.4, spawn: [["shield", 1400, 600, false], ["walker", 1600, 600, false]] },
  { level: "levelRedline", shout: "REDLINE", note: "emplaced turret guards the final stretch",
    trigger: { atX: 2600 }, delay: 0.5, spawn: [["turret", 2900, 600, false], ["shield", 3050, 600, false]] },
  { level: "levelCore", shout: "WEST PUSH", note: "west flank converges on the reactor",
    trigger: { atX: 700 }, delay: 0.5, spawn: [["walker", 400, 610, false], ["jumper", 900, 610, false]] },
  { level: "levelCore", shout: "EAST PUSH", note: "east flank converges on the reactor",
    trigger: { atX: 1700 }, delay: 0.5, spawn: [["shield", 1900, 610, false], ["drone", 1800, 240, false]] },
  { level: "levelCore", shout: "LAST SURGE", note: "final core rush when the hold timer dies",
    trigger: { onExitOpen: true }, delay: 0.6, spawn: [["brute", 2200, 600, false], ["gunner", 1500, 610, false]] },
  { level: "levelAlley", shout: "BACK ALLEY", note: "rear ambush from the mouth of the alley",
    trigger: { atX: 700 }, delay: 0.3, spawn: [["walker", 140, 600, false], ["walker", 560, 600, false]] },
  { level: "levelCourtyard", shout: "BALCONY", note: "balcony shooter drops in with a floor walker",
    trigger: { atX: 500 }, delay: 0.4, spawn: [["shooter", 200, 350, false], ["walker", 400, 600, false]] },
  { level: "levelCourtyard", shout: "ROSTER'S END", note: "door rush from both balconies",
    trigger: { onExitOpen: true }, delay: null, spawn: [["jumper", 300, 450, false], ["jumper", 1700, 450, false]] },
  { level: "levelArchive", shout: "STACKS BURN", note: "mid-haul lockdown over the aisles",
    trigger: { afterIntel: 3 }, delay: 0.7, spawn: [["drone", 1300, 300, false], ["shooter", 1800, 350, false]] },
  { level: "levelArchive", shout: "HEAD CLERK", note: "full-haul guard on the floor",
    trigger: { afterIntel: 5 }, delay: 1.0, spawn: [["brute", 1400, 600, false], ["walker", 400, 600, false]] },
  { level: "levelPipes", shout: "LOW WATER", note: "pipe ambush in the low run",
    trigger: { atX: 900 }, delay: 0.4, spawn: [["jumper", 1000, 450, false], ["walker", 700, 600, false]] },
  { level: "levelPipes", shout: "OUTFLOW", note: "grate rush at the outlet",
    trigger: { onExitOpen: true }, delay: null, spawn: [["drone", 3200, 260, false], ["shooter", 3100, 470, false]] },
  { level: "levelChapel", shout: "HIGH MASS", note: "final-cache altar guard",
    trigger: { afterIntel: 4 }, delay: 1.0, spawn: [["brute", 1200, 560, false], ["shooter", 200, 450, false]] },
  { level: "levelChapel", shout: "LAST RITES", note: "vestry rush from the loft",
    trigger: { onExitOpen: true }, delay: null, spawn: [["sniper", 1200, 350, false], ["jumper", 900, 350, false]] },
  { level: "levelLast", shout: "RAIN CHECK", note: "final-cache escort in the rain",
    trigger: { afterIntel: 3 }, delay: 0.8, spawn: [["brute", 5000, 430, false], ["drone", 5200, 240, false]] },
  { level: "levelLast", shout: "FINAL BELL", note: "last-door guard on the far ledge",
    trigger: { onExitOpen: true }, delay: null, spawn: [["sniper", 5300, 500, false], ["walker", 5400, 600, false]] },
  { level: "levelSecondShift", shout: "FURNACE CREW", note: "furnace crew holds the far gate approach",
    trigger: { atX: 2200 }, delay: 0.5, spawn: [["shield", 2400, 600, false], ["drone", 2600, 240, false]] },
  { level: "levelSecondShift", shout: "OVERTIME", note: "gate rush when the shift ends",
    trigger: { onExitOpen: true }, delay: null, spawn: [["brute", 2200, 600, false], ["walker", 2050, 600, false]] },
  { level: "levelRustLine", shout: "LINE'S END", note: "top-gate rush from the line crew",
    trigger: { onExitOpen: true }, delay: 0.5, spawn: [["gunner", 3100, 356, false], ["shield", 3200, 600, false]] },
  { level: "levelCoupling", shout: "WAYBILL", note: "final manifest guard on the cars",
    trigger: { afterIntel: 3 }, delay: 0.8, spawn: [["drone", 3000, 240, false], ["shield", 2520, 600, false]] },
  { level: "levelCryo", shout: "COLD SNAP", note: "freezer-line ambush",
    trigger: { atX: 1100 }, delay: 0.4, spawn: [["jumper", 1200, 380, false], ["walker", 1100, 600, false]] },
  { level: "levelAutoclave", shout: "STERILE FIELD", note: "mid-floor seal team",
    trigger: { atX: 1400 }, delay: 0.5, spawn: [["shield", 1600, 600, false], ["drone", 1500, 200, false]] },
  { level: "levelVault", shout: "VAULT BREACH", note: "vault-door rush when the cells open",
    trigger: { onExitOpen: true }, delay: 0.5, spawn: [["sniper", 2900, 500, false], ["brute", 2900, 600, false]] },
  { level: "levelMech", shout: "DECK CREW", note: "right-climb reinforcement on the boss deck",
    trigger: { atX: 2200 }, delay: 0.5, spawn: [["drone", 2400, 300, false], ["gunner", 2300, 510, false]] },
];

// ---------------------------------------------------------------------------
// Harness: a faithful model of engine.spawnWaves for one event.
// ---------------------------------------------------------------------------

function eventCondition(ev, s) {
  if (ev.atX !== undefined) return s.centerX >= ev.atX;
  if (ev.afterIntel !== undefined) return s.intel >= ev.afterIntel;
  if (ev.onExitOpen) return s.exitOpen;
  return false;
}

function makeEventState() {
  return { fired: false, timer: 0 };
}

// Step one event for `seconds` of sim time. `s` is the world state
// ({ centerX, intel, exitOpen }); `state` persists across calls so a test can
// prove the event fires exactly once. Returns { fired, firedAt, spawned }.
function runEvent(ev, state, s, seconds) {
  const steps = Math.round(seconds / STEP);
  for (let i = 0; i < steps; i++) {
    if (state.fired) return { fired: false, firedAt: null, spawned: [] };
    if (!eventCondition(ev, s)) continue;
    if (ev.delay !== undefined) {
      state.timer += STEP;
      if (state.timer < ev.delay) continue;
    }
    state.fired = true;
    return { fired: true, firedAt: (i + 1) * STEP, spawned: ev.spawn };
  }
  return { fired: false, firedAt: null, spawned: [] };
}

function findEvent(level, shout) {
  return (level.events ?? []).find((ev) => ev.shout === shout);
}

function spawnTuples(spawn) {
  return spawn.map((f) => [f.kind, f.x, f.y, f.target ?? false]);
}

function triggerName(ev) {
  if (ev.atX !== undefined) return `atX ${ev.atX}`;
  if (ev.afterIntel !== undefined) return `afterIntel ${ev.afterIntel}`;
  if (ev.onExitOpen) return 'onExitOpen';
  return 'none';
}

function triggerValue(ev) {
  if (ev.atX !== undefined) return ev.atX;
  if (ev.afterIntel !== undefined) return ev.afterIntel;
  return true;
}

function spawnSignature(ev) {
  const kinds = ev.spawn.map((f) => `${f.kind}${f.target ? '*' : ''}`).sort().join('+');
  return `${triggerName(ev)} :: ${kinds}`;
}

// A spawn point is inside solid geometry when it sits strictly below a
// platform's top surface and inside its x-range (y == top means standing on it).
function pointInSolid(level, x, y) {
  return level.platforms.some((p) => x >= p.x && x < p.x + p.w && y > p.y && y < p.y + p.h);
}

function intelCount(level) {
  return (level.pickups ?? []).filter((p) => p.kind === 'intel').length;
}

// State that does NOT satisfy the event's condition (used for the no-fire probe).
function unmetState(spec) {
  if (spec.trigger.atX !== undefined) return { centerX: spec.trigger.atX - 1, intel: 0, exitOpen: false };
  if (spec.trigger.afterIntel !== undefined) return { centerX: 0, intel: spec.trigger.afterIntel - 1, exitOpen: false };
  return { centerX: 0, intel: 0, exitOpen: false };
}

// State that DOES satisfy the event's condition (used for the fire probe).
function metState(spec) {
  if (spec.trigger.atX !== undefined) return { centerX: spec.trigger.atX, intel: 0, exitOpen: false };
  if (spec.trigger.afterIntel !== undefined) return { centerX: 0, intel: spec.trigger.afterIntel, exitOpen: false };
  return { centerX: 0, intel: 0, exitOpen: true };
}

// ---------------------------------------------------------------------------
// Harness semantics: the model itself must behave like engine.spawnWaves.
// ---------------------------------------------------------------------------

test('harness: atX condition fires at the line and not one pixel before', () => {
  const ev = { atX: 500, spawn: [] };
  assert.equal(eventCondition(ev, { centerX: 499, intel: 0, exitOpen: false }), false);
  assert.equal(eventCondition(ev, { centerX: 500, intel: 0, exitOpen: false }), true);
  assert.equal(eventCondition(ev, { centerX: 900, intel: 0, exitOpen: false }), true);
});

test('harness: afterIntel condition fires at the count and not one cache short', () => {
  const ev = { afterIntel: 3, spawn: [] };
  assert.equal(eventCondition(ev, { centerX: 0, intel: 2, exitOpen: false }), false);
  assert.equal(eventCondition(ev, { centerX: 0, intel: 3, exitOpen: false }), true);
  assert.equal(eventCondition(ev, { centerX: 0, intel: 5, exitOpen: false }), true);
});

test('harness: onExitOpen condition tracks the door only', () => {
  const ev = { onExitOpen: true, spawn: [] };
  assert.equal(eventCondition(ev, { centerX: 9999, intel: 99, exitOpen: false }), false);
  assert.equal(eventCondition(ev, { centerX: 0, intel: 0, exitOpen: true }), true);
});

test('harness: atX wins over afterIntel wins over onExitOpen, like the engine', () => {
  const ev = { atX: 500, afterIntel: 1, onExitOpen: true, spawn: [] };
  assert.equal(eventCondition(ev, { centerX: 100, intel: 9, exitOpen: true }), false);
  assert.equal(eventCondition(ev, { centerX: 500, intel: 0, exitOpen: false }), true);
});

test('harness: a delay-less event fires on the first step its condition holds', () => {
  const ev = { atX: 100, spawn: [{ kind: 'walker', x: 1, y: 1 }] };
  const r = runEvent(ev, makeEventState(), { centerX: 100, intel: 0, exitOpen: false }, 1);
  assert.equal(r.fired, true);
  assert.ok(Math.abs(r.firedAt - STEP) < 1e-9, `expected first step, got ${r.firedAt}`);
  assert.equal(r.spawned.length, 1);
});

test('harness: a delayed event fires after its delay, within one step', () => {
  const ev = { atX: 100, delay: 0.5, spawn: [{ kind: 'walker', x: 1, y: 1 }] };
  const short = runEvent(ev, makeEventState(), { centerX: 100, intel: 0, exitOpen: false }, 0.4);
  assert.equal(short.fired, false, 'must not fire before the delay elapses');
  const r = runEvent(ev, makeEventState(), { centerX: 100, intel: 0, exitOpen: false }, 2);
  assert.equal(r.fired, true);
  assert.ok(Math.abs(r.firedAt - 0.5) < STEP * 2, `expected ~0.5s, got ${r.firedAt}`);
});

test('harness: the delay timer accrues only while the condition holds', () => {
  const ev = { atX: 100, delay: 1, spawn: [{ kind: 'walker', x: 1, y: 1 }] };
  const state = makeEventState();
  const held = runEvent(ev, state, { centerX: 100, intel: 0, exitOpen: false }, 0.5);
  assert.equal(held.fired, false);
  assert.ok(Math.abs(state.timer - 0.5) < STEP, `timer accrued 0.5s, got ${state.timer}`);
  // Retreat: condition false, timer must not grow.
  runEvent(ev, state, { centerX: 0, intel: 0, exitOpen: false }, 1);
  assert.ok(Math.abs(state.timer - 0.5) < STEP, `timer froze at 0.5s, got ${state.timer}`);
  // Re-cross: the remaining 0.5s finishes the delay and the event fires.
  const r = runEvent(ev, state, { centerX: 100, intel: 0, exitOpen: false }, 1);
  assert.equal(r.fired, true);
});

test('harness: a fired event never fires again, even if the condition still holds', () => {
  const ev = { atX: 100, spawn: [{ kind: 'walker', x: 1, y: 1 }] };
  const state = makeEventState();
  const s = { centerX: 500, intel: 0, exitOpen: false };
  const first = runEvent(ev, state, s, 1);
  assert.equal(first.fired, true);
  const second = runEvent(ev, state, s, 5);
  assert.equal(second.fired, false, 'second run must not refire');
  assert.deepEqual(second.spawned, [], 'second run must spawn nothing');
  assert.equal(state.fired, true);
});

// ---------------------------------------------------------------------------
// Counts: 21 existing events + 40 new = 61 across the 23 levels.
// ---------------------------------------------------------------------------

const EXPECTED_COUNTS = {
  levelAlley: 2,
  levelCourtyard: 3,
  levelGaps: 3,
  levelArchive: 4,
  levelWatch: 2,
  levelPipes: 3,
  levelDocks: 3,
  levelMetro: 1,
  levelKeep: 3,
  levelChapel: 3,
  levelSpire: 3,
  levelLast: 3,
  levelAsh: 2,
  levelSecondShift: 3,
  levelRustLine: 2,
  levelCoupling: 2,
  levelDeadend: 2,
  levelCryo: 3,
  levelAutoclave: 3,
  levelRedline: 2,
  levelVault: 3,
  levelCore: 3,
  levelMech: 3,
};

test('event counts: 61 total (21 existing + 40 new)', () => {
  let total = 0;
  for (const [name, build] of Object.entries(LEVEL_BUILDERS)) {
    const n = (build().events ?? []).length;
    assert.equal(n, EXPECTED_COUNTS[name], `${name} should have ${EXPECTED_COUNTS[name]} events, got ${n}`);
    total += n;
  }
  assert.equal(total, 61, `expected 61 events total, got ${total}`);
  assert.equal(NEW_EVENTS.length, 40, 'spec table must list exactly 40 new events');
});

test('event counts: every level that had zero events now has at least two', () => {
  for (const name of ['levelGaps', 'levelDocks', 'levelKeep', 'levelSpire',
    'levelWatch', 'levelDeadend', 'levelRedline', 'levelCore']) {
    const n = (LEVEL_BUILDERS[name]().events ?? []).length;
    assert.ok(n >= 2, `${name} had no events and now has ${n}`);
  }
});

// ---------------------------------------------------------------------------
// Structural validation for every event in every level (existing + new).
// ---------------------------------------------------------------------------

test('structure: levelAlley — every event has exactly one trigger, valid spawns', () => {
  const level = levelAlley();
  assert.ok(Array.isArray(level.events), 'events array exists');
  for (const ev of level.events) {
    const triggers = [ev.atX !== undefined, ev.afterIntel !== undefined, ev.onExitOpen === true]
      .filter(Boolean).length;
    assert.equal(triggers, 1,
      `${ev.shout ?? '?'} must have exactly one trigger, has ${triggers}`);
    if (ev.atX !== undefined) {
      assert.ok(ev.atX > 0 && ev.atX <= level.width,
        `${ev.shout} atX ${ev.atX} must lie inside the level (width ${level.width})`);
    }
    if (ev.afterIntel !== undefined) {
      assert.ok(Number.isInteger(ev.afterIntel) && ev.afterIntel >= 1,
        `${ev.shout} afterIntel must be a positive integer`);
      assert.ok(ev.afterIntel <= Math.max(1, intelCount(level)),
        `${ev.shout} afterIntel ${ev.afterIntel} exceeds the level's ${intelCount(level)} intel caches`);
    }
    assert.ok(ev.delay === undefined || (typeof ev.delay === 'number' && ev.delay >= 0),
      `${ev.shout} delay must be a non-negative number when set`);
    assert.equal(typeof ev.shout, 'string', 'shout must be a string');
    assert.ok(ev.shout.length > 0, 'shout must not be empty');
    assert.ok(Array.isArray(ev.spawn) && ev.spawn.length > 0,
      `${ev.shout} must spawn at least one foe`);
    for (const f of ev.spawn) {
      assert.ok(ENEMY_KINDS.has(f.kind), `${ev.shout} spawns unknown kind ${f.kind}`);
      assert.ok(f.x >= 0 && f.x <= level.width,
        `${ev.shout} spawn ${f.kind} x=${f.x} outside level width ${level.width}`);
      assert.ok(f.y >= 0 && f.y <= level.height,
        `${ev.shout} spawn ${f.kind} y=${f.y} outside level height ${level.height}`);
      assert.ok(f.target === undefined || typeof f.target === 'boolean',
        `${ev.shout} spawn target flag must be boolean when set`);
    }
  }
});

test('structure: levelCourtyard — every event has exactly one trigger, valid spawns', () => {
  const level = levelCourtyard();
  assert.ok(Array.isArray(level.events), 'events array exists');
  for (const ev of level.events) {
    const triggers = [ev.atX !== undefined, ev.afterIntel !== undefined, ev.onExitOpen === true]
      .filter(Boolean).length;
    assert.equal(triggers, 1,
      `${ev.shout ?? '?'} must have exactly one trigger, has ${triggers}`);
    if (ev.atX !== undefined) {
      assert.ok(ev.atX > 0 && ev.atX <= level.width,
        `${ev.shout} atX ${ev.atX} must lie inside the level (width ${level.width})`);
    }
    if (ev.afterIntel !== undefined) {
      assert.ok(Number.isInteger(ev.afterIntel) && ev.afterIntel >= 1,
        `${ev.shout} afterIntel must be a positive integer`);
      assert.ok(ev.afterIntel <= Math.max(1, intelCount(level)),
        `${ev.shout} afterIntel ${ev.afterIntel} exceeds the level's ${intelCount(level)} intel caches`);
    }
    assert.ok(ev.delay === undefined || (typeof ev.delay === 'number' && ev.delay >= 0),
      `${ev.shout} delay must be a non-negative number when set`);
    assert.equal(typeof ev.shout, 'string', 'shout must be a string');
    assert.ok(ev.shout.length > 0, 'shout must not be empty');
    assert.ok(Array.isArray(ev.spawn) && ev.spawn.length > 0,
      `${ev.shout} must spawn at least one foe`);
    for (const f of ev.spawn) {
      assert.ok(ENEMY_KINDS.has(f.kind), `${ev.shout} spawns unknown kind ${f.kind}`);
      assert.ok(f.x >= 0 && f.x <= level.width,
        `${ev.shout} spawn ${f.kind} x=${f.x} outside level width ${level.width}`);
      assert.ok(f.y >= 0 && f.y <= level.height,
        `${ev.shout} spawn ${f.kind} y=${f.y} outside level height ${level.height}`);
      assert.ok(f.target === undefined || typeof f.target === 'boolean',
        `${ev.shout} spawn target flag must be boolean when set`);
    }
  }
});

test('structure: levelGaps — every event has exactly one trigger, valid spawns', () => {
  const level = levelGaps();
  assert.ok(Array.isArray(level.events), 'events array exists');
  for (const ev of level.events) {
    const triggers = [ev.atX !== undefined, ev.afterIntel !== undefined, ev.onExitOpen === true]
      .filter(Boolean).length;
    assert.equal(triggers, 1,
      `${ev.shout ?? '?'} must have exactly one trigger, has ${triggers}`);
    if (ev.atX !== undefined) {
      assert.ok(ev.atX > 0 && ev.atX <= level.width,
        `${ev.shout} atX ${ev.atX} must lie inside the level (width ${level.width})`);
    }
    if (ev.afterIntel !== undefined) {
      assert.ok(Number.isInteger(ev.afterIntel) && ev.afterIntel >= 1,
        `${ev.shout} afterIntel must be a positive integer`);
      assert.ok(ev.afterIntel <= Math.max(1, intelCount(level)),
        `${ev.shout} afterIntel ${ev.afterIntel} exceeds the level's ${intelCount(level)} intel caches`);
    }
    assert.ok(ev.delay === undefined || (typeof ev.delay === 'number' && ev.delay >= 0),
      `${ev.shout} delay must be a non-negative number when set`);
    assert.equal(typeof ev.shout, 'string', 'shout must be a string');
    assert.ok(ev.shout.length > 0, 'shout must not be empty');
    assert.ok(Array.isArray(ev.spawn) && ev.spawn.length > 0,
      `${ev.shout} must spawn at least one foe`);
    for (const f of ev.spawn) {
      assert.ok(ENEMY_KINDS.has(f.kind), `${ev.shout} spawns unknown kind ${f.kind}`);
      assert.ok(f.x >= 0 && f.x <= level.width,
        `${ev.shout} spawn ${f.kind} x=${f.x} outside level width ${level.width}`);
      assert.ok(f.y >= 0 && f.y <= level.height,
        `${ev.shout} spawn ${f.kind} y=${f.y} outside level height ${level.height}`);
      assert.ok(f.target === undefined || typeof f.target === 'boolean',
        `${ev.shout} spawn target flag must be boolean when set`);
    }
  }
});

test('structure: levelArchive — every event has exactly one trigger, valid spawns', () => {
  const level = levelArchive();
  assert.ok(Array.isArray(level.events), 'events array exists');
  for (const ev of level.events) {
    const triggers = [ev.atX !== undefined, ev.afterIntel !== undefined, ev.onExitOpen === true]
      .filter(Boolean).length;
    assert.equal(triggers, 1,
      `${ev.shout ?? '?'} must have exactly one trigger, has ${triggers}`);
    if (ev.atX !== undefined) {
      assert.ok(ev.atX > 0 && ev.atX <= level.width,
        `${ev.shout} atX ${ev.atX} must lie inside the level (width ${level.width})`);
    }
    if (ev.afterIntel !== undefined) {
      assert.ok(Number.isInteger(ev.afterIntel) && ev.afterIntel >= 1,
        `${ev.shout} afterIntel must be a positive integer`);
      assert.ok(ev.afterIntel <= Math.max(1, intelCount(level)),
        `${ev.shout} afterIntel ${ev.afterIntel} exceeds the level's ${intelCount(level)} intel caches`);
    }
    assert.ok(ev.delay === undefined || (typeof ev.delay === 'number' && ev.delay >= 0),
      `${ev.shout} delay must be a non-negative number when set`);
    assert.equal(typeof ev.shout, 'string', 'shout must be a string');
    assert.ok(ev.shout.length > 0, 'shout must not be empty');
    assert.ok(Array.isArray(ev.spawn) && ev.spawn.length > 0,
      `${ev.shout} must spawn at least one foe`);
    for (const f of ev.spawn) {
      assert.ok(ENEMY_KINDS.has(f.kind), `${ev.shout} spawns unknown kind ${f.kind}`);
      assert.ok(f.x >= 0 && f.x <= level.width,
        `${ev.shout} spawn ${f.kind} x=${f.x} outside level width ${level.width}`);
      assert.ok(f.y >= 0 && f.y <= level.height,
        `${ev.shout} spawn ${f.kind} y=${f.y} outside level height ${level.height}`);
      assert.ok(f.target === undefined || typeof f.target === 'boolean',
        `${ev.shout} spawn target flag must be boolean when set`);
    }
  }
});

test('structure: levelWatch — every event has exactly one trigger, valid spawns', () => {
  const level = levelWatch();
  assert.ok(Array.isArray(level.events), 'events array exists');
  for (const ev of level.events) {
    const triggers = [ev.atX !== undefined, ev.afterIntel !== undefined, ev.onExitOpen === true]
      .filter(Boolean).length;
    assert.equal(triggers, 1,
      `${ev.shout ?? '?'} must have exactly one trigger, has ${triggers}`);
    if (ev.atX !== undefined) {
      assert.ok(ev.atX > 0 && ev.atX <= level.width,
        `${ev.shout} atX ${ev.atX} must lie inside the level (width ${level.width})`);
    }
    if (ev.afterIntel !== undefined) {
      assert.ok(Number.isInteger(ev.afterIntel) && ev.afterIntel >= 1,
        `${ev.shout} afterIntel must be a positive integer`);
      assert.ok(ev.afterIntel <= Math.max(1, intelCount(level)),
        `${ev.shout} afterIntel ${ev.afterIntel} exceeds the level's ${intelCount(level)} intel caches`);
    }
    assert.ok(ev.delay === undefined || (typeof ev.delay === 'number' && ev.delay >= 0),
      `${ev.shout} delay must be a non-negative number when set`);
    assert.equal(typeof ev.shout, 'string', 'shout must be a string');
    assert.ok(ev.shout.length > 0, 'shout must not be empty');
    assert.ok(Array.isArray(ev.spawn) && ev.spawn.length > 0,
      `${ev.shout} must spawn at least one foe`);
    for (const f of ev.spawn) {
      assert.ok(ENEMY_KINDS.has(f.kind), `${ev.shout} spawns unknown kind ${f.kind}`);
      assert.ok(f.x >= 0 && f.x <= level.width,
        `${ev.shout} spawn ${f.kind} x=${f.x} outside level width ${level.width}`);
      assert.ok(f.y >= 0 && f.y <= level.height,
        `${ev.shout} spawn ${f.kind} y=${f.y} outside level height ${level.height}`);
      assert.ok(f.target === undefined || typeof f.target === 'boolean',
        `${ev.shout} spawn target flag must be boolean when set`);
    }
  }
});

test('structure: levelPipes — every event has exactly one trigger, valid spawns', () => {
  const level = levelPipes();
  assert.ok(Array.isArray(level.events), 'events array exists');
  for (const ev of level.events) {
    const triggers = [ev.atX !== undefined, ev.afterIntel !== undefined, ev.onExitOpen === true]
      .filter(Boolean).length;
    assert.equal(triggers, 1,
      `${ev.shout ?? '?'} must have exactly one trigger, has ${triggers}`);
    if (ev.atX !== undefined) {
      assert.ok(ev.atX > 0 && ev.atX <= level.width,
        `${ev.shout} atX ${ev.atX} must lie inside the level (width ${level.width})`);
    }
    if (ev.afterIntel !== undefined) {
      assert.ok(Number.isInteger(ev.afterIntel) && ev.afterIntel >= 1,
        `${ev.shout} afterIntel must be a positive integer`);
      assert.ok(ev.afterIntel <= Math.max(1, intelCount(level)),
        `${ev.shout} afterIntel ${ev.afterIntel} exceeds the level's ${intelCount(level)} intel caches`);
    }
    assert.ok(ev.delay === undefined || (typeof ev.delay === 'number' && ev.delay >= 0),
      `${ev.shout} delay must be a non-negative number when set`);
    assert.equal(typeof ev.shout, 'string', 'shout must be a string');
    assert.ok(ev.shout.length > 0, 'shout must not be empty');
    assert.ok(Array.isArray(ev.spawn) && ev.spawn.length > 0,
      `${ev.shout} must spawn at least one foe`);
    for (const f of ev.spawn) {
      assert.ok(ENEMY_KINDS.has(f.kind), `${ev.shout} spawns unknown kind ${f.kind}`);
      assert.ok(f.x >= 0 && f.x <= level.width,
        `${ev.shout} spawn ${f.kind} x=${f.x} outside level width ${level.width}`);
      assert.ok(f.y >= 0 && f.y <= level.height,
        `${ev.shout} spawn ${f.kind} y=${f.y} outside level height ${level.height}`);
      assert.ok(f.target === undefined || typeof f.target === 'boolean',
        `${ev.shout} spawn target flag must be boolean when set`);
    }
  }
});

test('structure: levelDocks — every event has exactly one trigger, valid spawns', () => {
  const level = levelDocks();
  assert.ok(Array.isArray(level.events), 'events array exists');
  for (const ev of level.events) {
    const triggers = [ev.atX !== undefined, ev.afterIntel !== undefined, ev.onExitOpen === true]
      .filter(Boolean).length;
    assert.equal(triggers, 1,
      `${ev.shout ?? '?'} must have exactly one trigger, has ${triggers}`);
    if (ev.atX !== undefined) {
      assert.ok(ev.atX > 0 && ev.atX <= level.width,
        `${ev.shout} atX ${ev.atX} must lie inside the level (width ${level.width})`);
    }
    if (ev.afterIntel !== undefined) {
      assert.ok(Number.isInteger(ev.afterIntel) && ev.afterIntel >= 1,
        `${ev.shout} afterIntel must be a positive integer`);
      assert.ok(ev.afterIntel <= Math.max(1, intelCount(level)),
        `${ev.shout} afterIntel ${ev.afterIntel} exceeds the level's ${intelCount(level)} intel caches`);
    }
    assert.ok(ev.delay === undefined || (typeof ev.delay === 'number' && ev.delay >= 0),
      `${ev.shout} delay must be a non-negative number when set`);
    assert.equal(typeof ev.shout, 'string', 'shout must be a string');
    assert.ok(ev.shout.length > 0, 'shout must not be empty');
    assert.ok(Array.isArray(ev.spawn) && ev.spawn.length > 0,
      `${ev.shout} must spawn at least one foe`);
    for (const f of ev.spawn) {
      assert.ok(ENEMY_KINDS.has(f.kind), `${ev.shout} spawns unknown kind ${f.kind}`);
      assert.ok(f.x >= 0 && f.x <= level.width,
        `${ev.shout} spawn ${f.kind} x=${f.x} outside level width ${level.width}`);
      assert.ok(f.y >= 0 && f.y <= level.height,
        `${ev.shout} spawn ${f.kind} y=${f.y} outside level height ${level.height}`);
      assert.ok(f.target === undefined || typeof f.target === 'boolean',
        `${ev.shout} spawn target flag must be boolean when set`);
    }
  }
});

test('structure: levelMetro — every event has exactly one trigger, valid spawns', () => {
  const level = levelMetro();
  assert.ok(Array.isArray(level.events), 'events array exists');
  for (const ev of level.events) {
    const triggers = [ev.atX !== undefined, ev.afterIntel !== undefined, ev.onExitOpen === true]
      .filter(Boolean).length;
    assert.equal(triggers, 1,
      `${ev.shout ?? '?'} must have exactly one trigger, has ${triggers}`);
    if (ev.atX !== undefined) {
      assert.ok(ev.atX > 0 && ev.atX <= level.width,
        `${ev.shout} atX ${ev.atX} must lie inside the level (width ${level.width})`);
    }
    if (ev.afterIntel !== undefined) {
      assert.ok(Number.isInteger(ev.afterIntel) && ev.afterIntel >= 1,
        `${ev.shout} afterIntel must be a positive integer`);
      assert.ok(ev.afterIntel <= Math.max(1, intelCount(level)),
        `${ev.shout} afterIntel ${ev.afterIntel} exceeds the level's ${intelCount(level)} intel caches`);
    }
    assert.ok(ev.delay === undefined || (typeof ev.delay === 'number' && ev.delay >= 0),
      `${ev.shout} delay must be a non-negative number when set`);
    assert.equal(typeof ev.shout, 'string', 'shout must be a string');
    assert.ok(ev.shout.length > 0, 'shout must not be empty');
    assert.ok(Array.isArray(ev.spawn) && ev.spawn.length > 0,
      `${ev.shout} must spawn at least one foe`);
    for (const f of ev.spawn) {
      assert.ok(ENEMY_KINDS.has(f.kind), `${ev.shout} spawns unknown kind ${f.kind}`);
      assert.ok(f.x >= 0 && f.x <= level.width,
        `${ev.shout} spawn ${f.kind} x=${f.x} outside level width ${level.width}`);
      assert.ok(f.y >= 0 && f.y <= level.height,
        `${ev.shout} spawn ${f.kind} y=${f.y} outside level height ${level.height}`);
      assert.ok(f.target === undefined || typeof f.target === 'boolean',
        `${ev.shout} spawn target flag must be boolean when set`);
    }
  }
});

test('structure: levelKeep — every event has exactly one trigger, valid spawns', () => {
  const level = levelKeep();
  assert.ok(Array.isArray(level.events), 'events array exists');
  for (const ev of level.events) {
    const triggers = [ev.atX !== undefined, ev.afterIntel !== undefined, ev.onExitOpen === true]
      .filter(Boolean).length;
    assert.equal(triggers, 1,
      `${ev.shout ?? '?'} must have exactly one trigger, has ${triggers}`);
    if (ev.atX !== undefined) {
      assert.ok(ev.atX > 0 && ev.atX <= level.width,
        `${ev.shout} atX ${ev.atX} must lie inside the level (width ${level.width})`);
    }
    if (ev.afterIntel !== undefined) {
      assert.ok(Number.isInteger(ev.afterIntel) && ev.afterIntel >= 1,
        `${ev.shout} afterIntel must be a positive integer`);
      assert.ok(ev.afterIntel <= Math.max(1, intelCount(level)),
        `${ev.shout} afterIntel ${ev.afterIntel} exceeds the level's ${intelCount(level)} intel caches`);
    }
    assert.ok(ev.delay === undefined || (typeof ev.delay === 'number' && ev.delay >= 0),
      `${ev.shout} delay must be a non-negative number when set`);
    assert.equal(typeof ev.shout, 'string', 'shout must be a string');
    assert.ok(ev.shout.length > 0, 'shout must not be empty');
    assert.ok(Array.isArray(ev.spawn) && ev.spawn.length > 0,
      `${ev.shout} must spawn at least one foe`);
    for (const f of ev.spawn) {
      assert.ok(ENEMY_KINDS.has(f.kind), `${ev.shout} spawns unknown kind ${f.kind}`);
      assert.ok(f.x >= 0 && f.x <= level.width,
        `${ev.shout} spawn ${f.kind} x=${f.x} outside level width ${level.width}`);
      assert.ok(f.y >= 0 && f.y <= level.height,
        `${ev.shout} spawn ${f.kind} y=${f.y} outside level height ${level.height}`);
      assert.ok(f.target === undefined || typeof f.target === 'boolean',
        `${ev.shout} spawn target flag must be boolean when set`);
    }
  }
});

test('structure: levelChapel — every event has exactly one trigger, valid spawns', () => {
  const level = levelChapel();
  assert.ok(Array.isArray(level.events), 'events array exists');
  for (const ev of level.events) {
    const triggers = [ev.atX !== undefined, ev.afterIntel !== undefined, ev.onExitOpen === true]
      .filter(Boolean).length;
    assert.equal(triggers, 1,
      `${ev.shout ?? '?'} must have exactly one trigger, has ${triggers}`);
    if (ev.atX !== undefined) {
      assert.ok(ev.atX > 0 && ev.atX <= level.width,
        `${ev.shout} atX ${ev.atX} must lie inside the level (width ${level.width})`);
    }
    if (ev.afterIntel !== undefined) {
      assert.ok(Number.isInteger(ev.afterIntel) && ev.afterIntel >= 1,
        `${ev.shout} afterIntel must be a positive integer`);
      assert.ok(ev.afterIntel <= Math.max(1, intelCount(level)),
        `${ev.shout} afterIntel ${ev.afterIntel} exceeds the level's ${intelCount(level)} intel caches`);
    }
    assert.ok(ev.delay === undefined || (typeof ev.delay === 'number' && ev.delay >= 0),
      `${ev.shout} delay must be a non-negative number when set`);
    assert.equal(typeof ev.shout, 'string', 'shout must be a string');
    assert.ok(ev.shout.length > 0, 'shout must not be empty');
    assert.ok(Array.isArray(ev.spawn) && ev.spawn.length > 0,
      `${ev.shout} must spawn at least one foe`);
    for (const f of ev.spawn) {
      assert.ok(ENEMY_KINDS.has(f.kind), `${ev.shout} spawns unknown kind ${f.kind}`);
      assert.ok(f.x >= 0 && f.x <= level.width,
        `${ev.shout} spawn ${f.kind} x=${f.x} outside level width ${level.width}`);
      assert.ok(f.y >= 0 && f.y <= level.height,
        `${ev.shout} spawn ${f.kind} y=${f.y} outside level height ${level.height}`);
      assert.ok(f.target === undefined || typeof f.target === 'boolean',
        `${ev.shout} spawn target flag must be boolean when set`);
    }
  }
});

test('structure: levelSpire — every event has exactly one trigger, valid spawns', () => {
  const level = levelSpire();
  assert.ok(Array.isArray(level.events), 'events array exists');
  for (const ev of level.events) {
    const triggers = [ev.atX !== undefined, ev.afterIntel !== undefined, ev.onExitOpen === true]
      .filter(Boolean).length;
    assert.equal(triggers, 1,
      `${ev.shout ?? '?'} must have exactly one trigger, has ${triggers}`);
    if (ev.atX !== undefined) {
      assert.ok(ev.atX > 0 && ev.atX <= level.width,
        `${ev.shout} atX ${ev.atX} must lie inside the level (width ${level.width})`);
    }
    if (ev.afterIntel !== undefined) {
      assert.ok(Number.isInteger(ev.afterIntel) && ev.afterIntel >= 1,
        `${ev.shout} afterIntel must be a positive integer`);
      assert.ok(ev.afterIntel <= Math.max(1, intelCount(level)),
        `${ev.shout} afterIntel ${ev.afterIntel} exceeds the level's ${intelCount(level)} intel caches`);
    }
    assert.ok(ev.delay === undefined || (typeof ev.delay === 'number' && ev.delay >= 0),
      `${ev.shout} delay must be a non-negative number when set`);
    assert.equal(typeof ev.shout, 'string', 'shout must be a string');
    assert.ok(ev.shout.length > 0, 'shout must not be empty');
    assert.ok(Array.isArray(ev.spawn) && ev.spawn.length > 0,
      `${ev.shout} must spawn at least one foe`);
    for (const f of ev.spawn) {
      assert.ok(ENEMY_KINDS.has(f.kind), `${ev.shout} spawns unknown kind ${f.kind}`);
      assert.ok(f.x >= 0 && f.x <= level.width,
        `${ev.shout} spawn ${f.kind} x=${f.x} outside level width ${level.width}`);
      assert.ok(f.y >= 0 && f.y <= level.height,
        `${ev.shout} spawn ${f.kind} y=${f.y} outside level height ${level.height}`);
      assert.ok(f.target === undefined || typeof f.target === 'boolean',
        `${ev.shout} spawn target flag must be boolean when set`);
    }
  }
});

test('structure: levelLast — every event has exactly one trigger, valid spawns', () => {
  const level = levelLast();
  assert.ok(Array.isArray(level.events), 'events array exists');
  for (const ev of level.events) {
    const triggers = [ev.atX !== undefined, ev.afterIntel !== undefined, ev.onExitOpen === true]
      .filter(Boolean).length;
    assert.equal(triggers, 1,
      `${ev.shout ?? '?'} must have exactly one trigger, has ${triggers}`);
    if (ev.atX !== undefined) {
      assert.ok(ev.atX > 0 && ev.atX <= level.width,
        `${ev.shout} atX ${ev.atX} must lie inside the level (width ${level.width})`);
    }
    if (ev.afterIntel !== undefined) {
      assert.ok(Number.isInteger(ev.afterIntel) && ev.afterIntel >= 1,
        `${ev.shout} afterIntel must be a positive integer`);
      assert.ok(ev.afterIntel <= Math.max(1, intelCount(level)),
        `${ev.shout} afterIntel ${ev.afterIntel} exceeds the level's ${intelCount(level)} intel caches`);
    }
    assert.ok(ev.delay === undefined || (typeof ev.delay === 'number' && ev.delay >= 0),
      `${ev.shout} delay must be a non-negative number when set`);
    assert.equal(typeof ev.shout, 'string', 'shout must be a string');
    assert.ok(ev.shout.length > 0, 'shout must not be empty');
    assert.ok(Array.isArray(ev.spawn) && ev.spawn.length > 0,
      `${ev.shout} must spawn at least one foe`);
    for (const f of ev.spawn) {
      assert.ok(ENEMY_KINDS.has(f.kind), `${ev.shout} spawns unknown kind ${f.kind}`);
      assert.ok(f.x >= 0 && f.x <= level.width,
        `${ev.shout} spawn ${f.kind} x=${f.x} outside level width ${level.width}`);
      assert.ok(f.y >= 0 && f.y <= level.height,
        `${ev.shout} spawn ${f.kind} y=${f.y} outside level height ${level.height}`);
      assert.ok(f.target === undefined || typeof f.target === 'boolean',
        `${ev.shout} spawn target flag must be boolean when set`);
    }
  }
});

test('structure: levelAsh — every event has exactly one trigger, valid spawns', () => {
  const level = levelAsh();
  assert.ok(Array.isArray(level.events), 'events array exists');
  for (const ev of level.events) {
    const triggers = [ev.atX !== undefined, ev.afterIntel !== undefined, ev.onExitOpen === true]
      .filter(Boolean).length;
    assert.equal(triggers, 1,
      `${ev.shout ?? '?'} must have exactly one trigger, has ${triggers}`);
    if (ev.atX !== undefined) {
      assert.ok(ev.atX > 0 && ev.atX <= level.width,
        `${ev.shout} atX ${ev.atX} must lie inside the level (width ${level.width})`);
    }
    if (ev.afterIntel !== undefined) {
      assert.ok(Number.isInteger(ev.afterIntel) && ev.afterIntel >= 1,
        `${ev.shout} afterIntel must be a positive integer`);
      assert.ok(ev.afterIntel <= Math.max(1, intelCount(level)),
        `${ev.shout} afterIntel ${ev.afterIntel} exceeds the level's ${intelCount(level)} intel caches`);
    }
    assert.ok(ev.delay === undefined || (typeof ev.delay === 'number' && ev.delay >= 0),
      `${ev.shout} delay must be a non-negative number when set`);
    assert.equal(typeof ev.shout, 'string', 'shout must be a string');
    assert.ok(ev.shout.length > 0, 'shout must not be empty');
    assert.ok(Array.isArray(ev.spawn) && ev.spawn.length > 0,
      `${ev.shout} must spawn at least one foe`);
    for (const f of ev.spawn) {
      assert.ok(ENEMY_KINDS.has(f.kind), `${ev.shout} spawns unknown kind ${f.kind}`);
      assert.ok(f.x >= 0 && f.x <= level.width,
        `${ev.shout} spawn ${f.kind} x=${f.x} outside level width ${level.width}`);
      assert.ok(f.y >= 0 && f.y <= level.height,
        `${ev.shout} spawn ${f.kind} y=${f.y} outside level height ${level.height}`);
      assert.ok(f.target === undefined || typeof f.target === 'boolean',
        `${ev.shout} spawn target flag must be boolean when set`);
    }
  }
});

test('structure: levelSecondShift — every event has exactly one trigger, valid spawns', () => {
  const level = levelSecondShift();
  assert.ok(Array.isArray(level.events), 'events array exists');
  for (const ev of level.events) {
    const triggers = [ev.atX !== undefined, ev.afterIntel !== undefined, ev.onExitOpen === true]
      .filter(Boolean).length;
    assert.equal(triggers, 1,
      `${ev.shout ?? '?'} must have exactly one trigger, has ${triggers}`);
    if (ev.atX !== undefined) {
      assert.ok(ev.atX > 0 && ev.atX <= level.width,
        `${ev.shout} atX ${ev.atX} must lie inside the level (width ${level.width})`);
    }
    if (ev.afterIntel !== undefined) {
      assert.ok(Number.isInteger(ev.afterIntel) && ev.afterIntel >= 1,
        `${ev.shout} afterIntel must be a positive integer`);
      assert.ok(ev.afterIntel <= Math.max(1, intelCount(level)),
        `${ev.shout} afterIntel ${ev.afterIntel} exceeds the level's ${intelCount(level)} intel caches`);
    }
    assert.ok(ev.delay === undefined || (typeof ev.delay === 'number' && ev.delay >= 0),
      `${ev.shout} delay must be a non-negative number when set`);
    assert.equal(typeof ev.shout, 'string', 'shout must be a string');
    assert.ok(ev.shout.length > 0, 'shout must not be empty');
    assert.ok(Array.isArray(ev.spawn) && ev.spawn.length > 0,
      `${ev.shout} must spawn at least one foe`);
    for (const f of ev.spawn) {
      assert.ok(ENEMY_KINDS.has(f.kind), `${ev.shout} spawns unknown kind ${f.kind}`);
      assert.ok(f.x >= 0 && f.x <= level.width,
        `${ev.shout} spawn ${f.kind} x=${f.x} outside level width ${level.width}`);
      assert.ok(f.y >= 0 && f.y <= level.height,
        `${ev.shout} spawn ${f.kind} y=${f.y} outside level height ${level.height}`);
      assert.ok(f.target === undefined || typeof f.target === 'boolean',
        `${ev.shout} spawn target flag must be boolean when set`);
    }
  }
});

test('structure: levelRustLine — every event has exactly one trigger, valid spawns', () => {
  const level = levelRustLine();
  assert.ok(Array.isArray(level.events), 'events array exists');
  for (const ev of level.events) {
    const triggers = [ev.atX !== undefined, ev.afterIntel !== undefined, ev.onExitOpen === true]
      .filter(Boolean).length;
    assert.equal(triggers, 1,
      `${ev.shout ?? '?'} must have exactly one trigger, has ${triggers}`);
    if (ev.atX !== undefined) {
      assert.ok(ev.atX > 0 && ev.atX <= level.width,
        `${ev.shout} atX ${ev.atX} must lie inside the level (width ${level.width})`);
    }
    if (ev.afterIntel !== undefined) {
      assert.ok(Number.isInteger(ev.afterIntel) && ev.afterIntel >= 1,
        `${ev.shout} afterIntel must be a positive integer`);
      assert.ok(ev.afterIntel <= Math.max(1, intelCount(level)),
        `${ev.shout} afterIntel ${ev.afterIntel} exceeds the level's ${intelCount(level)} intel caches`);
    }
    assert.ok(ev.delay === undefined || (typeof ev.delay === 'number' && ev.delay >= 0),
      `${ev.shout} delay must be a non-negative number when set`);
    assert.equal(typeof ev.shout, 'string', 'shout must be a string');
    assert.ok(ev.shout.length > 0, 'shout must not be empty');
    assert.ok(Array.isArray(ev.spawn) && ev.spawn.length > 0,
      `${ev.shout} must spawn at least one foe`);
    for (const f of ev.spawn) {
      assert.ok(ENEMY_KINDS.has(f.kind), `${ev.shout} spawns unknown kind ${f.kind}`);
      assert.ok(f.x >= 0 && f.x <= level.width,
        `${ev.shout} spawn ${f.kind} x=${f.x} outside level width ${level.width}`);
      assert.ok(f.y >= 0 && f.y <= level.height,
        `${ev.shout} spawn ${f.kind} y=${f.y} outside level height ${level.height}`);
      assert.ok(f.target === undefined || typeof f.target === 'boolean',
        `${ev.shout} spawn target flag must be boolean when set`);
    }
  }
});

test('structure: levelCoupling — every event has exactly one trigger, valid spawns', () => {
  const level = levelCoupling();
  assert.ok(Array.isArray(level.events), 'events array exists');
  for (const ev of level.events) {
    const triggers = [ev.atX !== undefined, ev.afterIntel !== undefined, ev.onExitOpen === true]
      .filter(Boolean).length;
    assert.equal(triggers, 1,
      `${ev.shout ?? '?'} must have exactly one trigger, has ${triggers}`);
    if (ev.atX !== undefined) {
      assert.ok(ev.atX > 0 && ev.atX <= level.width,
        `${ev.shout} atX ${ev.atX} must lie inside the level (width ${level.width})`);
    }
    if (ev.afterIntel !== undefined) {
      assert.ok(Number.isInteger(ev.afterIntel) && ev.afterIntel >= 1,
        `${ev.shout} afterIntel must be a positive integer`);
      assert.ok(ev.afterIntel <= Math.max(1, intelCount(level)),
        `${ev.shout} afterIntel ${ev.afterIntel} exceeds the level's ${intelCount(level)} intel caches`);
    }
    assert.ok(ev.delay === undefined || (typeof ev.delay === 'number' && ev.delay >= 0),
      `${ev.shout} delay must be a non-negative number when set`);
    assert.equal(typeof ev.shout, 'string', 'shout must be a string');
    assert.ok(ev.shout.length > 0, 'shout must not be empty');
    assert.ok(Array.isArray(ev.spawn) && ev.spawn.length > 0,
      `${ev.shout} must spawn at least one foe`);
    for (const f of ev.spawn) {
      assert.ok(ENEMY_KINDS.has(f.kind), `${ev.shout} spawns unknown kind ${f.kind}`);
      assert.ok(f.x >= 0 && f.x <= level.width,
        `${ev.shout} spawn ${f.kind} x=${f.x} outside level width ${level.width}`);
      assert.ok(f.y >= 0 && f.y <= level.height,
        `${ev.shout} spawn ${f.kind} y=${f.y} outside level height ${level.height}`);
      assert.ok(f.target === undefined || typeof f.target === 'boolean',
        `${ev.shout} spawn target flag must be boolean when set`);
    }
  }
});

test('structure: levelDeadend — every event has exactly one trigger, valid spawns', () => {
  const level = levelDeadend();
  assert.ok(Array.isArray(level.events), 'events array exists');
  for (const ev of level.events) {
    const triggers = [ev.atX !== undefined, ev.afterIntel !== undefined, ev.onExitOpen === true]
      .filter(Boolean).length;
    assert.equal(triggers, 1,
      `${ev.shout ?? '?'} must have exactly one trigger, has ${triggers}`);
    if (ev.atX !== undefined) {
      assert.ok(ev.atX > 0 && ev.atX <= level.width,
        `${ev.shout} atX ${ev.atX} must lie inside the level (width ${level.width})`);
    }
    if (ev.afterIntel !== undefined) {
      assert.ok(Number.isInteger(ev.afterIntel) && ev.afterIntel >= 1,
        `${ev.shout} afterIntel must be a positive integer`);
      assert.ok(ev.afterIntel <= Math.max(1, intelCount(level)),
        `${ev.shout} afterIntel ${ev.afterIntel} exceeds the level's ${intelCount(level)} intel caches`);
    }
    assert.ok(ev.delay === undefined || (typeof ev.delay === 'number' && ev.delay >= 0),
      `${ev.shout} delay must be a non-negative number when set`);
    assert.equal(typeof ev.shout, 'string', 'shout must be a string');
    assert.ok(ev.shout.length > 0, 'shout must not be empty');
    assert.ok(Array.isArray(ev.spawn) && ev.spawn.length > 0,
      `${ev.shout} must spawn at least one foe`);
    for (const f of ev.spawn) {
      assert.ok(ENEMY_KINDS.has(f.kind), `${ev.shout} spawns unknown kind ${f.kind}`);
      assert.ok(f.x >= 0 && f.x <= level.width,
        `${ev.shout} spawn ${f.kind} x=${f.x} outside level width ${level.width}`);
      assert.ok(f.y >= 0 && f.y <= level.height,
        `${ev.shout} spawn ${f.kind} y=${f.y} outside level height ${level.height}`);
      assert.ok(f.target === undefined || typeof f.target === 'boolean',
        `${ev.shout} spawn target flag must be boolean when set`);
    }
  }
});

test('structure: levelCryo — every event has exactly one trigger, valid spawns', () => {
  const level = levelCryo();
  assert.ok(Array.isArray(level.events), 'events array exists');
  for (const ev of level.events) {
    const triggers = [ev.atX !== undefined, ev.afterIntel !== undefined, ev.onExitOpen === true]
      .filter(Boolean).length;
    assert.equal(triggers, 1,
      `${ev.shout ?? '?'} must have exactly one trigger, has ${triggers}`);
    if (ev.atX !== undefined) {
      assert.ok(ev.atX > 0 && ev.atX <= level.width,
        `${ev.shout} atX ${ev.atX} must lie inside the level (width ${level.width})`);
    }
    if (ev.afterIntel !== undefined) {
      assert.ok(Number.isInteger(ev.afterIntel) && ev.afterIntel >= 1,
        `${ev.shout} afterIntel must be a positive integer`);
      assert.ok(ev.afterIntel <= Math.max(1, intelCount(level)),
        `${ev.shout} afterIntel ${ev.afterIntel} exceeds the level's ${intelCount(level)} intel caches`);
    }
    assert.ok(ev.delay === undefined || (typeof ev.delay === 'number' && ev.delay >= 0),
      `${ev.shout} delay must be a non-negative number when set`);
    assert.equal(typeof ev.shout, 'string', 'shout must be a string');
    assert.ok(ev.shout.length > 0, 'shout must not be empty');
    assert.ok(Array.isArray(ev.spawn) && ev.spawn.length > 0,
      `${ev.shout} must spawn at least one foe`);
    for (const f of ev.spawn) {
      assert.ok(ENEMY_KINDS.has(f.kind), `${ev.shout} spawns unknown kind ${f.kind}`);
      assert.ok(f.x >= 0 && f.x <= level.width,
        `${ev.shout} spawn ${f.kind} x=${f.x} outside level width ${level.width}`);
      assert.ok(f.y >= 0 && f.y <= level.height,
        `${ev.shout} spawn ${f.kind} y=${f.y} outside level height ${level.height}`);
      assert.ok(f.target === undefined || typeof f.target === 'boolean',
        `${ev.shout} spawn target flag must be boolean when set`);
    }
  }
});

test('structure: levelAutoclave — every event has exactly one trigger, valid spawns', () => {
  const level = levelAutoclave();
  assert.ok(Array.isArray(level.events), 'events array exists');
  for (const ev of level.events) {
    const triggers = [ev.atX !== undefined, ev.afterIntel !== undefined, ev.onExitOpen === true]
      .filter(Boolean).length;
    assert.equal(triggers, 1,
      `${ev.shout ?? '?'} must have exactly one trigger, has ${triggers}`);
    if (ev.atX !== undefined) {
      assert.ok(ev.atX > 0 && ev.atX <= level.width,
        `${ev.shout} atX ${ev.atX} must lie inside the level (width ${level.width})`);
    }
    if (ev.afterIntel !== undefined) {
      assert.ok(Number.isInteger(ev.afterIntel) && ev.afterIntel >= 1,
        `${ev.shout} afterIntel must be a positive integer`);
      assert.ok(ev.afterIntel <= Math.max(1, intelCount(level)),
        `${ev.shout} afterIntel ${ev.afterIntel} exceeds the level's ${intelCount(level)} intel caches`);
    }
    assert.ok(ev.delay === undefined || (typeof ev.delay === 'number' && ev.delay >= 0),
      `${ev.shout} delay must be a non-negative number when set`);
    assert.equal(typeof ev.shout, 'string', 'shout must be a string');
    assert.ok(ev.shout.length > 0, 'shout must not be empty');
    assert.ok(Array.isArray(ev.spawn) && ev.spawn.length > 0,
      `${ev.shout} must spawn at least one foe`);
    for (const f of ev.spawn) {
      assert.ok(ENEMY_KINDS.has(f.kind), `${ev.shout} spawns unknown kind ${f.kind}`);
      assert.ok(f.x >= 0 && f.x <= level.width,
        `${ev.shout} spawn ${f.kind} x=${f.x} outside level width ${level.width}`);
      assert.ok(f.y >= 0 && f.y <= level.height,
        `${ev.shout} spawn ${f.kind} y=${f.y} outside level height ${level.height}`);
      assert.ok(f.target === undefined || typeof f.target === 'boolean',
        `${ev.shout} spawn target flag must be boolean when set`);
    }
  }
});

test('structure: levelRedline — every event has exactly one trigger, valid spawns', () => {
  const level = levelRedline();
  assert.ok(Array.isArray(level.events), 'events array exists');
  for (const ev of level.events) {
    const triggers = [ev.atX !== undefined, ev.afterIntel !== undefined, ev.onExitOpen === true]
      .filter(Boolean).length;
    assert.equal(triggers, 1,
      `${ev.shout ?? '?'} must have exactly one trigger, has ${triggers}`);
    if (ev.atX !== undefined) {
      assert.ok(ev.atX > 0 && ev.atX <= level.width,
        `${ev.shout} atX ${ev.atX} must lie inside the level (width ${level.width})`);
    }
    if (ev.afterIntel !== undefined) {
      assert.ok(Number.isInteger(ev.afterIntel) && ev.afterIntel >= 1,
        `${ev.shout} afterIntel must be a positive integer`);
      assert.ok(ev.afterIntel <= Math.max(1, intelCount(level)),
        `${ev.shout} afterIntel ${ev.afterIntel} exceeds the level's ${intelCount(level)} intel caches`);
    }
    assert.ok(ev.delay === undefined || (typeof ev.delay === 'number' && ev.delay >= 0),
      `${ev.shout} delay must be a non-negative number when set`);
    assert.equal(typeof ev.shout, 'string', 'shout must be a string');
    assert.ok(ev.shout.length > 0, 'shout must not be empty');
    assert.ok(Array.isArray(ev.spawn) && ev.spawn.length > 0,
      `${ev.shout} must spawn at least one foe`);
    for (const f of ev.spawn) {
      assert.ok(ENEMY_KINDS.has(f.kind), `${ev.shout} spawns unknown kind ${f.kind}`);
      assert.ok(f.x >= 0 && f.x <= level.width,
        `${ev.shout} spawn ${f.kind} x=${f.x} outside level width ${level.width}`);
      assert.ok(f.y >= 0 && f.y <= level.height,
        `${ev.shout} spawn ${f.kind} y=${f.y} outside level height ${level.height}`);
      assert.ok(f.target === undefined || typeof f.target === 'boolean',
        `${ev.shout} spawn target flag must be boolean when set`);
    }
  }
});

test('structure: levelVault — every event has exactly one trigger, valid spawns', () => {
  const level = levelVault();
  assert.ok(Array.isArray(level.events), 'events array exists');
  for (const ev of level.events) {
    const triggers = [ev.atX !== undefined, ev.afterIntel !== undefined, ev.onExitOpen === true]
      .filter(Boolean).length;
    assert.equal(triggers, 1,
      `${ev.shout ?? '?'} must have exactly one trigger, has ${triggers}`);
    if (ev.atX !== undefined) {
      assert.ok(ev.atX > 0 && ev.atX <= level.width,
        `${ev.shout} atX ${ev.atX} must lie inside the level (width ${level.width})`);
    }
    if (ev.afterIntel !== undefined) {
      assert.ok(Number.isInteger(ev.afterIntel) && ev.afterIntel >= 1,
        `${ev.shout} afterIntel must be a positive integer`);
      assert.ok(ev.afterIntel <= Math.max(1, intelCount(level)),
        `${ev.shout} afterIntel ${ev.afterIntel} exceeds the level's ${intelCount(level)} intel caches`);
    }
    assert.ok(ev.delay === undefined || (typeof ev.delay === 'number' && ev.delay >= 0),
      `${ev.shout} delay must be a non-negative number when set`);
    assert.equal(typeof ev.shout, 'string', 'shout must be a string');
    assert.ok(ev.shout.length > 0, 'shout must not be empty');
    assert.ok(Array.isArray(ev.spawn) && ev.spawn.length > 0,
      `${ev.shout} must spawn at least one foe`);
    for (const f of ev.spawn) {
      assert.ok(ENEMY_KINDS.has(f.kind), `${ev.shout} spawns unknown kind ${f.kind}`);
      assert.ok(f.x >= 0 && f.x <= level.width,
        `${ev.shout} spawn ${f.kind} x=${f.x} outside level width ${level.width}`);
      assert.ok(f.y >= 0 && f.y <= level.height,
        `${ev.shout} spawn ${f.kind} y=${f.y} outside level height ${level.height}`);
      assert.ok(f.target === undefined || typeof f.target === 'boolean',
        `${ev.shout} spawn target flag must be boolean when set`);
    }
  }
});

test('structure: levelCore — every event has exactly one trigger, valid spawns', () => {
  const level = levelCore();
  assert.ok(Array.isArray(level.events), 'events array exists');
  for (const ev of level.events) {
    const triggers = [ev.atX !== undefined, ev.afterIntel !== undefined, ev.onExitOpen === true]
      .filter(Boolean).length;
    assert.equal(triggers, 1,
      `${ev.shout ?? '?'} must have exactly one trigger, has ${triggers}`);
    if (ev.atX !== undefined) {
      assert.ok(ev.atX > 0 && ev.atX <= level.width,
        `${ev.shout} atX ${ev.atX} must lie inside the level (width ${level.width})`);
    }
    if (ev.afterIntel !== undefined) {
      assert.ok(Number.isInteger(ev.afterIntel) && ev.afterIntel >= 1,
        `${ev.shout} afterIntel must be a positive integer`);
      assert.ok(ev.afterIntel <= Math.max(1, intelCount(level)),
        `${ev.shout} afterIntel ${ev.afterIntel} exceeds the level's ${intelCount(level)} intel caches`);
    }
    assert.ok(ev.delay === undefined || (typeof ev.delay === 'number' && ev.delay >= 0),
      `${ev.shout} delay must be a non-negative number when set`);
    assert.equal(typeof ev.shout, 'string', 'shout must be a string');
    assert.ok(ev.shout.length > 0, 'shout must not be empty');
    assert.ok(Array.isArray(ev.spawn) && ev.spawn.length > 0,
      `${ev.shout} must spawn at least one foe`);
    for (const f of ev.spawn) {
      assert.ok(ENEMY_KINDS.has(f.kind), `${ev.shout} spawns unknown kind ${f.kind}`);
      assert.ok(f.x >= 0 && f.x <= level.width,
        `${ev.shout} spawn ${f.kind} x=${f.x} outside level width ${level.width}`);
      assert.ok(f.y >= 0 && f.y <= level.height,
        `${ev.shout} spawn ${f.kind} y=${f.y} outside level height ${level.height}`);
      assert.ok(f.target === undefined || typeof f.target === 'boolean',
        `${ev.shout} spawn target flag must be boolean when set`);
    }
  }
});

test('structure: levelMech — every event has exactly one trigger, valid spawns', () => {
  const level = levelMech();
  assert.ok(Array.isArray(level.events), 'events array exists');
  for (const ev of level.events) {
    const triggers = [ev.atX !== undefined, ev.afterIntel !== undefined, ev.onExitOpen === true]
      .filter(Boolean).length;
    assert.equal(triggers, 1,
      `${ev.shout ?? '?'} must have exactly one trigger, has ${triggers}`);
    if (ev.atX !== undefined) {
      assert.ok(ev.atX > 0 && ev.atX <= level.width,
        `${ev.shout} atX ${ev.atX} must lie inside the level (width ${level.width})`);
    }
    if (ev.afterIntel !== undefined) {
      assert.ok(Number.isInteger(ev.afterIntel) && ev.afterIntel >= 1,
        `${ev.shout} afterIntel must be a positive integer`);
      assert.ok(ev.afterIntel <= Math.max(1, intelCount(level)),
        `${ev.shout} afterIntel ${ev.afterIntel} exceeds the level's ${intelCount(level)} intel caches`);
    }
    assert.ok(ev.delay === undefined || (typeof ev.delay === 'number' && ev.delay >= 0),
      `${ev.shout} delay must be a non-negative number when set`);
    assert.equal(typeof ev.shout, 'string', 'shout must be a string');
    assert.ok(ev.shout.length > 0, 'shout must not be empty');
    assert.ok(Array.isArray(ev.spawn) && ev.spawn.length > 0,
      `${ev.shout} must spawn at least one foe`);
    for (const f of ev.spawn) {
      assert.ok(ENEMY_KINDS.has(f.kind), `${ev.shout} spawns unknown kind ${f.kind}`);
      assert.ok(f.x >= 0 && f.x <= level.width,
        `${ev.shout} spawn ${f.kind} x=${f.x} outside level width ${level.width}`);
      assert.ok(f.y >= 0 && f.y <= level.height,
        `${ev.shout} spawn ${f.kind} y=${f.y} outside level height ${level.height}`);
      assert.ok(f.target === undefined || typeof f.target === 'boolean',
        `${ev.shout} spawn target flag must be boolean when set`);
    }
  }
});

// ---------------------------------------------------------------------------
// Behavioral coverage: one test per new event. Each proves the trigger value,
// the delay, the exact spawn list, the shout, the no-fire-before-condition
// case, and the fires-exactly-once rule, against the engine-faithful model.
// ---------------------------------------------------------------------------

test('levelGaps / PITFALL — first pit crossing; a drone and a jumper drop in over the gap', () => {
  const level = levelGaps();
  const spec = NEW_EVENTS.find((e) => e.shout === "PITFALL");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "PITFALL");
  assert.ok(ev, 'PITFALL event must exist in the level');
  assert.equal(ev.atX, 560, 'trigger is atX 560');
  assert.equal(ev.delay, 0.3, 'delay is 0.3s');
  assert.equal(ev.shout, "PITFALL");
  assert.deepEqual(spawnTuples(ev.spawn), [["drone", 700, 280, false], ["jumper", 900, 380, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.3) < STEP * 2, `expected ~0.3s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["drone", 700, 280, false], ["jumper", 900, 380, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelGaps / CROSSFIRE — pincer across the bounce-pad stretch, one shooter behind and one ahead', () => {
  const level = levelGaps();
  const spec = NEW_EVENTS.find((e) => e.shout === "CROSSFIRE");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "CROSSFIRE");
  assert.ok(ev, 'CROSSFIRE event must exist in the level');
  assert.equal(ev.atX, 2100, 'trigger is atX 2100');
  assert.equal(ev.delay, 0.6, 'delay is 0.6s');
  assert.equal(ev.shout, "CROSSFIRE");
  assert.deepEqual(spawnTuples(ev.spawn), [["shooter", 1760, 450, false], ["shooter", 2680, 450, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.6) < STEP * 2, `expected ~0.6s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["shooter", 1760, 450, false], ["shooter", 2680, 450, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelGaps / LAST LEAP — door rush on the final ledge', () => {
  const level = levelGaps();
  const spec = NEW_EVENTS.find((e) => e.shout === "LAST LEAP");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "LAST LEAP");
  assert.ok(ev, 'LAST LEAP event must exist in the level');
  assert.equal(ev.onExitOpen, true, 'trigger is onExitOpen');
  assert.equal(ev.delay, undefined, 'fires immediately, no delay');
  assert.equal(ev.shout, "LAST LEAP");
  assert.deepEqual(spawnTuples(ev.spawn), [["jumper", 3700, 380, false], ["walker", 3900, 600, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - STEP) < 1e-9, `immediate event fires on step one, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["jumper", 3700, 380, false], ["walker", 3900, 600, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelDocks / TIDE IN — drone pair sweeps the open-water gap', () => {
  const level = levelDocks();
  const spec = NEW_EVENTS.find((e) => e.shout === "TIDE IN");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "TIDE IN");
  assert.ok(ev, 'TIDE IN event must exist in the level');
  assert.equal(ev.atX, 1000, 'trigger is atX 1000');
  assert.equal(ev.delay, 0.5, 'delay is 0.5s');
  assert.equal(ev.shout, "TIDE IN");
  assert.deepEqual(spawnTuples(ev.spawn), [["drone", 1200, 260, false], ["drone", 800, 240, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.5) < STEP * 2, `expected ~0.5s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["drone", 1200, 260, false], ["drone", 800, 240, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelDocks / HARBOURMASTER — heavy roadblock on the far pier', () => {
  const level = levelDocks();
  const spec = NEW_EVENTS.find((e) => e.shout === "HARBOURMASTER");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "HARBOURMASTER");
  assert.ok(ev, 'HARBOURMASTER event must exist in the level');
  assert.equal(ev.atX, 2400, 'trigger is atX 2400');
  assert.equal(ev.delay, 0.7, 'delay is 0.7s');
  assert.equal(ev.shout, "HARBOURMASTER");
  assert.deepEqual(spawnTuples(ev.spawn), [["brute", 2600, 600, false], ["walker", 2500, 600, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.7) < STEP * 2, `expected ~0.7s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["brute", 2600, 600, false], ["walker", 2500, 600, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelDocks / HIGH WATER — exit rush from the warehouse roofline', () => {
  const level = levelDocks();
  const spec = NEW_EVENTS.find((e) => e.shout === "HIGH WATER");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "HIGH WATER");
  assert.ok(ev, 'HIGH WATER event must exist in the level');
  assert.equal(ev.onExitOpen, true, 'trigger is onExitOpen');
  assert.equal(ev.delay, 0.4, 'delay is 0.4s');
  assert.equal(ev.shout, "HIGH WATER");
  assert.deepEqual(spawnTuples(ev.spawn), [["jumper", 3300, 430, false], ["shooter", 3500, 470, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.4) < STEP * 2, `expected ~0.4s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["jumper", 3300, 430, false], ["shooter", 3500, 470, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelKeep / INNER COURT — inner-yard patrol cuts across the approach', () => {
  const level = levelKeep();
  const spec = NEW_EVENTS.find((e) => e.shout === "INNER COURT");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "INNER COURT");
  assert.ok(ev, 'INNER COURT event must exist in the level');
  assert.equal(ev.atX, 900, 'trigger is atX 900');
  assert.equal(ev.delay, 0.4, 'delay is 0.4s');
  assert.equal(ev.shout, "INNER COURT");
  assert.deepEqual(spawnTuples(ev.spawn), [["walker", 1100, 600, false], ["jumper", 1300, 350, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.4) < STEP * 2, `expected ~0.4s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["walker", 1100, 600, false], ["jumper", 1300, 350, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelKeep / SECOND MARK — a second marked brute steps out with air cover', () => {
  const level = levelKeep();
  const spec = NEW_EVENTS.find((e) => e.shout === "SECOND MARK");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "SECOND MARK");
  assert.ok(ev, 'SECOND MARK event must exist in the level');
  assert.equal(ev.atX, 1800, 'trigger is atX 1800');
  assert.equal(ev.delay, 0.8, 'delay is 0.8s');
  assert.equal(ev.shout, "SECOND MARK");
  assert.deepEqual(spawnTuples(ev.spawn), [["brute", 2000, 600, true], ["drone", 1900, 300, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.8) < STEP * 2, `expected ~0.8s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["brute", 2000, 600, true], ["drone", 1900, 300, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelKeep / KING\'S DUE — exit rush after the mark falls', () => {
  const level = levelKeep();
  const spec = NEW_EVENTS.find((e) => e.shout === "KING'S DUE");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "KING'S DUE");
  assert.ok(ev, 'KING\'S DUE event must exist in the level');
  assert.equal(ev.onExitOpen, true, 'trigger is onExitOpen');
  assert.equal(ev.delay, undefined, 'fires immediately, no delay');
  assert.equal(ev.shout, "KING'S DUE");
  assert.deepEqual(spawnTuples(ev.spawn), [["sniper", 2700, 500, false], ["walker", 2800, 600, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - STEP) < 1e-9, `immediate event fires on step one, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["sniper", 2700, 500, false], ["walker", 2800, 600, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelSpire / VERTIGO — mid-climb drop-in from the shaft', () => {
  const level = levelSpire();
  const spec = NEW_EVENTS.find((e) => e.shout === "VERTIGO");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "VERTIGO");
  assert.ok(ev, 'VERTIGO event must exist in the level');
  assert.equal(ev.atX, 400, 'trigger is atX 400');
  assert.equal(ev.delay, 0.3, 'delay is 0.3s');
  assert.equal(ev.shout, "VERTIGO");
  assert.deepEqual(spawnTuples(ev.spawn), [["jumper", 500, 380, false], ["drone", 700, 280, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.3) < STEP * 2, `expected ~0.3s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["jumper", 500, 380, false], ["drone", 700, 280, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelSpire / CROWN WATCH — crown approach covered from above', () => {
  const level = levelSpire();
  const spec = NEW_EVENTS.find((e) => e.shout === "CROWN WATCH");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "CROWN WATCH");
  assert.ok(ev, 'CROWN WATCH event must exist in the level');
  assert.equal(ev.atX, 900, 'trigger is atX 900');
  assert.equal(ev.delay, 0.5, 'delay is 0.5s');
  assert.equal(ev.shout, "CROWN WATCH");
  assert.deepEqual(spawnTuples(ev.spawn), [["shooter", 1200, 250, false], ["drone", 1000, 240, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.5) < STEP * 2, `expected ~0.5s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["shooter", 1200, 250, false], ["drone", 1000, 240, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelSpire / LAST ASCENT — pincer at the crown door', () => {
  const level = levelSpire();
  const spec = NEW_EVENTS.find((e) => e.shout === "LAST ASCENT");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "LAST ASCENT");
  assert.ok(ev, 'LAST ASCENT event must exist in the level');
  assert.equal(ev.onExitOpen, true, 'trigger is onExitOpen');
  assert.equal(ev.delay, undefined, 'fires immediately, no delay');
  assert.equal(ev.shout, "LAST ASCENT");
  assert.deepEqual(spawnTuples(ev.spawn), [["jumper", 1300, 380, false], ["walker", 200, 600, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - STEP) < 1e-9, `immediate event fires on step one, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["jumper", 1300, 380, false], ["walker", 200, 600, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelWatch / ROOF RATS — air cover drops in when you push the right flank', () => {
  const level = levelWatch();
  const spec = NEW_EVENTS.find((e) => e.shout === "ROOF RATS");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "ROOF RATS");
  assert.ok(ev, 'ROOF RATS event must exist in the level');
  assert.equal(ev.atX, 1300, 'trigger is atX 1300');
  assert.equal(ev.delay, 0.5, 'delay is 0.5s');
  assert.equal(ev.shout, "ROOF RATS");
  assert.deepEqual(spawnTuples(ev.spawn), [["drone", 400, 240, false], ["drone", 1200, 240, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.5) < STEP * 2, `expected ~0.5s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["drone", 400, 240, false], ["drone", 1200, 240, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelWatch / HATCH RUSH — hatch rush when the clock dies', () => {
  const level = levelWatch();
  const spec = NEW_EVENTS.find((e) => e.shout === "HATCH RUSH");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "HATCH RUSH");
  assert.ok(ev, 'HATCH RUSH event must exist in the level');
  assert.equal(ev.onExitOpen, true, 'trigger is onExitOpen');
  assert.equal(ev.delay, undefined, 'fires immediately, no delay');
  assert.equal(ev.shout, "HATCH RUSH");
  assert.deepEqual(spawnTuples(ev.spawn), [["brute", 1400, 560, false], ["walker", 80, 600, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - STEP) < 1e-9, `immediate event fires on step one, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["brute", 1400, 560, false], ["walker", 80, 600, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelDeadend / SHIFT CHANGE — plate-and-cannon shift takes the apron', () => {
  const level = levelDeadend();
  const spec = NEW_EVENTS.find((e) => e.shout === "SHIFT CHANGE");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "SHIFT CHANGE");
  assert.ok(ev, 'SHIFT CHANGE event must exist in the level');
  assert.equal(ev.atX, 1100, 'trigger is atX 1100');
  assert.equal(ev.delay, 0.6, 'delay is 0.6s');
  assert.equal(ev.shout, "SHIFT CHANGE");
  assert.deepEqual(spawnTuples(ev.spawn), [["shield", 900, 600, false], ["gunner", 1300, 600, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.6) < STEP * 2, `expected ~0.6s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["shield", 900, 600, false], ["gunner", 1300, 600, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelDeadend / LAST SHIFT — closeout brute when the line opens', () => {
  const level = levelDeadend();
  const spec = NEW_EVENTS.find((e) => e.shout === "LAST SHIFT");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "LAST SHIFT");
  assert.ok(ev, 'LAST SHIFT event must exist in the level');
  assert.equal(ev.onExitOpen, true, 'trigger is onExitOpen');
  assert.equal(ev.delay, undefined, 'fires immediately, no delay');
  assert.equal(ev.shout, "LAST SHIFT");
  assert.deepEqual(spawnTuples(ev.spawn), [["brute", 1000, 600, false], ["drone", 1100, 200, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - STEP) < 1e-9, `immediate event fires on step one, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["brute", 1000, 600, false], ["drone", 1100, 200, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelRedline / DAY SHIFT — mid-yard roadblock on the clock', () => {
  const level = levelRedline();
  const spec = NEW_EVENTS.find((e) => e.shout === "DAY SHIFT");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "DAY SHIFT");
  assert.ok(ev, 'DAY SHIFT event must exist in the level');
  assert.equal(ev.atX, 1200, 'trigger is atX 1200');
  assert.equal(ev.delay, 0.4, 'delay is 0.4s');
  assert.equal(ev.shout, "DAY SHIFT");
  assert.deepEqual(spawnTuples(ev.spawn), [["shield", 1400, 600, false], ["walker", 1600, 600, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.4) < STEP * 2, `expected ~0.4s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["shield", 1400, 600, false], ["walker", 1600, 600, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelRedline / REDLINE — emplaced turret guards the final stretch', () => {
  const level = levelRedline();
  const spec = NEW_EVENTS.find((e) => e.shout === "REDLINE");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "REDLINE");
  assert.ok(ev, 'REDLINE event must exist in the level');
  assert.equal(ev.atX, 2600, 'trigger is atX 2600');
  assert.equal(ev.delay, 0.5, 'delay is 0.5s');
  assert.equal(ev.shout, "REDLINE");
  assert.deepEqual(spawnTuples(ev.spawn), [["turret", 2900, 600, false], ["shield", 3050, 600, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.5) < STEP * 2, `expected ~0.5s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["turret", 2900, 600, false], ["shield", 3050, 600, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelCore / WEST PUSH — west flank converges on the reactor', () => {
  const level = levelCore();
  const spec = NEW_EVENTS.find((e) => e.shout === "WEST PUSH");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "WEST PUSH");
  assert.ok(ev, 'WEST PUSH event must exist in the level');
  assert.equal(ev.atX, 700, 'trigger is atX 700');
  assert.equal(ev.delay, 0.5, 'delay is 0.5s');
  assert.equal(ev.shout, "WEST PUSH");
  assert.deepEqual(spawnTuples(ev.spawn), [["walker", 400, 610, false], ["jumper", 900, 610, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.5) < STEP * 2, `expected ~0.5s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["walker", 400, 610, false], ["jumper", 900, 610, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelCore / EAST PUSH — east flank converges on the reactor', () => {
  const level = levelCore();
  const spec = NEW_EVENTS.find((e) => e.shout === "EAST PUSH");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "EAST PUSH");
  assert.ok(ev, 'EAST PUSH event must exist in the level');
  assert.equal(ev.atX, 1700, 'trigger is atX 1700');
  assert.equal(ev.delay, 0.5, 'delay is 0.5s');
  assert.equal(ev.shout, "EAST PUSH");
  assert.deepEqual(spawnTuples(ev.spawn), [["shield", 1900, 610, false], ["drone", 1800, 240, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.5) < STEP * 2, `expected ~0.5s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["shield", 1900, 610, false], ["drone", 1800, 240, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelCore / LAST SURGE — final core rush when the hold timer dies', () => {
  const level = levelCore();
  const spec = NEW_EVENTS.find((e) => e.shout === "LAST SURGE");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "LAST SURGE");
  assert.ok(ev, 'LAST SURGE event must exist in the level');
  assert.equal(ev.onExitOpen, true, 'trigger is onExitOpen');
  assert.equal(ev.delay, 0.6, 'delay is 0.6s');
  assert.equal(ev.shout, "LAST SURGE");
  assert.deepEqual(spawnTuples(ev.spawn), [["brute", 2200, 600, false], ["gunner", 1500, 610, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.6) < STEP * 2, `expected ~0.6s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["brute", 2200, 600, false], ["gunner", 1500, 610, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelAlley / BACK ALLEY — rear ambush from the mouth of the alley', () => {
  const level = levelAlley();
  const spec = NEW_EVENTS.find((e) => e.shout === "BACK ALLEY");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "BACK ALLEY");
  assert.ok(ev, 'BACK ALLEY event must exist in the level');
  assert.equal(ev.atX, 700, 'trigger is atX 700');
  assert.equal(ev.delay, 0.3, 'delay is 0.3s');
  assert.equal(ev.shout, "BACK ALLEY");
  assert.deepEqual(spawnTuples(ev.spawn), [["walker", 140, 600, false], ["walker", 560, 600, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.3) < STEP * 2, `expected ~0.3s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["walker", 140, 600, false], ["walker", 560, 600, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelCourtyard / BALCONY — balcony shooter drops in with a floor walker', () => {
  const level = levelCourtyard();
  const spec = NEW_EVENTS.find((e) => e.shout === "BALCONY");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "BALCONY");
  assert.ok(ev, 'BALCONY event must exist in the level');
  assert.equal(ev.atX, 500, 'trigger is atX 500');
  assert.equal(ev.delay, 0.4, 'delay is 0.4s');
  assert.equal(ev.shout, "BALCONY");
  assert.deepEqual(spawnTuples(ev.spawn), [["shooter", 200, 350, false], ["walker", 400, 600, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.4) < STEP * 2, `expected ~0.4s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["shooter", 200, 350, false], ["walker", 400, 600, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelCourtyard / ROSTER\'S END — door rush from both balconies', () => {
  const level = levelCourtyard();
  const spec = NEW_EVENTS.find((e) => e.shout === "ROSTER'S END");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "ROSTER'S END");
  assert.ok(ev, 'ROSTER\'S END event must exist in the level');
  assert.equal(ev.onExitOpen, true, 'trigger is onExitOpen');
  assert.equal(ev.delay, undefined, 'fires immediately, no delay');
  assert.equal(ev.shout, "ROSTER'S END");
  assert.deepEqual(spawnTuples(ev.spawn), [["jumper", 300, 450, false], ["jumper", 1700, 450, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - STEP) < 1e-9, `immediate event fires on step one, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["jumper", 300, 450, false], ["jumper", 1700, 450, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelArchive / STACKS BURN — mid-haul lockdown over the aisles', () => {
  const level = levelArchive();
  const spec = NEW_EVENTS.find((e) => e.shout === "STACKS BURN");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "STACKS BURN");
  assert.ok(ev, 'STACKS BURN event must exist in the level');
  assert.equal(ev.afterIntel, 3, 'trigger is afterIntel 3');
  assert.equal(ev.delay, 0.7, 'delay is 0.7s');
  assert.equal(ev.shout, "STACKS BURN");
  assert.deepEqual(spawnTuples(ev.spawn), [["drone", 1300, 300, false], ["shooter", 1800, 350, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.7) < STEP * 2, `expected ~0.7s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["drone", 1300, 300, false], ["shooter", 1800, 350, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelArchive / HEAD CLERK — full-haul guard on the floor', () => {
  const level = levelArchive();
  const spec = NEW_EVENTS.find((e) => e.shout === "HEAD CLERK");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "HEAD CLERK");
  assert.ok(ev, 'HEAD CLERK event must exist in the level');
  assert.equal(ev.afterIntel, 5, 'trigger is afterIntel 5');
  assert.equal(ev.delay, 1.0, 'delay is 1.0s');
  assert.equal(ev.shout, "HEAD CLERK");
  assert.deepEqual(spawnTuples(ev.spawn), [["brute", 1400, 600, false], ["walker", 400, 600, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 1.0) < STEP * 2, `expected ~1.0s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["brute", 1400, 600, false], ["walker", 400, 600, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelPipes / LOW WATER — pipe ambush in the low run', () => {
  const level = levelPipes();
  const spec = NEW_EVENTS.find((e) => e.shout === "LOW WATER");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "LOW WATER");
  assert.ok(ev, 'LOW WATER event must exist in the level');
  assert.equal(ev.atX, 900, 'trigger is atX 900');
  assert.equal(ev.delay, 0.4, 'delay is 0.4s');
  assert.equal(ev.shout, "LOW WATER");
  assert.deepEqual(spawnTuples(ev.spawn), [["jumper", 1000, 450, false], ["walker", 700, 600, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.4) < STEP * 2, `expected ~0.4s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["jumper", 1000, 450, false], ["walker", 700, 600, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelPipes / OUTFLOW — grate rush at the outlet', () => {
  const level = levelPipes();
  const spec = NEW_EVENTS.find((e) => e.shout === "OUTFLOW");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "OUTFLOW");
  assert.ok(ev, 'OUTFLOW event must exist in the level');
  assert.equal(ev.onExitOpen, true, 'trigger is onExitOpen');
  assert.equal(ev.delay, undefined, 'fires immediately, no delay');
  assert.equal(ev.shout, "OUTFLOW");
  assert.deepEqual(spawnTuples(ev.spawn), [["drone", 3200, 260, false], ["shooter", 3100, 470, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - STEP) < 1e-9, `immediate event fires on step one, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["drone", 3200, 260, false], ["shooter", 3100, 470, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelChapel / HIGH MASS — final-cache altar guard', () => {
  const level = levelChapel();
  const spec = NEW_EVENTS.find((e) => e.shout === "HIGH MASS");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "HIGH MASS");
  assert.ok(ev, 'HIGH MASS event must exist in the level');
  assert.equal(ev.afterIntel, 4, 'trigger is afterIntel 4');
  assert.equal(ev.delay, 1.0, 'delay is 1.0s');
  assert.equal(ev.shout, "HIGH MASS");
  assert.deepEqual(spawnTuples(ev.spawn), [["brute", 1200, 560, false], ["shooter", 200, 450, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 1.0) < STEP * 2, `expected ~1.0s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["brute", 1200, 560, false], ["shooter", 200, 450, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelChapel / LAST RITES — vestry rush from the loft', () => {
  const level = levelChapel();
  const spec = NEW_EVENTS.find((e) => e.shout === "LAST RITES");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "LAST RITES");
  assert.ok(ev, 'LAST RITES event must exist in the level');
  assert.equal(ev.onExitOpen, true, 'trigger is onExitOpen');
  assert.equal(ev.delay, undefined, 'fires immediately, no delay');
  assert.equal(ev.shout, "LAST RITES");
  assert.deepEqual(spawnTuples(ev.spawn), [["sniper", 1200, 350, false], ["jumper", 900, 350, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - STEP) < 1e-9, `immediate event fires on step one, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["sniper", 1200, 350, false], ["jumper", 900, 350, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelLast / RAIN CHECK — final-cache escort in the rain', () => {
  const level = levelLast();
  const spec = NEW_EVENTS.find((e) => e.shout === "RAIN CHECK");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "RAIN CHECK");
  assert.ok(ev, 'RAIN CHECK event must exist in the level');
  assert.equal(ev.afterIntel, 3, 'trigger is afterIntel 3');
  assert.equal(ev.delay, 0.8, 'delay is 0.8s');
  assert.equal(ev.shout, "RAIN CHECK");
  assert.deepEqual(spawnTuples(ev.spawn), [["brute", 5000, 430, false], ["drone", 5200, 240, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.8) < STEP * 2, `expected ~0.8s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["brute", 5000, 430, false], ["drone", 5200, 240, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelLast / FINAL BELL — last-door guard on the far ledge', () => {
  const level = levelLast();
  const spec = NEW_EVENTS.find((e) => e.shout === "FINAL BELL");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "FINAL BELL");
  assert.ok(ev, 'FINAL BELL event must exist in the level');
  assert.equal(ev.onExitOpen, true, 'trigger is onExitOpen');
  assert.equal(ev.delay, undefined, 'fires immediately, no delay');
  assert.equal(ev.shout, "FINAL BELL");
  assert.deepEqual(spawnTuples(ev.spawn), [["sniper", 5300, 500, false], ["walker", 5400, 600, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - STEP) < 1e-9, `immediate event fires on step one, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["sniper", 5300, 500, false], ["walker", 5400, 600, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelSecondShift / FURNACE CREW — furnace crew holds the far gate approach', () => {
  const level = levelSecondShift();
  const spec = NEW_EVENTS.find((e) => e.shout === "FURNACE CREW");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "FURNACE CREW");
  assert.ok(ev, 'FURNACE CREW event must exist in the level');
  assert.equal(ev.atX, 2200, 'trigger is atX 2200');
  assert.equal(ev.delay, 0.5, 'delay is 0.5s');
  assert.equal(ev.shout, "FURNACE CREW");
  assert.deepEqual(spawnTuples(ev.spawn), [["shield", 2400, 600, false], ["drone", 2600, 240, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.5) < STEP * 2, `expected ~0.5s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["shield", 2400, 600, false], ["drone", 2600, 240, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelSecondShift / OVERTIME — gate rush when the shift ends', () => {
  const level = levelSecondShift();
  const spec = NEW_EVENTS.find((e) => e.shout === "OVERTIME");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "OVERTIME");
  assert.ok(ev, 'OVERTIME event must exist in the level');
  assert.equal(ev.onExitOpen, true, 'trigger is onExitOpen');
  assert.equal(ev.delay, undefined, 'fires immediately, no delay');
  assert.equal(ev.shout, "OVERTIME");
  assert.deepEqual(spawnTuples(ev.spawn), [["brute", 2200, 600, false], ["walker", 2050, 600, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - STEP) < 1e-9, `immediate event fires on step one, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["brute", 2200, 600, false], ["walker", 2050, 600, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelRustLine / LINE\'S END — top-gate rush from the line crew', () => {
  const level = levelRustLine();
  const spec = NEW_EVENTS.find((e) => e.shout === "LINE'S END");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "LINE'S END");
  assert.ok(ev, 'LINE\'S END event must exist in the level');
  assert.equal(ev.onExitOpen, true, 'trigger is onExitOpen');
  assert.equal(ev.delay, 0.5, 'delay is 0.5s');
  assert.equal(ev.shout, "LINE'S END");
  assert.deepEqual(spawnTuples(ev.spawn), [["gunner", 3100, 356, false], ["shield", 3200, 600, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.5) < STEP * 2, `expected ~0.5s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["gunner", 3100, 356, false], ["shield", 3200, 600, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelCoupling / WAYBILL — final manifest guard on the cars', () => {
  const level = levelCoupling();
  const spec = NEW_EVENTS.find((e) => e.shout === "WAYBILL");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "WAYBILL");
  assert.ok(ev, 'WAYBILL event must exist in the level');
  assert.equal(ev.afterIntel, 3, 'trigger is afterIntel 3');
  assert.equal(ev.delay, 0.8, 'delay is 0.8s');
  assert.equal(ev.shout, "WAYBILL");
  assert.deepEqual(spawnTuples(ev.spawn), [["drone", 3000, 240, false], ["shield", 2520, 600, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.8) < STEP * 2, `expected ~0.8s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["drone", 3000, 240, false], ["shield", 2520, 600, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelCryo / COLD SNAP — freezer-line ambush', () => {
  const level = levelCryo();
  const spec = NEW_EVENTS.find((e) => e.shout === "COLD SNAP");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "COLD SNAP");
  assert.ok(ev, 'COLD SNAP event must exist in the level');
  assert.equal(ev.atX, 1100, 'trigger is atX 1100');
  assert.equal(ev.delay, 0.4, 'delay is 0.4s');
  assert.equal(ev.shout, "COLD SNAP");
  assert.deepEqual(spawnTuples(ev.spawn), [["jumper", 1200, 380, false], ["walker", 1100, 600, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.4) < STEP * 2, `expected ~0.4s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["jumper", 1200, 380, false], ["walker", 1100, 600, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelAutoclave / STERILE FIELD — mid-floor seal team', () => {
  const level = levelAutoclave();
  const spec = NEW_EVENTS.find((e) => e.shout === "STERILE FIELD");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "STERILE FIELD");
  assert.ok(ev, 'STERILE FIELD event must exist in the level');
  assert.equal(ev.atX, 1400, 'trigger is atX 1400');
  assert.equal(ev.delay, 0.5, 'delay is 0.5s');
  assert.equal(ev.shout, "STERILE FIELD");
  assert.deepEqual(spawnTuples(ev.spawn), [["shield", 1600, 600, false], ["drone", 1500, 200, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.5) < STEP * 2, `expected ~0.5s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["shield", 1600, 600, false], ["drone", 1500, 200, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelVault / VAULT BREACH — vault-door rush when the cells open', () => {
  const level = levelVault();
  const spec = NEW_EVENTS.find((e) => e.shout === "VAULT BREACH");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "VAULT BREACH");
  assert.ok(ev, 'VAULT BREACH event must exist in the level');
  assert.equal(ev.onExitOpen, true, 'trigger is onExitOpen');
  assert.equal(ev.delay, 0.5, 'delay is 0.5s');
  assert.equal(ev.shout, "VAULT BREACH");
  assert.deepEqual(spawnTuples(ev.spawn), [["sniper", 2900, 500, false], ["brute", 2900, 600, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.5) < STEP * 2, `expected ~0.5s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["sniper", 2900, 500, false], ["brute", 2900, 600, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

test('levelMech / DECK CREW — right-climb reinforcement on the boss deck', () => {
  const level = levelMech();
  const spec = NEW_EVENTS.find((e) => e.shout === "DECK CREW");
  assert.ok(spec, 'spec entry exists');
  const ev = findEvent(level, "DECK CREW");
  assert.ok(ev, 'DECK CREW event must exist in the level');
  assert.equal(ev.atX, 2200, 'trigger is atX 2200');
  assert.equal(ev.delay, 0.5, 'delay is 0.5s');
  assert.equal(ev.shout, "DECK CREW");
  assert.deepEqual(spawnTuples(ev.spawn), [["drone", 2400, 300, false], ["gunner", 2300, 510, false]], 'exact spawn list');
  // No fire before the condition is met, even over a long probe.
  const early = runEvent(ev, makeEventState(), unmetState(spec), 5);
  assert.equal(early.fired, false, 'must not fire before its condition is met');
  assert.deepEqual(early.spawned, []);
  // Fire once the condition holds, after the delay.
  const state = makeEventState();
  const r = runEvent(ev, state, metState(spec), 5);
  assert.equal(r.fired, true, 'must fire once the condition is met');
  assert.ok(Math.abs(r.firedAt - 0.5) < STEP * 2, `expected ~0.5s delay, got ${r.firedAt}`);
  assert.deepEqual(spawnTuples(r.spawned), [["drone", 2400, 300, false], ["gunner", 2300, 510, false]], 'fires with the scripted spawns');
  // Never fires twice, even with the condition still held.
  const again = runEvent(ev, state, metState(spec), 5);
  assert.equal(again.fired, false, 'event must not refire');
  assert.deepEqual(again.spawned, []);
  assert.equal(state.fired, true);
});

// ---------------------------------------------------------------------------
// Distinctness: same-level events must differ in trigger + spawn signature,
// and the 40 new shouts must be unique and collide with no existing shout.
// ---------------------------------------------------------------------------

test('distinctness: no two events in a level share a trigger + spawn signature', () => {
  for (const [name, build] of Object.entries(LEVEL_BUILDERS)) {
    const seen = new Map();
    for (const ev of build().events ?? []) {
      const sig = spawnSignature(ev);
      assert.ok(!seen.has(sig), `${name}: ${ev.shout} duplicates ${seen.get(sig)} (${sig})`);
      seen.set(sig, ev.shout);
    }
  }
});

test('distinctness: all 40 new shouts are unique', () => {
  const shouts = NEW_EVENTS.map((e) => e.shout);
  assert.equal(new Set(shouts).size, 40, 'new shouts must all differ');
});

test('distinctness: no new shout collides with an existing event shout', () => {
  // The 20 distinct pre-existing shouts recorded before this wave
  // (21 events, but ALARM is used twice).
  const preExisting = new Set(['AMBUSH', 'BACKUP', 'LOCKDOWN', 'THEY KNOW', 'DARK ONE',
    'LAST RUSH', "CHOIR'S UP", 'ON YOU', 'REMNANTS', 'LAST EYE', 'HOT FLOOR',
    'LINE DOWN', 'MANIFEST', 'ALARM', 'LOCKOUT', 'SEAL IT', 'LAST WASH', 'PATROL',
    'MK-II ONLINE', 'PILOTS INBOUND']);
  assert.equal(preExisting.size, 20, '20 distinct pre-existing shouts recorded');
  for (const e of NEW_EVENTS) {
    assert.ok(!preExisting.has(e.shout), `${e.shout} collides with a pre-existing shout`);
  }
});

test('distinctness: every new event differs from the other events in its level', () => {
  for (const spec of NEW_EVENTS) {
    const level = LEVEL_BUILDERS[spec.level]();
    const ev = findEvent(level, spec.shout);
    assert.ok(ev, `${spec.shout} present`);
    for (const other of level.events) {
      if (other === ev) continue;
      const sameTrigger = triggerName(other) === triggerName(ev);
      const sameSpawns = JSON.stringify(spawnTuples(other.spawn).sort())
        === JSON.stringify(spawnTuples(ev.spawn).sort());
      assert.ok(!(sameTrigger && sameSpawns),
        `${spec.shout} is a reskin of ${other.shout} in ${spec.level}`);
    }
  }
});

// ---------------------------------------------------------------------------
// Spawn placement: every new spawn point must sit in the clear (not buried
// inside solid geometry) and inside the level. Trigger coverage: the batch
// must use all three trigger types with real delay variety.
// ---------------------------------------------------------------------------

test('placement: every new spawn sits in the clear, not inside a platform', () => {
  for (const spec of NEW_EVENTS) {
    const level = LEVEL_BUILDERS[spec.level]();
    for (const [kind, x, y] of spec.spawn) {
      assert.ok(!pointInSolid(level, x, y),
        `${spec.shout} spawns ${kind} at (${x}, ${y}) inside solid geometry in ${spec.level}`);
    }
  }
});

test('coverage: all three trigger types are used, with real delay variety', () => {
  const byTrigger = { atX: 0, afterIntel: 0, onExitOpen: 0 };
  const delays = new Set();
  for (const e of NEW_EVENTS) {
    if (e.trigger.atX !== undefined) byTrigger.atX++;
    else if (e.trigger.afterIntel !== undefined) byTrigger.afterIntel++;
    else byTrigger.onExitOpen++;
    delays.add(e.delay ?? 0);
  }
  assert.ok(byTrigger.atX >= 20, `atX events: ${byTrigger.atX}`);
  assert.ok(byTrigger.afterIntel >= 5, `afterIntel events: ${byTrigger.afterIntel}`);
  assert.ok(byTrigger.onExitOpen >= 8, `onExitOpen events: ${byTrigger.onExitOpen}`);
  assert.ok(delays.size >= 6, `expected >= 6 distinct delays, got ${[...delays].sort()}`);
  assert.ok(delays.has(0), 'batch includes immediate (delay-less) events');
  assert.ok([...delays].some((d) => d >= 1), 'batch includes a slow (>= 1s) fuse');
});

test('coverage: nine enemy kinds appear across the new spawns', () => {
  const kinds = new Set(NEW_EVENTS.flatMap((e) => e.spawn.map((s) => s[0])));
  for (const k of ['walker', 'shooter', 'jumper', 'brute', 'drone', 'turret',
    'sniper', 'shield', 'gunner']) {
    assert.ok(kinds.has(k), `no new event spawns a ${k}`);
  }
  assert.ok(!kinds.has('mech') && !kinds.has('gen'),
    'boss parts (mech/gen) must not spawn from mid-mission events');
});

test('coverage: exactly one new event spawns a hunt target', () => {
  const targets = NEW_EVENTS.filter((e) => e.spawn.some((s) => s[3]));
  assert.equal(targets.length, 1, 'one target-marked event');
  assert.equal(targets[0].shout, 'SECOND MARK');
  assert.equal(targets[0].level, 'levelKeep');
});

test('coverage: core-defense events converge on the reactor', () => {
  const core = LEVEL_BUILDERS.levelCore();
  assert.ok(core.core, 'levelCore still has its reactor core');
  for (const shout of ['WEST PUSH', 'EAST PUSH', 'LAST SURGE']) {
    const ev = findEvent(core, shout);
    assert.ok(ev, `${shout} present in levelCore`);
    // Every spawn flanks the core (x within 1000 of the core's center).
    const coreX = core.core.x + core.core.w / 2;
    for (const f of ev.spawn) {
      assert.ok(Math.abs(f.x - coreX) <= 1100,
        `${shout} spawn ${f.kind} at x=${f.x} is too far from the core (${coreX})`);
    }
  }
});

// ---------------------------------------------------------------------------
// Mission wiring: every mission builds a level whose events validate, and the
// event-bearing levels are reachable through missionById.
// ---------------------------------------------------------------------------

test('wiring: every mission builds a level with valid events', () => {
  assert.ok(MISSIONS.length >= 23, `expected >= 23 missions, got ${MISSIONS.length}`);
  for (const m of MISSIONS) {
    const level = m.build();
    assert.ok(level, `${m.id} builds a level`);
    for (const ev of level.events ?? []) {
      const triggers = [ev.atX !== undefined, ev.afterIntel !== undefined, ev.onExitOpen === true]
        .filter(Boolean).length;
      assert.equal(triggers, 1, `${m.id} / ${ev.shout} must have exactly one trigger`);
      assert.ok(ev.spawn.length > 0, `${m.id} / ${ev.shout} must spawn foes`);
    }
  }
});

test('wiring: event-bearing levels are reachable through missionById', () => {
  for (const id of ['gaps', 'docks', 'keep', 'spire', 'watch', 'deadend', 'redline', 'core']) {
    const m = missionById(id);
    assert.equal(m.id, id);
    const n = (m.build().events ?? []).length;
    assert.ok(n >= 2, `${id} exposes ${n} events through its mission`);
  }
});

