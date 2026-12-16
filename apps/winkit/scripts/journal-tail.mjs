#!/usr/bin/env node
/*
 * 47-journal-tail.mjs — live WINKIT journal tail CLI (pure Node builtins).
 *
 * The terminal companion to the Journal Player (sprint/22-player), implementing
 * the WIRE verdict from Integrity-36 from the CLI side: same frame format, same
 * shared logic — parsing/humanizing import from scripts/journal.mjs
 * (parseJournal / humanLine / eventSeq), never reimplemented here.
 *
 * Frames are NDJSON lines `{...event, seq, t}` in ~/.winkit/runs/<runId>.ndjson
 * (RunJournal.append in public/winkit.mjs). Byte-offset state is kept ONLY in
 * memory — this tool writes nothing into the runs dir (the sole output is
 * stdout/stderr, plus nothing else).
 *
 * Modes:
 *   --file <path>     tail one journal file
 *   --latest          tail the newest .ndjson (by mtime) in --runs-dir
 *   --runs-dir <dir>  runs dir for --latest (default ~/.winkit/runs)
 *   --follow          follow appends (DEFAULT with --file/--latest):
 *                     fs.watch for promptness + size polling as the authority
 *   --no-follow       print existing frames and exit (bounded dump)
 *   --replay          print existing frames first, then follow (or exit with
 *                     --no-follow). Without --replay, follow starts at EOF.
 *   --speed <n>       replay pacing in frames/sec (implies --replay);
 *                     unset/0 = instant-all
 *   --poll-ms <n>     size-poll interval for follow (default 500, min 25) —
 *                     for editors/VM mounts where fs.watch is unreliable
 *   --filter <subs>   repeatable; case-insensitive substring matched against
 *                     "<type>" / "winkit:<event>" / subtype (e.g. tool, winkit,
 *                     checkpoint, api_retry). Shown frames only; seq-gap and
 *                     malformed accounting always see every frame.
 *   --raw             print NDJSON lines verbatim instead of humanLine()
 *
 * Robustness:
 *   - Partial last line (no trailing newline yet) is buffered until completed.
 *   - Truncation/rotation (size shrinks below offset, or inode changes):
 *     reopen from offset 0 with a banner line on stderr; seq/line tracking resets.
 *   - Malformed completed line: stderr warning with physical line number,
 *     counted, stream continues. Seq-less/type-less objects are warnings
 *     (kept and displayed), per 22-journal parseJournal semantics.
 *   - Seq gaps in the stream are reported on stderr once per gap; duplicate /
 *     out-of-order seqs likewise once per seq value.
 *   - SIGINT/SIGTERM: prints a summary on stderr (frames shown/seen, malformed
 *     skipped, warnings, gaps + missing seqs) and exits 0. The same summary is
 *     printed when a bounded (--no-follow) run completes.
 *
 * Exit codes: 0 graceful · 2 usage error / missing file or runs dir.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { StringDecoder } from 'node:string_decoder';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { parseJournal, humanLine, eventSeq } from './journal.mjs';

const DEFAULT_POLL_MS = 500;
const FOLLOW_CHUNK_BYTES = 64 * 1024;

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Case-insensitive substring match against type / winkit:<event> / subtype. */
export function matchesFilter(event, filters) {
  if (!filters || !filters.length) return true;
  const type = typeof event.type === 'string' ? event.type : 'unknown';
  const hayParts = [type];
  if (type === 'winkit' && typeof event.event === 'string') hayParts.push('winkit:' + event.event, event.event);
  if (typeof event.subtype === 'string') hayParts.push(event.subtype);
  const hay = hayParts.join(' ').toLowerCase();
  return filters.some((f) => hay.includes(String(f).toLowerCase()));
}

/** Newest .ndjson in a runs dir by mtime (ties: lexicographically last name). */
export async function resolveLatest(runsDir) {
  const entries = await fs.promises.readdir(runsDir, { withFileTypes: true });
  let best = null;
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith('.ndjson')) continue;
    const full = path.join(runsDir, ent.name);
    let st;
    try { st = await fs.promises.stat(full); } catch { continue; }
    if (!best || st.mtimeMs > best.mtimeMs || (st.mtimeMs === best.mtimeMs && ent.name > best.name)) {
      best = { name: ent.name, full, mtimeMs: st.mtimeMs, size: st.size };
    }
  }
  return best;
}

