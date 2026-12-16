/*
 * 36-journalaudit.test.mjs — node:test coverage for 36-journalaudit.mjs.
 * Run: node --test tests/journalaudit.test.mjs   (from apps/winkit)
 * Fixtures are built in a temp runs dir; audit time is injected (--now / opts.now)
 * so zombie detection is deterministic. The >10MB test generates its journal by
 * streaming writes and asserts the scanner completes with exact counts.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { scanRunsDir, formatHuman, formatMarkdown, main } from '../scripts/journalaudit.mjs';

const NOW = Date.parse('2026-12-16T00:00:00.000Z');
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const iso = (t) => new Date(t).toISOString();
const line = (o) => JSON.stringify(o);

let dir;
let report;
const byId = (id) => report.runs.find((r) => r.runId === id);

async function writeRun(id, journalText, meta) {
  if (journalText !== null) await fsp.writeFile(path.join(dir, id + '.ndjson'), journalText);
  if (meta !== null) await fsp.writeFile(path.join(dir, id + '.meta.json'), JSON.stringify(meta));
}

before(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'winkit-runs-fixture-'));

  // clean: seq 1–6, checkpoint, exit 0, meta fully consistent (~/NOW-30m)
  const T = NOW - 30 * 60_000;
  await writeRun('clean-run-0001', [
    line({ type: 'winkit', event: 'run:started', runId: 'clean-run-0001', turnId: 't1', detached: true, seq: 1, t: T }),
    line({ type: 'assistant', message: { content: [{ type: 'text', text: 'working' }] }, seq: 2, t: T + 1000 }),
    line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu1', name: 'Read', input: { path: 'x.mjs' } }] }, seq: 3, t: T + 2000 }),
    line({ type: 'tool_result', toolUseId: 'tu1', content: [{ type: 'text', text: 'ok' }], seq: 4, t: T + 3000 }),
    line({ type: 'winkit', event: 'checkpoint', turnId: 't1', preSha: 'aaa1111', postSha: 'bbb2222', filesChanged: 1, insertions: 5, deletions: 1, seq: 5, t: T + 4000 }),
    line({ type: 'winkit', event: 'exit', code: 0, seq: 6, t: T + 5000 })
  ].join('\n') + '\n', {
    runId: 'clean-run-0001', status: 'completed', startedAt: iso(T - 1000), endedAt: iso(T + 5500),
    lastSeq: 6, workspaceId: 'default', exitCode: 0
  });

  // gap: seq 1,2,5,6 (missing 3–4), meta completed (~NOW-2h)
  const TG = NOW - 2 * HOUR;
  await writeRun('gap-run-0002', [1, 2, 5, 6].map((s, i) =>
    line({ type: 'assistant', message: { content: [{ type: 'text', text: 'g' + s }] }, seq: s, t: TG + i * 1000 })
  ).join('\n') + '\n', {
    runId: 'gap-run-0002', status: 'completed', startedAt: iso(TG - 500), endedAt: iso(TG + 4500),
    lastSeq: 6, workspaceId: 'default'
  });

  // corrupted: broken line 2, non-object line 4, missing-seq warning line 6 (~NOW-90m)
  const TC = NOW - 90 * 60_000;
  await writeRun('corrupt-run-03', [
    line({ type: 'log', line: 'a', seq: 1, t: TC }),
    '{broken json',
    line({ type: 'log', line: 'b', seq: 2, t: TC + 1000 }),
    '42',
    line({ type: 'log', line: 'c', seq: 3, t: TC + 2000 }),
    line({ type: 'log', line: 'no seq here' })
  ].join('\n') + '\n', {
    runId: 'corrupt-run-03', status: 'completed', startedAt: iso(TC - 500), endedAt: iso(TC + 2500),
    lastSeq: 3, workspaceId: 'api'
  });

  // zombie: meta running, last journal activity NOW-2d, meta.lastSeq lags (live-run pattern)
  const TZ = NOW - 2 * DAY;
  await writeRun('zombie-run-004', [1, 2, 3].map((s, i) =>
    line({ type: 'assistant', message: { content: [{ type: 'text', text: 'z' + s }] }, seq: s, t: TZ + i * 1000 })
  ).join('\n') + '\n', {
    runId: 'zombie-run-004', status: 'running', startedAt: iso(NOW - 3 * DAY), endedAt: null,
    lastSeq: 2, workspaceId: 'default'
  });

  // disagreement: journal exit 1, meta claims completed/exitCode 0, meta.lastSeq 3 < 6,
  // endedAt long before the last journal event (~NOW-2h)
  const TD = NOW - 2 * HOUR;
  const dFrames = [1, 2, 3, 4, 5].map((s) =>
    line({ type: 'assistant', message: { content: [{ type: 'text', text: 'd' + s }] }, seq: s, t: TD + (s - 1) * 1000 }));
  dFrames.push(line({ type: 'winkit', event: 'exit', code: 1, seq: 6, t: TD + 5000 }));
  await writeRun('disagree-run05', dFrames.join('\n') + '\n', {
    runId: 'disagree-run05', status: 'completed', startedAt: iso(TD - 500), endedAt: iso(TD + 1000),
    lastSeq: 3, workspaceId: 'research-01', exitCode: 0
  });

  // orphan journal: no meta
  const TO = NOW - 5 * HOUR;
  await writeRun('orphanjrnl06', [
    line({ type: 'log', line: 'x', seq: 1, t: TO }),
    line({ type: 'log', line: 'y', seq: 2, t: TO + 1000 })
  ].join('\n') + '\n', null);

  // orphan meta: no journal
  await writeRun('orphanmeta07', null, {
    runId: 'orphanmeta07', status: 'completed', startedAt: iso(NOW - 6 * HOUR), endedAt: iso(NOW - 5 * HOUR),
    lastSeq: 9, workspaceId: 'ghost-ws'
  });

  report = await scanRunsDir(dir, { now: NOW });
});

after(async () => {
  await fsp.rm(dir, { recursive: true, force: true });
});

test('clean run: no problems, meta matches, status agrees, score 0', () => {
  const r = byId('clean-run-0001');
  assert.equal(r.events, 6);
  assert.equal(r.firstSeq, 1);
  assert.equal(r.lastSeq, 6);
  assert.equal(r.malformed, 0);
  assert.equal(r.gapMissing, 0);
  assert.equal(r.errorsTotal, 0);
  assert.equal(r.checkpointsTotal, 1);
  assert.equal(r.lastCheckpointSha, 'bbb2222');
  assert.equal(r.toolCalls, 1);
  assert.equal(r.durationMs, 5000);
  assert.equal(r.lastSeqCheck.check, 'match');
  assert.equal(r.statusCheck.check, 'agree');
  assert.deepEqual(r.timeFlags, []);
  assert.equal(r.zombie, false);
  assert.equal(r.score, 0);
  assert.deepEqual(r.flags, []);
});

test('gap run: missing seq range 3–4 reported, score counts gap-missing', () => {
  const r = byId('gap-run-0002');
  assert.deepEqual(r.gaps, [{ from: 3, to: 4, count: 2 }]);
  assert.equal(r.gapMissing, 2);
  assert.equal(r.score, 2);
  assert.equal(r.lastSeqCheck.check, 'match'); // max seq still agrees with meta
});

test('corrupted run: malformed lines counted with line numbers, warning kept, no seq gap', () => {
  const r = byId('corrupt-run-03');
  assert.equal(r.events, 4); // seq 1,2,3 + the seq-less warning event
  assert.equal(r.malformed, 2);
  assert.equal(r.warnings, 1);
  assert.deepEqual(r.problemSample.map((p) => p.line).sort((a, b) => a - b), [2, 4, 6]);
  assert.equal(r.gapMissing, 0);
  assert.equal(r.score, 2);
});

test('zombie run: meta=running and >24h silent is flagged (listed, not acted on)', () => {
  const r = byId('zombie-run-004');
  assert.equal(r.zombie, true);
  assert.ok(r.zombieAgeMs > DAY);
  assert.ok(r.flags.includes('zombie-candidate'));
  assert.equal(r.statusCheck.check, 'agree'); // no exit + meta running still agree
  assert.equal(r.lastSeqCheck.check, 'lag-live'); // meta persisted only at finish()
  assert.ok(report.zombies.includes('zombie-run-004'));
});

test('disagreement run: status + lastSeq + time flags all fire', () => {
  const r = byId('disagree-run05');
  assert.equal(r.statusCheck.check, 'disagree');
  assert.match(r.statusCheck.evidence, /exitCode/);
  assert.equal(r.lastSeqCheck.check, 'mismatch-behind');
  assert.ok(r.flags.includes('status-disagree'));
  assert.ok(r.flags.includes('lastseq-mismatch-behind'));
  assert.ok(r.timeFlags.includes('ended-before-last-event'));
  assert.equal(r.errorsTotal, 1); // the exit-1 frame
});

test('orphans: journal without meta and meta without journal are classified', () => {
  const oj = byId('orphanjrnl06');
  assert.equal(oj.hasJournal, true);
  assert.equal(oj.hasMeta, false);
  assert.equal(oj.workspaceId, 'unknown');
  assert.equal(oj.statusCheck.check, 'unknown');
  assert.ok(oj.flags.includes('orphan-journal'));

  const om = byId('orphanmeta07');
  assert.equal(om.hasJournal, false);
  assert.equal(om.hasMeta, true);
  assert.equal(om.events, 0);
  assert.equal(om.workspaceId, 'ghost-ws');
  assert.ok(om.flags.includes('orphan-meta'));

  assert.deepEqual(report.orphanJournals, ['orphanjrnl06']);
  assert.deepEqual(report.orphanMetas, ['orphanmeta07']);
});

test('fleet rollup: totals and per-workspace grouping', () => {
  const t = report.totals;
  assert.equal(t.runs, 7);
  assert.equal(t.journals, 6);
  assert.equal(t.metas, 6);
  assert.equal(t.events, 25); // 6+4+4+3+6+2+0
  assert.equal(t.malformed, 2);
  assert.equal(t.warnings, 1);
  assert.equal(t.gapMissing, 2);
  assert.equal(t.errorEvents, 1);
  assert.equal(t.checkpoints, 1);
  assert.equal(t.toolCalls, 1);

  assert.equal(report.perWorkspace.default.runs, 3); // clean, gap, zombie
  assert.equal(report.perWorkspace.default.events, 13); // 6+4+3
  assert.equal(report.perWorkspace.api.runs, 1);
  assert.equal(report.perWorkspace.api.malformed, 2);
  assert.equal(report.perWorkspace['research-01'].errors, 1);
  assert.equal(report.perWorkspace['ghost-ws'].runs, 1); // orphan meta still groups by its meta
  assert.equal(report.perWorkspace.unknown.runs, 1); // orphan journal

  assert.equal(report.oldestRun.runId, 'zombie-run-004'); // meta startedAt NOW-3d
  assert.equal(report.newestRun.runId, 'clean-run-0001'); // NOW-30m
});

test('worst-first ordering: malformed/gap runs lead the table', () => {
  assert.equal(report.runs[0].score, 2);
  const top2 = new Set(report.runs.slice(0, 2).map((r) => r.runId));
  assert.deepEqual(top2, new Set(['gap-run-0002', 'corrupt-run-03']));
  const human = formatHuman(report);
  assert.ok(human.includes('clean-run') || human.includes('clean-'));
  assert.ok(human.includes('ZOMBIE') || human.includes('zombie'));
  const md = formatMarkdown(report);
  assert.ok(md.includes('## Worst runs'));
  assert.ok(md.includes('zombie-run-004'));
});

test('missing runs dir: empty report, exists=false, no throw', async () => {
  const r = await scanRunsDir(path.join(dir, 'does-not-exist'), { now: NOW });
  assert.equal(r.exists, false);
  assert.equal(r.totals.runs, 0);
  assert.ok(formatHuman(r).includes('does not exist'));
});

test('main(): --fail-on-problems exits 1 on fixture fleet, 0 on clean-only dir; --json parses', async () => {
  const origWrite = process.stdout.write.bind(process.stdout);
  let buf = '';
  process.stdout.write = (s) => { buf += s; return true; };
  try {
    const codeBad = await main(['--runs-dir', dir, '--fail-on-problems', '--now', iso(NOW)]);
    assert.equal(codeBad, 1);
    buf = '';
    const codeJson = await main(['--runs-dir', dir, '--json', '--now', iso(NOW)]);
    assert.equal(codeJson, 0); // no --fail-on-problems → always 0
    const parsed = JSON.parse(buf);
    assert.equal(parsed.totals.runs, 7);
    assert.equal(parsed.totals.malformed, 2);
  } finally {
    process.stdout.write = origWrite;
  }

  const cleanDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'winkit-runs-clean-'));
  try {
    const T = NOW - HOUR;
    await fsp.writeFile(path.join(cleanDir, 'ok-run.ndjson'),
      line({ type: 'log', line: 'x', seq: 1, t: T }) + '\n' +
      line({ type: 'winkit', event: 'exit', code: 0, seq: 2, t: T + 1000 }) + '\n');
    await fsp.writeFile(path.join(cleanDir, 'ok-run.meta.json'), JSON.stringify({
      runId: 'ok-run', status: 'completed', startedAt: iso(T - 10), endedAt: iso(T + 1500), lastSeq: 2, workspaceId: 'default', exitCode: 0
    }));
    let buf2 = '';
    process.stdout.write = (s) => { buf2 += s; return true; };
    try {
      const codeOk = await main(['--runs-dir', cleanDir, '--fail-on-problems', '--now', iso(NOW)]);
      assert.equal(codeOk, 0);
    } finally {
      process.stdout.write = origWrite;
    }
  } finally {
    await fsp.rm(cleanDir, { recursive: true, force: true });
  }
});

test('big journal: >10MB streamed journal completes with exact counts', async () => {
  const bigDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'winkit-runs-big-'));
  try {
    const N = 110000;
    const T = NOW - DAY;
    const ws = fs.createWriteStream(path.join(bigDir, 'big-run.ndjson'), { encoding: 'utf8' });
    let chunk = '';
    for (let i = 1; i <= N; i++) {
      let frame;
      if (i % 10000 === 0) {
        frame = { type: 'winkit', event: 'checkpoint', turnId: 'big', preSha: 'p' + i, postSha: 's' + i, filesChanged: 1, insertions: 1, deletions: 0, seq: i, t: T + i * 10 };
      } else if (i % 10 === 0) {
        frame = { type: 'assistant', message: { content: [{ type: 'text', text: 'line ' + i + ' padding padding padding' }, { type: 'tool_use', id: 'tu' + i, name: 'Read', input: { path: 'f' + i } }] }, seq: i, t: T + i * 10 };
      } else {
        frame = { type: 'assistant', message: { content: [{ type: 'text', text: 'line ' + i + ' padding padding padding' }] }, seq: i, t: T + i * 10 };
      }
      chunk += JSON.stringify(frame) + '\n';
      if (chunk.length > 1_000_000) { ws.write(chunk); chunk = ''; }
    }
    if (chunk) ws.write(chunk);
    await new Promise((res, rej) => { ws.end(res); ws.on('error', rej); });

    const stat = await fsp.stat(path.join(bigDir, 'big-run.ndjson'));
    assert.ok(stat.size > 10 * 1024 * 1024, 'fixture journal should exceed 10MB, got ' + stat.size);

    const started = Date.now();
    const r = await scanRunsDir(bigDir, { now: NOW });
    const elapsed = Date.now() - started;
    assert.equal(r.totals.runs, 1);
    assert.equal(r.totals.events, N);
    assert.equal(r.totals.malformed, 0);
    assert.equal(r.totals.gapMissing, 0);
    assert.equal(r.totals.checkpoints, 11); // every 10000th of 110000
    // tool calls: every 10th frame has 1 tool_use block, minus the checkpoint frames that are also every 10th
    const expectedTools = Math.floor(N / 10) - Math.floor(N / 10000);
    assert.equal(r.totals.toolCalls, expectedTools);
    const rec = r.runs[0];
    assert.equal(rec.firstSeq, 1);
    assert.equal(rec.lastSeq, N);
    assert.equal(rec.durationMs, (N - 1) * 10);
    assert.ok(elapsed < 30000, 'scan took too long: ' + elapsed + 'ms');
  } finally {
    await fsp.rm(bigDir, { recursive: true, force: true });
  }
});
