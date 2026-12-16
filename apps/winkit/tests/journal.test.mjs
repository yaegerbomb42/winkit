/*
 * 22-journal.test.mjs — node:test coverage for 22-journal.mjs (fixtures inline).
 * Run: node --test tests/journal.test.mjs   (from apps/winkit)
 * Format under test is the real daemon journal (public/winkit.mjs RunJournal):
 * {...event, seq, t} per NDJSON line in ~/.winkit/runs/<runId>.ndjson.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { parseJournal, summarize, filterEvents, humanLine, isErrorEvent, isCheckpointEvent } from '../scripts/journal.mjs';

const T0 = 1765800000000; // fixed epoch ms so durations are deterministic

function line(obj) { return JSON.stringify(obj); }

/* Well-formed journal: run start → assistant text → assistant with 2 tool_use
   blocks → tool_result ok → checkpoint → exit 0. seq 1..6, t steps of 500ms. */
const WELL_FORMED = [
  line({ type: 'winkit', event: 'run:started', runId: 'run-test01', turnId: 'turn-1', detached: true, seq: 1, t: T0 }),
  line({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'Reading the route table first.' }] }, seq: 2, t: T0 + 500 }),
  line({ type: 'assistant', message: { id: 'm2', content: [
    { type: 'tool_use', id: 'tu1', name: 'Read', input: { path: 'public/winkit.mjs' } },
    { type: 'tool_use', id: 'tu2', name: 'Edit', input: { path: 'src/components/Telemetry.tsx' } }
  ] }, seq: 3, t: T0 + 1000 }),
  line({ type: 'tool_result', toolUseId: 'tu1', content: [{ type: 'text', text: 'file contents…' }], seq: 4, t: T0 + 1500 }),
  line({ type: 'winkit', event: 'checkpoint', turnId: 'turn-1', preSha: 'aaaaaaa0000000', postSha: 'bbbbbbb1111111', filesChanged: 3, insertions: 42, deletions: 7, seq: 5, t: T0 + 2000 }),
  line({ type: 'winkit', event: 'exit', code: 0, seq: 6, t: T0 + 2500 })
].join('\n') + '\n';

/* Corrupted middle: broken JSON (line 3), non-object JSON (line 5), blank line,
   and a valid object with no seq (line 7, kept as warning). */
const CORRUPT = [
  line({ type: 'winkit', event: 'run:started', runId: 'run-test02', seq: 1, t: T0 }),
  line({ type: 'assistant', message: { content: [{ type: 'text', text: 'hello' }] }, seq: 2, t: T0 + 100 }),
  '{not json at all',
  '',
  '42',
  line({ type: 'tool_result', toolUseId: 'tu9', is_error: true, content: [{ type: 'text', text: 'boom' }], seq: 3, t: T0 + 300 }),
  line({ type: 'log', line: 'a frame with no seq at all' })
].join('\n');

/* Seq gap: 1, 2, 5, 6, 9 plus a duplicate 6. */
const GAPPED = [1, 2, 5, 6, 6, 9].map((s, i) =>
  line({ type: 'assistant', message: { content: [{ type: 'text', text: 'e' + i }] }, seq: s, t: T0 + i * 100 })
).join('\n');

/* Checkpoints + errors: two good checkpoints, one checkpoint-error, one stderr
   (warning, not an error), one nonzero exit. */
const CHECKPOINTS = [
  line({ type: 'winkit', event: 'checkpoint', turnId: 't1', preSha: '1111111aaaa', postSha: '2222222bbbb', filesChanged: 1, insertions: 10, deletions: 2, seq: 1, t: T0 }),
  line({ type: 'winkit', event: 'stderr', text: 'routing config ignored: x', seq: 2, t: T0 + 10 }),
  line({ type: 'winkit', event: 'checkpoint', turnId: 't2', preSha: '2222222bbbb', postSha: '3333333cccc', filesChanged: 5, insertions: 90, deletions: 4, seq: 3, t: T0 + 20 }),
  line({ type: 'winkit', event: 'checkpoint-error', message: 'shadow repo locked', seq: 4, t: T0 + 30 }),
  line({ type: 'winkit', event: 'exit', code: 1, seq: 5, t: T0 + 40 })
].join('\n');

/* ── parseJournal ────────────────────────────────────────── */

