#!/usr/bin/env node
/*
 * 74-journalstats.mjs — WINKIT journal analytics (pure Node builtins, streaming).
 *
 * Companion to the auditor (36) and grep (69): where 36 says "is the journal
 * sound?" and 69 answers "find frames", this answers "what does the fleet's
 * usage look like?" — durations, tool usage by name, tool error rates,
 * api_retry breakdowns, checkpoint totals, models, and cost, per run and fleet-wide.
 *
 * Reuse: parsing/summarizing imports from scripts/journal.mjs
 * (parseJournal / summarize / eventSeq / eventTypeKey). Journals are streamed
 * line-by-line in bounded 2,000-line batches (fs.createReadStream + readline);
 * batch summaries are merged — whole journals are never held in memory.
 *
 * Privacy contract: outputs contain ONLY names and counts taken from frame
 * structure (tool names, error kinds/statuses, model names from system:init
 * frames, numeric totals/costs). Message text, tool inputs, and meta prompts
 * are never read into the report — enforced by a leak test seeding a
 * secret-looking string in fixture text (tests/journalstats.test.mjs).
 *
 * Definitions:
 *   durationMs     lastT − firstT over frames with timestamps (null if <1 timed frame)
 *   idleMs         sum of inter-frame gaps STRICTLY greater than
 *                  IDLE_GAP_THRESHOLD_MS (5000ms), in file order — an idle/backoff
 *                  estimate (api_retry backoffs count as idle by this definition)
 *   activeMs       durationMs − idleMs (clamped ≥ 0)
 *   toolCalls      tool_use blocks in assistant frames + standalone tool_use frames,
 *                  counted BY TOOL NAME (block.name)
 *   toolResults    standalone tool_result frames + tool_result blocks in
 *                  message.content (the real fleet carries most results in user
 *                  frames) — is_error (snake) and isError (camel) both honored
 *   errorRate     toolErrors / toolResults (null when a run has no results)
 *   costUsd        sum of total_cost_usd over result frames; null when a run has
 *                  no numeric total_cost_usd (reported honestly, never faked as 0)
 *   models         distinct `model` values on system:init frames only
 *
 * Usage:
 *   node scripts/journalstats.mjs [--runs-dir DIR] [--json] [--out-md FILE]
 * Exit 0 on success; 2 on usage error / unreadable runs dir. Read-only.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import readline from 'node:readline';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { parseJournal, summarize, eventSeq, eventTypeKey } from './journal.mjs';

export const IDLE_GAP_THRESHOLD_MS = 5000;
const BATCH_LINES = 2000;

function isPlainObject(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function round4(v) { return v === null || v === undefined ? null : Math.round(v * 10000) / 10000; }
function pad2(n) { return n < 10 ? '0' + n : String(n); }
export function fmtDuration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm ' + pad2(s % 60) + 's';
  const h = Math.floor(m / 60);
  if (h < 48) return h + 'h ' + pad2(m % 60) + 'm';
  return Math.floor(h / 24) + 'd ' + (h % 24) + 'h';
}
function fmtCost(v) { return v === null || v === undefined ? '—' : '$' + v.toFixed(2); }
function fmtRate(r) { return r === null || r === undefined ? '—' : (r * 100).toFixed(1) + '%'; }
function median(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
function mean(nums) {
  if (!nums.length) return null;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}
function trunc(s, max) {
  s = String(s == null ? '' : s);
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

/* Content blocks of a frame (message.content / content), one array level deep. */
function contentBlocks(e) {
  const out = [];
  const push = (c) => {
    if (Array.isArray(c)) c.forEach(push);
    else if (isPlainObject(c)) out.push(c);
  };
  if (isPlainObject(e.message)) push(e.message.content);
  if (e.content !== undefined) push(e.content);
  return out;
}

function createAccumulator() {
  return {
    frames: 0,
    byType: {},
    startT: null, endT: null, prevT: null,
    toolCallsByName: {},
    toolResults: 0, toolErrors: 0,
    apiRetryByKind: {}, // key `${kind}|${status}` -> {kind, status, count}
    checkpoints: 0, ckptFilesChanged: 0, ckptInsertions: 0, ckptDeletions: 0,
    models: new Set(),
    costUsd: null, costFrames: 0,
    idleMs: 0, idleGaps: 0,
    missingSeq: 0,
    malformed: 0, warnings: 0
  };
}

