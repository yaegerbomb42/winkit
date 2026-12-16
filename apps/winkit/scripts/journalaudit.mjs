#!/usr/bin/env node
/*
 * 36-journalaudit.mjs — WINKIT run-journal integrity auditor (pure Node builtins).
 *
 * Scans a runs dir (default ~/.winkit/runs, override --runs-dir): every
 * <id>.ndjson journal plus its sibling <id>.meta.json when present. Parsing and
 * summarizing REUSE scripts/journal.mjs (parseJournal + summarize per batch) —
 * journals are streamed line-by-line with fs.createReadStream + readline in
 * bounded batches, never read whole into memory. (Batching + summary merging is
 * the composition point; 22-journal.mjs itself is unchanged.)
 *
 * Per run: seq range, gaps (missing seq ranges), duplicate seqs, malformed /
 * warning lines, errors, checkpoints, tool calls, duration, plus meta cross-checks:
 *   - meta.lastSeq vs journal max seq: match | lag-live (running meta is only
 *     persisted at finish(), so behind-while-running is expected) |
 *     mismatch-behind | mismatch-ahead | unknown
 *   - meta.status vs journal terminal evidence (winkit exit event + meta.exitCode):
 *     agree | disagree | unknown. Real status vocab (winkit.mjs finish()):
 *     completed | error | stopped | running | paused.
 *   - meta.startedAt/endedAt vs first/last journal t (2s tolerance):
 *     started-after-first-event, terminal-meta-without-endedAt,
 *     ended-before-last-event.
 * Zombie candidates: meta.status === "running" and last activity (journal last
 * timestamp, else meta.startedAt) older than 24h. Listed, never acted on.
 *
 * Fleet rollup: totals, per-workspace grouping (meta.workspaceId else "unknown"),
 * oldest/newest run, zombies, orphan journals/metas.
 *
 * Usage:
 *   node scripts/journalaudit.mjs [--runs-dir DIR] [--json] [--out-md FILE]
 *                                   [--fail-on-problems] [--now ISO]
 * Exit 0 unless --fail-on-problems is given and some run has malformed lines,
 * seq gaps, or is a zombie candidate (then exit 1). Read-only: writes nothing
 * except the optional --out-md file.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import readline from 'node:readline';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { parseJournal, summarize, eventSeq, eventTime } from './journal.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const TIME_TOLERANCE_MS = 2000;
const BATCH_LINES = 2000;
const MAX_SAMPLES = 10;

const TERMINAL_STATUSES = new Set(['completed', 'error', 'stopped', 'done', 'failed', 'aborted', 'cancelled']);
const OK_STATUSES = new Set(['completed', 'done', 'ok', 'success']);
const ERROR_STATUSES = new Set(['error', 'failed']);

/* ── small helpers ───────────────────────────────────────── */

function pad2(n) { return n < 10 ? '0' + n : String(n); }
function fmtDuration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm ' + pad2(s % 60) + 's';
  const h = Math.floor(m / 60);
  if (h < 48) return h + 'h ' + pad2(m % 60) + 'm';
  return Math.floor(h / 24) + 'd ' + (h % 24) + 'h';
}
function fmtInt(n) { return String(n); }
function shortId(id) { return id && id.length > 10 ? id.slice(0, 8) + '…' : String(id || '—'); }
function trunc(s, max) {
  s = String(s == null ? '' : s);
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}
function isoOf(t) {
  if (t === null || t === undefined) return '—';
  try { return new Date(t).toISOString(); } catch { return '—'; }
}
function parseTimeMs(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.trunc(v);
  if (typeof v === 'string') {
    const p = Date.parse(v);
    return Number.isFinite(p) ? p : null;
  }
  return null;
}
function mergeCountsint(acc, src) {
  for (const [k, v] of Object.entries(src || {})) acc[k] = (acc[k] || 0) + v;
}

/* ── streaming per-journal scan ──────────────────────────── */

function createAccumulator() {
  return {
    count: 0,
    eventCounts: {},
    winkitEvents: {},
    startT: null, endT: null, firstSeq: null, lastSeq: null,
    malformed: 0, warnings: 0,
    checkpointsTotal: 0, checkpointSample: [], lastCheckpointSha: null,
    errorsTotal: 0, errorSample: [],
    toolCalls: 0, toolResults: 0,
    seqCounts: new Map(),
    firstEvent: null, lastEvent: null,
    exitCode: null, sawExit: false
  };
}

