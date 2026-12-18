// Headless tests for the Dweebs world model (apps/dweebs-orig/world/worldgen.js).
//
// The module is a plain CommonJS/UMD file, so it is loaded through
// createRequire instead of a bare ESM import. Nothing here touches the DOM,
// canvas or WebGL: these tests only exercise terrain generation, edits and
// save/load round-tripping.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const W = require('../world/worldgen.js');

const SEED = 'dweebs-test-seed';

// Columns sampled by the terrain-shape tests (default world size is 64).
const SAMPLES = [
  [0, 0],
  [1, 1],
  [7, 23],
  [31, 31],
  [63, 0],
  [0, 63],
  [63, 63],
];

// Stable, order-independent view of a world's block map.
function snapshot(world) {
  return [...world.blocks.entries()]
    .map(([cell, type]) => `${cell}=${type}`)
    .sort()
    .join('\n');
}

function coords(key) {
  const [x, y, z] = key.split(',').map(Number);
  return { x, y, z };
}

function findAir(world, x, z) {
  for (let y = 40; y >= 0; y -= 1) {
    if (world.get(x, y, z) === null) return y;
  }
  return -1;
}

test('createWorld returns the documented world surface', () => {
  const world = W.createWorld(SEED);

  assert.equal(world.seed, SEED);
  assert.equal(world.size, 64);
  assert.ok(world.blocks instanceof Map);
  assert.equal(typeof world.heightAt, 'function');
  assert.equal(typeof world.biomeAt, 'function');
  assert.equal(typeof world.get, 'function');
  assert.equal(typeof world.set, 'function');
  assert.equal(typeof world.edits, 'function');
  assert.equal(typeof world.applyEdits, 'function');
  assert.equal(typeof world.serialize, 'function');

  assert.deepEqual(world.edits(), {});
});

test('BLOCKS describes block types and key formats coordinates', () => {
  assert.equal(typeof W.BLOCKS, 'object');
  assert.ok(W.BLOCKS !== null);

  const defs = Object.values(W.BLOCKS);
  assert.ok(defs.length > 0, 'at least one block type');
  for (const def of defs) {
    assert.ok(def && typeof def === 'object');
    assert.ok('color' in def, 'block type has a color');
    assert.equal(typeof def.solid, 'boolean', 'block type has a solid flag');
  }

  assert.equal(W.key(1, 2, 3), '1,2,3');
  assert.equal(W.key(-4, 0, 5), '-4,0,5');
});

test('same seed generates identical terrain', () => {
  const a = W.createWorld(SEED);
  const b = W.createWorld(SEED);

  assert.equal(snapshot(a), snapshot(b));

  for (const [x, z] of SAMPLES) {
    assert.equal(a.heightAt(x, z), b.heightAt(x, z), `height ${x},${z}`);
    assert.equal(a.biomeAt(x, z), b.biomeAt(x, z), `biome ${x},${z}`);
  }
});

test('different seeds generate different terrain', () => {
  const a = W.createWorld('seed-a');
  const b = W.createWorld('seed-b');

  assert.notEqual(snapshot(a), snapshot(b));
});

// Gate: deterministic-seed — same seed -> same world hash.
test('worldHash is a stable deterministic hash of the world state', () => {
  const a = W.createWorld(SEED);
  const b = W.createWorld(SEED);
  const c = W.createWorld('different-seed');

  assert.equal(typeof a.worldHash, 'function');
  assert.ok(/^[0-9a-f]{8}$/.test(a.worldHash()), `hex uint32: ${a.worldHash()}`);

  // Same seed -> identical hash, every time.
  assert.equal(a.worldHash(), b.worldHash());

  // Different seed -> different hash.
  assert.notEqual(a.worldHash(), c.worldHash());

  // A block edit changes the hash (world is not frozen by the hash).
  a.set(4, 20, 4, 'brick');
  assert.notEqual(a.worldHash(), b.worldHash());
});

test('every sampled column has a surface block at heightAt', () => {
  const world = W.createWorld(SEED);

  for (const [x, z] of SAMPLES) {
    const height = world.heightAt(x, z);
    assert.ok(Number.isInteger(height), `heightAt(${x},${z}) is an int`);
    assert.ok(height >= 0 && height <= 40, `heightAt(${x},${z}) in bounds`);

    const type = world.get(x, height, z);
    assert.ok(type, `surface at ${x},${height},${z}`);
    assert.ok(W.BLOCKS[type], `surface block type ${type} is known`);
  }
});