function absorbEvents(acc, events) {
  const s = summarize(events);
  acc.frames += s.count;
  for (const [k, v] of Object.entries(s.eventCounts)) acc.byType[k] = (acc.byType[k] || 0) + v;
  if (s.startT !== null) acc.startT = acc.startT === null ? s.startT : Math.min(acc.startT, s.startT);
  if (s.endT !== null) acc.endT = acc.endT === null ? s.endT : Math.max(acc.endT, s.endT);
  acc.checkpoints += s.checkpoints.length;
  for (const c of s.checkpoints) {
    if (typeof c.filesChanged === 'number') acc.ckptFilesChanged += c.filesChanged;
    if (typeof c.insertions === 'number') acc.ckptInsertions += c.insertions;
    if (typeof c.deletions === 'number') acc.ckptDeletions += c.deletions;
  }

  for (const e of events) {
    if (eventSeq(e) === null) acc.missingSeq++;
    const t = (e.t !== null && e.t !== undefined) ? e.t : null;
    if (typeof t === 'number') {
      if (acc.prevT !== null) {
        const delta = t - acc.prevT;
        if (delta > IDLE_GAP_THRESHOLD_MS) { acc.idleMs += delta; acc.idleGaps++; }
      }
      acc.prevT = t;
    }
    const type = eventTypeKey(e);

    // Tool calls by name: standalone tool_use frames + assistant content blocks.
    if (type === 'tool_use') {
      const name = typeof e.name === 'string' && e.name ? e.name : '(unnamed)';
      acc.toolCallsByName[name] = (acc.toolCallsByName[name] || 0) + 1;
    }
    for (const b of contentBlocks(e)) {
      if (b.type === 'tool_use') {
        const name = typeof b.name === 'string' && b.name ? b.name : '(unnamed)';
        acc.toolCallsByName[name] = (acc.toolCallsByName[name] || 0) + 1;
      } else if (b.type === 'tool_result') {
        acc.toolResults++;
        if (b.is_error === true || b.isError === true) acc.toolErrors++;
      }
    }
    if (type === 'tool_result') {
      acc.toolResults++;
      if (e.is_error === true || e.isError === true) acc.toolErrors++;
    }

    if (type === 'system' && e.subtype === 'api_retry') {
      const kind = typeof e.error === 'string' && e.error ? e.error : '(unknown error)';
      const status = (typeof e.error_status === 'number' || typeof e.error_status === 'string') ? String(e.error_status) : '';
      const key = kind + '|' + status;
      const rec = acc.apiRetryByKind[key] || (acc.apiRetryByKind[key] = { kind, status: status || null, count: 0 });
      rec.count++;
    }
    if (type === 'system' && e.subtype === 'init' && typeof e.model === 'string' && e.model) {
      acc.models.add(e.model);
    }
    if (type === 'result' && typeof e.total_cost_usd === 'number' && Number.isFinite(e.total_cost_usd)) {
      acc.costUsd = (acc.costUsd === null ? 0 : acc.costUsd) + e.total_cost_usd;
      acc.costFrames++;
    }
  }
}

async function scanJournalFile(file) {
  const acc = createAccumulator();
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  let batch = [];
  const flush = () => {
    if (!batch.length) return;
    const { events, problems } = parseJournal(batch.join('\n'));
    for (const p of problems) {
      if (p.level === 'error') acc.malformed++; else acc.warnings++;
    }
    absorbEvents(acc, events);
    batch = [];
  };
  for await (const line of rl) {
    batch.push(line);
    if (batch.length >= BATCH_LINES) flush();
  }
  flush();
  rl.close();
  return acc;
}