function absorbBatch(acc, text, firstLineNo) {
  const { events, problems } = parseJournal(text);
  for (const p of problems) {
    const adjusted = { ...p, line: p.line == null ? null : p.line + firstLineNo - 1 };
    if (adjusted.level === 'error') acc.malformed++;
    else acc.warnings++;
    if (!acc._problemSample) acc._problemSample = [];
    if (acc._problemSample.length < MAX_SAMPLES) acc._problemSample.push(adjusted);
  }
  const s = summarize(events);
  acc.count += s.count;
  mergeCountsint(acc.eventCounts, s.eventCounts);
  mergeCountsint(acc.winkitEvents, s.winkitEvents);
  if (s.startT !== null) acc.startT = acc.startT === null ? s.startT : Math.min(acc.startT, s.startT);
  if (s.endT !== null) acc.endT = acc.endT === null ? s.endT : Math.max(acc.endT, s.endT);
  if (s.firstSeq !== null) acc.firstSeq = acc.firstSeq === null ? s.firstSeq : Math.min(acc.firstSeq, s.firstSeq);
  if (s.lastSeq !== null) acc.lastSeq = acc.lastSeq === null ? s.lastSeq : Math.max(acc.lastSeq, s.lastSeq);
  acc.checkpointsTotal += s.checkpoints.length;
  for (const c of s.checkpoints) {
    if (c.sha) acc.lastCheckpointSha = c.sha;
    if (acc.checkpointSample.length < MAX_SAMPLES) acc.checkpointSample.push(c);
  }
  acc.errorsTotal += s.errors.length;
  for (const e of s.errors) {
    if (acc.errorSample.length < MAX_SAMPLES) acc.errorSample.push(e);
  }
  acc.toolCalls += s.toolCalls;
  acc.toolResults += s.toolResults;
  for (const e of events) {
    const seq = eventSeq(e);
    if (seq !== null) acc.seqCounts.set(seq, (acc.seqCounts.get(seq) || 0) + 1);
    const brief = {
      seq, t: eventTime(e),
      type: typeof e.type === 'string' ? e.type : 'unknown',
      event: typeof e.event === 'string' ? e.event : null,
      code: e.code !== undefined ? e.code : null
    };
    if (!acc.firstEvent) acc.firstEvent = brief;
    acc.lastEvent = brief;
    if (e.type === 'winkit' && e.event === 'exit') {
      acc.sawExit = true;
      if (typeof e.code === 'number') acc.exitCode = e.code;
    }
  }
}

async function scanJournalFile(file) {
  const acc = createAccumulator();
  const rl = readline.createInterface({
    input: fs.createReadStream(file, { encoding: 'utf8' }),
    crlfDelay: Infinity
  });
  let batch = [];
  let batchFirstLine = 1;
  let lineNo = 0;
  for await (const line of rl) {
    lineNo++;
    if (!batch.length) batchFirstLine = lineNo;
    batch.push(line);
    if (batch.length >= BATCH_LINES) {
      absorbBatch(acc, batch.join('\n'), batchFirstLine);
      batch = [];
    }
  }
  if (batch.length) absorbBatch(acc, batch.join('\n'), batchFirstLine);
  return finalizeAccumulator(acc);
}

function finalizeAccumulator(acc) {
  const sorted = [...acc.seqCounts.keys()].sort((a, b) => a - b);
  const gaps = [];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] > sorted[i - 1] + 1) {
      gaps.push({ from: sorted[i - 1] + 1, to: sorted[i] - 1, count: sorted[i] - sorted[i - 1] - 1 });
    }
  }
  const duplicateSeqs = [...acc.seqCounts.entries()]
    .filter(([, n]) => n > 1).map(([s]) => s).sort((a, b) => a - b);
  const { _problemSample, seqCounts, ...rest } = acc;
  return {
    ...rest,
    durationMs: (acc.startT !== null && acc.endT !== null) ? Math.max(0, acc.endT - acc.startT) : null,
    gaps,
    gapMissing: gaps.reduce((a, g) => a + g.count, 0),
    duplicateSeqs,
    problemSample: _problemSample || []
  };
}

/* ── meta cross-checks ───────────────────────────────────── */

