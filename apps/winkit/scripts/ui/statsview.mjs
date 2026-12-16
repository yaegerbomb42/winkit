// 82-statsview — pure view logic for the journal analytics report page (no DOM, no I/O).
//
// Input contract: sprint/74-journalstats.mjs --json output
//   {generatedAt, runsDir, exists,
//    fleet:{runs,frames,malformed,warnings,missingSeqFrames,totalDurationMs,
//           fleetWallSpanMs,durationMeanMs,durationMedianMs,toolCalls,
//           toolCallsPerRunMean,toolCallsPerRunMedian,toolResults,toolErrors,
//           errorRate,errorRateMedian,errorRateMean,busiestTool,
//           toolLeaderboard:[{name,count}],apiRetryTotal,mostRetried,
//           apiRetryByKind:[{kind,status,count}],checkpoints,
//           ckptFilesChanged,ckptInsertions,ckptDeletions,totalCostUsd,
//           runsWithCost,slowestRuns,heaviestRuns},
//    perWorkspace:{ws:{workspaceId,runs,frames,toolCalls,toolResults,toolErrors,
//                      checkpoints,durationMs,costUsd}},
//    runs:[{runId,workspaceId,frames,durationMs,toolCalls,toolCallsByName,
//           toolResults,toolErrors,errorRate,apiRetryTotal,apiRetryByKind,
//           checkpoints,ckptFilesChanged,ckptInsertions,ckptDeletions,
//           models,costUsd,costFrames,missingSeq,malformed,warnings,...}]}
// Patterns follow sprint/70-report.mjs (snapshotToViewModel): normalize first,
// honest nulls (never coerced to 0), deterministic sorts, throw on wrong shape.
//
// Honesty rules:
//   * cost absent (null/missing/non-numeric) stays null end-to-end — displays
//     as '—', never $0. A genuine numeric 0 stays 0 (present-but-free).
//   * fleet totals are CROSS-CHECKED against per-run sums wherever both exist;
//     every mismatch is reported in `discrepancies` (never silently dropped).
//   * unknown/missing fields normalize to null (counts/durations) or 'unknown'
//     (workspaceId) — records are never dropped for odd fields.

function numOrNull(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}
function round4(v) {
  return v === null || v === undefined ? null : Math.round(v * 10000) / 10000;
}
function rateOrNull(v, errors, results) {
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1) return round4(v);
  if (typeof errors === 'number' && typeof results === 'number' && results > 0) {
    return round4(errors / results);
  }
  return null;
}

/** 741175 -> "12m 21s"; null -> "—". Mirrors 74 fmtDuration semantics. */
export function fmtDurationMs(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  const s = Math.round(ms / 1000);
  const pad = (n) => (n < 10 ? '0' + n : String(n));
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm ' + pad(s % 60) + 's';
  const h = Math.floor(m / 60);
  if (h < 48) return h + 'h ' + pad(m % 60) + 'm';
  return Math.floor(h / 24) + 'd ' + (h % 24) + 'h';
}

/** Cost display: null -> '—' (honest absence), number -> $X.XX. */
export function fmtCostUsd(v) {
  if (v === null || v === undefined || typeof v !== 'number' || !Number.isFinite(v)) return '—';
  return '$' + v.toFixed(2);
}

/** Rate display: null -> '—', 0.2 -> "20.0%". */
export function fmtRate(v) {
  if (v === null || v === undefined || typeof v !== 'number' || !Number.isFinite(v)) return '—';
  return (v * 100).toFixed(1) + '%';
}

function normalizeRun(r) {
  if (!r || typeof r !== 'object') return null;
  const runId = typeof r.runId === 'string' && r.runId ? r.runId : 'unknown-run';
  const toolErrors = numOrNull(r.toolErrors);
  const toolResults = numOrNull(r.toolResults);
  return {
    runId,
    shortId: runId.length > 8 ? runId.slice(0, 8) : runId,
    workspaceId: typeof r.workspaceId === 'string' && r.workspaceId ? r.workspaceId : 'unknown',
    durationMs: numOrNull(r.durationMs),
    frames: numOrNull(r.frames),
    toolCalls: numOrNull(r.toolCalls),
    toolResults,
    toolErrors,
    errors: toolErrors,
    errorRate: rateOrNull(r.errorRate, toolErrors, toolResults),
    apiRetries: numOrNull(r.apiRetryTotal),
    checkpoints: numOrNull(r.checkpoints),
    ckptFilesChanged: numOrNull(r.ckptFilesChanged),
    ckptInsertions: numOrNull(r.ckptInsertions),
    ckptDeletions: numOrNull(r.ckptDeletions),
    costUsd: numOrNull(r.costUsd),
    models: Array.isArray(r.models) ? r.models.filter((m) => typeof m === 'string' && m) : []
  };
}