function finalizeRun(runId, workspaceId, metaProblem, acc) {
  const durationMs = (acc.startT !== null && acc.endT !== null) ? Math.max(0, acc.endT - acc.startT) : null;
  const toolCalls = Object.values(acc.toolCallsByName).reduce((a, b) => a + b, 0);
  const apiRetryByKind = Object.values(acc.apiRetryByKind).sort((a, b) => b.count - a.count || (a.kind < b.kind ? -1 : 1));
  return {
    runId,
    workspaceId,
    metaProblem: metaProblem || null,
    frames: acc.frames,
    durationMs,
    startT: acc.startT,
    endT: acc.endT,
    activeMs: durationMs === null ? null : Math.max(0, durationMs - acc.idleMs),
    idleMs: acc.idleMs,
    idleGaps: acc.idleGaps,
    byType: acc.byType,
    toolCalls,
    toolCallsByName: acc.toolCallsByName,
    toolResults: acc.toolResults,
    toolErrors: acc.toolErrors,
    errorRate: acc.toolResults > 0 ? round4(acc.toolErrors / acc.toolResults) : null,
    apiRetryTotal: apiRetryByKind.reduce((a, x) => a + x.count, 0),
    apiRetryByKind,
    checkpoints: acc.checkpoints,
    ckptFilesChanged: acc.ckptFilesChanged,
    ckptInsertions: acc.ckptInsertions,
    ckptDeletions: acc.ckptDeletions,
    models: [...acc.models].sort(),
    costUsd: acc.costUsd === null ? null : round4(acc.costUsd),
    costFrames: acc.costFrames,
    missingSeq: acc.missingSeq,
    malformed: acc.malformed,
    warnings: acc.warnings
  };
}

export async function analyzeRunsDir(runsDir, opts = {}) {
  const now = opts.now !== undefined ? opts.now : Date.now();
  const report = {
    generatedAt: new Date(now).toISOString(),
    runsDir,
    exists: false,
    fleet: null,
    perWorkspace: {},
    runs: []
  };
  let entries;
  try {
    entries = await fs.promises.readdir(runsDir, { withFileTypes: true });
  } catch {
    report.fleet = emptyFleet(null);
    return report;
  }
  report.exists = true;
  const journalFiles = entries.filter((e) => e.isFile() && e.name.endsWith('.ndjson'))
    .map((e) => e.name).sort();

  for (const name of journalFiles) {
    const runId = name.slice(0, -'.ndjson'.length);
    // Meta: read ONLY workspaceId (never prompt or other content fields).
    let workspaceId = 'unknown';
    let metaProblem = null;
    const metaPath = path.join(runsDir, runId + '.meta.json');
    try {
      const meta = JSON.parse(await fs.promises.readFile(metaPath, 'utf8'));
      if (isPlainObject(meta) && typeof meta.workspaceId === 'string' && meta.workspaceId) {
        workspaceId = meta.workspaceId;
      } else if (!isPlainObject(meta)) {
        metaProblem = 'meta is not a JSON object';
      }
    } catch (e) {
      if (e && e.code !== 'ENOENT') metaProblem = 'meta unreadable';
      // ENOENT (orphan journal) is normal: workspace stays 'unknown'.
    }
    let acc;
    try {
      acc = await scanJournalFile(path.join(runsDir, name));
    } catch {
      acc = createAccumulator();
      metaProblem = metaProblem || 'journal unreadable';
    }
    report.runs.push(finalizeRun(runId, workspaceId, metaProblem, acc));
  }

  report.runs.sort((a, b) =>
    ((b.durationMs ?? -1) - (a.durationMs ?? -1)) ||
    (b.frames - a.frames) ||
    (a.runId < b.runId ? -1 : 1));
  report.fleet = rollupFleet(report.runs);
  for (const r of report.runs) {
    const w = report.perWorkspace[r.workspaceId] || (report.perWorkspace[r.workspaceId] = {
      workspaceId: r.workspaceId, runs: 0, frames: 0, toolCalls: 0, toolResults: 0, toolErrors: 0,
      checkpoints: 0, durationMs: 0, costUsd: null
    });
    w.runs++; w.frames += r.frames; w.toolCalls += r.toolCalls;
    w.toolResults += r.toolResults; w.toolErrors += r.toolErrors;
    w.checkpoints += r.checkpoints;
    if (r.durationMs !== null) w.durationMs += r.durationMs;
    if (r.costUsd !== null) w.costUsd = round4((w.costUsd || 0) + r.costUsd);
  }
  return report;
}

function emptyFleet(runs) {
  return {
    runs: runs ? runs.length : 0,
    frames: 0, malformed: 0, warnings: 0, missingSeqFrames: 0,
    totalDurationMs: 0, fleetWallSpanMs: null,
    durationMeanMs: null, durationMedianMs: null,
    toolCalls: 0, toolCallsPerRunMean: null, toolCallsPerRunMedian: null,
    toolResults: 0, toolErrors: 0, errorRate: null, errorRateMedian: null, errorRateMean: null,
    busiestTool: null, toolLeaderboard: [],
    apiRetryTotal: 0, mostRetried: null, apiRetryByKind: [],
    checkpoints: 0, ckptFilesChanged: 0, ckptInsertions: 0, ckptDeletions: 0,
    totalCostUsd: null, runsWithCost: 0,
    slowestRuns: [], heaviestRuns: []
  };
}