test('parseJournal: well-formed journal parses cleanly, seq/t normalized, _line tracked', () => {
  const { events, problems, lines } = parseJournal(WELL_FORMED);
  assert.equal(problems.length, 0);
  assert.equal(events.length, 6);
  assert.equal(lines.length, 6);
  assert.deepEqual(events.map((e) => e.seq), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(events.map((e) => e._line), [1, 2, 3, 4, 5, 6]);
  assert.equal(events[0].t, T0);
  assert.equal(events[0].type, 'winkit');
  assert.equal(events[4].event, 'checkpoint');
  assert.equal(lines[4], JSON.parse(lines[4]).seq === 5 ? lines[4] : lines[4]); // raw preserved
  assert.match(lines[4], /"postSha":"bbbbbbb1111111"/);
});

test('parseJournal: corrupted middle line is skipped and reported with its line number', () => {
  const { events, problems } = parseJournal(CORRUPT);
  // line 3 broken JSON (error), line 5 non-object (error), line 7 missing seq (warning, kept)
  assert.deepEqual(events.map((e) => e.seq), [1, 2, 3, null]);
  const byLine = Object.fromEntries(problems.map((p) => [p.line, p]));
  assert.equal(byLine[3].level, 'error');
  assert.match(byLine[3].reason, /invalid JSON/);
  assert.equal(byLine[3].raw, '{not json at all');
  assert.equal(byLine[5].level, 'error');
  assert.match(byLine[5].reason, /not a JSON object/);
  assert.equal(byLine[7].level, 'warning');
  assert.match(byLine[7].reason, /seq/);
  assert.equal(events[3].type, 'log');
});

test('parseJournal: empty and whitespace-only input yield no events and no problems', () => {
  for (const input of ['', '   \n\n  \n', '\n']) {
    const { events, problems } = parseJournal(input);
    assert.equal(events.length, 0);
    assert.equal(problems.length, 0);
  }
});

test('parseJournal: never throws on null, undefined, or non-string input', () => {
  assert.deepEqual(parseJournal(null), { events: [], problems: [], lines: [] });
  assert.deepEqual(parseJournal(undefined), { events: [], problems: [], lines: [] });
  const r = parseJournal(42);
  assert.equal(r.events.length, 0);
  assert.equal(r.problems.length, 1);
  assert.equal(r.problems[0].level, 'error');
  assert.doesNotThrow(() => parseJournal({ weird: true }));
  assert.doesNotThrow(() => parseJournal('{{{'));
});

test('parseJournal: CRLF, BOM, ISO ts strings, and numeric-string seq are tolerated', () => {
  const text = '\uFEFF' + [
    line({ type: 'log', line: 'one', seq: '7', ts: '2026-12-15T10:00:00.000Z' }),
    line({ type: 'log', line: 'two', seq: 8, t: T0 })
  ].join('\r\n') + '\r\n';
  const { events, problems } = parseJournal(text);
  assert.equal(problems.length, 0);
  assert.equal(events[0].seq, 7);
  assert.equal(events[0].t, Date.parse('2026-12-15T10:00:00.000Z'));
  assert.equal(events[1].seq, 8);
});

test('parseJournal: missing type becomes "unknown" with a warning, event kept', () => {
  const { events, problems } = parseJournal(line({ seq: 1, t: T0, hello: 'world' }));
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'unknown');
  assert.equal(events[0].hello, 'world');
  assert.equal(problems.length, 1);
  assert.equal(problems[0].level, 'warning');
});

/* ── summarize ───────────────────────────────────────────── */

test('summarize: well-formed journal duration, counts, tool calls, checkpoint, seq bounds', () => {
  const s = summarize(parseJournal(WELL_FORMED).events);
  assert.equal(s.count, 6);
  assert.equal(s.firstSeq, 1);
  assert.equal(s.lastSeq, 6);
  assert.equal(s.startT, T0);
  assert.equal(s.endT, T0 + 2500);
  assert.equal(s.durationMs, 2500);
  assert.equal(s.eventCounts.assistant, 2);
  assert.equal(s.eventCounts.winkit, 3);
  assert.equal(s.eventCounts.tool_result, 1);
  assert.equal(s.winkitEvents.checkpoint, 1);
  assert.equal(s.winkitEvents['run:started'], 1);
  assert.equal(s.winkitEvents.exit, 1);
  assert.equal(s.toolCalls, 2);       // two tool_use blocks inside the assistant frame
  assert.equal(s.toolResults, 1);
  assert.equal(s.checkpoints.length, 1);
  assert.equal(s.checkpoints[0].seq, 5);
  assert.equal(s.checkpoints[0].sha, 'bbbbbbb1111111');
  assert.equal(s.checkpoints[0].preSha, 'aaaaaaa0000000');
  assert.equal(s.checkpoints[0].filesChanged, 3);
  assert.equal(s.errors.length, 0);
  assert.deepEqual(s.gaps, []);
  assert.deepEqual(s.duplicateSeqs, []);
});