function checkLastSeq(meta, j) {
  if (!meta || typeof meta.lastSeq !== 'number' || j.lastSeq === null) {
    return { check: 'unknown', evidence: !meta ? 'no meta' : (typeof meta.lastSeq !== 'number' ? 'meta.lastSeq missing/non-numeric' : 'journal has no seqs') };
  }
  if (meta.lastSeq === j.lastSeq) return { check: 'match', evidence: 'meta.lastSeq=' + meta.lastSeq + ' = journal max seq' };
  if (meta.lastSeq < j.lastSeq) {
    return meta.status === 'running'
      ? { check: 'lag-live', evidence: 'meta.lastSeq=' + meta.lastSeq + ' < journal max ' + j.lastSeq + ' (live run: meta is persisted at finish())' }
      : { check: 'mismatch-behind', evidence: 'meta.lastSeq=' + meta.lastSeq + ' < journal max ' + j.lastSeq + ' but meta is not running' };
  }
  return { check: 'mismatch-ahead', evidence: 'meta.lastSeq=' + meta.lastSeq + ' > journal max ' + j.lastSeq + ' (journal truncated or meta from a longer in-memory run)' };
}

function checkStatus(meta, j) {
  if (!meta) return { check: 'unknown', evidence: 'no meta to agree/disagree with' };
  const status = typeof meta.status === 'string' ? meta.status : null;
  const metaExit = typeof meta.exitCode === 'number' ? meta.exitCode : null;
  const exitEvidence = j.sawExit
    ? 'journal exit code ' + (j.exitCode === null ? '(non-numeric)' : j.exitCode)
    : 'journal has no winkit exit event';

  if (j.sawExit && metaExit !== null && j.exitCode !== null && metaExit !== j.exitCode) {
    return { check: 'disagree', evidence: 'meta.exitCode=' + metaExit + ' vs ' + exitEvidence };
  }
  if (j.sawExit) {
    if (j.exitCode === 0) {
      return OK_STATUSES.has(status) || status === 'stopped'
        ? { check: 'agree', evidence: exitEvidence + '; meta.status=' + status }
        : { check: 'disagree', evidence: exitEvidence + ' (success) but meta.status=' + status };
    }
    if (typeof j.exitCode === 'number' && j.exitCode !== 0) {
      return ERROR_STATUSES.has(status) || status === 'stopped'
        ? { check: 'agree', evidence: exitEvidence + '; meta.status=' + status }
        : { check: 'disagree', evidence: exitEvidence + ' (failure) but meta.status=' + status };
    }
    return { check: 'unknown', evidence: exitEvidence + '; meta.status=' + status };
  }
  // No terminal event in journal.
  if (status === 'running' || status === 'paused') {
    return { check: 'agree', evidence: 'no journal exit; meta.status=' + status + ' (still active)' };
  }
  if (TERMINAL_STATUSES.has(status)) {
    return { check: 'disagree', evidence: 'meta.status=' + status + ' (terminal) but ' + exitEvidence };
  }
  return { check: 'unknown', evidence: exitEvidence + '; meta.status=' + status };
}

function checkTimes(meta, j) {
  const flags = [];
  if (!meta) return flags;
  const startedAt = parseTimeMs(meta.startedAt);
  const endedAt = parseTimeMs(meta.endedAt);
  const firstT = j.startT, lastT = j.endT;
  if (startedAt !== null && firstT !== null && startedAt > firstT + TIME_TOLERANCE_MS) {
    flags.push('started-after-first-event');
  }
  if (TERMINAL_STATUSES.has(meta.status) && endedAt === null && (meta.endedAt !== null && meta.endedAt !== undefined)) {
    flags.push('endedAt-unparseable');
  }
  if (TERMINAL_STATUSES.has(meta.status) && (meta.endedAt === null || meta.endedAt === undefined) && lastT !== null) {
    flags.push('terminal-meta-without-endedAt');
  }
  if (endedAt !== null && lastT !== null && endedAt < lastT - TIME_TOLERANCE_MS) {
    flags.push('ended-before-last-event');
  }
  return flags;
}

function problemScore(rec) {
  // Documented worst-first ordering: malformed lines + missing gap events + error events.
  return rec.malformed + rec.gapMissing + rec.errorsTotal;
}

/* ── directory scan ──────────────────────────────────────── */