function rollupFleet(runs) {
  const f = emptyFleet(runs);
  f.runs = runs.length;
  f.frames = runs.reduce((a, r) => a + r.frames, 0);
  f.malformed = runs.reduce((a, r) => a + r.malformed, 0);
  f.warnings = runs.reduce((a, r) => a + r.warnings, 0);
  f.missingSeqFrames = runs.reduce((a, r) => a + r.missingSeq, 0);
  f.totalDurationMs = runs.reduce((a, r) => a + (r.durationMs || 0), 0);
  const starts = runs.map((r) => r.startT).filter((x) => x !== null);
  const ends = runs.map((r) => r.endT).filter((x) => x !== null);
  f.fleetWallSpanMs = (starts.length && ends.length) ? Math.max(0, Math.max(...ends) - Math.min(...starts)) : null;
  const durations = runs.map((r) => r.durationMs).filter((x) => x !== null);
  f.durationMeanMs = mean(durations) === null ? null : Math.round(mean(durations));
  f.durationMedianMs = median(durations);
  f.toolCalls = runs.reduce((a, r) => a + r.toolCalls, 0);
  f.toolCallsPerRunMean = runs.length ? round4(f.toolCalls / runs.length) : null;
  f.toolCallsPerRunMedian = median(runs.map((r) => r.toolCalls));
  f.toolResults = runs.reduce((a, r) => a + r.toolResults, 0);
  f.toolErrors = runs.reduce((a, r) => a + r.toolErrors, 0);
  f.errorRate = f.toolResults > 0 ? round4(f.toolErrors / f.toolResults) : null;
  const rates = runs.map((r) => r.errorRate).filter((x) => x !== null);
  f.errorRateMedian = median(rates) === null ? null : round4(median(rates));
  f.errorRateMean = mean(rates) === null ? null : round4(mean(rates));

  const byTool = new Map();
  for (const r of runs) for (const [name, c] of Object.entries(r.toolCallsByName)) byTool.set(name, (byTool.get(name) || 0) + c);
  f.toolLeaderboard = [...byTool.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1));
  f.busiestTool = f.toolLeaderboard[0] || null;

  const byKind = new Map();
  f.apiRetryTotal = runs.reduce((a, r) => a + r.apiRetryTotal, 0);
  for (const r of runs) for (const k of r.apiRetryByKind) {
    const key = k.kind + '|' + (k.status || '');
    const rec = byKind.get(key) || { kind: k.kind, status: k.status, count: 0 };
    rec.count += k.count;
    byKind.set(key, rec);
  }
  f.apiRetryByKind = [...byKind.values()].sort((a, b) => b.count - a.count || (a.kind < b.kind ? -1 : 1));
  f.mostRetried = f.apiRetryByKind[0] || null;

  f.checkpoints = runs.reduce((a, r) => a + r.checkpoints, 0);
  f.ckptFilesChanged = runs.reduce((a, r) => a + r.ckptFilesChanged, 0);
  f.ckptInsertions = runs.reduce((a, r) => a + r.ckptInsertions, 0);
  f.ckptDeletions = runs.reduce((a, r) => a + r.ckptDeletions, 0);

  const costRuns = runs.filter((r) => r.costUsd !== null);
  f.runsWithCost = costRuns.length;
  f.totalCostUsd = costRuns.length ? round4(costRuns.reduce((a, r) => a + r.costUsd, 0)) : null;

  f.slowestRuns = [...runs].sort((a, b) => (b.durationMs ?? -1) - (a.durationMs ?? -1)).slice(0, 5)
    .map((r) => ({ runId: r.runId, durationMs: r.durationMs, frames: r.frames }));
  f.heaviestRuns = [...runs].sort((a, b) => b.frames - a.frames).slice(0, 5)
    .map((r) => ({ runId: r.runId, frames: r.frames, durationMs: r.durationMs }));
  return f;
}

/* ── rendering (names/counts only — never message text or tool inputs) ── */

