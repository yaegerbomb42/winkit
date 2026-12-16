/*
 * 69-journalgrep.test.mjs — node:test coverage for 69-journalgrep.mjs.
 * Run: node --test tests/journalgrep.test.mjs   (from apps/winkit)
 * Fixtures are inline journals in temp runs dirs, built from the real census
 * shapes (user/tool_result, system api_retry, winkit checkpoint, result…).
 * The CLI is spawned as a child process; stdout/stderr/exit codes asserted.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'journalgrep.mjs');
const T0 = 1765800000000;
const L = (o) => JSON.stringify(o);

let dir;
const live = new Set();
after(() => { for (const c of live) { try { c.kill('SIGKILL'); } catch { /* gone */ } } });

function runCli(args, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    live.add(child);
    let out = '', err = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('timeout: node ' + args.join(' ') + '\n' + out + err)); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.once('error', (e) => { clearTimeout(timer); reject(e); });
    child.once('exit', (code) => { clearTimeout(timer); live.delete(child); resolve({ code, out, err }); });
  });
}

function hitSeqs(out) {
  return [...out.matchAll(/seq=(\d+)/g)].map((m) => Number(m[1]));
}

const RUN_A = 'aaaaaaaa-run-a';
const RUN_B = 'bbbbbbbb-run-b';
const RUN_C = 'cccccccc-run-c';

before(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'winkit-grep-fixture-'));

  const runA = [
    L({ type: 'winkit', event: 'run:started', runId: RUN_A, seq: 1, t: T0 }),
    L({ type: 'assistant', message: { content: [{ type: 'text', text: 'find the needle token here' }] }, seq: 2, t: T0 + 100 }),
    L({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'ls' } }] }, seq: 3, t: T0 + 200 }),
    L({ type: 'user', message: { role: 'user', content: [{ tool_use_id: 'tu1', type: 'tool_result', content: 'needle in result payload' }] }, seq: 4, t: T0 + 300 }),
    L({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, error_status: 502, error: 'server_error', seq: 5, t: T0 + 400 }),
    L({ type: 'winkit', event: 'checkpoint', turnId: 't1', preSha: 'aaa1111', postSha: 'bbb2222', filesChanged: 1, insertions: 2, deletions: 0, seq: 6, t: T0 + 500 }),
    L({ type: 'winkit', event: 'exit', code: 0, seq: 7, t: T0 + 600 }),
    L({ type: 'result', subtype: 'success', result: 'all needle done', seq: 8, t: T0 + 700 })
  ].join('\n') + '\n';

  const runB = [
    L({ type: 'log', line: 'ctxline one', seq: 1, t: T0 }),
    L({ type: 'log', line: 'ctxline two', seq: 2, t: T0 + 100 }),
    L({ type: 'log', line: 'targetframe reached', seq: 3, t: T0 + 200 }),
    L({ type: 'log', line: 'ctxline four', seq: 4, t: T0 + 300 }),
    L({ type: 'log', line: 'ctxline five', seq: 5, t: T0 + 400 }),
    '{broken json line',
    '42',
    L({ type: 'winkit', event: 'checkpoint', turnId: 't1', preSha: 'ccc3333', postSha: 'ddd4444', filesChanged: 0, insertions: 0, deletions: 0, seq: 6, t: T0 + 500 }),
    L({ type: 'log', line: 'ctxline nine', seq: 7, t: T0 + 600 })
  ].join('\n') + '\n';

  const runC = Array.from({ length: 10 }, (_, i) =>
    L({ type: 'log', line: 'frameword ' + (i + 1), seq: i + 1, t: T0 + i * 100 })
  ).join('\n') + '\n';

  await fsp.writeFile(path.join(dir, RUN_A + '.ndjson'), runA);
  await fsp.writeFile(path.join(dir, RUN_B + '.ndjson'), runB);
  await fsp.writeFile(path.join(dir, RUN_C + '.ndjson'), runC);
});

after(async () => {
  await fsp.rm(dir, { recursive: true, force: true });
});

test('human-rendered matches: "tool result:" found via humanLine, not via raw JSON', async () => {
  const both = await runCli(['search', 'tool result:', '--runs-dir', dir]);
  assert.equal(both.code, 0);
  assert.match(both.out, /aaaaaaaa seq=4 user tool result: needle in result payload/);

  const humanOnly = await runCli(['search', 'tool result:', '--runs-dir', dir, '--human-only']);
  assert.equal(humanOnly.code, 0);
  assert.match(humanOnly.out, /tool result:/);

  const rawOnly = await runCli(['search', 'tool result:', '--runs-dir', dir, '--raw-only']);
  assert.equal(rawOnly.code, 1);
  assert.equal(rawOnly.out.trim(), '');
});

test('raw-only matches: JSON payload text found via raw line, not via humanLine', async () => {
  const rawOnly = await runCli(['search', '"error_status":502', '--runs-dir', dir, '--raw-only']);
  assert.equal(rawOnly.code, 0);
  assert.match(rawOnly.out, /aaaaaaaa seq=5 system system:api_retry server_error \(502\)/);

  const humanOnly = await runCli(['search', '"error_status":502', '--runs-dir', dir, '--human-only']);
  assert.equal(humanOnly.code, 1);
});