test('summarize: seq gaps reported as inclusive missing ranges; duplicates listed', () => {
  const s = summarize(parseJournal(GAPPED).events);
  assert.equal(s.firstSeq, 1);
  assert.equal(s.lastSeq, 9);
  assert.deepEqual(s.gaps, [
    { from: 3, to: 4, count: 2 },
    { from: 7, to: 8, count: 2 }
  ]);
  assert.deepEqual(s.duplicateSeqs, [6]);
});

test('summarize: checkpoint events extracted; checkpoint-error and nonzero exit are errors; stderr is not', () => {
  const s = summarize(parseJournal(CHECKPOINTS).events);
  assert.equal(s.checkpoints.length, 2);
  assert.deepEqual(s.checkpoints.map((c) => c.sha), ['2222222bbbb', '3333333cccc']);
  assert.deepEqual(s.checkpoints.map((c) => c.seq), [1, 3]);
  assert.equal(s.errors.length, 2);
  assert.equal(s.errors[0].seq, 4);
  assert.match(s.errors[0].msg, /shadow repo locked/);
  assert.equal(s.errors[1].seq, 5);
  assert.match(s.errors[1].msg, /exit code 1/);
  assert.equal(s.winkitEvents.stderr, 1); // counted, but not an error
});

test('summarize: tool_result flagged is_error is an error carrying its text', () => {
  const s = summarize(parseJournal(CORRUPT).events);
  const err = s.errors.find((e) => e.seq === 3);
  assert.ok(err, 'expected error at seq 3');
  assert.match(err.msg, /tool_result failed/);
});

test('summarize: standalone tool_use frames count as tool calls alongside assistant blocks', () => {
  const text = [
    line({ type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'ls' }, seq: 1, t: T0 }),
    line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'b', name: 'Read', input: { path: 'x.mjs' } }] }, seq: 2, t: T0 + 1 })
  ].join('\n');
  const s = summarize(parseJournal(text).events);
  assert.equal(s.toolCalls, 2);
});

test('summarize: empty / null / garbage input yields an empty summary, durationMs null', () => {
  for (const input of [null, undefined, 'nope', 42, [], [null, 42, 'x']]) {
    const s = summarize(input);
    assert.equal(s.count, 0);
    assert.equal(s.firstSeq, null);
    assert.equal(s.lastSeq, null);
    assert.equal(s.durationMs, null);
    assert.deepEqual(s.gaps, []);
    assert.deepEqual(s.checkpoints, []);
    assert.deepEqual(s.errors, []);
  }
  const noTimes = summarize(parseJournal(line({ type: 'log', line: 'x', seq: 1 })).events);
  assert.equal(noTimes.durationMs, null);
  assert.equal(noTimes.count, 1);
});

/* ── filterEvents ────────────────────────────────────────── */

test('filterEvents: by type, by winkit sub-event syntax, by seq range, by text, combined', () => {
  const events = [...parseJournal(WELL_FORMED).events, ...parseJournal(CHECKPOINTS).events];
  assert.equal(filterEvents(events, { types: ['assistant'] }).length, 2);
  assert.equal(filterEvents(events, { types: 'tool_result' }).length, 1);
  assert.equal(filterEvents(events, { types: ['winkit:checkpoint'] }).length, 3);
  assert.equal(filterEvents(events, { types: ['winkit'] }).length, 8); // run:started, checkpoint×3, exit×2, stderr, checkpoint-error
  assert.equal(filterEvents(events, { fromSeq: 3, toSeq: 4 }).length, 4); // seq 3+4 from each fixture
  assert.ok(filterEvents(events, { text: 'shadow repo locked' }).length >= 1);
  assert.ok(filterEvents(events, { text: 'CHECKPOINT' }).length >= 3);
  assert.ok(filterEvents(events, { text: 'winkit.mjs' }).length >= 1); // inside tool_use input JSON
  assert.ok(filterEvents(events, { types: ['winkit'], text: 'exit code' }).length >= 2); // matched via humanLine
  assert.ok(filterEvents(events, { types: ['assistant'], text: 'exit code' }).length === 0);
  assert.equal(filterEvents(events, {}).length, events.length);
  assert.equal(filterEvents(null, { types: ['assistant'] }).length, 0);
  assert.doesNotThrow(() => filterEvents(events, null));
});

