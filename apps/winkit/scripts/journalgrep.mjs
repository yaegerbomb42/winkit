#!/usr/bin/env node
/*
 * 69-journalgrep.mjs — streaming search over WINKIT run journals (pure Node builtins).
 *
 * Companion to the Journal Player (22), the auditor (36), and the tailer (47):
 * a grep for ~/.winkit/runs/*.ndjson that understands frames. Parsing and
 * humanizing REUSE scripts/journal.mjs (parseJournal / humanLine / eventSeq /
 * eventTypeKey) — this file only adds streaming I/O, matching, context, and stats.
 *
 * Usage:
 *   node scripts/journalgrep.mjs search <pattern> [options]
 *   node scripts/journalgrep.mjs <pattern> [options]        ("search" is optional)
 *   node scripts/journalgrep.mjs --stats [pattern] [options]
 *
 * Pattern: substring by default; --regex for a RegExp (invalid regex = clean
 * error, exit 2). Matching runs against BOTH the raw NDJSON line and the
 * humanLine(event) rendering, so rendered-only text (e.g. "tool result: …")
 * and raw-only text (e.g. "\"error_status\":502") are both findable.
 * Caveat (documented): substring search on the raw line also matches JSON keys
 * and structural text — use --human-only for prose, --raw-only for payloads.
 *
 * Hits print as `<runId8> seq=<n> <type> <humanLine truncated to 160 chars>`.
 * Context frames (-C/--context N, default 0, max 3) are the passing frames
 * whose seq lies within ±N of the hit's seq in the same run, printed with a
 * two-space indent in the same format. Preceding context comes from a bounded
 * per-run buffer (frames older than the seq window are dropped; hard cap 1000).
 *
 * Filters: --type <substr> (repeatable, comma-separated; matched against type
 * and "winkit:<event>"), --since-seq/--until-seq (inclusive; seq-less frames
 * excluded when set), --run <id-prefix>, --max-hits <n> (default 200 printed
 * hits, 0 = unlimited; then “… truncated at N (use --max-hits 0 for unlimited)”),
 * --files-from <listfile> (one journal path per line; blank/# lines ignored).
 * Malformed lines are counted per run and reported on stderr — they never
 * crash the scan, and in raw-inclusive modes a malformed line can itself hit
 * (printed with seq=— type=malformed). Unreadable files WARN and are skipped.
 *
 * --stats: per-run + fleet counts (runs, frames, malformed, hits by type,
 * total + slowest scan time) on stderr, combinable with search (frames still
 * print on stdout); with --stats and no pattern it prints stats only.
 *
 * There is no index: every run is a linear streaming scan. At current fleet
 * sizes (hundreds of KB) that is milliseconds; byte totals are in --stats.
 *
 * Exit codes: 0 = at least one hit (or --stats-only success) · 1 = zero hits ·
 * 2 = usage / invalid regex / unreadable runs dir or listfile.
 * Read-only: writes nothing.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import readline from 'node:readline';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { parseJournal, humanLine, eventSeq, eventTypeKey } from './journal.mjs';

const DEFAULT_MAX_HITS = 200;
const MAX_CONTEXT = 3;
const BUFFER_HARD_CAP = 1000;
const HIT_TEXT_LIMIT = 160;

function trunc(s, max) {
  s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

export function buildMatcher(pattern, { regex = false, ignoreCase = false } = {}) {
  if (regex) {
    let re;
    try {
      re = new RegExp(pattern, ignoreCase ? 'i' : '');
    } catch (e) {
      const err = new Error('invalid regex: ' + (e && e.message ? e.message : String(e)));
      err.code = 'BAD_REGEX';
      throw err;
    }
    return (s) => re.test(s);
  }
  if (ignoreCase) {
    const needle = pattern.toLowerCase();
    return (s) => s.toLowerCase().includes(needle);
  }
  return (s) => s.includes(pattern);
}

function typeHaystack(e) {
  const type = eventTypeKey(e);
  const parts = [type];
  if (type === 'winkit' && typeof e.event === 'string') parts.push('winkit:' + e.event, e.event);
  if (typeof e.subtype === 'string') parts.push(e.subtype);
  return parts.join(' ').toLowerCase();
}

function passesFilters(e, opts) {
  if (opts.types && opts.types.length) {
    const hay = typeHaystack(e);
    if (!opts.types.some((t) => hay.includes(t.toLowerCase()))) return false;
  }
  const seq = eventSeq(e);
  if (opts.sinceSeq !== null && (seq === null || seq < opts.sinceSeq)) return false;
  if (opts.untilSeq !== null && (seq === null || seq > opts.untilSeq)) return false;
  return true;
}

async function scanRunFile(file, opts, ctx) {
  const runId = path.basename(file).replace(/\.ndjson$/, '');
  const run8 = runId.slice(0, 8);
  const started = performance.now();
  const runStats = { runId, frames: 0, malformed: 0, warnings: 0, hits: 0, hitsByType: {}, ms: 0, opened: false };

  try {
    await fs.promises.access(file, fs.constants.R_OK);
    runStats.opened = true;
  } catch (e) {
    ctx.err('WARN: cannot open ' + file + ': ' + (e && e.message ? e.message : e));
    runStats.ms = performance.now() - started;
    return runStats;
  }
  const stream = fs.createReadStream(file, { encoding: 'utf8' });

  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let streamError = null;
  stream.on('error', (e) => { streamError = e; });

  // Context state (bounded): recent passing frames + emitted markers + pending hit seq.
  const C = opts.context;
  let buffer = [];           // {idx, seq, line}
  const emitted = new Set(); // frame idx already printed (hit or context)
  let frameIdx = 0;          // passing-frame counter within this run
  let pendingHitSeq = null;  // seq of last printed hit awaiting following-context
  let hasPendingHit = false;

  const emitContext = (entry) => {
    if (emitted.has(entry.idx)) return;
    emitted.add(entry.idx);
    ctx.out('  ' + entry.line);
  };

  const trimBuffer = (currentSeq) => {
    if (currentSeq !== null && C > 0) {
      while (buffer.length && buffer[0].seq !== null && buffer[0].seq < currentSeq - C) {
        emitted.delete(buffer[0].idx);
        buffer.shift();
      }
    }
    while (buffer.length > BUFFER_HARD_CAP) {
      emitted.delete(buffer[0].idx);
      buffer.shift();
    }
  };

  try {
    for await (const rawLine of rl) {
      if (!rawLine.trim()) continue;
      const { events, problems } = parseJournal(rawLine);
      let bad = false;
      for (const p of problems) {
        if (p.level === 'error') { bad = true; runStats.malformed++; }
        else runStats.warnings++;
      }
      if (bad || !events.length) {
        // Malformed line: countable, and matchable in raw-inclusive modes.
        if (!opts.humanOnly && opts.matcher && opts.matcher(rawLine)) {
          runStats.hits++;
          ctx.noteHit(runStats, '(malformed)');
          if (ctx.canPrint()) {
            ctx.out(run8 + ' seq=— malformed ' + trunc(rawLine, HIT_TEXT_LIMIT));
            ctx.notePrinted();
          }
        }
        continue;
      }
      const e = events[0];
      runStats.frames++;
      if (!passesFilters(e, opts)) continue;

      const seq = eventSeq(e);
      const type = eventTypeKey(e);
      const rendered = humanLine(e);
      const line = run8 + ' seq=' + (seq === null ? '—' : seq) + ' ' + type + ' ' + trunc(rendered, HIT_TEXT_LIMIT);
      const entry = { idx: frameIdx++, seq, line };

      const isHit = !!opts.matcher && (
        (!opts.humanOnly && opts.matcher(rawLine)) ||
        (!opts.rawOnly && opts.matcher(rendered))
      );

      // Following-context for a previous hit (seq-proximity; null seq counts as adjacent).
      if (hasPendingHit && C > 0 && ctx.canPrint()) {
        if (seq === null || pendingHitSeq === null || seq <= pendingHitSeq + C) emitContext(entry);
      }

      if (isHit) {
        runStats.hits++;
        runStats.hitsByType[type] = (runStats.hitsByType[type] || 0) + 1;
        ctx.noteHit(runStats, type);
        if (ctx.canPrint()) {
          // Preceding context from the bounded buffer (seq window [seq-C, seq));
          // seq-less hits have no window to measure, so take the last C frames.
          if (C > 0) {
            const candidates = seq === null
              ? buffer.slice(-C)
              : buffer.filter((b) => b.seq !== null && b.seq >= seq - C && b.seq < seq);
            for (const b of candidates) emitContext(b);
          }
          ctx.out(line);
          emitted.add(entry.idx);
          ctx.notePrinted();
          pendingHitSeq = seq;
          hasPendingHit = true;
          if (ctx.justTruncated()) { hasPendingHit = false; pendingHitSeq = null; }
        }
      }

      buffer.push(entry);
      trimBuffer(seq);
    }
  } catch (e) {
    ctx.err('WARN: error reading ' + file + ': ' + (e && e.message ? e.message : e));
    streamError = null; // already reported; don't double-warn in finally
  } finally {
    rl.close();
    if (streamError) ctx.err('WARN: stream error on ' + file + ': ' + streamError.message);
  }
  runStats.ms = performance.now() - started;
  return runStats;
}

export async function searchRuns(opts) {
  const out = opts.out || ((s) => process.stdout.write(s.endsWith('\n') ? s : s + '\n'));
  const err = opts.err || ((s) => process.stderr.write(s.endsWith('\n') ? s : s + '\n'));
  const stats = {
    generatedAt: new Date().toISOString(),
    runsDir: opts.runsDir || null,
    files: 0, frames: 0, malformed: 0, warnings: 0,
    hits: 0, hitsByType: {}, totalMs: 0, slowest: null,
    perRun: []
  };
  let hitsPrinted = 0;
  let truncated = false;
  const ctx = {
    out, err,
    canPrint: () => !truncated,
    noteHit: (runStats, type) => {
      stats.hits++;
      // hitsByType fleet rollup happens in noteHit via runStats clone below; keep fleet in sync here:
      stats.hitsByType[type] = (stats.hitsByType[type] || 0) + 1;
    },
    notePrinted: () => {
      hitsPrinted++;
      if (opts.maxHits > 0 && hitsPrinted >= opts.maxHits && !truncated) {
        truncated = true;
        err('... truncated at ' + opts.maxHits + ' (use --max-hits 0 for unlimited)');
      }
    },
    justTruncated: () => truncated
  };

  const overallStart = performance.now();
  for (const file of opts.files) {
    const runStats = await scanRunFile(file, opts, ctx);
    if (runStats.opened) stats.files++;
    stats.frames += runStats.frames;
    stats.malformed += runStats.malformed;
    stats.warnings += runStats.warnings;
    stats.perRun.push(runStats);
    if (!stats.slowest || runStats.ms > stats.slowest.ms) {
      stats.slowest = { runId: runStats.runId, ms: runStats.ms };
    }
  }
  stats.totalMs = performance.now() - overallStart;
  stats.truncated = truncated;
  stats.hitsPrinted = hitsPrinted;

  if (opts.stats) {
    err('— stats: ' + stats.files + ' runs scanned, ' + stats.frames + ' frames, ' +
      stats.hits + ' hits (' + stats.hitsPrinted + ' printed)' +
      (truncated ? ', truncated at ' + opts.maxHits : '') +
      ', ' + stats.malformed + ' malformed lines, ' + stats.warnings + ' warnings' +
      ', scan ' + Math.round(stats.totalMs) + 'ms (slowest ' +
      (stats.slowest ? stats.slowest.runId.slice(0, 8) + ' ' + Math.round(stats.slowest.ms) + 'ms' : '—') + ')');
    const byType = Object.entries(stats.hitsByType).sort((a, b) => b[1] - a[1]);
    if (byType.length) err('  hits by type: ' + byType.map(([k, v]) => k + '=' + v).join(', '));
    const sortedRuns = [...stats.perRun].sort((a, b) => b.hits - a.hits || b.ms - a.ms);
    for (const r of sortedRuns) {
      err('  ' + r.runId.slice(0, 8) + ' frames=' + r.frames + ' hits=' + r.hits + ' malformed=' + r.malformed + ' ' + Math.round(r.ms) + 'ms');
    }
  } else {
    err('— ' + stats.hits + ' hits in ' + stats.files + ' runs (' + stats.frames + ' frames scanned, ' +
      stats.malformed + ' malformed lines skipped' + (truncated ? ', truncated at ' + opts.maxHits : '') + ')');
  }

  let code;
  if (opts.statsOnly) code = 0;
  else code = stats.hits > 0 ? 0 : 1;
  return { code, stats };
}

/* ── CLI ─────────────────────────────────────────────────── */

