// tests/pod-export.test.mjs — the staged GitHub Pages pod (apps/stickshot-orig/).
//
// The pod is served at https://yaegerbomb42.github.io/apps/stickshot-orig/ and
// inside the hub's sandboxed iframe, so it must only use relative URLs, every
// referenced asset must exist, and it must carry the repo's canonical API
// bridge (ops/scripts/check-bridge.mjs). Skips cleanly outside the monorepo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const { extractBridge, injectBridge, absoluteRefs } = await import('../scripts/stage-pod.mjs');

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..', '..');
const POD = join(REPO, 'apps', 'stickshot-orig');
const CANONICAL = join(REPO, 'apps', 'drive', 'index.html');
const inMonorepo = existsSync(join(POD, 'index.html')) && existsSync(CANONICAL);

test('stage-pod helpers: inject/replace the bridge and flag root-absolute URLs', () => {
  const bridge = '<!-- YAEGER_API_BRIDGE --><script>1<\/script><!-- /YAEGER_API_BRIDGE -->';
  const html = '<html><head><title>x</title></head><body><script src="./assets/a.js"><\/script></body></html>';
  const once = injectBridge(html, bridge);
  assert.ok(once.startsWith('<html><head>\n' + bridge));
  assert.equal(extractBridge(once), bridge);
  const swapped = injectBridge(once, bridge.replace('1', '2'));
  assert.equal(swapped.split('YAEGER_API_BRIDGE -->').length, 3, 'replaced, not duplicated');
  assert.deepEqual(absoluteRefs(html), []);
  assert.deepEqual(absoluteRefs('<script src="/assets/wonder-mp.js"><\/script><a href="//cdn.example/x">'), ['/assets/wonder-mp.js']);
});

test('pod: relative assets that all exist, canonical bridge, no retired companions', { skip: !inMonorepo && 'not inside the monorepo' }, () => {
  const html = readFileSync(join(POD, 'index.html'), 'utf8');
  const bridge = extractBridge(html);
  assert.ok(bridge, 'pod carries the YAEGER_API_BRIDGE');
  assert.equal(bridge, extractBridge(readFileSync(CANONICAL, 'utf8')), 'bridge matches apps/drive (check-bridge.mjs)');
  const rest = html.replace(bridge, '');
  assert.deepEqual(absoluteRefs(rest), [], 'no root-absolute URLs (pod lives under /apps/stickshot-orig/)');

  const refs = [...rest.matchAll(/\s(?:src|href)=["']\.\/([^"'?#]+)["']/g)].map((m) => m[1]);
  for (const r of refs) assert.ok(existsSync(join(POD, r)), 'missing pod asset ' + r);

  assert.ok(!/wonder-stickshot\.js|wonder-mp\.js/.test(rest), 'retired WonderMP companion is gone');
  assert.ok(!existsSync(join(POD, 'wonder-stickshot.js')));

  // 2026-12-17: the pod is the hand-built arena client (protocol v2), not a
  // staged build of the recovered v1 source in server/stickshot/src/. The
  // staged bundle + engine DOM assertions were replaced accordingly; see
  // apps/stickshot-orig/README.md before re-staging with `npm run pod`.
  for (const f of ['manifest.webmanifest', 'sw.js', 'icon-256.png']) assert.ok(existsSync(join(POD, f)), 'pod file ' + f);
  assert.ok(rest.includes('StickShot Arena'), 'arena pod title');
});
