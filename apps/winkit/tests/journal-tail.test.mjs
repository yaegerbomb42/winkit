/*
 * 47-journal-tail.test.mjs — node:test coverage for 47-journal-tail.mjs.
 * Run: node --test tests/journal-tail.test.mjs   (from apps/winkit)
 * Spawns the CLI as a child process against temp fixture journals and appends
 * in stages (complete line, partial line, completion, malformed line, seq gap,
 * duplicate seq, truncation, inode rotation), polling stdout/stderr with
 * deadlines instead of fixed sleeps. Also asserts the tailer writes NO files
 * into the fixture dir (byte-offset state is memory-only).
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'journal-tail.mjs');
const T0 = 1765800000000;
const L = (o) => JSON.stringify(o);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const liveChildren = new Set();
after(() => {
  for (const c of liveChildren) { try { c.kill('SIGKILL'); } catch { /* gone */ } }
});

function spawnTail(args) {
  const child = spawn(process.execPath, [SCRIPT, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  const cap = { out: '', err: '' };
  child.stdout.on('data', (d) => { cap.out += d.toString('utf8'); });
  child.stderr.on('data', (d) => { cap.err += d.toString('utf8'); });
  liveChildren.add(child);
  const exitPromise = new Promise((resolve) => {
    child.once('exit', (code, signal) => { liveChildren.delete(child); resolve({ code, signal }); });
  });
  async function waitFor(pred, desc, timeoutMs = 5000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (pred(cap)) return;
      await sleep(20);
    }
    throw new Error('timeout waiting for: ' + desc +
      '\n--- stdout ---\n' + cap.out + '\n--- stderr ---\n' + cap.err);
  }
  async function assertNotShownFor(pred, desc, windowMs = 350) {
    const deadline = Date.now() + windowMs;
    while (Date.now() < deadline) {
      if (pred(cap)) throw new Error('unexpected output while waiting for absence: ' + desc + '\n' + cap.out + cap.err);
      await sleep(20);
    }
  }
  async function waitExit(timeoutMs = 5000) {
    let timer;
    const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('child did not exit within ' + timeoutMs + 'ms\n' + cap.out + cap.err)), timeoutMs); });
    try { return await Promise.race([exitPromise, timeout]); } finally { clearTimeout(timer); }
  }
  return { child, cap, waitFor, assertNotShownFor, waitExit };
}

async function tempDir() {
  return fsp.mkdtemp(path.join(os.tmpdir(), 'winkit-tail-fixture-'));
}

function initial3() {
  return [
    L({ type: 'winkit', event: 'run:started', runId: 'test-run', seq: 1, t: T0 }),
    L({ type: 'assistant', message: { content: [{ type: 'text', text: 'hello from fixture' }] }, seq: 2, t: T0 + 500 }),
    L({ type: 'winkit', event: 'checkpoint', turnId: 't1', preSha: 'aaa1111', postSha: 'bbb2222', filesChanged: 1, insertions: 3, deletions: 0, seq: 3, t: T0 + 1000 })
  ].join('\n') + '\n';
}