function normalizeLeaderboard(fleet) {
  const raw = Array.isArray(fleet?.toolLeaderboard) ? fleet.toolLeaderboard : [];
  const out = [];
  for (const t of raw) {
    if (!t || typeof t !== 'object') continue;
    const tool = typeof t.name === 'string' && t.name ? t.name : null;
    const calls = numOrNull(t.count);
    if (tool !== null && calls !== null) out.push({ tool, calls });
  }
  out.sort((a, b) => (b.calls - a.calls) || a.tool.localeCompare(b.tool));
  return out;
}

function normalizeRetryBreakdown(fleet) {
  const raw = Array.isArray(fleet?.apiRetryByKind) ? fleet.apiRetryByKind : [];
  const out = [];
  for (const k of raw) {
    if (!k || typeof k !== 'object') continue;
    const kind = typeof k.kind === 'string' && k.kind ? k.kind : '(unknown kind)';
    const count = numOrNull(k.count);
    if (count === null) continue;
    const status = (typeof k.status === 'number' || typeof k.status === 'string') ? String(k.status) : null;
    out.push({ kind, status, count });
  }
  const total = out.reduce((a, x) => a + x.count, 0);
  for (const x of out) x.share = total > 0 ? round4(x.count / total) : null;
  out.sort((a, b) =>
    (b.count - a.count) ||
    a.kind.localeCompare(b.kind) ||
    String(a.status ?? '').localeCompare(String(b.status ?? '')));
  return out;
}

function sumField(runs, field) {
  let sum = 0;
  let seen = false;
  for (const r of runs) {
    if (typeof r[field] === 'number') { sum += r[field]; seen = true; }
  }
  return seen ? sum : null;
}

function checkSum(discrepancies, field, fleetValue, perRunSum, tolerance = 0) {
  if (fleetValue === null || fleetValue === undefined) return;
  if (perRunSum === null) {
    if (fleetValue === 0) return; // empty fleet: no values present and fleet says zero — consistent
    discrepancies.push({ field, fleetValue, perRunSum: null, detail: 'fleet reports a value but no per-run values are present' });
    return;
  }
  if (Math.abs(perRunSum - fleetValue) > tolerance) {
    discrepancies.push({ field, fleetValue, perRunSum, detail: 'per-run sum differs from fleet total' });
  }
}

/**
 * statsToViewModel(statsJson) → render-ready view model for sprint/82-journalreport.
 * Throws on non-object input or missing runs[] (page shows the error; nothing renders silently).
 */
