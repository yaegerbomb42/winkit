import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, modeFor, PATHS } from '../stream/preflight.js';
test('classifies and never widens autonomy', () => {
  assert.deepEqual(classify('fix the failing test'), { type: 'code', kind: 'Verifiable' });
  assert.equal(classify('plan my week').kind, 'Opinionated');
  assert.equal(PATHS.length, 5);
  assert.equal(modeFor('Scout / Free-tier', 'Autonomous'), 'Plan');
  assert.equal(modeFor('Max Verified', 'Ask'), 'Ask');
});
