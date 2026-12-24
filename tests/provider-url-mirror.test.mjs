import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Mirror audit 2026-12-23 (queued slice after secret-bridge #761):
// safeProviderBaseUrl gates the agent model-command set_key path — the
// agent supplies baseUrl, the daemon stores it as a provider profile and
// later fetches it with the vault API key attached. The server mirror
// rejects query/fragment and any host classifyWebHost refuses (loopback,
// private, link-local, metadata, single-label, local suffixes). The apps
// mirror only blocked a short metadata/link-local list, so an agent on
// the apps surface could register http://127.0.0.1:<port>/... or a LAN
// address (or a ?-suffix path trick) and aim credentialed gateway
// fetches at internal services. Guard: both mirrors byte-identical and
// apps imports the shared classifier.
const apps = readFileSync(new URL('../../../apps/winkit/public/winkit.mjs', import.meta.url), 'utf8');
const server = readFileSync(new URL('../public/winkit.mjs', import.meta.url), 'utf8');

function safeProviderBaseUrlBody(src) {
  const i = src.indexOf('export function safeProviderBaseUrl(raw) {');
  assert.ok(i >= 0, 'safeProviderBaseUrl present');
  let depth = 0;
  for (let j = src.indexOf('{', i); j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) return src.slice(i, j + 1);
  }
  assert.fail('safeProviderBaseUrl body unterminated');
}

test('safeProviderBaseUrl is byte-identical across server/apps mirrors', () => {
  assert.equal(safeProviderBaseUrlBody(apps), safeProviderBaseUrlBody(server),
    'apps safeProviderBaseUrl drifted from server mirror');
});

test('safeProviderBaseUrl rejects query/fragment and non-public hosts in both mirrors', () => {
  for (const [name, src] of [['server', server], ['apps', apps]]) {
    const body = safeProviderBaseUrlBody(src);
    assert.match(body, /if \(u\.search \|\| u\.hash\) return null;/,
      name + ': query/fragment baseUrl refused (?-suffix path trick)');
    assert.match(body, /if \(!classifyWebHost\(u\.hostname\)\.ok\) return null;/,
      name + ': loopback/private/metadata hosts refused via shared classifier');
  }
});

test('apps daemon imports classifyWebHost from shared web-tools', () => {
  assert.match(apps, /import \{ classifyWebHost \} from "\.\.\/shared\/web-tools\.mjs";/,
    'apps: classifyWebHost imported, not re-implemented');
});
