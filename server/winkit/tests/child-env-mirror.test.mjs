import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Mirror audit 2026-12-23 (queued slice after secret-bridge #761):
// the server daemon never lets agent/docker children inherit its full
// environment (childEnvAllowlist: OS/runtime basics + caller-supplied
// extras only), because name-only `docker exec -e NAME` reads the value
// from the docker CLI environment — any declared secret/connector name
// matching a daemon env var would pull that daemon value (provider keys,
// admin/vault-adjacent secrets in the daemon env) into the container.
// The apps mirror lacked the helper entirely and spread the full
// process.env into all three docker children (agent run spawn, vmExec,
// MCP health-probe spawn). Guard: helper block byte-identical across
// mirrors, no full-env spread into a child in either mirror, and the
// three apps call sites use the allowlist like the server sites.
const apps = readFileSync(new URL('../../../apps/winkit/public/winkit.mjs', import.meta.url), 'utf8');
const server = readFileSync(new URL('../public/winkit.mjs', import.meta.url), 'utf8');

function allowlistBlock(src) {
  const start = src.indexOf('export const CHILD_ENV_ALLOWLIST = [');
  assert.ok(start >= 0, 'CHILD_ENV_ALLOWLIST present');
  const fn = src.indexOf('export function childEnvAllowlist(', start);
  assert.ok(fn > start, 'childEnvAllowlist present');
  let depth = 0;
  for (let j = src.indexOf('{', fn); j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) return src.slice(start, j + 1);
  }
  assert.fail('childEnvAllowlist body unterminated');
}

test('child-env allowlist block is byte-identical across server/apps mirrors', () => {
  assert.equal(allowlistBlock(apps), allowlistBlock(server),
    'apps child-env allowlist drifted from server mirror');
});

test('neither mirror spreads the full daemon env into a child process', () => {
  for (const [name, src] of [['server', server], ['apps', apps]]) {
    for (const line of src.split('\n')) {
      if (line.startsWith('export const EMBEDDED_VM_FILES')) continue;
      assert.ok(!line.includes('...process.env'),
        name + ': full process.env spread into child env: ' + line.trim().slice(0, 120));
    }
  }
});

test('apps docker children use childEnvAllowlist like the server sites', () => {
  for (const site of [
    'env: childEnvAllowlist(process.env, secretValues)',
    'env: childEnvAllowlist(process.env, env)',
    'env: childEnvAllowlist(process.env, secretEnv)',
  ]) {
    assert.ok(server.includes(site), 'server site present: ' + site);
    assert.ok(apps.includes(site), 'apps site missing: ' + site);
  }
});