export function formatHuman(report) {
  const out = [];
  const f = report.fleet;
  out.push('WINKIT journal analytics — ' + report.runsDir);
  out.push('generated ' + report.generatedAt);
  if (!report.exists) { out.push('runs dir does not exist — nothing analyzed.'); return out.join('\n') + '\n'; }
  out.push('FLEET  runs ' + f.runs + ' · frames ' + f.frames + ' · malformed ' + f.malformed + ' · warnings ' + f.warnings);
  out.push('  duration: sum ' + fmtDuration(f.totalDurationMs) + ' · wall span ' + fmtDuration(f.fleetWallSpanMs) +
    ' · mean ' + fmtDuration(f.durationMeanMs) + ' · median ' + fmtDuration(f.durationMedianMs));
  out.push('  tools: ' + f.toolCalls + ' calls (' + (f.toolCallsPerRunMean ?? '—') + '/run mean, ' + (f.toolCallsPerRunMedian ?? '—') + ' median)' +
    (f.busiestTool ? ' · busiest ' + f.busiestTool.name + ' ×' + f.busiestTool.count : ''));
  if (f.toolLeaderboard.length) {
    out.push('  leaderboard: ' + f.toolLeaderboard.slice(0, 5).map((t) => t.name + ' ×' + t.count).join(', '));
  }
  out.push('  tool results: ' + f.toolResults + ' · errors ' + f.toolErrors + ' · error rate ' + fmtRate(f.errorRate) +
    ' (median/run ' + fmtRate(f.errorRateMedian) + ')');
  out.push('  api_retry: ' + f.apiRetryTotal + (f.mostRetried ? ' · most-retried ' + f.mostRetried.kind + (f.mostRetried.status ? ' (' + f.mostRetried.status + ')' : '') + ' ×' + f.mostRetried.count : ''));
  out.push('  checkpoints: ' + f.checkpoints + ' (files ' + f.ckptFilesChanged + ', +' + f.ckptInsertions + '/−' + f.ckptDeletions + ')');
  out.push('  cost: ' + (f.totalCostUsd === null ? 'cost field absent on all runs' : fmtCost(f.totalCostUsd) + ' over ' + f.runsWithCost + '/' + f.runs + ' runs'));
  out.push('PER-WORKSPACE');
  for (const w of Object.values(report.perWorkspace).sort((a, b) => (a.workspaceId < b.workspaceId ? -1 : 1))) {
    out.push('  ' + trunc(w.workspaceId, 20) + ' runs=' + w.runs + ' frames=' + w.frames + ' tools=' + w.toolCalls +
      ' errors=' + w.toolErrors + ' ckpts=' + w.checkpoints + ' cost=' + fmtCost(w.costUsd) + ' dur=' + fmtDuration(w.durationMs));
  }
  out.push('PER-RUN (by duration desc)  RUN WS DUR FRAMES TOOLS ERR% RETRY CKPT COST IDLE MODELS');
  out.push('  ' + '-'.repeat(100));
  for (const r of report.runs) {
    out.push('  ' + trunc(r.runId.slice(0, 8), 8) + ' ' + trunc(r.workspaceId, 12).padEnd(12) + ' ' +
      fmtDuration(r.durationMs).padStart(8) + '  ' + String(r.frames).padStart(5) + '  ' +
      String(r.toolCalls).padStart(5) + '  ' + fmtRate(r.errorRate).padStart(6) + '  ' +
      String(r.apiRetryTotal).padStart(5) + '  ' + String(r.checkpoints).padStart(4) + '  ' +
      fmtCost(r.costUsd).padStart(7) + '  ' + fmtDuration(r.idleMs).padStart(7) + '  ' + trunc(r.models.join(','), 40));
  }
  return out.join('\n') + '\n';
}

function mdEscape(s) { return String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\n/g, ' '); }