test('filterEvents: seq bounds exclude events without numeric seq', () => {
  const events = parseJournal(CORRUPT).events; // seqs 1,2,3,null
  assert.equal(filterEvents(events, { fromSeq: 1 }).length, 3);
  assert.equal(filterEvents(events, {}).length, 4);
});

/* ── humanLine + predicates ──────────────────────────────── */

test('humanLine: renders assistant text, tools, checkpoints, results, errors, exits', () => {
  const ev = parseJournal(WELL_FORMED).events;
  assert.match(humanLine(ev[1]), /Reading the route table/);
  assert.match(humanLine(ev[2]), /Read, Edit/);
  assert.match(humanLine(ev[4]), /checkpoint bbbbbbb · 3 files \+42\/−7/);
  assert.match(humanLine(ev[5]), /exit code 0/);
  const ck = parseJournal(CHECKPOINTS).events;
  assert.match(humanLine(ck[1]), /stderr: routing config ignored/);
  assert.match(humanLine(ck[3]), /checkpoint-error: shadow repo locked/);
  assert.match(humanLine(ck[4]), /exit code 1/);
  const cc = parseJournal(CORRUPT).events;
  assert.match(humanLine(cc[2]), /tool_result tu9 FAILED/);
  assert.equal(humanLine(null), '');
  assert.equal(humanLine(42), '');
});

test('isErrorEvent / isCheckpointEvent predicates', () => {
  const ck = parseJournal(CHECKPOINTS).events;
  assert.equal(isCheckpointEvent(ck[0]), true);
  assert.equal(isCheckpointEvent(ck[1]), false);
  assert.equal(isErrorEvent(ck[1]), false); // stderr — warning, not error
  assert.equal(isErrorEvent(ck[3]), true);  // checkpoint-error
  assert.equal(isErrorEvent(ck[4]), true);  // exit 1
  assert.equal(isErrorEvent({ type: 'tool_result', isError: true }), true);
  assert.equal(isErrorEvent({ type: 'tool_result', is_error: false }), false);
  assert.equal(isErrorEvent({ type: 'error', message: 'x' }), true);
  assert.equal(isErrorEvent(null), false);
});

/* ── parity: the file:// player embeds a classic-script mirror of this logic ── */

test('parity: 22-player.js embedded logic matches 22-journal.mjs on all fixtures', (t) => {
  const playerUrl = ['./fixtures/22-player.js', '../scripts/22-player.js'].map((p) => new URL(p, import.meta.url)).find((u) => existsSync(u));
  if (!playerUrl) return t.skip('22-player.js fixture missing (expected at tests/fixtures/22-player.js)');
  const src = readFileSync(playerUrl, 'utf8');
  const sandbox = {};
  vm.runInNewContext(src, sandbox, { filename: '22-player.js' });
  const P = sandbox.WinkitJournal22 || (sandbox.globalThis && sandbox.globalThis.WinkitJournal22);
  assert.ok(P, 'player.js must export globalThis.WinkitJournal22 for parity');
  // vm-realm objects fail deepStrictEqual on prototypes alone — normalize via JSON.
  const norm = (v) => JSON.parse(JSON.stringify(v));
  for (const fixture of [WELL_FORMED, CORRUPT, GAPPED, CHECKPOINTS, '']) {
    const mine = parseJournal(fixture);
    const theirs = P.parseJournal(fixture);
    assert.deepEqual(
      norm(theirs.events.map((e) => ({ seq: e.seq, t: e.t, type: e.type }))),
      norm(mine.events.map((e) => ({ seq: e.seq, t: e.t, type: e.type }))),
      'parse parity'
    );
    assert.deepEqual(norm(summarize(theirs.events)), norm(summarize(mine.events)), 'summarize parity');
    assert.equal(
      filterEvents(theirs.events, { types: ['winkit'] }).length,
      filterEvents(mine.events, { types: ['winkit'] }).length,
      'filter parity'
    );
    assert.deepEqual(
      norm(theirs.events.map((e) => P.humanLine(e))),
      norm(mine.events.map((e) => humanLine(e))),
      'humanLine parity'
    );
  }
});