export function createTailer(opts) {
  const filePath = opts.filePath;
  const follow = opts.follow !== false;
  const replay = !!opts.replay;
  const speed = (typeof opts.speed === 'number' && opts.speed > 0) ? opts.speed : 0; // 0 = instant
  const pollMs = Math.max(25, Math.floor(opts.pollMs || DEFAULT_POLL_MS));
  const filters = Array.isArray(opts.filters) ? opts.filters : [];
  const raw = !!opts.raw;
  const out = opts.out || ((s) => process.stdout.write(s.endsWith('\n') ? s : s + '\n'));
  const err = opts.err || ((s) => process.stderr.write(s.endsWith('\n') ? s : s + '\n'));

  // --- in-memory state only (no state files, by design) ---
  let offset = 0;               // byte offset of next unread byte
  let ino = null;               // inode of the generation being read
  let decoder = new StringDecoder('utf8');
  let buffer = '';              // decoded text not yet terminated by \n
  let lineNo = 0;               // completed physical lines in this generation
  let lastSeq = null;           // high-water seq seen
  const dupReported = new Set();
  let shown = 0, seen = 0, malformed = 0, warnings = 0;
  const gaps = [];
  let gapMissing = 0;
  let draining = false;
  let stopped = false;
  let summaryPrinted = false;
  let watcher = null;
  let pollTimer = null;
  let resolveStopped;
  const stoppedPromise = new Promise((res) => { resolveStopped = res; });

  function printSummary() {
    if (summaryPrinted) return;
    summaryPrinted = true;
    err('— tail summary: ' + shown + ' frames shown (' + seen + ' seen), ' +
      malformed + ' malformed lines skipped, ' + warnings + ' warnings, ' +
      gaps.length + ' seq gaps (' + gapMissing + ' missing seqs)');
  }

  function summary() {
    return {
      filePath, shown, seen, malformed, warnings,
      gaps: gaps.map((g) => ({ ...g })), gapMissing,
      offset, lineNo
    };
  }

  function trackSeq(seq) {
    if (seq === null) return;
    if (lastSeq !== null && seq > lastSeq + 1) {
      const gap = { from: lastSeq + 1, to: seq - 1, count: seq - lastSeq - 1 };
      gaps.push(gap);
      gapMissing += gap.count;
      err('⚠ seq gap: missing seq ' + gap.from + '–' + gap.to + ' (seq ' + lastSeq + ' -> ' + seq + ')');
    } else if (lastSeq !== null && seq <= lastSeq && !dupReported.has(seq)) {
      dupReported.add(seq);
      err('⚠ duplicate/out-of-order seq ' + seq + ' (last seq ' + lastSeq + ')');
    }
    if (lastSeq === null || seq > lastSeq) lastSeq = seq;
  }

  // Returns true when the line produced a displayed frame.
  function processLine(rawLine) {
    lineNo++;
    if (!rawLine.trim()) return false;
    const { events, problems } = parseJournal(rawLine);
    let badJson = false;
    for (const p of problems) {
      if (p.level === 'error') {
        badJson = true;
        malformed++;
        err('⚠ malformed line ' + lineNo + ': ' + p.reason);
      } else {
        warnings++;
        err('⚠ line ' + lineNo + ': ' + p.reason);
      }
    }
    if (badJson || !events.length) return false;
    const e = events[0];
    seen++;
    trackSeq(eventSeq(e));
    if (!matchesFilter(e, filters)) return false;
    shown++;
    out(raw ? rawLine : humanLine(e));
    return true;
  }

  function extractLines(text) {
    buffer += text;
    const parts = buffer.split('\n');
    buffer = parts.pop();
    return parts;
  }

  function flushFinalLine() {
    if (buffer.trim()) {
      const rest = buffer;
      buffer = '';
      processLine(rest);
    } else {
      buffer = '';
    }
  }

  async function readRange(start, end) {
    const fh = await fs.promises.open(filePath, 'r');
    try {
      const parts = [];
      let pos = start;
      while (pos < end) {
        const want = Math.min(FOLLOW_CHUNK_BYTES, end - pos);
        const buf = Buffer.alloc(want);
        const { bytesRead } = await fh.read(buf, 0, want, pos);
        if (bytesRead === 0) break;
        parts.push(buf.subarray(0, bytesRead));
        pos += bytesRead;
      }
      return { text: decoder.write(Buffer.concat(parts)), bytes: pos - start };
    } finally {
      await fh.close();
    }
  }

  function resetGeneration(reason, newIno) {
    err('↺ journal ' + reason + ' — reopening from offset 0');
    buffer = '';
    decoder = new StringDecoder('utf8');
    lineNo = 0;
    lastSeq = null;
    dupReported.clear();
    offset = 0;
    ino = newIno;
    restartWatcher();
  }

  function restartWatcher() {
    if (watcher) { try { watcher.close(); } catch { /* already gone */ } watcher = null; }
    if (!follow || stopped) return;
    try {
      watcher = fs.watch(filePath, { persistent: false }, () => { void drainAvailable(); });
      watcher.on('error', () => { /* poll loop remains authoritative */ });
    } catch {
      watcher = null; // poll fallback covers it
    }
  }

  async function drainAvailable() {
    if (draining || stopped) return;
    draining = true;
    try {
      let st;
      try { st = await fs.promises.stat(filePath); } catch { return; } // momentarily gone (rotation): next tick retries
      if (ino === null) ino = st.ino;
      if (st.ino !== ino) {
        resetGeneration('rotated (inode changed)', st.ino);
      } else if (st.size < offset) {
        resetGeneration('truncated (size ' + offset + ' -> ' + st.size + ')', st.ino);
      }
      if (st.size > offset && !stopped) {
        const { text, bytes } = await readRange(offset, st.size);
        offset += bytes;
        for (const l of extractLines(text)) processLine(l);
      }
    } catch (e) {
      err('⚠ tail read error: ' + (e && e.message ? e.message : String(e)));
    } finally {
      draining = false;
    }
  }

  async function replayExisting(sizeAtStart) {
    let pos = 0;
    while (pos < sizeAtStart && !stopped) {
      const end = Math.min(sizeAtStart, pos + FOLLOW_CHUNK_BYTES);
      const { text, bytes } = await readRange(pos, end);
      if (bytes === 0) break;
      pos += bytes;
      offset = pos;
      for (const l of extractLines(text)) {
        const wasShown = processLine(l);
        if (wasShown && speed > 0 && !stopped) await sleepMs(1000 / speed);
        if (stopped) return;
      }
    }
    offset = pos;
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    if (watcher) { try { watcher.close(); } catch { /* ignore */ } watcher = null; }
    resolveStopped();
  }

  // Stream-scan the existing file once (follow-from-EOF): count completed lines
  // (so later malformed warnings carry absolute file line numbers) and retain the
  // trailing partial line as the buffer prefix, so its eventual completion parses whole.
  async function scanExistingTail(size) {
    const dec = new StringDecoder('utf8');
    let nlCount = 0;
    let tail = '';
    let pos = 0;
    const fh = await fs.promises.open(filePath, 'r');
    try {
      while (pos < size) {
        const want = Math.min(FOLLOW_CHUNK_BYTES, size - pos);
        const buf = Buffer.alloc(want);
        const { bytesRead } = await fh.read(buf, 0, want, pos);
        if (bytesRead === 0) break;
        pos += bytesRead;
        const text = dec.write(buf.subarray(0, bytesRead));
        for (let i = 0; i < text.length; i++) if (text[i] === '\n') nlCount++;
        const lastNl = text.lastIndexOf('\n');
        tail = lastNl >= 0 ? text.slice(lastNl + 1) : tail + text;
      }
    } finally {
      await fh.close();
    }
    tail += dec.end();
    return { nlCount, tail };
  }

  async function run() {
    let st;
    try {
      st = await fs.promises.stat(filePath);
    } catch (e) {
      throw Object.assign(new Error('cannot stat journal file ' + filePath + ': ' + (e && e.message ? e.message : e)), { code: 'ENOENT_FILE' });
    }
    ino = st.ino;

    if (replay || !follow) {
      await replayExisting(st.size);
      if (!follow) {
        if (!stopped) flushFinalLine();
        printSummary();
        return summary();
      }
    } else {
      // Follow-from-EOF: existing frames are not printed, but line numbering and
      // a trailing partial line carry over so warnings/completions stay exact.
      const { nlCount, tail } = await scanExistingTail(st.size);
      offset = st.size;
      lineNo = nlCount;
      buffer = tail;
    }

    if (stopped) { printSummary(); return summary(); }
    // Readiness line: appends made before this point are already reflected in
    // `offset`; anything appended after is guaranteed to be picked up. Scripts
    // (and tests) can sync on this instead of racing the startup scan.
    err('— following ' + filePath + ' from offset ' + offset);
    restartWatcher();
    // NOTE: intentionally ref'd — with a non-persistent watcher this interval is
    // what keeps the event loop (and the tail) alive until stop().
    pollTimer = setInterval(() => { void drainAvailable(); }, pollMs);
    await stoppedPromise;
    printSummary();
    return summary();
  }

  return { run, stop, summary };
}