export async function scanRunsDir(runsDir, opts = {}) {
  const now = (opts.now !== undefined && opts.now !== null)
    ? (typeof opts.now === 'number' ? opts.now : parseTimeMs(opts.now))
    : Date.now();
  const report = {
    generatedAt: new Date(now).toISOString(),
    runsDir,
    exists: false,
    totals: {
      runs: 0, journals: 0, metas: 0, events: 0, malformed: 0, warnings: 0,
      gapMissing: 0, duplicateSeqs: 0, errorEvents: 0, checkpoints: 0, toolCalls: 0
    },
    perWorkspace: {},
    oldestRun: null,
    newestRun: null,
    zombies: [],
    orphanJournals: [],
    orphanMetas: [],
    runs: []
  };

  let entries;
  try {
    entries = await fs.promises.readdir(runsDir, { withFileTypes: true });
  } catch {
    return report;
  }
  report.exists = true;

  const journalIds = new Map(); // runId -> file name
  const metaIds = new Map();
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    if (ent.name.endsWith('.ndjson')) journalIds.set(ent.name.slice(0, -'.ndjson'.length), ent.name);
    else if (ent.name.endsWith('.meta.json')) metaIds.set(ent.name.slice(0, -'.meta.json'.length), ent.name);
  }
  report.totals.journals = journalIds.size;
  report.totals.metas = metaIds.size;
  report.orphanJournals = [...journalIds.keys()].filter((id) => !metaIds.has(id)).sort();
  report.orphanMetas = [...metaIds.keys()].filter((id) => !journalIds.has(id)).sort();

  const allIds = [...new Set([...journalIds.keys(), ...metaIds.keys()])].sort();

  for (const runId of allIds) {
    const hasJournal = journalIds.has(runId);
    const hasMeta = metaIds.has(runId);
    let meta = null;
    let metaProblem = null;
    if (hasMeta) {
      try {
        const raw = await fs.promises.readFile(path.join(runsDir, metaIds.get(runId)), 'utf8');
        meta = JSON.parse(raw);
        if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) {
          metaProblem = 'meta is not a JSON object';
          meta = null;
        }
      } catch (err) {
        metaProblem = 'meta unreadable: ' + (err && err.message ? err.message : String(err));
      }
    }

    let j = null;
    let readError = null;
    if (hasJournal) {
      try {
        j = await scanJournalFile(path.join(runsDir, journalIds.get(runId)));
      } catch (err) {
        readError = err && err.message ? err.message : String(err);
        j = finalizeAccumulator(createAccumulator());
      }
    }

    const workspaceId = (meta && typeof meta.workspaceId === 'string' && meta.workspaceId) || 'unknown';
    const flags = [];
    if (!hasJournal) flags.push('orphan-meta');
    if (!hasMeta) flags.push('orphan-journal');
    if (metaProblem) flags.push('meta-malformed');
    if (readError) flags.push('journal-unreadable');

    let lastSeqCheck = { check: 'unknown', evidence: 'no journal' };
    let statusCheck = { check: 'unknown', evidence: 'no journal' };
    let timeFlags = [];
    if (j && hasMeta && meta) {
      lastSeqCheck = checkLastSeq(meta, j);
      statusCheck = checkStatus(meta, j);
      timeFlags = checkTimes(meta, j);
      flags.push(...timeFlags);
    } else if (j && !hasMeta) {
      lastSeqCheck = { check: 'unknown', evidence: 'no meta' };
      statusCheck = { check: 'unknown', evidence: 'no meta' };
    }
    if (lastSeqCheck.check.startsWith('mismatch')) flags.push('lastseq-' + lastSeqCheck.check);
    if (statusCheck.check === 'disagree') flags.push('status-disagree');

    // Zombie: still claims running, silent for >24h. Listed, never acted on.
    let zombie = false;
    let zombieAgeMs = null;
    let lastActivityT = null;
    if (meta && meta.status === 'running') {
      lastActivityT = (j && j.endT !== null) ? j.endT : parseTimeMs(meta.startedAt);
      if (lastActivityT !== null) {
        zombieAgeMs = now - lastActivityT;
        zombie = zombieAgeMs > DAY_MS;
      }
      if (zombie) flags.push('zombie-candidate');
    }

    const rec = {
      runId,
      workspaceId,
      hasJournal,
      hasMeta,
      metaProblem,
      readError,
      events: j ? j.count : 0,
      firstSeq: j ? j.firstSeq : null,
      lastSeq: j ? j.lastSeq : null,
      startT: j ? j.startT : null,
      endT: j ? j.endT : null,
      durationMs: j ? j.durationMs : null,
      eventCounts: j ? j.eventCounts : {},
      winkitEvents: j ? j.winkitEvents : {},
      malformed: j ? j.malformed : 0,
      warnings: j ? j.warnings : 0,
      problemSample: j ? j.problemSample : [],
      gaps: j ? j.gaps : [],
      gapMissing: j ? j.gapMissing : 0,
      duplicateSeqs: j ? j.duplicateSeqs : [],
      errorsTotal: j ? j.errorsTotal : 0,
      errorSample: j ? j.errorSample : [],
      checkpointsTotal: j ? j.checkpointsTotal : 0,
      checkpointSample: j ? j.checkpointSample : [],
      lastCheckpointSha: j ? j.lastCheckpointSha : null,
      toolCalls: j ? j.toolCalls : 0,
      toolResults: j ? j.toolResults : 0,
      sawExit: j ? j.sawExit : false,
      exitCode: j ? j.exitCode : null,
      meta: meta ? {
        status: typeof meta.status === 'string' ? meta.status : null,
        lastSeq: typeof meta.lastSeq === 'number' ? meta.lastSeq : null,
        startedAt: meta.startedAt ?? null,
        endedAt: meta.endedAt ?? null,
        exitCode: typeof meta.exitCode === 'number' ? meta.exitCode : null,
        turnId: meta.turnId ?? null,
        detached: meta.detached ?? null
      } : null,
      lastSeqCheck,
      statusCheck,
      timeFlags,
      zombie,
      zombieAgeMs,
      lastActivityT,
      score: 0,
      flags
    };
    rec.score = problemScore(rec);
    report.runs.push(rec);
  }

  // Worst-first: score desc, then stalest last-activity first, then runId.
  report.runs.sort((a, b) =>
    (b.score - a.score) ||
    ((a.lastActivityT ?? a.endT ?? Number.MAX_SAFE_INTEGER) - (b.lastActivityT ?? b.endT ?? Number.MAX_SAFE_INTEGER)) ||
    (a.runId < b.runId ? -1 : 1));

  for (const r of report.runs) {
    const t = report.totals;
    t.runs++;
    t.events += r.events;
    t.malformed += r.malformed;
    t.warnings += r.warnings;
    t.gapMissing += r.gapMissing;
    t.duplicateSeqs += r.duplicateSeqs.length;
    t.errorEvents += r.errorsTotal;
    t.checkpoints += r.checkpointsTotal;
    t.toolCalls += r.toolCalls;

    const w = report.perWorkspace[r.workspaceId] || (report.perWorkspace[r.workspaceId] = {
      workspaceId: r.workspaceId, runs: 0, events: 0, malformed: 0, gapMissing: 0, errors: 0, checkpoints: 0, toolCalls: 0
    });
    w.runs++; w.events += r.events; w.malformed += r.malformed;
    w.gapMissing += r.gapMissing; w.errors += r.errorsTotal;
    w.checkpoints += r.checkpointsTotal; w.toolCalls += r.toolCalls;

    if (r.zombie) report.zombies.push(r.runId);

    const started = (r.meta ? parseTimeMs(r.meta.startedAt) : null) ?? r.startT;
    if (started !== null) {
      if (!report.oldestRun || started < report.oldestRun.at) report.oldestRun = { runId: r.runId, at: started, atIso: isoOf(started) };
      if (!report.newestRun || started > report.newestRun.at) report.newestRun = { runId: r.runId, at: started, atIso: isoOf(started) };
    }
  }
  return report;
}

