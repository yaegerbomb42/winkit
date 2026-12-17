// tests/expedition-flow.test.mjs — Wave 0.1 room-to-room level loading:
// ExpeditionEngine run flow -> ExpeditionLevelAdapter -> StickshotGame
// .loadExpeditionLevel, exit -> draft/map/merchant, boss spawn, run-state
// carry, defeat path, and the ExpeditionUI DOM screens.
//
// The engine is driven headlessly through the canonical harness
// (tests/sim-harness.mjs): stub canvas/document/window/localStorage, sim()
// stepped directly (fixed 60 Hz steps) instead of starting the rAF loop.
// This file used to carry its own copy of those stubs; the Worker 2
// systems verification consolidated all three copies into sim-harness.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  newGame, track, step, stepUntil, killAll, walkToExit, FakeElement,
  STEP, PLAYER_HP, ExpeditionEngine, ExpeditionLevelAdapter, ROOM_TEMPLATES,
} from './sim-harness.mjs';
const { MERCHANT_ITEMS } = await import('../src/game/expedition/ExpeditionEngine.ts');
const { ExpeditionUI } = await import('../src/game/expedition/ExpeditionUI.ts');

/** Load a node into the engine with a carried run state; returns callbacks. */
function loadNode(game, run, node, hooks = {}) {
  const level = ExpeditionLevelAdapter.nodeToLevel(node, 'lab');
  const kind = node.category === 'boss' ? 'boss' : node.template.spawns.length > 0 ? 'exterminate' : 'extract';
  const carry = run.playerStateForEngine();
  let exited = false;
  let defeated = false;
  game.loadExpeditionLevel(level, {
    roomName: node.template.name,
    floor: node.floor,
    kind,
    hp: carry.hp,
    maxHp: carry.maxHp,
    armor: carry.armor,
    weapon: run.run.activeWeapon,
    onExit: () => { exited = true; hooks.onExit?.(); },
    onDefeated: () => { defeated = true; hooks.onDefeated?.(); },
  });
  return {
    level,
    kind,
    get exited() { return exited; },
    get defeated() { return defeated; },
  };
}

// stepUntil / killAll / walkToExit come from sim-harness.mjs now (its
// stepUntil also advances game.time per step, mimicking the frame clock).

function allButtons(root) {
  const out = [];
  const walk = (el) => {
    if (el.tagName === 'BUTTON') out.push(el);
    for (const c of el.children) walk(c);
  };
  walk(root);
  return out;
}

function overlayEls() {
  const mk = (tag) => new FakeElement(tag);
  const overlay = mk('div');
  overlay.classList.add('hidden');
  return {
    overlay,
    kicker: mk('div'),
    title: mk('div'),
    body: mk('div'),
    btns: mk('div'),
    stars: mk('div'),
    rows: mk('div'),
  };
}

// ─── loadExpeditionLevel ───────────────────────────────────────────────────

test('flow: loadExpeditionLevel loads the start room and plays it', () => {
  const game = newGame();
  const run = new ExpeditionEngine();
  run.startRun(42, 'rifle');
  const node = run.getCurrentRoom();
  assert.ok(node);
  assert.equal(node.category, 'start');
  const loaded = loadNode(game, run, node);
  assert.equal(game.mode, 'playing');
  assert.ok(game.isExpedition());
  assert.equal(game.level.width, Math.max(node.template.width, 1280));
  assert.equal(game.player.x, game.level.spawn.x);
  assert.equal(game.player.hp, PLAYER_HP);
  assert.equal(game.player.weapon, 'rifle');
  assert.equal(game.enemies.length, 0);
  // Start room is 'extract': the door is open from the start.
  assert.equal(loaded.kind, 'extract');
  assert.equal(game.exitOpen, true);
  game.destroy();
});

test('flow: exit opens only after the roster is empty, then fires onExit', () => {
  const game = newGame();
  const run = new ExpeditionEngine();
  run.startRun(7, 'rifle');
  const node = run.getCurrentRoom();
  const exits = run.getAvailableExits();
  assert.ok(exits.length > 0);
  const combat = exits.find((n) => n.template.spawns.length > 0) ?? exits[0];
  const loaded = loadNode(game, run, combat);
  assert.ok(game.enemies.length > 0, 'combat node should spawn enemies');
  assert.equal(game.exitOpen, false);
  // Reaching the door early does nothing.
  walkToExit(game);
  game.sim(STEP);
  assert.equal(loaded.exited, false);
  assert.equal(game.mode, 'playing');
  // Clear the roster: the door opens, the exit fires, the sim halts.
  killAll(game);
  assert.ok(stepUntil(game, () => game.exitOpen), 'exit should open after clear');
  walkToExit(game);
  assert.ok(stepUntil(game, () => loaded.exited), 'onExit should fire at the door');
  assert.equal(game.mode, 'paused');
  assert.equal(loaded.exited, true);
  game.destroy();
});

