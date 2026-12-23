import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// server/winkit/shared and apps/winkit/shared are the same library on two
// surfaces: every file present on both must be byte-identical, or behavior
// forks by surface. Drift found 2026-12-23 was server-ahead in 4 files:
// hardware (explicit custom --model honored), persistent-governor (cost
// ceiling float epsilon + stall windows counted per elapsed window),
// persistent-mode (alwaysOn + durable MEMORY handoff), web-tools
// (pinned-fetch SSRF contract). Server-only files (connector-registry,
// free-providers, telemetry-events) are surface-specific and exempt, but
// the exempt set is pinned so a new one-sided file is a deliberate choice.
const serverShared = new URL('../shared/', import.meta.url).pathname;
const appsShared = new URL('../../../apps/winkit/shared/', import.meta.url).pathname;
const SERVER_ONLY = ['connector-registry.mjs', 'free-providers.d.mts', 'free-providers.mjs', 'telemetry-events.mjs'];

test('every shared file present on both surfaces is byte-identical', () => {
  const serverFiles = readdirSync(serverShared).sort();
  const appsFiles = new Set(readdirSync(appsShared));
  const common = serverFiles.filter((f) => appsFiles.has(f));
  assert.ok(common.length > 40, `expected >40 mirrored shared files, found ${common.length}`);
  const drifted = common.filter(
    (f) => readFileSync(join(serverShared, f), 'utf8') !== readFileSync(join(appsShared, f), 'utf8'),
  );
  assert.deepEqual(drifted, [], `shared mirror drift (sync both surfaces in one PR): ${drifted.join(', ')}`);
  assert.deepEqual(serverFiles.filter((f) => !appsFiles.has(f)), SERVER_ONLY,
    'server-only shared set changed — mirror it or update the pinned exemption deliberately');
  assert.deepEqual([...appsFiles].filter((f) => !serverFiles.includes(f)), [],
    'apps-only shared file appeared — mirror it to server or pin the exemption');
});