export function statsToViewModel(input) {
  if (!input || typeof input !== 'object') throw new Error('stats must be a JSON object (expected sprint/74-journalstats --json output)');
  if (!Array.isArray(input.runs)) throw new Error('stats.runs[] missing (expected sprint/74-journalstats --json output)');
  const fleet = (input.fleet && typeof input.fleet === 'object') ? input.fleet : {};

  const perRun = input.runs.map(normalizeRun).filter(Boolean);
  // Deterministic: duration desc (nulls last), then frames desc, then runId.
  perRun.sort((a, b) =>
    ((b.durationMs ?? -1) - (a.durationMs ?? -1)) ||
    ((b.frames ?? -1) - (a.frames ?? -1)) ||
    a.runId.localeCompare(b.runId));

  const toolLeaderboard = normalizeLeaderboard(fleet);
  const retryBreakdown = normalizeRetryBreakdown(fleet);
  const fleetCost = numOrNull(fleet.totalCostUsd);
  const costSum = sumField(perRun, 'costUsd');

  const totals = {
    runs: numOrNull(fleet.runs) ?? perRun.length,
    frames: numOrNull(fleet.frames) ?? sumField(perRun, 'frames'),
    malformed: numOrNull(fleet.malformed),
    missingSeqFrames: numOrNull(fleet.missingSeqFrames),
    durationMs: numOrNull(fleet.totalDurationMs) ?? sumField(perRun, 'durationMs'),
    fleetWallSpanMs: numOrNull(fleet.fleetWallSpanMs),
    toolCalls: numOrNull(fleet.toolCalls) ?? sumField(perRun, 'toolCalls'),
    toolResults: numOrNull(fleet.toolResults) ?? sumField(perRun, 'toolResults'),
    toolErrors: numOrNull(fleet.toolErrors) ?? sumField(perRun, 'toolErrors'),
    errorRate: rateOrNull(fleet.errorRate, numOrNull(fleet.toolErrors), numOrNull(fleet.toolResults)),
    apiRetries: numOrNull(fleet.apiRetryTotal) ?? sumField(perRun, 'apiRetries'),
    checkpoints: numOrNull(fleet.checkpoints) ?? sumField(perRun, 'checkpoints'),
    runsWithCost: numOrNull(fleet.runsWithCost) ?? perRun.filter((r) => r.costUsd !== null).length,
    costUsd: fleetCost
  };

  const discrepancies = [];
  if (numOrNull(fleet.runs) !== null && fleet.runs !== perRun.length) {
    discrepancies.push({ field: 'runs', fleetValue: fleet.runs, perRunSum: perRun.length, detail: 'fleet.runs differs from runs[] length' });
  }
  checkSum(discrepancies, 'frames', numOrNull(fleet.frames), sumField(perRun, 'frames'));
  checkSum(discrepancies, 'durationMs', numOrNull(fleet.totalDurationMs), sumField(perRun, 'durationMs'));
  checkSum(discrepancies, 'toolCalls', numOrNull(fleet.toolCalls), sumField(perRun, 'toolCalls'));
  checkSum(discrepancies, 'toolResults', numOrNull(fleet.toolResults), sumField(perRun, 'toolResults'));
  checkSum(discrepancies, 'toolErrors', numOrNull(fleet.toolErrors), sumField(perRun, 'toolErrors'));
  checkSum(discrepancies, 'apiRetries', numOrNull(fleet.apiRetryTotal), sumField(perRun, 'apiRetries'));
  checkSum(discrepancies, 'checkpoints', numOrNull(fleet.checkpoints), sumField(perRun, 'checkpoints'));
  checkSum(discrepancies, 'ckptFilesChanged', numOrNull(fleet.ckptFilesChanged), sumField(perRun, 'ckptFilesChanged'));
  checkSum(discrepancies, 'ckptInsertions', numOrNull(fleet.ckptInsertions), sumField(perRun, 'ckptInsertions'));
  checkSum(discrepancies, 'ckptDeletions', numOrNull(fleet.ckptDeletions), sumField(perRun, 'ckptDeletions'));
  checkSum(discrepancies, 'costUsd', fleetCost, costSum === null ? null : round4(costSum), 0.001);
  // Leaderboard / retry breakdown sums vs their fleet totals.
  if (toolLeaderboard.length) {
    checkSum(discrepancies, 'toolLeaderboardSum', totals.toolCalls, toolLeaderboard.reduce((a, t) => a + t.calls, 0));
  }
  if (retryBreakdown.length) {
    checkSum(discrepancies, 'retryBreakdownSum', totals.apiRetries, retryBreakdown.reduce((a, t) => a + t.count, 0));
  }

  const checkpointTotals = {
    count: totals.checkpoints,
    filesChanged: numOrNull(fleet.ckptFilesChanged) ?? sumField(perRun, 'ckptFilesChanged'),
    insertions: numOrNull(fleet.ckptInsertions) ?? sumField(perRun, 'ckptInsertions'),
    deletions: numOrNull(fleet.ckptDeletions) ?? sumField(perRun, 'ckptDeletions')
  };

  let busiestTool = null;
  if (fleet.busiestTool && typeof fleet.busiestTool === 'object' && typeof fleet.busiestTool.name === 'string') {
    busiestTool = { tool: fleet.busiestTool.name, calls: numOrNull(fleet.busiestTool.count) };
  } else if (toolLeaderboard.length) {
    busiestTool = { ...toolLeaderboard[0] };
  }

  return {
    generatedAt: typeof input.generatedAt === 'string' ? input.generatedAt : null,
    runsDir: typeof input.runsDir === 'string' ? input.runsDir : null,
    totals,
    perRun,
    toolLeaderboard,
    retryBreakdown,
    checkpointTotals,
    costTotalUsd: fleetCost,
    busiestTool,
    discrepancies
  };
}