test('flow: run state (HP/armor) carries between rooms instead of resetting', () => {
  const game = newGame();
  const run = new ExpeditionEngine();
  run.startRun(99, 'rifle');
  const node = run.getCurrentRoom();
  const loaded = loadNode(game, run, node);
  assert.equal(loaded.exited, false);
  // Take damage in the room, then leave through the exit.
  game.player.armor = 0;
  game.player.invuln = 0;
  game.hurtPlayer(2, 1);
  assert.equal(game.player.hp, PLAYER_HP - 2);
  walkToExit(game);
  assert.ok(stepUntil(game, () => loaded.exited), 'onExit should fire');
  // The run layer banks the post-room state and reloads it into the next room.
  const st = game.getExpeditionPlayerState();
  run.syncFromEnginePlayer(st.hp, st.maxHp, st.armor);
  assert.ok(run.run.currentHealth < run.run.maxHealth, 'run health should reflect the damage');
  const next = run.getAvailableExits()[0];
  loadNode(game, run, next);
  assert.equal(game.mode, 'playing');
  assert.equal(game.player.hp, PLAYER_HP - 2, 'hearts must carry, not reset to full');
  game.destroy();
});

test('flow: boss room spawns the mech and opens the exit only when it dies', () => {
  const game = newGame();
  const run = new ExpeditionEngine();
  run.startRun(1234, 'rifle');
  const bossNode = Object.values(run.run.graph.nodes).find((n) => n.category === 'boss');
  assert.ok(bossNode, 'graph must have a boss node');
  // The boss arena rotates by seed across all boss templates; whatever it
  // is, it must be a boss template (the mech + pylon spawns are asserted
  // below once the room loads).
  assert.equal(bossNode.template.category, 'boss');
  const loaded = loadNode(game, run, bossNode);
  assert.equal(loaded.kind, 'boss');
  const mech = game.enemies.find((e) => e.kind === 'mech');
  assert.ok(mech, 'mech must spawn in the boss room');
  assert.ok(game.enemies.some((e) => e.kind === 'gen'), 'pylon gens must spawn');
  assert.equal(game.exitOpen, false);
  // Killing the pylons alone does not open the door.
  for (const e of game.enemies) if (e.kind === 'gen') e.alive = false;
  game.sim(STEP);
  assert.equal(game.exitOpen, false);
  // Killing the mech opens it; the exit fires onExit.
  mech.alive = false;
  assert.ok(stepUntil(game, () => game.exitOpen), 'exit should open when the mech dies');
  walkToExit(game);
  assert.ok(stepUntil(game, () => loaded.exited), 'onExit should fire in the boss room');
  assert.equal(game.mode, 'paused');
  game.destroy();
});

test('flow: death in an expedition calls onDefeated via retry, not campaign retry', () => {
  const game = newGame();
  const run = new ExpeditionEngine();
  run.startRun(5, 'rifle');
  const node = run.getCurrentRoom();
  const loaded = loadNode(game, run, node);
  game.player.armor = 0;
  game.player.invuln = 0;
  game.player.hp = 1;
  game.hurtPlayer(5, 1);
  assert.equal(game.mode, 'dead');
  assert.equal(loaded.defeated, false, 'die() itself does not call onDefeated');
  game.retry();
  assert.equal(loaded.defeated, true, 'confirm/retry routes to the run layer');
  assert.equal(game.mode, 'dead', 'engine must not silently load a campaign mission');
  game.destroy();
});

test('flow: campaign entry points clear the expedition session', () => {
  const game = newGame();
  const run = new ExpeditionEngine();
  run.startRun(5, 'rifle');
  loadNode(game, run, run.getCurrentRoom());
  assert.ok(game.isExpedition());
  game.backToTitle();
  assert.equal(game.isExpedition(), false);
  assert.equal(game.mode, 'title');
  game.destroy();
});

// ─── ExpeditionEngine: merchant + conversion ───────────────────────────────