/* ── CLI ─────────────────────────────────────────────────── */

function parseArgs(argv) {
  const args = {
    file: null, runsDir: null, latest: false,
    follow: true, replay: false, speed: 0, pollMs: DEFAULT_POLL_MS,
    filters: [], raw: false, help: false
  };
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
      case '--file': args.file = next(); break;
      case '--runs-dir': args.runsDir = next(); break;
      case '--latest': args.latest = true; break;
      case '--follow': args.follow = true; break;
      case '--no-follow': args.follow = false; break;
      case '--replay': args.replay = true; break;
      case '--speed': {
        const v = Number(next());
        if (!Number.isFinite(v) || v < 0) throw new Error('--speed must be a number >= 0 (frames/sec, 0 = instant)');
        args.speed = v;
        if (v > 0) args.replay = true; // pacing only makes sense when replaying existing frames
        break;
      }
      case '--poll-ms': {
        const v = Number(next());
        if (!Number.isFinite(v) || v <= 0) throw new Error('--poll-ms must be a number > 0');
        args.pollMs = v;
        break;
      }
      case '--filter': args.filters.push(next()); break;
      case '--raw': args.raw = true; break;
      case '--help': case '-h': args.help = true; break;
      default: throw new Error('unknown argument: ' + a);
    }
  }
  if (args.file && args.latest) throw new Error('--file and --latest are mutually exclusive');
  return args;
}

