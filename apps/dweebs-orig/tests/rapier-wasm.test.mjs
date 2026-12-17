// Guards the Rapier physics wasm used by the two staged Dweebs exports.
//
// QA-LINKS reported `rapier_wasm3d_bg.wasm` as a missing file ref. It is not
// missing: the export inlines the wasm as base64 inside the entry bundle and
// the exported `init` wrapper always passes it as `module_or_path` to
// wasm-bindgen. The `new URL('rapier_wasm3d_bg.wasm', '<deleted>')` string in
// the bundle is only wasm-bindgen's unreachable default branch.
//
// This test pins the inlined bytes by sha256 so a re-export that drops or
// changes the wasm fails here instead of silently breaking the physics path.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// sha256 of the Rapier wasm inlined by both Dweebs exports.
const EXPECTED_WASM_SHA256 =
  '17cfa80eebd8de0291b948496dbffba724b98b489687f8272ca236a7bbf1dd4b';

const copies = [
  {
    name: 'dweebs-orig',
    html: 'apps/dweebs-orig/index.html',
    bundle: 'apps/dweebs-orig/assets/index-DoNieBIc.js',
  },
  {
    name: 'gamewithfam/games/dweebs',
    html: 'apps/gamewithfam/games/dweebs/index.html',
    bundle: 'apps/gamewithfam/games/dweebs/assets/index-DtufL2O6.js',
  },
];

function read(relPath) {
  return readFileSync(join(repoRoot, relPath), 'utf8');
}

function inlinedWasm(source) {
  // wasm magic `\0asm` base64-encoded; the blob is the only long base64 run.
  const matches = source.match(/AGFzbQ[A-Za-z0-9+/=]+/g) ?? [];
  assert.equal(matches.length, 1, 'expected exactly one inlined wasm blob');
  return Buffer.from(matches[0], 'base64');
}

for (const copy of copies) {
  test(`${copy.name}: entry loads its bundle`, () => {
    const html = read(copy.html);
    const bundleFile = copy.bundle.split('/').pop();
    assert.match(html, new RegExp(`src="\\./assets/${bundleFile}"`));
  });

  test(`${copy.name}: Rapier wasm is inlined, valid and pinned`, () => {
    const source = read(copy.bundle);
    const wasm = inlinedWasm(source);

    assert.equal(wasm.subarray(0, 4).toString('hex'), '0061736d', 'wasm magic');
    assert.equal(wasm.readUInt32LE(4), 1, 'wasm version');
    assert.ok(WebAssembly.validate(wasm), 'wasm validates');
    assert.doesNotThrow(() => new WebAssembly.Module(wasm), 'wasm compiles');

    const sha256 = createHash('sha256').update(wasm).digest('hex');
    assert.equal(sha256, EXPECTED_WASM_SHA256, 'inlined wasm sha256 changed');

    // The loader must pass the inlined bytes, not rely on the default URL.
    assert.match(
      source,
      /module_or_path:[A-Za-z_$][\w$]*\.toByteArray\(`AGFzbQ/,
      'init wrapper should pass the inlined wasm as module_or_path',
    );
  });
}
