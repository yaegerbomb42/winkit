import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as mr from '../src/lib/modelRouter.ts';

// server/ and apps/ ship the same router on two surfaces. Drift here means
// the same prompt routes to a different tier (and price) depending on which
// surface serves it — e.g. server learned leading-verb mention-vs-action
// ("rename the auth variable" is grunt work, not pro) while apps kept
// scoring sensitive nouns as pro signals. Byte-identical is the contract
// the other mirrored lib files already hold; guard it so drift fails CI
// instead of silently repricing runs.
test('apps modelRouter mirror is byte-identical to server', () => {
  const server = readFileSync(new URL('../src/lib/modelRouter.ts', import.meta.url), 'utf8');
  const apps = readFileSync(new URL('../../../apps/winkit/src/lib/modelRouter.ts', import.meta.url), 'utf8');
  assert.equal(apps, server, 'apps/winkit/src/lib/modelRouter.ts drifted from server mirror');
});

test('leading-verb mention-vs-action: sensitive nouns do not force pro', () => {
  assert.equal(mr.leadingVerbClass('rename the auth variable'), 'mechanical');
  assert.equal(mr.leadingVerbClass('summarize the security audit'), 'compactor');
  assert.notEqual(mr.classifyTaskDetailed('rename the auth variable').tier, 'pro');
  assert.notEqual(mr.classifyTaskDetailed('summarize the security audit findings').tier, 'pro');
  // Hard signals are intrinsic wherever they appear — never capped.
  assert.equal(mr.classifyTaskDetailed('fix the deadlock in the payment queue').tier, 'pro');
});
