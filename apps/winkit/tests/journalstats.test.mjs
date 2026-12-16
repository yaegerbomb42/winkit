/*
 * 74-journalstats.test.mjs — node:test coverage for 74-journalstats.mjs.
 * Run: node --test tests/journalstats.test.mjs   (from apps/winkit)
 * Fixture fleet with known ground truth (2 runs):
 *   alpha (workspace default): 13 frames, 25s span, 14000ms idle gap at the
 *     api_retry backoff, Bash+Read tools, 2 results/1 error, 3 api_retry
 *     (server_error 502 ×2, authentication_failed 401 ×1), 2 checkpoints
 *     (3 files, +15/−4), model-alpha, cost $0.50.
 *   beta (no meta → workspace unknown): 7 frames (incl. 1 seq-less), 5s span,
 *     Bash×2+Edit tools, 3 results/2 errors (both is_error spellings),
 *     1 checkpoint (4 files, +40/−9), no cost field → costUsd null.
 * A secret-looking token is seeded in frame text, a tool input, and meta
 * prompt; every output surface (human, JSON, Markdown) is asserted clean.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeRunsDir, formatHuman, formatMarkdown } from '../scripts/journalstats.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'journalstats.mjs');
const T0 = 1765800000000;
const SECRET = 'SECRET_LEAK_TOKEN_XYZ123';
const L = (o) => JSON.stringify(o);

let dir;
let report;
const byId = (id) => report.runs.find((r) => r.runId === id);

before(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'winkit-stats-fixture-'));
  const A = 'alpha-run-0001';
  const alpha = [
    L({ type: 'system', subtype: 'init', model: 'model-alpha', cwd: '/workspace', tools: ['Bash'], seq: 1, t: T0 }),
    L({ type: 'winkit', event: 'run:started', runId: A, seq: 2, t: T0 + 1000 }),
    L({ type: 'assistant', message: { content: [{ type: 'text', text: 'prose containing ' + SECRET + ' in plain sight' }] }, seq: 3, t: T0 + 2000 }),
    L({ type: 'assistant', message: { content: [
      { type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'echo ' + SECRET } },
      { type: 'tool_use', id: 'tu2', name: 'Read', input: { path: 'x.mjs' } }
    ] }, seq: 4, t: T0 + 3000 }),
    L({ type: 'user', message: { content: [{ tool_use_id: 'tu1', type: 'tool_result', content: 'ok output' }] }, seq: 5, t: T0 + 4000 }),
    L({ type: 'user', message: { content: [{ tool_use_id: 'tu2', type: 'tool_result', is_error: true, content: 'read failed' }] }, seq: 6, t: T0 + 5000 }),
    L({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, error_status: 502, error: 'server_error', seq: 7, t: T0 + 6000 }),
    L({ type: 'system', subtype: 'api_retry', attempt: 2, max_retries: 10, error_status: 502, error: 'server_error', seq: 8, t: T0 + 20000 }),
    L({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, error_status: 401, error: 'authentication_failed', seq: 9, t: T0 + 21000 }),
    L({ type: 'winkit', event: 'checkpoint', turnId: 't1', preSha: 'a1', postSha: 'b2', filesChanged: 2, insertions: 10, deletions: 3, seq: 10, t: T0 + 22000 }),
    L({ type: 'winkit', event: 'checkpoint', turnId: 't1', preSha: 'b2', postSha: 'c3', filesChanged: 1, insertions: 5, deletions: 1, seq: 11, t: T0 + 23000 }),
    L({ type: 'result', subtype: 'success', result: 'done ' + SECRET, total_cost_usd: 0.5, seq: 12, t: T0 + 24000 }),
    L({ type: 'winkit', event: 'exit', code: 0, seq: 13, t: T0 + 25000 })
  ].join('\n') + '\n';
  await fsp.writeFile(path.join(dir, A + '.ndjson'), alpha);
  await fsp.writeFile(path.join(dir, A + '.meta.json'), JSON.stringify({
    runId: A, status: 'completed', workspaceId: 'default', prompt: 'hidden prompt with ' + SECRET
  }));

  const TB = T0 + 100000;
  const B = 'beta-run-0002';
  const beta = [
    L({ type: 'assistant', message: { content: [{ type: 'text', text: 'beta thinks' }] }, seq: 1, t: TB }),
    L({ type: 'assistant', message: { content: [
      { type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'ls' } },
      { type: 'tool_use', id: 'b2', name: 'Bash', input: { command: 'pwd' } },
      { type: 'tool_use', id: 'b3', name: 'Edit', input: { path: 'y.mjs' } }
    ] }, seq: 2, t: TB + 1000 }),
    L({ type: 'user', message: { content: [
      { tool_use_id: 'b1', type: 'tool_result', isError: true, content: 'camel-case failure' },
      { tool_use_id: 'b2', type: 'tool_result', content: 'fine' }
    ] }, seq: 3, t: TB + 2000 }),
    L({ type: 'tool_result', toolUseId: 'b3', is_error: true, content: 'standalone failure', seq: 4, t: TB + 3000 }),
    L({ type: 'winkit', event: 'checkpoint', turnId: 't1', preSha: 'd4', postSha: 'e5', filesChanged: 4, insertions: 40, deletions: 9, seq: 5, t: TB + 4000 }),
    L({ type: 'log', line: 'seq-less frame', t: TB + 4500 }),
    L({ type: 'result', subtype: 'success', result: 'beta done', seq: 6, t: TB + 5000 })
  ].join('\n') + '\n';
  await fsp.writeFile(path.join(dir, B + '.ndjson'), beta);
  // beta deliberately has NO meta → workspace 'unknown', cost absent (no total_cost_usd).

  report = await analyzeRunsDir(dir, { now: T0 + 200000 });
});

after(async () => {
  await fsp.rm(dir, { recursive: true, force: true });
});

test('run alpha: exact analytics (duration, idle, tools by name, errors, retries, checkpoints, model, cost)', () => {
  const r = byId('alpha-run-0001');
  assert.equal(r.workspaceId, 'default');
  assert.equal(r.frames, 13);
  assert.equal(r.durationMs, 25000);
  assert.equal(r.idleMs, 14000);
  assert.equal(r.idleGaps, 1);
  assert.equal(r.activeMs, 11000);
  assert.deepEqual(r.toolCallsByName, { Bash: 1, Read: 1 });
  assert.equal(r.toolCalls, 2);
  assert.equal(r.toolResults, 2);
  assert.equal(r.toolErrors, 1);
  assert.equal(r.errorRate, 0.5);
  assert.equal(r.apiRetryTotal, 3);
  assert.deepEqual(r.apiRetryByKind, [
    { kind: 'server_error', status: '502', count: 2 },
    { kind: 'authentication_failed', status: '401', count: 1 }
  ]);
  assert.equal(r.checkpoints, 2);
  assert.equal(r.ckptFilesChanged, 3);
  assert.equal(r.ckptInsertions, 15);
  assert.equal(r.ckptDeletions, 4);
  assert.deepEqual(r.models, ['model-alpha']);
  assert.equal(r.costUsd, 0.5);
  assert.equal(r.costFrames, 1);
  assert.equal(r.missingSeq, 0);
  assert.equal(r.byType.system, 4);
  assert.equal(r.byType.winkit, 4);
});

test('run beta: both error spellings counted, cost honestly absent, unknown workspace', () => {
  const r = byId('beta-run-0002');
  assert.equal(r.workspaceId, 'unknown');
  assert.equal(r.frames, 7);
  assert.equal(r.durationMs, 5000);
  assert.equal(r.idleMs, 0);
  assert.deepEqual(r.toolCallsByName, { Bash: 2, Edit: 1 });
  assert.equal(r.toolCalls, 3);
  assert.equal(r.toolResults, 3); // 1 camel-case block + 1 ok block + 1 standalone frame
  assert.equal(r.toolErrors, 2);
  assert.equal(r.errorRate, 0.6667);
  assert.equal(r.checkpoints, 1);
  assert.equal(r.ckptFilesChanged, 4);
  assert.equal(r.ckptInsertions, 40);
  assert.equal(r.ckptDeletions, 9);
  assert.equal(r.costUsd, null); // no total_cost_usd anywhere → absent, not 0
  assert.deepEqual(r.models, []);
  assert.equal(r.missingSeq, 1);
});

test('fleet rollup: totals, averages/medians, busiest tool, most-retried, wall span, cost', () => {
  const f = report.fleet;
  assert.equal(f.runs, 2);
  assert.equal(f.frames, 20);
  assert.equal(f.totalDurationMs, 30000);
  assert.equal(f.fleetWallSpanMs, 105000); // beta starts at T0+100000, ends +5000; alpha T0..T0+25000
  assert.equal(f.durationMedianMs, 15000);
  assert.equal(f.durationMeanMs, 15000);
  assert.equal(f.toolCalls, 5);
  assert.equal(f.toolCallsPerRunMedian, 2.5);
  assert.equal(f.toolCallsPerRunMean, 2.5);
  assert.equal(f.toolResults, 5);
  assert.equal(f.toolErrors, 3);
  assert.equal(f.errorRate, 0.6);
  assert.ok(Math.abs(f.errorRateMedian - 0.5833) < 0.001);
  assert.deepEqual(f.busiestTool, { name: 'Bash', count: 3 });
  assert.deepEqual(f.mostRetried, { kind: 'server_error', status: '502', count: 2 });
  assert.equal(f.checkpoints, 3);
  assert.equal(f.ckptFilesChanged, 7);
  assert.equal(f.ckptInsertions, 55);
  assert.equal(f.ckptDeletions, 13);
  assert.equal(f.totalCostUsd, 0.5);
  assert.equal(f.runsWithCost, 1);
  assert.equal(f.missingSeqFrames, 1);
  assert.equal(f.slowestRuns[0].runId, 'alpha-run-0001');
  assert.equal(f.heaviestRuns[0].runId, 'alpha-run-0001');
  assert.equal(report.perWorkspace.default.runs, 1);
  assert.equal(report.perWorkspace.default.costUsd, 0.5);
  assert.equal(report.perWorkspace.unknown.runs, 1);
  assert.equal(report.perWorkspace.unknown.costUsd, null);
  // Runs sorted by duration desc in the report.
  assert.deepEqual(report.runs.map((r) => r.runId), ['alpha-run-0001', 'beta-run-0002']);
});

test('privacy: secret token seeded in text, tool input, result text, and meta prompt appears in NO output', () => {
  const human = formatHuman(report);
  const md = formatMarkdown(report);
  const json = JSON.stringify(report);
  for (const [label, text] of [['human', human], ['markdown', md], ['json', json]]) {
    assert.ok(!text.includes(SECRET), label + ' output leaked the secret token');
  }
  // Names/counts the report is allowed to carry still show up:
  assert.ok(human.includes('Bash'), 'tool names should be present');
  assert.ok(md.includes('model-alpha'), 'model names should be present');
});

test('CLI: --out-md writes a clean report file; --json parses; missing dir exits 2', async () => {
  const run = (args) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('timeout')); }, 8000);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.once('error', reject);
    child.once('exit', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });

  const mdPath = path.join(dir, 'out-report.md');
  const withMd = await run(['--runs-dir', dir, '--out-md', mdPath]);
  assert.equal(withMd.code, 0);
  const md = await fsp.readFile(mdPath, 'utf8');
  assert.ok(md.includes('## Tool leaderboard'));
  assert.ok(md.includes('## Error breakdown'));
  assert.ok(!md.includes(SECRET), 'written markdown leaked the secret token');
  assert.ok(!withMd.out.includes(SECRET), 'human stdout leaked the secret token');

  const asJson = await run(['--runs-dir', dir, '--json']);
  assert.equal(asJson.code, 0);
  const parsed = JSON.parse(asJson.out);
  assert.equal(parsed.fleet.runs, 2);
  assert.equal(parsed.fleet.totalCostUsd, 0.5);
  assert.ok(parsed.runs.every((r) => !JSON.stringify(r).includes(SECRET)));

  const missing = await run(['--runs-dir', path.join(dir, 'nope-not-here')]);
  assert.equal(missing.code, 2);
});