function parseArgs(argv) {
  const args = {
    pattern: null, regex: false, ignoreCase: false,
    rawOnly: false, humanOnly: false,
    runsDir: null, context: 0, types: [],
    sinceSeq: null, untilSeq: null, runPrefix: null,
    maxHits: DEFAULT_MAX_HITS, filesFrom: null, stats: false, help: false
  };
  const positional = [];
  let seenDashDash = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!seenDashDash && a === '--') { seenDashDash = true; continue; }
    if (!seenDashDash && a === 'search' && positional.length === 0 && i === 0) continue;
    if (!seenDashDash && a.startsWith('-') && a !== '-') {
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
        case '--regex': args.regex = true; break;
        case '--ignore-case': case '-i': args.ignoreCase = true; break;
        case '--raw-only': args.rawOnly = true; break;
        case '--human-only': args.humanOnly = true; break;
        case '-C': case '--context': {
          const v = Number(next());
          if (!Number.isFinite(v) || v < 0) throw new Error('--context must be a number >= 0');
          args.context = Math.min(MAX_CONTEXT, Math.floor(v));
          break;
        }
        case '--type': {
          for (const part of String(next()).split(',')) {
            const t = part.trim();
            if (t) args.types.push(t);
          }
          break;
        }
        case '--since-seq': args.sinceSeq = Number(next()); break;
        case '--until-seq': args.untilSeq = Number(next()); break;
        case '--run': args.runPrefix = next(); break;
        case '--max-hits': {
          const v = Number(next());
          if (!Number.isFinite(v) || v < 0) throw new Error('--max-hits must be a number >= 0 (0 = unlimited)');
          args.maxHits = Math.floor(v);
          break;
        }
        case '--files-from': args.filesFrom = next(); break;
        case '--stats': args.stats = true; break;
        case '--help': case '-h': args.help = true; break;
        default: throw new Error('unknown argument: ' + a);
      }
      continue;
    }
    positional.push(a);
  }
  if (positional.length > 1) throw new Error('unexpected extra arguments: ' + positional.slice(1).join(' '));
  args.pattern = positional.length ? positional[0] : null;
  if (args.rawOnly && args.humanOnly) throw new Error('--raw-only and --human-only are mutually exclusive');
  if (args.sinceSeq !== null && !Number.isFinite(args.sinceSeq)) throw new Error('--since-seq must be a number');
  if (args.untilSeq !== null && !Number.isFinite(args.untilSeq)) throw new Error('--until-seq must be a number');
  return args;
}