test('regex search works; invalid regex is a clean exit 2', async () => {
  const ok = await runCli(['search', 'checkpoin.', '--regex', '--runs-dir', dir, '--type', 'winkit:checkpoint']);
  assert.equal(ok.code, 0);
  assert.deepEqual(hitSeqs(ok.out).sort(), [6, 6]);

  const bad = await runCli(['search', '[', '--regex', '--runs-dir', dir]);
  assert.equal(bad.code, 2);
  assert.match(bad.err, /invalid regex/i);
  assert.equal(bad.out.trim(), '');
});

test('type filter (repeatable/comma) restricts hits to matching types', async () => {
  const userOnly = await runCli(['search', 'needle', '--runs-dir', dir, '--type', 'user']);
  assert.equal(userOnly.code, 0);
  assert.deepEqual(hitSeqs(userOnly.out), [4]);
  assert.match(userOnly.out, /tool result: needle/);

  const both = await runCli(['search', 'needle', '--runs-dir', dir, '--type', 'assistant,user', '--run', 'aaaaaaaa']);
  assert.equal(both.code, 0);
  assert.deepEqual(hitSeqs(both.out), [2, 4]);
});

test('context ±2 prints exactly seq 1..5 with hit unindented and context indented', async () => {
  const r = await runCli(['search', 'targetframe', '--runs-dir', dir, '--run', 'bbbbbbbb', '-C', '2']);
  assert.equal(r.code, 0);
  assert.deepEqual(hitSeqs(r.out), [1, 2, 3, 4, 5]);
  const lines = r.out.replace(/\n+$/, '').split('\n'); // no trim(): context indent is under test
  assert.equal(lines.length, 5);
  assert.ok(lines[0].startsWith('  bbbbbbbb seq=1'));
  assert.ok(lines[2].startsWith('bbbbbbbb seq=3'), 'hit line must be unindented: ' + lines[2]);
  assert.ok(lines[4].startsWith('  bbbbbbbb seq=5'));
});

test('max-hits truncates output with the documented message, exit stays 0', async () => {
  const r = await runCli(['search', 'frameword', '--runs-dir', dir, '--run', 'cccccccc', '--max-hits', '3']);
  assert.equal(r.code, 0);
  assert.equal(r.out.trim().split('\n').length, 3);
  assert.match(r.err, /\.\.\. truncated at 3 \(use --max-hits 0 for unlimited\)/);
});

test('zero hits exit 1; malformed lines counted in summary, never crash', async () => {
  const none = await runCli(['search', 'zzz-no-such-token', '--runs-dir', dir]);
  assert.equal(none.code, 1);
  assert.equal(none.out.trim(), '');

  const ckpt = await runCli(['search', 'checkpoint', '--runs-dir', dir, '--type', 'winkit:checkpoint']);
  assert.equal(ckpt.code, 0);
  assert.deepEqual(hitSeqs(ckpt.out).sort(), [6, 6]);
  assert.match(ckpt.err, /2 malformed lines skipped/);
});

test('--stats: exact fleet totals, per-type hits, stats-only prints no frames and exits 0', async () => {
  const r = await runCli(['search', 'needle', '--runs-dir', dir, '--stats']);
  assert.equal(r.code, 0);
  assert.match(r.err, /3 runs scanned, 25 frames, 3 hits \(3 printed\), 2 malformed lines/);
  assert.match(r.err, /hits by type: assistant=1, user=1, result=1/);
  assert.match(r.err, /aaaaaaaa frames=8 hits=3 malformed=0/);
  assert.match(r.err, /bbbbbbbb frames=7 hits=0 malformed=2/);
  assert.match(r.err, /slowest/);

  const statsOnly = await runCli(['--stats', '--runs-dir', dir]);
  assert.equal(statsOnly.code, 0);
  assert.equal(statsOnly.out.trim(), '');
  assert.match(statsOnly.err, /3 runs scanned, 25 frames, 0 hits/);
});

test('seq range + run prefix filters combine', async () => {
  const r = await runCli(['search', 'ctxline', '--runs-dir', dir, '--run', 'bbbbbbbb', '--since-seq', '3', '--until-seq', '5']);
  assert.equal(r.code, 0);
  assert.deepEqual(hitSeqs(r.out), [4, 5]);
});

test('--files-from restricts the scan; missing listed file warns and continues', async () => {
  const listFile = path.join(dir, 'list.txt');
  await fsp.writeFile(listFile, [
    '# only run A plus a ghost',
    path.join(dir, RUN_A + '.ndjson'),
    path.join(dir, 'ghost-missing.ndjson'),
    ''
  ].join('\n'));

  const r = await runCli(['search', 'checkpoint', '--runs-dir', dir, '--files-from', listFile, '--stats']);
  assert.equal(r.code, 0);
  assert.match(r.err, /WARN/);
  assert.match(r.err, /1 runs scanned/);
  assert.deepEqual(hitSeqs(r.out), [6]);
  assert.ok(r.out.startsWith('aaaaaaaa'));
});