test('flow: merchant buys heal/armor/augment and refuse when broke or full', () => {
  const run = new ExpeditionEngine();
  run.startRun(77, 'rifle');
  assert.equal(MERCHANT_ITEMS.length, 3);
  // Full health: heal refuses without charging.
  const full = run.buyMerchantItem('heal');
  assert.equal(full.ok, false);
  assert.equal(run.run.creditsEarned, 0);
  // Earn credits, take damage, then heal.
  run.run.creditsEarned = 200;
  run.run.currentHealth = 40;
  const healed = run.buyMerchantItem('heal');
  assert.equal(healed.ok, true);
  assert.equal(run.run.currentHealth, 90);
  assert.equal(run.run.creditsEarned, 170);
  // Armor: full refuses, then buy after taking armor damage.
  const armorFull = run.buyMerchantItem('armor');
  assert.equal(armorFull.ok, false);
  run.run.currentArmor = 0;
  const armored = run.buyMerchantItem('armor');
  assert.equal(armored.ok, true);
  assert.equal(run.run.currentArmor, 25);
  assert.equal(run.run.creditsEarned, 130);
  // Augment: deterministic per seed, installs and stacks.
  const bought = run.buyMerchantItem('augment');
  assert.equal(bought.ok, true);
  assert.ok(bought.augmentId);
  assert.equal(run.run.activeAugmentations[bought.augmentId], 1);
  assert.equal(run.run.creditsEarned, 55);
  // Broke: refuses.
  run.run.creditsEarned = 10;
  assert.equal(run.buyMerchantItem('heal').ok, false);
  assert.equal(run.buyMerchantItem('augment').ok, false);
  assert.equal(run.buyMerchantItem('nope').ok, false);
  assert.equal(run.run.creditsEarned, 10);
});

test('flow: health/armor conversion round-trips through engine units', () => {
  const run = new ExpeditionEngine();
  run.startRun(11, 'rifle');
  // Full run health -> full hearts, 25 armor -> 1 plate.
  assert.deepEqual(run.playerStateForEngine(), { hp: PLAYER_HP, maxHp: PLAYER_HP, armor: 1 });
  // Half health -> roughly half the hearts; no armor -> no plates.
  run.run.currentHealth = 50;
  run.run.currentArmor = 0;
  const half = run.playerStateForEngine();
  assert.equal(half.hp, Math.round(PLAYER_HP / 2));
  assert.equal(half.armor, 0);
  // Writing engine state back lands on the same run values.
  run.syncFromEnginePlayer(half.hp, PLAYER_HP, 1);
  assert.equal(run.run.currentHealth, Math.round((half.hp / PLAYER_HP) * 100));
  assert.equal(run.run.currentArmor, 25);
});

test('flow: draft is offered on combat clears and applies the pick', () => {
  const run = new ExpeditionEngine();
  run.startRun(2026, 'rifle');
  const combat = Object.values(run.run.graph.nodes).find((n) => n.category === 'combat');
  assert.ok(combat);
  run.run.currentNodeId = combat.id;
  const cleared = run.onRoomCleared();
  assert.equal(cleared.draftAvailable, true);
  assert.equal(run.run.draftOptions.length, 3);
  const ids = new Set(run.run.draftOptions.map((a) => a.id));
  assert.equal(ids.size, 3, 'draft options must be distinct');
  const picked = run.run.draftOptions[0];
  run.selectDraftAugmentation(picked.id);
  assert.equal(run.run.activeAugmentations[picked.id], 1);
  assert.equal(run.run.draftOptions, null);
  assert.equal(run.run.status, 'active');
});

// ─── ExpeditionUI (fake DOM) ───────────────────────────────────────────────

test('flow: draft screen renders 3 options and reports the pick', () => {
  const els = overlayEls();
  const ui = new ExpeditionUI(els);
  const run = new ExpeditionEngine();
  run.startRun(2026, 'rifle');
  run.generateAugmentationDraft();
  const options = run.run.draftOptions;
  let picked = null;
  ui.showDraft(options, (id) => { picked = id; });
  assert.equal(ui.isShowing(), true);
  assert.equal(els.overlay.classList.contains('hidden'), false);
  const buttons = allButtons(els.body);
  assert.equal(buttons.length, 3);
  for (const aug of options) {
    assert.ok(els.body.textContent.includes(aug.name), `draft must show ${aug.name}`);
  }
  buttons[1].click();
  assert.equal(picked, options[1].id);
  ui.hide();
  assert.equal(ui.isShowing(), false);
  assert.equal(els.overlay.classList.contains('hidden'), true);
});

