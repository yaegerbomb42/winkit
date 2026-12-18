// Catalog/registry drift guard: every GameType must have a registered logic
// class and a catalog entry (the Pages client renders GAME_CATALOG ids).
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const typesSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'types.ts'), 'utf8');
const GAME_TYPE_RE = /export type GameType =([\s\S]*?);/;
const m = typesSrc.match(GAME_TYPE_RE);
assert.ok(m, 'GameType union found in src/types.ts');
const gameTypes = [...m[1].matchAll(/'([A-Z_]+)'/g)].map((x) => x[1]);
assert.ok(gameTypes.length >= 10, `expected the party-game union, got ${gameTypes.length}`);

const { GAME_REGISTRY } = require('../dist/src/games/gameRegistry.js');
const { GAME_CATALOG } = require('../dist/src/data/gameCatalog.js');

test('GAME_REGISTRY covers every GameType', () => {
  for (const t of gameTypes) assert.ok(GAME_REGISTRY[t], `missing registry entry: ${t}`);
  assert.deepEqual(Object.keys(GAME_REGISTRY).sort(), [...gameTypes].sort());
});

test('GAME_CATALOG covers every GameType exactly once', () => {
  const ids = GAME_CATALOG.map((g) => g.id);
  assert.deepEqual([...ids].sort(), [...gameTypes].sort());
  for (const g of GAME_CATALOG) {
    assert.ok(g.name && g.icon, `catalog entry ${g.id} needs name+icon`);
    assert.ok(Number.isInteger(g.minPlayers) && g.minPlayers >= 1, `catalog entry ${g.id} minPlayers`);
  }
});