/* ── formatting ──────────────────────────────────────────── */

function seqRange(r) {
  if (r.firstSeq === null || r.firstSeq === undefined) return '—';
  return r.firstSeq + '–' + r.lastSeq;
}
function flagCodes(r) {
  const codes = [];
  if (r.zombie) codes.push('ZOMBIE');
  if (r.statusCheck.check === 'disagree') codes.push('STATUS!');
  if (r.lastSeqCheck.check.startsWith('mismatch')) codes.push('SEQ!');
  if (r.lastSeqCheck.check === 'lag-live') codes.push('seq-lag(live)');
  if (!r.hasJournal) codes.push('orphan-meta');
  if (!r.hasMeta) codes.push('orphan-journal');
  if (r.metaProblem) codes.push('meta-bad');
  if (r.readError) codes.push('unreadable');
  for (const f of r.timeFlags || []) codes.push(f);
  return codes.join(' ');
}

export function formatHuman(report) {
  const out = [];
  out.push('WINKIT journal audit — ' + report.runsDir);
  out.push('generated ' + report.generatedAt + '  ·  score = malformed + gapMissing + errors (worst first)');
  if (!report.exists) {
    out.push('runs dir does not exist — nothing scanned.');
    return out.join('\n') + '\n';
  }
  const t = report.totals;
  out.push(
    'runs ' + t.runs + ' (journals ' + t.journals + ', metas ' + t.metas + ')' +
    ' · events ' + t.events +
    ' · malformed ' + t.malformed + ' (warnings ' + t.warnings + ')' +
    ' · gap-missing ' + t.gapMissing +
    ' · dup-seqs ' + t.duplicateSeqs +
    ' · errors ' + t.errorEvents +
    ' · checkpoints ' + t.checkpoints +
    ' · toolCalls ' + t.toolCalls);
  out.push(
    'oldest ' + (report.oldestRun ? report.oldestRun.runId.slice(0, 8) + ' @ ' + report.oldestRun.atIso : '—') +
    ' · newest ' + (report.newestRun ? report.newestRun.runId.slice(0, 8) + ' @ ' + report.newestRun.atIso : '—') +
    ' · zombies(>24h silent, meta=running) ' + report.zombies.length +
    ' · orphan journals ' + report.orphanJournals.length +
    ' · orphan metas ' + report.orphanMetas.length);
  out.push('');
  const head = ['RUN', 'WS', 'EVENTS', 'SEQ', 'MAL', 'GAP', 'DUP', 'ERR', 'CKPT', 'TOOLS', 'DUR', 'META', 'STAT', 'FLAGS'];
  const widths = [10, 12, 7, 11, 4, 4, 4, 4, 5, 6, 8, 8, 8, 30];
  const row = (cells) => cells.map((c, i) => trunc(String(c), widths[i]).padEnd(widths[i])).join(' ').trimEnd();
  out.push(row(head));
  out.push(widths.map((w) => '-'.repeat(w)).join(' '));
  for (const r of report.runs) {
    out.push(row([
      shortId(r.runId),
      trunc(r.workspaceId, widths[1]),
      fmtInt(r.events),
      r.hasJournal ? seqRange(r) : '—',
      fmtInt(r.malformed),
      fmtInt(r.gapMissing),
      fmtInt(r.duplicateSeqs.length),
      fmtInt(r.errorsTotal),
      fmtInt(r.checkpointsTotal),
      fmtInt(r.toolCalls),
      fmtDuration(r.durationMs),
      r.hasMeta ? (r.meta ? String(r.meta.lastSeq == null ? '?' : r.meta.lastSeq) : 'meta-bad') : 'no-meta',
      r.statusCheck.check,
      flagCodes(r)
    ]));
  }
  if (report.zombies.length) {
    out.push('');
    out.push('zombie candidates (meta=running, silent >24h — listed only, never acted on):');
    for (const id of report.zombies) {
      const r = report.runs.find((x) => x.runId === id);
      out.push('  ' + id + '  last activity ' + isoOf(r ? r.lastActivityT : null) + '  (' + fmtDuration(r ? r.zombieAgeMs : null) + ' ago)');
    }
  }
  return out.join('\n') + '\n';
}