export function formatMarkdown(report) {
  const f = report.fleet;
  const lines = [];
  lines.push('# WINKIT journal analytics — snapshot');
  lines.push('');
  lines.push('- Tool: `scripts/journalstats.mjs` (imports `parseJournal`/`summarize` from `scripts/journal.mjs`; journals streamed in bounded batches)');
  lines.push('- Runs dir at generation time: `' + report.runsDir + '`');
  lines.push('- Generated: ' + report.generatedAt);
  lines.push('- Contents: names and counts only — no message text, tool inputs, or meta prompts are included.');
  lines.push('');
  if (!report.exists) {
    lines.push('> Runs dir did not exist at generation time — nothing to analyze.');
    lines.push('');
    return lines.join('\n');
  }
  lines.push('## Fleet summary');
  lines.push('');
  lines.push('| Metric | Value |');
  lines.push('|---|---|');
  lines.push('| Runs | ' + f.runs + ' |');
  lines.push('| Frames | ' + f.frames + ' |');
  lines.push('| Malformed lines | ' + f.malformed + ' |');
  lines.push('| Parser warnings | ' + f.warnings + ' |');
  lines.push('| Duration (sum of runs) | ' + fmtDuration(f.totalDurationMs) + ' |');
  lines.push('| Duration mean / median | ' + fmtDuration(f.durationMeanMs) + ' / ' + fmtDuration(f.durationMedianMs) + ' |');
  lines.push('| Fleet wall-clock span | ' + fmtDuration(f.fleetWallSpanMs) + ' |');
  lines.push('| Tool calls (total) | ' + f.toolCalls + ' |');
  lines.push('| Tool calls per run (mean / median) | ' + (f.toolCallsPerRunMean ?? '—') + ' / ' + (f.toolCallsPerRunMedian ?? '—') + ' |');
  lines.push('| Busiest tool | ' + (f.busiestTool ? mdEscape(f.busiestTool.name) + ' ×' + f.busiestTool.count : '—') + ' |');
  lines.push('| Tool results / errors | ' + f.toolResults + ' / ' + f.toolErrors + ' |');
  lines.push('| Error rate (weighted) | ' + fmtRate(f.errorRate) + ' |');
  lines.push('| Error rate median per run | ' + fmtRate(f.errorRateMedian) + ' |');
  lines.push('| api_retry total | ' + f.apiRetryTotal + ' |');
  lines.push('| Most-retried error | ' + (f.mostRetried ? mdEscape(f.mostRetried.kind) + (f.mostRetried.status ? ' (' + mdEscape(f.mostRetried.status) + ')' : '') + ' ×' + f.mostRetried.count : '—') + ' |');
  lines.push('| Checkpoints | ' + f.checkpoints + ' |');
  lines.push('| Checkpoint files / +ins / −del | ' + f.ckptFilesChanged + ' / +' + f.ckptInsertions + ' / −' + f.ckptDeletions + ' |');
  lines.push('| Total cost (`total_cost_usd`) | ' + (f.totalCostUsd === null ? 'cost field absent on all runs' : fmtCost(f.totalCostUsd) + ' (over ' + f.runsWithCost + ' of ' + f.runs + ' runs)') + ' |');
  lines.push('');
  lines.push('## Per-workspace rollup');
  lines.push('');
  lines.push('| Workspace | Runs | Frames | Tool calls | Tool errors | Checkpoints | Duration (sum) | Cost |');
  lines.push('|---|---|---|---|---|---|---|---|');
  for (const w of Object.values(report.perWorkspace).sort((a, b) => (a.workspaceId < b.workspaceId ? -1 : 1))) {
    lines.push('| ' + mdEscape(w.workspaceId) + ' | ' + w.runs + ' | ' + w.frames + ' | ' + w.toolCalls + ' | ' + w.toolErrors + ' | ' + w.checkpoints + ' | ' + fmtDuration(w.durationMs) + ' | ' + fmtCost(w.costUsd) + ' |');
  }
  lines.push('');
  lines.push('## Per-run analytics (by duration desc)');
  lines.push('');
  lines.push('| Run | Ws | Duration | Frames | Tools | Results | Errors | Err% | Retry | Ckpts | Files+/− | Cost | Idle | Models |');
  lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const r of report.runs) {
    lines.push('| `' + trunc(r.runId, 13) + '` | ' + mdEscape(r.workspaceId) +
      ' | ' + fmtDuration(r.durationMs) +
      ' | ' + r.frames +
      ' | ' + r.toolCalls +
      ' | ' + r.toolResults +
      ' | ' + r.toolErrors +
      ' | ' + fmtRate(r.errorRate) +
      ' | ' + r.apiRetryTotal +
      ' | ' + r.checkpoints +
      ' | ' + r.ckptFilesChanged + '/+' + r.ckptInsertions + '/−' + r.ckptDeletions +
      ' | ' + fmtCost(r.costUsd) +
      ' | ' + fmtDuration(r.idleMs) +
      ' | ' + mdEscape(r.models.join(', ')) + ' |');
  }
  lines.push('');
  lines.push('## Tool leaderboard');
  lines.push('');
  if (f.toolLeaderboard.length) {
    lines.push('| Tool | Calls |');
    lines.push('|---|---|');
    for (const t of f.toolLeaderboard.slice(0, 10)) {
      lines.push('| ' + mdEscape(t.name) + ' | ' + t.count + ' |');
    }
  } else {
    lines.push('No tool calls recorded.');
  }
  lines.push('');
  lines.push('## Error breakdown');
  lines.push('');
  lines.push('### api_retry by error kind/status');
  lines.push('');
  if (f.apiRetryByKind.length) {
    lines.push('| Error kind | Status | Count |');
    lines.push('|---|---|---|');
    for (const k of f.apiRetryByKind) {
      lines.push('| ' + mdEscape(k.kind) + ' | ' + mdEscape(k.status || '—') + ' | ' + k.count + ' |');
    }
  } else {
    lines.push('No api_retry frames.');
  }
  lines.push('');
  lines.push('### Tool errors');
  lines.push('');
  lines.push('- Tool results: ' + f.toolResults + ' · tool errors: ' + f.toolErrors + ' · weighted error rate: ' + fmtRate(f.errorRate) + '.');
  const errRuns = report.runs.filter((r) => r.toolErrors > 0);
  if (errRuns.length) {
    lines.push('- Runs with tool errors: ' + errRuns.map((r) => '`' + trunc(r.runId, 13) + '` (' + r.toolErrors + '/' + r.toolResults + ')').join(', ') + '.');
  } else {
    lines.push('- No tool-result errors recorded.');
  }
  lines.push('');
  lines.push('## Method & limits');
  lines.push('');
  lines.push('- Duration = last − first frame timestamp per run; idle estimate = sum of inter-frame gaps > ' + IDLE_GAP_THRESHOLD_MS + 'ms (api_retry backoff waits count as idle).');
  lines.push('- Tool calls are counted from `tool_use` content blocks (assistant frames) plus standalone `tool_use` frames, grouped by `block.name`. Tool results count standalone `tool_result` frames plus `tool_result` blocks in user/message content; both `is_error` and `isError` are honored.');
  lines.push('- Models come from `system:init` frames only. Cost sums `total_cost_usd` on `result` frames; runs without that numeric field report cost as absent (—), never $0.');
  lines.push('- No index: linear streaming scan (2,000-line batches). At current fleet sizes this is milliseconds.');
  lines.push('');
  return lines.join('\n');
}