test('follow: staged appends — partial buffered, completion shown, malformed warned, gap+dup once, SIGINT summary, no state files', async () => {
  const dir = await tempDir();
  try {
    const file = path.join(dir, 'fixture.ndjson');
    await fsp.writeFile(file, initial3());
    const t = spawnTail(['--file', file, '--poll-ms', '50']);
    await t.waitFor((c) => c.err.includes('— following'), 'tailer ready (offset pinned)');

    // Complete line appended live (initial 3 frames are skipped: follow-from-EOF).
    await fsp.appendFile(file, L({ type: 'log', line: 'live one', seq: 4, t: T0 + 1500 }) + '\n');
    await t.waitFor((c) => c.out.includes('live one'), 'seq4 live line');
    assert.ok(!t.cap.out.includes('hello from fixture'), 'pre-existing frames must not print in follow-from-EOF');

    // Partial line: buffered, not shown until the newline arrives.
    await fsp.appendFile(file, '{"type":"log","line":"partial-');
    await t.assertNotShownFor((c) => c.out.includes('partial-'), 'partial line must be buffered');
    await fsp.appendFile(file, 'line","seq":5,"t":' + (T0 + 2000) + '}\n');
    await t.waitFor((c) => c.out.includes('partial-line'), 'completed partial line');

    // Malformed completed line (physical line 6: 3 initial + seq4 + seq5 + this).
    await fsp.appendFile(file, 'not json at all\n');
    await t.waitFor((c) => c.err.includes('malformed line 6'), 'malformed warning with line number');

    // Seq gap: 5 -> 8 (missing 6-7), reported once; stream continues.
    await fsp.appendFile(file, L({ type: 'log', line: 'after gap', seq: 8, t: T0 + 2500 }) + '\n');
    await t.waitFor((c) => c.out.includes('after gap') && c.err.includes('seq gap: missing seq 6–7'), 'gap reported once');
    await fsp.appendFile(file, L({ type: 'log', line: 'next', seq: 9, t: T0 + 3000 }) + '\n');
    await t.waitFor((c) => c.out.includes('next'), 'line after gap');

    // Duplicate seq reported once (second seq 9).
    await fsp.appendFile(file, L({ type: 'log', line: 'dup nine', seq: 9, t: T0 + 3500 }) + '\n');
    await t.waitFor((c) => c.err.includes('duplicate/out-of-order seq 9'), 'duplicate seq warning');
    await sleep(200);
    assert.equal((t.cap.err.match(/seq gap:/g) || []).length, 1, 'gap must be reported exactly once');
    assert.equal((t.cap.err.match(/duplicate\/out-of-order seq 9/g) || []).length, 1);

    // Order check: stdout lines appear in append order.
    const lines = t.cap.out.trim().split('\n');
    assert.deepEqual(lines, ['live one', 'partial-line', 'after gap', 'next', 'dup nine']);

    // SIGINT -> summary on stderr, exit 0.
    t.child.kill('SIGINT');
    const { code } = await t.waitExit();
    assert.equal(code, 0);
    assert.match(t.cap.err, /tail summary: 5 frames shown \(5 seen\), 1 malformed lines skipped, 0 warnings, 1 seq gaps \(2 missing seqs\)/);

    // No state files were written into the fixture dir.
    assert.deepEqual(await fsp.readdir(dir), ['fixture.ndjson']);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('follow: truncation/rewrite reopens with a banner and shows the new generation', async () => {
  const dir = await tempDir();
  try {
    const file = path.join(dir, 'trunc.ndjson');
    await fsp.writeFile(file, L({ type: 'log', line: 'gen one', seq: 1, t: T0 }) + '\n');
    const t = spawnTail(['--file', file, '--poll-ms', '50']);
    await t.waitFor((c) => c.err.includes('— following'), 'tailer ready');
    await fsp.appendFile(file, L({ type: 'log', line: 'gen one second', seq: 2, t: T0 + 100 }) + '\n');
    await t.waitFor((c) => c.out.includes('gen one second'), 'pre-truncation line');

    // Truncate + rewrite with a single shorter line (new generation, seq restarts).
    await fsp.writeFile(file, L({ type: 'log', line: 'rewritten gen', seq: 1, t: T0 + 200 }) + '\n');
    await t.waitFor((c) => c.out.includes('rewritten gen'), 'new generation line after reopen');
    assert.match(t.cap.err, /reopening from offset 0/);
    assert.match(t.cap.err, /truncated|rotated/);

    t.child.kill('SIGINT');
    const { code } = await t.waitExit();
    assert.equal(code, 0);
    assert.match(t.cap.err, /2 frames shown/);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('follow: inode rotation (rename + recreate) reopens and shows the rotated-in line', async () => {
  const dir = await tempDir();
  try {
    const file = path.join(dir, 'rot.ndjson');
    await fsp.writeFile(file, L({ type: 'log', line: 'before rotation', seq: 1, t: T0 }) + '\n');
    const t = spawnTail(['--file', file, '--poll-ms', '50']);
    await t.waitFor((c) => c.err.includes('— following'), 'tailer ready');
    await fsp.appendFile(file, L({ type: 'log', line: 'pre-rotation append', seq: 2, t: T0 + 100 }) + '\n');
    await t.waitFor((c) => c.out.includes('pre-rotation append'), 'line before rotation');

    await fsp.rename(file, file + '.old');
    await fsp.writeFile(file, L({ type: 'log', line: 'rotated-in', seq: 1, t: T0 + 200 }) + '\n');
    await t.waitFor((c) => c.out.includes('rotated-in'), 'rotated-in line');
    assert.match(t.cap.err, /reopening from offset 0/);

    t.child.kill('SIGINT');
    const { code } = await t.waitExit();
    assert.equal(code, 0);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

const REPLAY_JOURNAL = [
  L({ type: 'winkit', event: 'run:started', runId: 'replay-run', seq: 1, t: T0 }),
  L({ type: 'assistant', message: { content: [{ type: 'text', text: 'thinking out loud' }] }, seq: 2, t: T0 + 100 }),
  L({ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'ls -la' }, seq: 3, t: T0 + 200 }),
  L({ type: 'tool_result', toolUseId: 'tu1', content: [{ type: 'text', text: 'ok listed' }], seq: 4, t: T0 + 300 }),
  L({ type: 'winkit', event: 'checkpoint', turnId: 't1', preSha: 'aaa1111', postSha: 'bbb2222', filesChanged: 2, insertions: 9, deletions: 1, seq: 5, t: T0 + 400 }),
  L({ type: 'winkit', event: 'stderr', text: 'a warning shade', seq: 6, t: T0 + 500 }),
  L({ type: 'winkit', event: 'exit', code: 0, seq: 7, t: T0 + 600 })
].join('\n') + '\n';

test('replay --no-follow --filter tool: only tool frames shown, in order, summary counts all seen', async () => {
  const dir = await tempDir();
  try {
    const file = path.join(dir, 'replay.ndjson');
    await fsp.writeFile(file, REPLAY_JOURNAL);
    const t = spawnTail(['--file', file, '--replay', '--no-follow', '--filter', 'tool']);
    const { code } = await t.waitExit();
    assert.equal(code, 0);
    const lines = t.cap.out.trim().split('\n');
    assert.equal(lines.length, 2);
    assert.match(lines[0], /tool_use Bash/);
    assert.match(lines[1], /tool_result tu1 ok/);
    assert.ok(!t.cap.out.includes('checkpoint'));
    assert.match(t.cap.err, /2 frames shown \(7 seen\)/);

    const t2 = spawnTail(['--file', file, '--replay', '--no-follow', '--filter', 'checkpoint']);
    const r2 = await t2.waitExit();
    assert.equal(r2.code, 0);
    assert.match(t2.cap.out, /checkpoint bbb2222/);
    assert.equal(t2.cap.out.trim().split('\n').length, 1);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('replay --raw: NDJSON lines verbatim, frame order preserved', async () => {
  const dir = await tempDir();
  try {
    const file = path.join(dir, 'raw.ndjson');
    await fsp.writeFile(file, REPLAY_JOURNAL);
    const t = spawnTail(['--file', file, '--replay', '--no-follow', '--raw']);
    const { code } = await t.waitExit();
    assert.equal(code, 0);
    const outLines = t.cap.out.trim().split('\n');
    assert.equal(outLines.length, 7);
    assert.deepEqual(outLines, REPLAY_JOURNAL.trim().split('\n'));
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('replay --speed: pacing honoured (lower-bound elapsed), exits 0 bounded', async () => {
  const dir = await tempDir();
  try {
    const file = path.join(dir, 'paced.ndjson');
    const frames = [];
    for (let i = 1; i <= 12; i++) {
      frames.push(L({ type: 'assistant', message: { content: [{ type: 'text', text: 'paced ' + i }] }, seq: i, t: T0 + i * 100 }));
    }
    await fsp.writeFile(file, frames.join('\n') + '\n');
    const started = Date.now();
    const t = spawnTail(['--file', file, '--replay', '--no-follow', '--speed', '20']);
    const { code } = await t.waitExit(8000);
    const elapsed = Date.now() - started;
    assert.equal(code, 0);
    assert.equal(t.cap.out.trim().split('\n').length, 12);
    // 11 inter-frame gaps at 20fps = 550ms minimum pacing (assert with margin).
    assert.ok(elapsed >= 450, 'expected >=450ms pacing at 20fps, got ' + elapsed + 'ms');
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('--latest: picks newest mtime journal in --runs-dir', async () => {
  const dir = await tempDir();
  try {
    const older = path.join(dir, 'older.ndjson');
    const newer = path.join(dir, 'newer.ndjson');
    await fsp.writeFile(older, L({ type: 'log', line: 'older marker', seq: 1, t: T0 }) + '\n');
    await fsp.writeFile(newer, L({ type: 'log', line: 'newest marker', seq: 1, t: T0 }) + '\n');
    const past = new Date(Date.now() - 2 * 3600_000);
    fs.utimesSync(older, past, past);
    const nowDate = new Date();
    fs.utimesSync(newer, nowDate, nowDate);

    const t = spawnTail(['--latest', '--runs-dir', dir, '--replay', '--no-follow']);
    const { code } = await t.waitExit();
    assert.equal(code, 0);
    assert.ok(t.cap.out.includes('newest marker'));
    assert.ok(!t.cap.out.includes('older marker'));
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('SIGINT with no new frames: summary reports zeros and exits 0', async () => {
  const dir = await tempDir();
  try {
    const file = path.join(dir, 'quiet.ndjson');
    await fsp.writeFile(file, L({ type: 'log', line: 'already here', seq: 1, t: T0 }) + '\n');
    const t = spawnTail(['--file', file, '--poll-ms', '50']);
    await t.waitFor((c) => c.err.includes('— following'), 'tailer ready');
    t.child.kill('SIGINT');
    const { code } = await t.waitExit();
    assert.equal(code, 0);
    assert.match(t.cap.err, /0 frames shown \(0 seen\), 0 malformed lines skipped/);
    assert.ok(!t.cap.out.includes('already here'), 'follow-from-EOF must not print existing frames');
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});
