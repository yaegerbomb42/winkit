import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// server/winkit/vm and apps/winkit/vm are the same computer/VM tool surface
// on two deployments: every file present on both must be byte-identical, or
// safety behavior forks by surface. Drift found 2026-12-23 was server-ahead
// in 6 files: pretool-hook (authority profile + kill switch + audit missing
// in apps), plugins-mcp (per-invocation egress proxy + adapter audit),
// browser-fast/browser-mcp (snapshot diffing), computer-mcp (fast VM tools),
// winkit_daemon.py. One-sided files are pinned so a new one is deliberate.
const serverVm = new URL('../vm/', import.meta.url).pathname;
const appsVm = new URL('../../../apps/winkit/vm/', import.meta.url).pathname;

// Only regular source files count: CI's Python syntax check generates
// __pycache__/*.pyc under server vm/ before this suite runs, and a local
// run can do the same on either surface. Generated artifacts are not drift.
const sourceFiles = (dir) => readdirSync(dir, { withFileTypes: true })
  .filter((e) => e.isFile() && !e.name.endsWith('.pyc'))
  .map((e) => e.name)
  .sort();

test('every vm file present on both surfaces is byte-identical', () => {
  const serverFiles = sourceFiles(serverVm);
  const appsFiles = new Set(sourceFiles(appsVm));
  const common = serverFiles.filter((f) => appsFiles.has(f));
  assert.ok(common.length >= 10, `expected >=10 mirrored vm files, found ${common.length}`);
  const drifted = common.filter(
    (f) => readFileSync(join(serverVm, f), 'utf8') !== readFileSync(join(appsVm, f), 'utf8'),
  );
  assert.deepEqual(drifted, [], `vm mirror drift (sync both surfaces in one PR): ${drifted.join(', ')}`);
  assert.deepEqual(serverFiles.filter((f) => !appsFiles.has(f)), [],
    'server-only vm file appeared — mirror it or pin the exemption deliberately');
  assert.deepEqual([...appsFiles].filter((f) => !serverFiles.includes(f)), [],
    'apps-only vm file appeared — mirror it to server or pin the exemption');
});