const USAGE = [
  'Usage: node scripts/journalgrep.mjs search <pattern> [options]',
  '       node scripts/journalgrep.mjs --stats [pattern] [options]',
  '',
  '  --runs-dir DIR     runs dir to scan (default ~/.winkit/runs)',
  '  --regex            pattern is a RegExp (invalid regex exits 2)',
  '  -i, --ignore-case  case-insensitive matching',
  '  --raw-only         match only the raw NDJSON line',
  '  --human-only       match only the humanLine rendering',
  '  -C, --context N    surrounding frames within ±N seq (default 0, max 3)',
  '  --type SUBSTR      repeatable/comma-separated type filter substring',
  '  --since-seq N      only frames with seq >= N',
  '  --until-seq N      only frames with seq <= N',
  '  --run PREFIX       only journals whose run id starts with PREFIX',
  '  --max-hits N       cap printed hits (default 200; 0 = unlimited)',
  '  --files-from FILE  scan only the journal paths listed in FILE (one per line)',
  '  --stats            per-run + fleet counts on stderr (no pattern = stats only)',
  '',
  'Exit: 0 any hit (or stats-only success) · 1 zero hits · 2 usage/regex errors.',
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
  if (!args.pattern && !args.stats) {
    process.stderr.write('error: give a search pattern (or --stats for counts only)\n' + USAGE);
    return 2;
  }

  let matcher = null;
  if (args.pattern) {
    try {
      matcher = buildMatcher(args.pattern, { regex: args.regex, ignoreCase: args.ignoreCase });
    } catch (e) {
      process.stderr.write('error: ' + (e && e.message ? e.message : e) + '\n');
      return 2;
    }
  }

  const runsDir = args.runsDir ? path.resolve(args.runsDir) : path.join(os.homedir(), '.winkit', 'runs');
  let files;
  if (args.filesFrom) {
    let listText;
    try {
      listText = fs.readFileSync(path.resolve(args.filesFrom), 'utf8');
    } catch (e) {
      process.stderr.write('error: cannot read --files-from ' + args.filesFrom + ': ' + (e && e.message ? e.message : e) + '\n');
      return 2;
    }
    files = listText.split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#'))
      .map((p) => path.resolve(p));
  } else {
    let entries;
    try {
      entries = await fs.promises.readdir(runsDir, { withFileTypes: true });
    } catch (e) {
      process.stderr.write('error: cannot read runs dir ' + runsDir + ': ' + (e && e.message ? e.message : e) + '\n');
      return 2;
    }
    files = entries.filter((e) => e.isFile() && e.name.endsWith('.ndjson'))
      .map((e) => path.join(runsDir, e.name)).sort();
  }
  if (args.runPrefix) {
    files = files.filter((f) => path.basename(f).replace(/\.ndjson$/, '').startsWith(args.runPrefix));
  }

  // Broken-pipe grace (e.g. `journalgrep … | head -5`): exit quietly instead
  // of crashing with an unhandled EPIPE stack trace.
  const onPipeError = (e) => {
    if (e && e.code === 'EPIPE') process.exit(0);
  };
  process.stdout.on('error', onPipeError);
  process.stderr.on('error', onPipeError);

  const { code } = await searchRuns({
    runsDir,
    files,
    matcher,
    pattern: args.pattern,
    rawOnly: args.rawOnly,
    humanOnly: args.humanOnly,
    types: args.types,
    sinceSeq: args.sinceSeq,
    untilSeq: args.untilSeq,
    context: args.context,
    maxHits: args.maxHits,
    stats: args.stats,
    statsOnly: args.stats && !args.pattern
  });
  return code;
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
    (err) => { process.stderr.write('journalgrep failed: ' + (err && err.stack ? err.stack : String(err)) + '\n'); process.exitCode = 2; }
  );
}