function mdEscape(s) { return String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\n/g, ' '); }

export function formatMarkdown(report) {
  const t = report.totals;
  const lines = [];
  lines.push('# WINKIT journal audit — ' + path.basename(report.runsDir) + '/');
  lines.push('');
  lines.push('- Tool: `scripts/journalaudit.mjs` (imports `parseJournal`/`summarize` from `scripts/journal.mjs`; journals streamed line-by-line in bounded batches, never read whole)')
  lines.push('- Runs dir: `' + report.runsDir + '`');
  lines.push('- Generated: ' + report.generatedAt);
  lines.push('- Score (worst-first ordering): `malformed + gapMissing + errors`');
  lines.push('');
  if (!report.exists) {
    lines.push('> Runs dir does not exist — nothing to audit.');
    lines.push('');
    return lines.join('\n');
  }
  lines.push('## Fleet totals');
  lines.push('');
  lines.push('| Metric | Value |');
  lines.push('|---|---|');
  lines.push('| Runs scanned | ' + t.runs + ' |');
  lines.push('| Journals (.ndjson) | ' + t.journals + ' |');
  lines.push('| Metas (.meta.json) | ' + t.metas + ' |');
  lines.push('| Total events | ' + t.events + ' |');
  lines.push('| Malformed lines | ' + t.malformed + ' |');
  lines.push('| Parser warnings (missing seq/type — events kept) | ' + t.warnings + ' |');
  lines.push('| Gap-missing seqs | ' + t.gapMissing + ' |');
  lines.push('| Duplicate seqs | ' + t.duplicateSeqs + ' |');
  lines.push('| Error events | ' + t.errorEvents + ' |');
  lines.push('| Checkpoints | ' + t.checkpoints + ' |');
  lines.push('| Tool calls | ' + t.toolCalls + ' |');
  lines.push('| Zombie candidates (meta=running, silent >24h) | ' + report.zombies.length + ' |');
  lines.push('| Orphan journals (no meta) | ' + report.orphanJournals.length + ' |');
  lines.push('| Orphan metas (no journal) | ' + report.orphanMetas.length + ' |');
  lines.push('| Oldest run | ' + (report.oldestRun ? '`' + report.oldestRun.runId + '` @ ' + report.oldestRun.atIso : '—') + ' |');
  lines.push('| Newest run | ' + (report.newestRun ? '`' + report.newestRun.runId + '` @ ' + report.newestRun.atIso : '—') + ' |');
  lines.push('');
  lines.push('## Per-workspace rollup');
  lines.push('');
  lines.push('| Workspace | Runs | Events | Malformed | Gap-missing | Errors | Checkpoints | Tool calls |');
  lines.push('|---|---|---|---|---|---|---|---|');
  for (const ws of Object.values(report.perWorkspace).sort((a, b) => (a.workspaceId < b.workspaceId ? -1 : 1))) {
    lines.push('| ' + mdEscape(ws.workspaceId) + ' | ' + ws.runs + ' | ' + ws.events + ' | ' + ws.malformed + ' | ' + ws.gapMissing + ' | ' + ws.errors + ' | ' + ws.checkpoints + ' | ' + ws.toolCalls + ' |');
  }
  lines.push('');
  lines.push('## Worst runs (worst-first by malformed + gap-missing + errors)');
  lines.push('');
  lines.push('| # | Run | Ws | Events | Seq | Malformed | Gap-missing | Dup | Errors | Ckpts | Tools | Duration | Meta lastSeq | Status check | Flags |');
  lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  report.runs.slice(0, 10).forEach((r, i) => {
    lines.push('| ' + (i + 1) +
      ' | `' + trunc(r.runId, 13) + '`' +
      ' | ' + mdEscape(r.workspaceId) +
      ' | ' + r.events +
      ' | ' + (r.hasJournal ? seqRange(r) : '—') +
      ' | ' + r.malformed +
      ' | ' + r.gapMissing +
      ' | ' + r.duplicateSeqs.length +
      ' | ' + r.errorsTotal +
      ' | ' + r.checkpointsTotal +
      ' | ' + r.toolCalls +
      ' | ' + fmtDuration(r.durationMs) +
      ' | ' + (r.hasMeta && r.meta ? String(r.meta.lastSeq == null ? '?' : r.meta.lastSeq) + ' (' + r.lastSeqCheck.check + ')' : 'no-meta') +
      ' | ' + r.statusCheck.check +
      ' | ' + mdEscape(flagCodes(r)) + ' |');
  });
  lines.push('');
  lines.push('## Zombie candidates');
  lines.push('');
  if (report.zombies.length) {
    lines.push('Runs whose meta still says `running` but whose last journal activity is over 24h old. Listed for a human/operator — this tool never acts on them.');
    lines.push('');
    for (const id of report.zombies) {
      const r = report.runs.find((x) => x.runId === id);
      lines.push('- `' + id + '` — last activity ' + isoOf(r ? r.lastActivityT : null) + ' (' + fmtDuration(r ? r.zombieAgeMs : null) + ' ago), ' + (r ? r.events : 0) + ' events, meta started ' + (r && r.meta ? r.meta.startedAt : '—'));
    }
  } else {
    lines.push('None. No run claims `status=running` with >24h of silence.');
  }
  lines.push('');
  lines.push('## Orphans & cross-check disagreements');
  lines.push('');
  lines.push('- Orphan journals (no sibling meta): ' + (report.orphanJournals.length ? report.orphanJournals.map((id) => '`' + id + '`').join(', ') : 'none'));
  lines.push('- Orphan metas (no journal): ' + (report.orphanMetas.length ? report.orphanMetas.map((id) => '`' + id + '`').join(', ') : 'none'));
  const disagreements = report.runs.filter((r) => r.statusCheck.check === 'disagree' || r.lastSeqCheck.check.startsWith('mismatch'));
  lines.push('- Meta disagreements: ' + disagreements.length +
    (disagreements.length ? ' — ' + disagreements.map((r) => '`' + trunc(r.runId, 13) + '` (' +
      (r.statusCheck.check === 'disagree' ? 'status: ' + r.statusCheck.evidence : '') +
      (r.lastSeqCheck.check.startsWith('mismatch') ? 'lastSeq: ' + r.lastSeqCheck.evidence : '') + ')').join('; ') : ''));
  const timeFlags = report.runs.filter((r) => r.timeFlags && r.timeFlags.length);
  lines.push('- Time-sanity flags (startedAt/endedAt vs journal timestamps, 2s tolerance): ' + timeFlags.length +
    (timeFlags.length ? ' — ' + timeFlags.map((r) => '`' + trunc(r.runId, 13) + '` [' + r.timeFlags.join(', ') + ']').join('; ') : ''));
  lines.push('');
  lines.push('## Method & caveats');
  lines.push('');
  lines.push('- Parsing/summary reuse `scripts/journal.mjs`; `stderr` frames count separately and are **not** errors (see 22-journal docs).');
  lines.push('- `meta.lastSeq` behind journal max is expected while a run is live (`RunJournal.append` updates `meta.lastSeq` in memory and persists meta at `finish()`), classified `lag-live`, not a mismatch.');
  lines.push('- Status agreement uses any `winkit` exit event in the journal (the post-turn checkpoint may be appended after `exit`) plus `meta.exitCode` when present.');
  lines.push('- Zombie = `meta.status=running` and last activity (journal last `t`, else `meta.startedAt`) >24h before audit time. Detection only.');
  lines.push('');
  return lines.join('\n');
}