const USAGE = [
  'Usage: node scripts/journal-tail.mjs (--file PATH | --latest) [options]',
  '',
  '  --runs-dir DIR    runs dir for --latest (default ~/.winkit/runs)',
  '  --follow          follow appends (default; fs.watch + size polling)',
  '  --no-follow       print existing frames and exit',
  '  --replay          print existing frames before following (default follow starts at EOF)',
  '  --speed N         replay pacing, frames/sec (implies --replay; unset/0 = instant)',
  '  --poll-ms N       follow poll interval in ms (default 500)',
  '  --filter SUBSTR   repeatable type-substring filter (e.g. tool, winkit, checkpoint)',
  '  --raw             print NDJSON lines verbatim instead of human lines',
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
  if (!args.file && !args.latest) {
    process.stderr.write('error: give --file <path> or --latest\n' + USAGE);
    return 2;
  }

  let filePath = args.file;
  if (args.latest) {
    const runsDir = args.runsDir ? path.resolve(args.runsDir) : path.join(os.homedir(), '.winkit', 'runs');
    let found;
    try {
      found = await resolveLatest(runsDir);
    } catch (e) {
      process.stderr.write('error: cannot read runs dir ' + runsDir + ': ' + (e && e.message ? e.message : e) + '\n');
      return 2;
    }
    if (!found) {
      process.stderr.write('error: no .ndjson journals in ' + runsDir + '\n');
      return 2;
    }
    filePath = found.full;
  } else {
    filePath = path.resolve(filePath);
  }

  const tailer = createTailer({
    filePath,
    follow: args.follow,
    replay: args.replay,
    speed: args.speed,
    pollMs: args.pollMs,
    filters: args.filters,
    raw: args.raw
  });

  let shuttingDown = false;
  const onSignal = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    tailer.stop();
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    await tailer.run();
    return 0;
  } catch (e) {
    process.stderr.write('error: ' + (e && e.message ? e.message : String(e)) + '\n');
    return 2;
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
  }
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
    (err) => { process.stderr.write('journal-tail failed: ' + (err && err.stack ? err.stack : String(err)) + '\n'); process.exitCode = 2; }
  );
}
