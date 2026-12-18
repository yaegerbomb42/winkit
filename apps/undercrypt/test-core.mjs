// Node tests for the Undercrypt core (extracted between the CORE markers).
// Run: node apps/undercrypt/test-core.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
const core = html.split('/*__CORE_START__*/')[1].split('/*__CORE_END__*/')[0];
const UC = new Function(core + '; return UC;')();
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

// Determinism + connectivity: same seed+depth identical; stairs reachable.
for (const seed of ['ossuary-bell-101', 'gloom-ash-7', 'daily', 'x']) {
  for (let depth = 1; depth <= 10; depth++) {
    const a = UC.genFloor(seed, depth), b = UC.genFloor(seed, depth);
    assert.deepEqual([...a.tiles], [...b.tiles]); n++;
    const dist = UC.bfsDistances(a.tiles, a.start.x, a.start.y);
    if (depth < 10) ok(dist[UC.idx(a.stairs.x, a.stairs.y)] > 0, `stairs reachable ${seed} d${depth}`);
    else ok(a.items.some(i => i.kind === 'amulet'), 'amulet on depth 10');
    ok(a.ents.length >= 3, 'enemies spawned');
  }
}

// Helper: bare run on a hand-built floor.
function bareRun() {
  const run = UC.newRun('test');
  UC.loadFloor(run, null);
  run.tiles = new Uint8Array(UC.MAP_W * UC.MAP_H); // all wall
  run.ents = []; run.items = [];
  run.explored = new Uint8Array(UC.MAP_W * UC.MAP_H);
  return run;
}
function carve(run, cells) { for (const [x, y] of cells) run.tiles[UC.idx(x, y)] = UC.T.FLOOR; }
function ent(run, type, x, y) {
  const e = { type, x, y, hp: 20, maxhp: 20, atk: 1, def: 0, xp: 1, speed: 1, energy: 0,
              bolts: type === 'cultist' ? 3 : 0, elite: false, boss: false,
              ghost: type === 'wraith', slow: false, ranged: type === 'cultist', cool: 0, aggro: 0 };
  run.ents.push(e); return e;
}

// Pursuit rounds a corner (greedy step-toward used to stick on the wall).
{
  const run = bareRun();
  // L-corridor: enemy at (5,5), wall column forces path down then right to player (9,9)
  const cells = [];
  for (let y = 5; y <= 9; y++) cells.push([5, y]);
  for (let x = 5; x <= 9; x++) cells.push([x, 9]);
  carve(run, cells);
  run.player.x = 9; run.player.y = 9;
  const e = ent(run, 'skeleton', 5, 5); e.aggro = 6; // alerted, now out of sight
  UC.recomputeFOV(run);
  const rng = UC.makeRng('pursuit');
  let reached = false;
  for (let t = 0; t < 12 && !reached; t++) {
    e.aggro = 6;
    UC.enemyTurn(run, rng, []);
    if (Math.abs(e.x - 9) + Math.abs(e.y - 9) === 1) reached = true;
  }
  ok(reached, `alerted enemy paths around corner to player (ended ${e.x},${e.y})`);
  ok(run.tiles[UC.idx(e.x, e.y)] !== UC.T.WALL, 'enemy never inside a wall');
}

// Aggro memory decays; unalerted enemy does not beeline.
{
  const run = bareRun();
  const cells = []; for (let x = 5; x <= 15; x++) cells.push([x, 5]);
  carve(run, cells);
  run.player.x = 15; run.player.y = 5;
  const e = ent(run, 'rat', 5, 5); e.aggro = 2;
  run.visible = {}; // out of sight
  const rng = UC.makeRng('decay');
  UC.enemyTurn(run, rng, []); ok(e.aggro === 1, 'aggro decays out of sight');
  UC.enemyTurn(run, rng, []); ok(e.aggro === 0, 'aggro fully decays');
}

// Cultist backs away when the player closes inside bolt range.
{
  const run = bareRun();
  const cells = []; for (let x = 3; x <= 15; x++) cells.push([x, 5]);
  carve(run, cells);
  run.player.x = 8; run.player.y = 5;
  const e = ent(run, 'cultist', 6, 5); // dist 2 < 4
  UC.recomputeFOV(run);
  UC.enemyTurn(run, UC.makeRng('kite'), []);
  ok(Math.abs(e.x - 8) > 2, `cultist kites away (x=${e.x})`);
}

// Shrine is not wasted at full HP; heals + consumes when hurt (via wait).
{
  const run = bareRun(); carve(run, [[5, 5], [6, 5]]);
  run.player.x = 5; run.player.y = 5;
  run.tiles[UC.idx(5, 5)] = UC.T.SHRINE;
  const rng = UC.makeRng('shrine');
  UC.playerAct(run, rng, 'wait', {});
  ok(run.tiles[UC.idx(5, 5)] === UC.T.SHRINE, 'shrine kept at full HP');
  run.player.hp = 3;
  UC.playerAct(run, rng, 'wait', {});
  ok(run.player.hp === run.player.maxhp, 'shrine fully heals');
  ok(run.tiles[UC.idx(5, 5)] === UC.T.FLOOR, 'shrine consumed after healing');
}

// Stacked items on one cell are all picked up in one step.
{
  const run = bareRun(); carve(run, [[5, 5], [6, 5]]);
  run.player.x = 5; run.player.y = 5;
  run.items = [{ kind: 'gold', x: 6, y: 5, amount: 17 }, { kind: 'potion', x: 6, y: 5 }];
  const potions = run.inv.potion;
  UC.playerAct(run, UC.makeRng('loot'), 'move', { dx: 1, dy: 0 });
  ok(run.player.gold === 17 && run.inv.potion === potions + 1 && run.items.length === 0,
     'stacked gold+potion both picked up');
}

// Flawless flag reflects the floor just left, not the reset counter.
{
  const run = UC.newRun('flawless'); UC.loadFloor(run, null);
  run.player.x = run.stairs.x; run.player.y = run.stairs.y;
  run.player.damageTakenThisFloor = 5;
  UC.playerAct(run, UC.makeRng('f1'), 'descend', {});
  ok(run.depth === 2 && run.lastDescendFlawless === false, 'damaged floor is not flawless');
  run.player.x = run.stairs.x; run.player.y = run.stairs.y;
  UC.playerAct(run, UC.makeRng('f2'), 'descend', {});
  ok(run.depth === 3 && run.lastDescendFlawless === true, 'untouched floor is flawless');
}

// Save/restore round-trip keeps aggro + inventory.
{
  const run = UC.newRun('save-test'); UC.loadFloor(run, null);
  run.inv.flame = 2; if (run.ents[0]) run.ents[0].aggro = 4;
  const back = UC.restoreRun(JSON.parse(JSON.stringify(UC.saveRun(run))));
  ok(back.inv.flame === 2 && back.depth === run.depth, 'save round-trip');
  if (run.ents[0]) ok(back.ents[0].aggro === 4, 'aggro persists in save');
}

console.log(`undercrypt core: ${n} assertions passed`);