/* ── CLI ─────────────────────────────────────────────────── */

function parseArgs(argv) {
  const args = { runsDir: null, json: false, outMd: null, failOnProblems: false, now: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.indexOf('=');
    const flag = eq > 0 ? a.slice(0, eq) : a;
    const val = eq > 0 ? a.slice(eq + 1) : null;
    const next = () => (val !== null ? val : argv[++i]);
    switch (flag) {
      case '--runs-dir': args.runsDir = next(); break;
      case '--out-md': args.outMd = next(); break;
      case '--now': args.now = next(); break;
      case '--json': args.json = true; break;
      case '--fail-on-problems': args.failOnProblems = true; break;
      case '--help': case '-h': args.help = true; break;
      default:
        throw new Error('unknown argument: ' + a);
    }
  }
  return args;
}

const USAGE = [
  'Usage: node scripts/journalaudit.mjs [--runs-dir DIR] [--json] [--out-md FILE] [--fail-on-problems] [--now ISO]',
  '',
  '  --runs-dir DIR        runs directory to scan (default ~/.winkit/runs)',
  '  --json                print the machine-readable report as JSON',
  '  --out-md FILE         also write the Markdown report to FILE',
  '  --fail-on-problems    exit 1 if any run has malformed lines, seq gaps, or is a zombie candidate',
  '  --now ISO             override audit time (tests/zombie determinism)',
  ''
].join('\n');

export async function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    process.stderr.write(String(err && err.message ? err.message : err) + '\n' + USAGE);
    return 2;
  }
  if (args.help) { process.stdout.write(USAGE); return 0; }

  const runsDir = args.runsDir
    ? path.resolve(args.runsDir)
    : path.join(os.homedir(), '.winkit', 'runs');
  const report = await scanRunsDir(runsDir, { now: args.now });

  if (args.outMd) {
    await fs.promises.writeFile(path.resolve(args.outMd), formatMarkdown(report), 'utf8');
  }
  if (args.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    process.stdout.write(formatHuman(report));
  }

  if (args.failOnProblems) {
    const bad = report.runs.some((r) => r.malformed > 0 || r.gapMissing > 0 || r.zombie);
    if (bad) return 1;
  }
  return 0;
}

const isMain = (() => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  main().then(
    (code) => { process.exitCode = code; },
    (err) => { process.stderr.write('journalaudit failed: ' + (err && err.stack ? err.stack : String(err)) + '\n'); process.exitCode = 2; }
  );
}