test('flow: merchant screen buys, refreshes the wallet, and leaves', () => {
  const els = overlayEls();
  const ui = new ExpeditionUI(els);
  const run = new ExpeditionEngine();
  run.startRun(77, 'rifle');
  run.run.creditsEarned = 100;
  run.run.currentHealth = 40;
  let left = false;
  const calls = [];
  ui.showMerchant(run, (id) => { calls.push(id); return run.buyMerchantItem(id); }, () => { left = true; });
  assert.equal(ui.isShowing(), true);
  assert.ok(els.body.textContent.includes('100¢'), 'wallet must show credits');
  const buyButtons = allButtons(els.body).filter((b) => b.textContent.startsWith('Buy'));
  assert.equal(buyButtons.length, 3);
  // Heal is affordable and needed: buy it, wallet refreshes to 70¢.
  buyButtons[0].click();
  assert.deepEqual(calls, ['heal']);
  assert.equal(run.run.currentHealth, 90);
  assert.ok(els.body.textContent.includes('70¢'), 'wallet must refresh after a buy');
  assert.ok(els.body.textContent.includes('Patched up'), 'buy result must be shown');
  // Leave via the footer button.
  const leave = allButtons(els.btns)[0];
  assert.ok(leave.textContent.includes('Leave'));
  leave.click();
  assert.equal(left, true);
});

test('flow: map screen lists exits and reports the chosen node', () => {
  const els = overlayEls();
  const ui = new ExpeditionUI(els);
  const run = new ExpeditionEngine();
  run.startRun(42, 'rifle');
  const exits = run.getAvailableExits();
  assert.ok(exits.length > 0);
  let picked = null;
  ui.showMap(run, (id) => { picked = id; });
  assert.equal(ui.isShowing(), true);
  const buttons = allButtons(els.body);
  assert.equal(buttons.length, exits.length);
  for (const node of exits) {
    assert.ok(els.body.textContent.includes(node.template.name), `map must list ${node.template.name}`);
  }
  buttons[0].click();
  assert.equal(picked, exits[0].id);
});

// ─── End-to-end: start -> clear -> draft -> next room ──────────────────────

test('flow: start room -> clear -> draft -> next room plays end to end', () => {
  const game = newGame();
  const run = new ExpeditionEngine();
  run.startRun(31415, 'rifle');
  const els = overlayEls();
  const ui = new ExpeditionUI(els);

  // Room 1: start room, door open, walk out.
  let exited = false;
  const start = run.getCurrentRoom();
  game.loadExpeditionLevel(ExpeditionLevelAdapter.nodeToLevel(start, 'lab'), {
    roomName: start.template.name, floor: start.floor, kind: 'extract',
    hp: PLAYER_HP, maxHp: PLAYER_HP, armor: 1, weapon: 'rifle',
    onExit: () => { exited = true; },
    onDefeated: () => {},
  });
  walkToExit(game);
  assert.ok(stepUntil(game, () => exited), 'start room exit must fire');
  assert.equal(game.mode, 'paused');

  // Run layer: no draft for the start room, straight to the map.
  const cleared = run.onRoomCleared();
  assert.equal(cleared.draftAvailable, false);
  let nextId = null;
  ui.showMap(run, (id) => { nextId = id; });
  allButtons(els.body)[0].click();
  assert.ok(nextId);
  const next = run.moveToNextRoom(nextId);
  assert.equal(run.run.currentNodeId, nextId);

  // Room 2: combat room, clear it, draft an augment, keep playing.
  const carry = run.playerStateForEngine();
  let exited2 = false;
  game.loadExpeditionLevel(ExpeditionLevelAdapter.nodeToLevel(next, 'lab'), {
    roomName: next.template.name, floor: next.floor,
    kind: next.template.spawns.length > 0 ? 'exterminate' : 'extract',
    hp: carry.hp, maxHp: carry.maxHp, armor: carry.armor, weapon: 'rifle',
    onExit: () => { exited2 = true; },
    onDefeated: () => {},
  });
  assert.equal(game.mode, 'playing');
  killAll(game);
  assert.ok(stepUntil(game, () => game.exitOpen), 'room 2 exit must open after clear');
  walkToExit(game);
  assert.ok(stepUntil(game, () => exited2), 'room 2 exit must fire');
  const st = game.getExpeditionPlayerState();
  run.syncFromEnginePlayer(st.hp, st.maxHp, st.armor);
  const cleared2 = run.onRoomCleared();
  if (cleared2.draftAvailable) {
    let picked = null;
    ui.showDraft(run.run.draftOptions, (id) => { picked = id; });
    allButtons(els.body)[0].click();
    assert.ok(picked);
    run.selectDraftAugmentation(picked);
    assert.equal(run.run.activeAugmentations[picked], 1);
  }
  game.destroy();
});
