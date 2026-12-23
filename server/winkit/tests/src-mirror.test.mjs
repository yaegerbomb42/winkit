import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

// server/winkit/src and apps/winkit/src are two surfaces of the same app:
// every file present on both must be byte-identical, or the same user action
// behaves differently depending on which surface serves it. Drift found
// 2026-12-23 was bidirectional and user-visible: apps lacked the Gemini
// schema sanitizer (tool schemas Gemini rejects), always-on persistent mode,
// memory-retrieval fixes, the OnboardingChecklist prerender fix and the VPS
// DELETE proxy route; server lacked public funnel metrics/ST7 emission and
// the shared timeline redactor. Files that exist on only one surface are
// surface-specific by construction and exempt. Guard the whole tree so the
// next one-sided landing fails CI instead of silently forking behavior
// (generalizes router-mirror.test.mjs).
const serverSrc = new URL('../src/', import.meta.url).pathname;
const appsSrc = new URL('../../../apps/winkit/src/', import.meta.url).pathname;

function walk(dir, base = dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, base, out);
    else out.push(relative(base, p));
  }
  return out;
}

test('every src file present on both surfaces is byte-identical', () => {
  const serverFiles = new Set(walk(serverSrc));
  const appsFiles = new Set(walk(appsSrc));
  const common = [...serverFiles].filter((f) => appsFiles.has(f)).sort();
  assert.ok(common.length > 200, `expected >200 mirrored src files, found ${common.length} — mirror layout changed?`);
  const drifted = common.filter(
    (f) => readFileSync(join(serverSrc, f), 'utf8') !== readFileSync(join(appsSrc, f), 'utf8'),
  );
  assert.deepEqual(drifted, [], `src mirror drift (sync both surfaces in one PR): ${drifted.join(', ')}`);
});