/* ── CLI ─────────────────────────────────────────────────── */

function parseArgs(argv) {
  const args = { runsDir: null, json: false, outMd: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.indexOf('=');
    const flag = eq > 0 ? a.slice(0, eq) : a;
    const inlineVal = eq > 0 ? a.slice(eq + 1) : null;
    const next = () => {
      if (inlineVal !== null) return inlineVal;
      const v = argv[++i];
      if (v === undefined) throw new Error('missing value for ' + flag);
      return v;
    };
    switch (flag) {
      case '--runs-dir': args.runsDir = next(); break;
      case '--out-md': args.outMd = next(); break;
      case '--json': args.json = true; break;
      case '--help': case '-h': args.help = true; break;
      default: throw new Error('unknown argument: ' + a);
    }
  }
  return args;
}

const USAGE = [
  'Usage: node scripts/journalstats.mjs [--runs-dir DIR] [--json] [--out-md FILE]',
  '',
  '  --runs-dir DIR   runs dir to analyze (default ~/.winkit/runs)',
  '  --json           print the full structured report as JSON',
  '  --out-md FILE    also write the Markdown analytics report to FILE',
  ''
].join('\n');

export async function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    process.stderr.write(String(e && e.message ? e.message : e) + '\n' + USAGE);
    return 2;
  }
  if (args.help) { process.stdout.write(USAGE); return 0; }

  const runsDir = args.runsDir ? path.resolve(args.runsDir) : path.join(os.homedir(), '.winkit', 'runs');
  let exists = true;
  try { await fs.promises.stat(runsDir); } catch { exists = false; }
  if (!exists) {
    process.stderr.write('error: runs dir not found: ' + runsDir + '\n');
    return 2;
  }
  const report = await analyzeRunsDir(runsDir);
  if (args.outMd) {
    await fs.promises.writeFile(path.resolve(args.outMd), formatMarkdown(report), 'utf8');
  }
  if (args.json) process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  else process.stdout.write(formatHuman(report));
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
    (err) => { process.stderr.write('journalstats failed: ' + (err && err.stack ? err.stack : String(err)) + '\n'); process.exitCode = 2; }
  );
}