test('deep layers are solid bedrock/stone', () => {
  const world = W.createWorld(SEED);

  for (const [x, z] of SAMPLES) {
    const bottom = world.get(x, 0, z);
    assert.ok(bottom, `bottom block at ${x},0,${z}`);
    assert.equal(W.BLOCKS[bottom].solid, true, `bottom block ${bottom} is solid`);
  }
});

test('set places a block and set(null) removes it', () => {
  const world = W.createWorld(SEED);
  const x = 5;
  const z = 5;
  const height = world.heightAt(x, z);
  const surface = world.get(x, height, z);
  assert.ok(surface);

  const y = 20;
  assert.equal(world.set(x, y, z, surface), true);
  assert.equal(world.get(x, y, z), surface);

  assert.equal(world.set(x, height, z, null), true);
  assert.equal(world.get(x, height, z), null);
});

test('set rejects out-of-bounds coordinates without recording edits', () => {
  const world = W.createWorld(SEED, 16);
  assert.equal(world.size, 16);

  const outside = [
    [-1, 0, 0],
    [16, 0, 0],
    [0, 0, -1],
    [0, 0, 16],
    [0, -1, 0],
    [0, 41, 0],
  ];

  for (const [x, y, z] of outside) {
    assert.equal(world.set(x, y, z, 'stone'), false, `set(${x},${y},${z})`);
  }

  assert.deepEqual(world.edits(), {});
});

test('serialize/parseSave/applyEdits round-trips edits onto a fresh world', () => {
  const seed = 'round-trip';
  const a = W.createWorld(seed);

  // One placement in an empty cell and one removal of a generated block, so
  // the edit map carries both a type string and null.
  const placeY = findAir(a, 4, 4);
  assert.ok(placeY >= 0, 'found an empty cell to fill');
  const surfaceType = a.get(3, a.heightAt(3, 3), 3);
  assert.ok(surfaceType);

  assert.equal(a.set(4, placeY, 4, surfaceType), true);
  assert.equal(a.set(5, a.heightAt(5, 5), 5, null), true);

  const editValues = Object.values(a.edits());
  assert.ok(editValues.includes(surfaceType), 'edits record the placed type');
  assert.ok(editValues.includes(null), 'edits record the removal');

  const save = a.serialize({ label: 'roundtrip' });
  const parsed = W.parseSave(save);
  assert.ok(parsed, 'save parses');
  assert.equal(parsed.v, 1);
  assert.equal(parsed.seed, seed);
  assert.equal(parsed.size, a.size);
  assert.equal(parsed.label, 'roundtrip');

  const b = W.createWorld(seed);
  b.applyEdits(parsed.edits);

  for (const [cell, expected] of Object.entries(a.edits())) {
    const { x, y, z } = coords(cell);
    assert.equal(b.get(x, y, z), expected, `cell ${cell}`);
  }
  assert.deepEqual(b.edits(), a.edits());
});

test('parseSave rejects garbage and wrong versions', () => {
  assert.equal(W.parseSave('not json'), null);
  assert.equal(W.parseSave(''), null);
  assert.equal(W.parseSave('{'), null);
  assert.equal(
    W.parseSave(JSON.stringify({ v: 2, seed: 'x', size: 8, edits: {} })),
    null,
    'wrong version',
  );
  assert.equal(
    W.parseSave(JSON.stringify({ seed: 'x', size: 8, edits: {} })),
    null,
    'missing version',
  );
});

test('hashSeed is deterministic, uint32 and distinguishes strings', () => {
  const a = W.hashSeed('dweebs');
  assert.equal(a, W.hashSeed('dweebs'));
  assert.equal(typeof a, 'number');
  assert.ok(Number.isInteger(a));
  assert.ok(a >= 0 && a <= 0xffffffff, 'uint32 range');

  assert.notEqual(W.hashSeed('dweebs'), W.hashSeed('dweebs!'));
  assert.notEqual(W.hashSeed(''), W.hashSeed('a'));
});

test('biomeAt returns a non-empty name for sampled columns', () => {
  const world = W.createWorld(SEED);

  for (const [x, z] of SAMPLES) {
    const biome = world.biomeAt(x, z);
    assert.equal(typeof biome, 'string', `biomeAt(${x},${z}) is a string`);
    assert.ok(biome.length > 0, `biomeAt(${x},${z}) is non-empty`);
  }
});
