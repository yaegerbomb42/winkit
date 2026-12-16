/*
 * 22-journal.mjs — pure NDJSON run-journal logic for WINKIT (no DOM, Node-testable).
 *
 * Format (confirmed against public/winkit.mjs RunJournal.append, ~line 10319):
 *   frame = { ...event, seq: ++this.seq, t: Date.now() }
 * One JSON object per line in ~/.winkit/runs/<runId>.ndjson. `seq` is a monotonic
 * per-run integer starting at 1; `t` is epoch ms. Event payloads seen in the daemon:
 *   {type:"winkit", event:"run:started"|"checkpoint"|"checkpoint-error"|"stderr"|
 *    "error"|"run_start_failed"|"exit"|"output"|"rollback"|"vm-idle"|"thermal"|...}
 *     checkpoint: {turnId, preSha, postSha, filesChanged, insertions, deletions}
 *   {type:"assistant", message:{content:[{type:"text",text}|{type:"tool_use",id,name,input}]}}
 *   {type:"tool_result", toolUseId|tool_use_id, isError|is_error, content:[...]}
 *   {type:"tool_use", id, name, input}   (standalone variant)
 *   {type:"log", line} / {type:"ready", action, gpuBackend} / fallback / clamped
 * (the dashboard player prototype (archived) mocks used `ts` ISO strings instead of `t`; the parser
 * accepts both so either vintage parses.)
 *
 * API: parseJournal(text) · summarize(events) · filterEvents(events, opts)
 *      humanLine(event) · isErrorEvent / isCheckpointEvent / eventSeq / eventTime
 * None of these throw on bad input.
 */

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function toFiniteInt(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.trunc(v);
  if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return parseInt(v.trim(), 10);
  return null;
}

function toEpochMs(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.trunc(v);
  if (typeof v === 'string') {
    const n = /^-?\d+$/.test(v.trim()) ? Number(v.trim()) : NaN;
    if (Number.isFinite(n)) return n;
    const parsed = Date.parse(v);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Numeric seq of an event (number or numeric string), else null. */
export function eventSeq(e) {
  if (!isPlainObject(e)) return null;
  return toFiniteInt(e.seq);
}

/** Epoch-ms timestamp of an event: `t` (real daemon) or `ts`/`timestamp` (number or ISO). */
export function eventTime(e) {
  if (!isPlainObject(e)) return null;
  if (e.t !== undefined) { const v = toEpochMs(e.t); if (v !== null) return v; }
  if (e.ts !== undefined) { const v = toEpochMs(e.ts); if (v !== null) return v; }
  if (e.timestamp !== undefined) { const v = toEpochMs(e.timestamp); if (v !== null) return v; }
  return null;
}

/** Type label used for counting/filtering: the string `type`, else "unknown". */
export function eventTypeKey(e) {
  if (!isPlainObject(e)) return 'unknown';
  return (typeof e.type === 'string' && e.type) ? e.type : 'unknown';
}

export function isCheckpointEvent(e) {
  if (!isPlainObject(e)) return false;
  return e.type === 'checkpoint' || (e.type === 'winkit' && e.event === 'checkpoint');
}

/**
 * Error detection (documented, deliberately narrow):
 *  - {type:"error"} frames, or any frame with a truthy `error` field
 *  - winkit events: error / checkpoint-error / run_start_failed
 *  - tool_result frames flagged is_error / isError
 *  - winkit exit with a non-zero code
 * `stderr` frames are NOT errors here (the daemon emits them for benign warnings too);
 * they remain visible via the winkit:stderr count.
 */
export function isErrorEvent(e) {
  if (!isPlainObject(e)) return false;
  if (e.type === 'error') return true;
  if (e.error) return true;
  if (e.type === 'winkit' && (e.event === 'error' || e.event === 'checkpoint-error' || e.event === 'run_start_failed')) return true;
  if (e.type === 'tool_result' && (e.is_error === true || e.isError === true)) return true;
  if (e.type === 'winkit' && e.event === 'exit' && typeof e.code === 'number' && e.code !== 0) return true;
  return false;
}

function errorMessage(e) {
  if (typeof e.message === 'string' && e.message) return e.message;
  if (typeof e.text === 'string' && e.text) return e.text;
  if (e.error) {
    if (typeof e.error === 'string') return e.error;
    if (isPlainObject(e.error) && typeof e.error.message === 'string') return e.error.message;
    try { const s = JSON.stringify(e.error); if (typeof s === 'string') return s; } catch { /* fall through */ }
  }
  if (e.type === 'tool_result') return 'tool_result failed';
  if (e.type === 'winkit' && e.event === 'exit') return 'exit code ' + String(e.code);
  return (typeof e.event === 'string' && e.event) || eventTypeKey(e);
}

/**
 * Tolerant NDJSON parser. Never throws.
 * Returns { events, problems, lines }:
 *  - events: parsed objects in file order, enriched with normalized `seq`
 *    (number|null), `t` (epoch ms|null), `type` (string, default "unknown")
 *    and `_line` (1-based source line). All original fields are preserved.
 *  - problems: [{line, level:"error"|"warning", reason, raw}] — malformed JSON and
 *    non-object JSON lines are errors and skipped; objects with a missing/invalid
 *    seq or type are warnings and kept (seq:null / type:"unknown").
 *  - lines: parallel array of raw source lines for events (for raw NDJSON views).
 * Blank lines are skipped silently. CRLF, BOM and a trailing newline are fine.
 */
export function parseJournal(text) {
  const events = [];
  const problems = [];
  const lines = [];
  try {
    if (text === null || text === undefined) return { events, problems, lines };
    if (typeof text !== 'string') {
      problems.push({ line: null, level: 'error', reason: 'input is not a string (got ' + typeof text + ')', raw: '' });
      return { events, problems, lines };
    }
    const clean = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
    const rawLines = clean.split('\n');
    for (let i = 0; i < rawLines.length; i++) {
      const lineNo = i + 1;
      let raw = rawLines[i];
      if (raw.endsWith('\r')) raw = raw.slice(0, -1);
      if (!raw.trim()) continue;
      let obj;
      try {
        obj = JSON.parse(raw);
      } catch (err) {
        problems.push({ line: lineNo, level: 'error', reason: 'invalid JSON: ' + (err && err.message ? err.message : String(err)), raw: raw.slice(0, 200) });
        continue;
      }
      if (!isPlainObject(obj)) {
        problems.push({ line: lineNo, level: 'error', reason: 'line is not a JSON object', raw: raw.slice(0, 200) });
        continue;
      }
      const seq = eventSeq(obj);
      if (seq === null) {
        problems.push({ line: lineNo, level: 'warning', reason: 'missing or non-numeric seq', raw: raw.slice(0, 200) });
      }
      let type = obj.type;
      if (typeof type !== 'string' || !type) {
        type = 'unknown';
        problems.push({ line: lineNo, level: 'warning', reason: 'missing or non-string type', raw: raw.slice(0, 200) });
      }
      const ev = { ...obj, seq, t: eventTime(obj), type, _line: lineNo };
      events.push(ev);
      lines.push(raw);
    }
  } catch (err) {
    // Last-resort guard: parsing must never throw, whatever the input.
    problems.push({ line: null, level: 'error', reason: 'parser failure: ' + (err && err.message ? err.message : String(err)), raw: '' });
  }
  return { events, problems, lines };
}

function toolUseBlocks(e) {
  // Standalone {type:"tool_use"} frames count as one call; assistant frames count
  // every tool_use block in message.content (the real Claude stream shape).
  if (!isPlainObject(e)) return [];
  if (e.type === 'tool_use') return [e];
  const content = e.message && Array.isArray(e.message.content) ? e.message.content : (Array.isArray(e.content) ? e.content : []);
  return content.filter((b) => isPlainObject(b) && b.type === 'tool_use');
}

/** String coercion that can never yield "[object Object]": only strings/numbers/booleans pass. */
function asText(v) {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}

/**
 * Flattened content blocks of a frame: from message.content (or a string message)
 * and/or top-level content. Strings/numbers become pseudo-blocks; arrays recurse
 * with a depth cap so cyclic or deeply nested shapes terminate.
 */
function collectBlocks(e) {
  const out = [];
  const push = (c, depth) => {
    if (depth > 8 || c === null || c === undefined) return;
    if (typeof c === 'string') { if (c) out.push(c); return; }
    if (typeof c === 'number' || typeof c === 'boolean') { out.push(String(c)); return; }
    if (Array.isArray(c)) { c.forEach((x) => push(x, depth + 1)); return; }
    if (isPlainObject(c)) out.push(c);
  };
  if (typeof e.message === 'string') push(e.message, 0);
  else if (isPlainObject(e.message)) push(e.message.content, 0);
  if (e.content !== undefined) push(e.content, 0);
  return out;
}

/** Plain text carried by a block (text blocks, string content, nested text arrays). */
function blockText(b, depth) {
  depth = depth || 0;
  if (depth > 8) return '';
  if (typeof b === 'string') return b;
  if (!isPlainObject(b)) return '';
  if (typeof b.text === 'string') return b.text;
  if (typeof b.content === 'string') return b.content;
  if (Array.isArray(b.content)) return b.content.map((x) => blockText(x, depth + 1)).filter(Boolean).join(' ');
  return '';
}

/** Content text of an assistant/tool_result frame (best-effort, mirrors .*content shapes). */
function contentText(e) {
  return collectBlocks(e).map((b) => blockText(b)).filter(Boolean).join(' ');
}

function thinkingText(e) {
  return collectBlocks(e)
    .filter((b) => isPlainObject(b) && b.type === 'thinking')
    .map((b) => truncate(asText(b.thinking) || asText(b.text), 60))
    .filter(Boolean)
    .join(' ');
}

/** One-line summary of a single content block (user frames, nested tool results). */
function blockSummary(b, depth) {
  depth = depth || 0;
  if (depth > 8) return '';
  if (typeof b === 'string') return b;
  if (typeof b === 'number' || typeof b === 'boolean') return String(b);
  if (Array.isArray(b)) return b.map((x) => blockSummary(x, depth + 1)).filter(Boolean).join(' ');
  if (!isPlainObject(b)) return '';
  switch (b.type) {
    case 'text': return asText(b.text);
    case 'thinking': return truncate('💭 ' + (asText(b.thinking) || asText(b.text)), 80);
    case 'tool_use': return '⚙ ' + (asText(b.name) || 'tool') + describeInput(b.input);
    case 'tool_result': {
      const failed = b.is_error === true || b.isError === true;
      let preview = blockText(b);
      if (!preview && Array.isArray(b.content)) {
        const refs = b.content.filter((x) => isPlainObject(x) && x.type === 'tool_reference').map((x) => asText(x.tool_name)).filter(Boolean);
        if (refs.length) preview = refs.join(', ');
      }
      return 'tool result: ' + truncate(preview || '(no text)', 90) + (failed ? ' FAILED' : '');
    }
    case 'image': return '[image]';
    case 'tool_reference': return '[tool_reference' + (asText(b.tool_name) ? ' ' + asText(b.tool_name) : '') + ']';
    default: return asText(b.text) || '[' + (typeof b.type === 'string' && b.type ? b.type : 'block') + ']';
  }
}

function truncate(s, max) {
  s = asText(s).replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function describeInput(input) {
  if (!isPlainObject(input)) return '';
  for (const k of ['path', 'file_path', 'filePath', 'command', 'pattern', 'url', 'query']) {
    if (typeof input[k] === 'string' && input[k]) return ' ' + truncate(input[k], 60);
  }
  return '';
}

function shortSha(sha) {
  if (typeof sha !== 'string' || !sha) return '—';
  return sha.length > 7 ? sha.slice(0, 7) : sha;
}

function scalarOr(v, fallback) {
  return (typeof v === 'number' || typeof v === 'string') ? v : fallback;
}

/**
 * One-line human summary of an event (also used as searchable text).
 * Hardened against every real shape in ~/.winkit/runs (see sprint/59-humanline.md
 * census): never renders "[object Object]", never throws on any input shape
 * (null/string/nested/cyclic content included — collection is depth-capped and
 * the whole render is guarded). Every line is capped at HUMANLINE_LIMIT (180)
 * characters, cut with an ellipsis. Pure and synchronous.
 */
const HUMANLINE_LIMIT = 180;

export function humanLine(e) {
  if (!isPlainObject(e)) return '';
  try {
    return humanLineInner(e);
  } catch {
    return truncate(typeof e.type === 'string' && e.type ? e.type : 'unknown', HUMANLINE_LIMIT);
  }
}

function humanLineInner(e) {
  const type = eventTypeKey(e);

  if (type === 'assistant') {
    const text = truncate(contentText(e), 140);
    const think = thinkingText(e);
    const head = [text, think ? '💭 ' + think : ''].filter(Boolean).join(' · ');
    const tools = toolUseBlocks(e).map((b) => asText(b.name) || '(unnamed)');
    const toolPart = tools.length ? (head ? ' · ' : '') + '⚙ ' + tools.join(', ') : '';
    return truncate(head + toolPart, HUMANLINE_LIMIT) || '(assistant)';
  }
  if (type === 'tool_use') {
    return truncate('tool_use ' + (asText(e.name) || '(unnamed)') + describeInput(e.input), HUMANLINE_LIMIT);
  }
  if (type === 'tool_result') {
    const failed = e.is_error === true || e.isError === true;
    const id = asText(e.toolUseId) || asText(e.tool_use_id) || asText(e.tool_useId);
    const text = truncate(contentText(e) || asText(e.text), 110);
    return truncate('tool_result' + (id ? ' ' + id : '') + (failed ? ' FAILED' : ' ok') + (text ? ' — ' + text : ''), HUMANLINE_LIMIT);
  }
  if (type === 'user') {
    const parts = collectBlocks(e).map((b) => blockSummary(b)).map((s) => s.trim()).filter(Boolean);
    return truncate(parts.join(' · '), HUMANLINE_LIMIT) || 'user';
  }
  if (type === 'system') {
    const sub = asText(e.subtype);
    let s = 'system' + (sub ? ':' + sub : '');
    if (sub === 'api_retry') {
      const errTxt = asText(e.error) || (isPlainObject(e.error) ? asText(e.error.message) : '');
      if (errTxt) s += ' ' + errTxt;
      const st = scalarOr(e.error_status, '');
      if (st !== '') s += ' (' + st + ')';
      if (typeof e.attempt === 'number') s += ' attempt ' + e.attempt + (typeof e.max_retries === 'number' ? '/' + e.max_retries : '');
      if (typeof e.retry_delay_ms === 'number') s += ' · retry in ' + e.retry_delay_ms + 'ms';
    } else if (sub === 'init') {
      if (Array.isArray(e.tools)) s += ' · ' + e.tools.length + ' tools';
      if (typeof e.cwd === 'string' && e.cwd) s += ' · ' + e.cwd;
      if (typeof e.model === 'string' && e.model) s += ' · ' + e.model;
    } else if (sub === 'task_started') {
      s += ' ' + (asText(e.task_type) ? asText(e.task_type) + ': ' : '') + asText(e.description);
    } else if (sub === 'task_notification') {
      s += ' ' + (asText(e.status) || '') + (asText(e.summary) ? ': ' + asText(e.summary) : '');
    } else {
      const extra = asText(e.error) || asText(e.message) || asText(e.text) || asText(e.summary) || asText(e.description);
      if (extra) s += ' ' + extra;
    }
    return truncate(s, HUMANLINE_LIMIT);
  }
  if (type === 'result') {
    let s = 'result' + (asText(e.subtype) ? ':' + asText(e.subtype) : '');
    const txt = asText(e.result);
    if (txt) s += ' · ' + truncate(txt, 90);
    const dur = typeof e.duration_ms === 'number' ? e.duration_ms : (typeof e.duration_api_ms === 'number' ? e.duration_api_ms : null);
    if (dur !== null) s += ' · ' + dur + 'ms';
    if (typeof e.total_cost_usd === 'number') s += ' · $' + e.total_cost_usd.toFixed(2);
    return truncate(s, HUMANLINE_LIMIT);
  }
  if (type === 'winkit') {
    const sub = typeof e.event === 'string' ? e.event : '';
    switch (sub) {
      case 'checkpoint':
        return truncate('checkpoint ' + shortSha(e.postSha || e.sha) + ' · ' + scalarOr(e.filesChanged, '?') + ' files +' + scalarOr(e.insertions, '?') + '/−' + scalarOr(e.deletions, '?') + (asText(e.turnId) ? ' · turn ' + asText(e.turnId) : ''), HUMANLINE_LIMIT);
      case 'checkpoint-error':
        return truncate('checkpoint-error: ' + (asText(e.message) || 'snapshot failed'), HUMANLINE_LIMIT);
      case 'error':
      case 'run_start_failed':
        return truncate('error: ' + (asText(e.text) || asText(e.message) || sub), HUMANLINE_LIMIT);
      case 'stderr':
        return truncate('stderr: ' + (asText(e.text) || asText(e.message)), HUMANLINE_LIMIT);
      case 'run:started':
        return truncate('run started ' + asText(e.runId) + (asText(e.turnId) ? ' · turn ' + asText(e.turnId) : '') + (e.detached ? ' · detached' : ''), HUMANLINE_LIMIT);
      case 'exit':
        return 'exit code ' + scalarOr(e.code, '?');
      case 'rollback': {
        const head = asText(e.headSha) || asText(e.targetSha);
        return truncate('rollback' + (head ? ' → ' + shortSha(head) : '') + (scalarOr(e.filesRestored, '') !== '' ? ' · restored ' + e.filesRestored : '') + (scalarOr(e.filesDeleted, '') !== '' ? ' · deleted ' + e.filesDeleted : ''), HUMANLINE_LIMIT);
      }
      case 'vm-idle':
        return truncate('vm idle: ' + asText(e.action), HUMANLINE_LIMIT);
      case 'thermal':
        return truncate('thermal ' + asText(e.direction) + (typeof e.cpus === 'number' ? ' → ' + e.cpus + ' cpu' : ''), HUMANLINE_LIMIT);
      case 'output':
        return truncate(asText(e.text) || asText(e.message), HUMANLINE_LIMIT);
      case 'run:contexts': {
        const parts = ['winkit:run:contexts'];
        if (typeof e.maxContextTokens === 'number') parts.push(e.maxContextTokens + ' tok ctx');
        if (Array.isArray(e.contexts)) parts.push(e.contexts.length + ' contexts');
        if (typeof e.toolSearch === 'string' && e.toolSearch) parts.push('toolSearch ' + e.toolSearch);
        return truncate(parts.join(' · '), HUMANLINE_LIMIT);
      }
      case 'run:policy_applied': {
        const parts = ['winkit:run:policy_applied'];
        if (typeof e.tier === 'string' && e.tier) parts.push('tier ' + e.tier);
        if (isPlainObject(e.hitl) && typeof e.hitl.mode === 'string' && e.hitl.mode) parts.push(e.hitl.mode);
        if (typeof e.fingerprint === 'string' && e.fingerprint) parts.push('fp ' + e.fingerprint);
        return truncate(parts.join(' · '), HUMANLINE_LIMIT);
      }
      case 'run:jit': {
        const parts = ['winkit:run:jit'];
        if (Array.isArray(e.mountedSkills)) parts.push(e.mountedSkills.length + ' skills');
        if (Array.isArray(e.mountedMcp)) parts.push(e.mountedMcp.length + ' mcp mounted');
        if (isPlainObject(e.tokens) && typeof e.tokens.selected === 'number' && typeof e.tokens.naive === 'number') parts.push('toks ' + e.tokens.selected + '/' + e.tokens.naive);
        return truncate(parts.join(' · '), HUMANLINE_LIMIT);
      }
      case 'run:brain_context': {
        const parts = ['winkit:run:brain_context'];
        if (typeof e.used === 'number' && typeof e.budget === 'number') parts.push('used ' + e.used + '/' + e.budget + ' tok');
        if (typeof e.memories === 'number') parts.push(e.memories + ' memories');
        return truncate(parts.join(' · '), HUMANLINE_LIMIT);
      }
      case 'routing_health': {
        const entries = isPlainObject(e.health) ? Object.values(e.health).filter(isPlainObject) : [];
        const errN = entries.filter((x) => x.status === 'error').length;
        return truncate('winkit:routing_health · ' + entries.length + ' providers' + (errN ? ' · ' + errN + ' error' : ''), HUMANLINE_LIMIT);
      }
      case 'approval:flagged':
      case 'approval:pending': {
        const parts = ['winkit:' + sub];
        const tool = asText(e.tool);
        if (tool) parts.push(tool);
        if (asText(e.risk)) parts.push('risk=' + asText(e.risk));
        if (asText(e.mode)) parts.push('mode=' + asText(e.mode));
        return truncate(parts.join(' · '), HUMANLINE_LIMIT);
      }
      case 'loopguard': {
        const parts = ['winkit:loopguard'];
        const tool = asText(e.tool);
        if (tool) parts.push(tool);
        if (typeof e.strikes === 'number') parts.push('strikes ' + e.strikes);
        if (asText(e.action)) parts.push('-> ' + asText(e.action));
        if (Array.isArray(e.reasons) && typeof e.reasons[0] === 'string') parts.push(e.reasons[0]);
        return truncate(parts.join(' · '), HUMANLINE_LIMIT);
      }
      default: {
        const extra = asText(e.message) || asText(e.text) || asText(e.status) || asText(e.action) || asText(e.tool);
        return truncate('winkit' + (sub ? ':' + sub : '') + (extra ? ' ' + extra : ''), HUMANLINE_LIMIT);
      }
    }
  }
  if (type === 'error') return truncate('error: ' + (asText(e.message) || asText(e.text) || errorMessage(e)), HUMANLINE_LIMIT);
  if (type === 'log') return truncate(asText(e.line) || asText(e.message), HUMANLINE_LIMIT);
  if (type === 'ready') return truncate('ready' + (asText(e.action) ? ' (' + asText(e.action) + ')' : '') + (asText(e.gpuBackend) ? ' · gpu ' + asText(e.gpuBackend) : ''), HUMANLINE_LIMIT);
  if (type === 'checkpoint') {
    return truncate('checkpoint ' + shortSha(e.postSha || e.sha) + ' · ' + scalarOr(e.filesChanged, '?') + ' files +' + scalarOr(e.insertions, '?') + '/−' + scalarOr(e.deletions, '?'), HUMANLINE_LIMIT);
  }
  const generic = contentText(e) || asText(e.message) || asText(e.text) || asText(e.line) || asText(e.summary) || asText(e.description);
  if (generic) return truncate(type + ': ' + generic, HUMANLINE_LIMIT);
  return truncate(type + (typeof e.event === 'string' ? ':' + e.event : ''), HUMANLINE_LIMIT);
}

/**
 * Summarize a parsed event list. Tolerates null/non-array/non-object entries.
 * Returns {
 *   count, firstSeq, lastSeq, startT, endT, durationMs (null when no timestamps),
 *   eventCounts: {type: n}, winkitEvents: {subEvent: n} (type==="winkit" only),
 *   checkpoints: [{seq, sha, preSha, filesChanged, insertions, deletions, t}],
 *   errors: [{seq, msg, t, type, event}], toolCalls, toolResults,
 *   gaps: [{from, to, count}] (inclusive missing-seq ranges), duplicateSeqs: [n]
 * }
 */
export function summarize(events) {
  const list = Array.isArray(events) ? events.filter(isPlainObject) : [];
  const eventCounts = {};
  const winkitEvents = {};
  const checkpoints = [];
  const errors = [];
  let toolCalls = 0;
  let toolResults = 0;
  let firstSeq = null, lastSeq = null, startT = null, endT = null;
  const seqCounts = new Map();

  for (const e of list) {
    const type = eventTypeKey(e);
    eventCounts[type] = (eventCounts[type] || 0) + 1;
    if (type === 'winkit' && typeof e.event === 'string' && e.event) {
      winkitEvents[e.event] = (winkitEvents[e.event] || 0) + 1;
    }
    const seq = eventSeq(e);
    if (seq !== null) {
      seqCounts.set(seq, (seqCounts.get(seq) || 0) + 1);
      if (firstSeq === null || seq < firstSeq) firstSeq = seq;
      if (lastSeq === null || seq > lastSeq) lastSeq = seq;
    }
    const t = eventTime(e);
    if (t !== null) {
      if (startT === null || t < startT) startT = t;
      if (endT === null || t > endT) endT = t;
    }
    if (isCheckpointEvent(e)) {
      checkpoints.push({
        seq,
        sha: e.postSha || e.sha || null,
        preSha: e.preSha || null,
        filesChanged: e.filesChanged ?? null,
        insertions: e.insertions ?? null,
        deletions: e.deletions ?? null,
        t
      });
    }
    if (isErrorEvent(e)) {
      errors.push({
        seq,
        msg: errorMessage(e),
        t,
        type,
        event: typeof e.event === 'string' ? e.event : null
      });
    }
    toolCalls += toolUseBlocks(e).length;
    if (type === 'tool_result') toolResults++;
  }

  const duplicateSeqs = [...seqCounts.entries()].filter(([, n]) => n > 1).map(([s]) => s).sort((a, b) => a - b);
  const gaps = [];
  if (seqCounts.size > 1) {
    const sorted = [...seqCounts.keys()].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1], cur = sorted[i];
      if (cur > prev + 1) gaps.push({ from: prev + 1, to: cur - 1, count: cur - prev - 1 });
    }
  }

  return {
    count: list.length,
    firstSeq,
    lastSeq,
    startT,
    endT,
    durationMs: (startT !== null && endT !== null) ? Math.max(0, endT - startT) : null,
    eventCounts,
    winkitEvents,
    checkpoints,
    errors,
    toolCalls,
    toolResults,
    gaps,
    duplicateSeqs
  };
}

/**
 * Filter events. opts:
 *  - types: string | string[] | Set — matched against event type; entries may use
 *    "winkit:checkpoint" syntax to match type+sub-event.
 *  - fromSeq / toSeq: inclusive numeric bounds (events without a numeric seq are
 *    excluded when either bound is given).
 *  - text: case-insensitive substring matched against the event's JSON and its
 *    humanLine (so "checkpoint" or a tool name both find events intuitively).
 * Tolerates null input; never throws.
 */
export function filterEvents(events, opts) {
  const list = Array.isArray(events) ? events.filter(isPlainObject) : [];
  const o = isPlainObject(opts) ? opts : {};

  let typeSet = null;
  if (o.types != null) {
    const raw = o.types instanceof Set ? [...o.types] : (Array.isArray(o.types) ? o.types : [o.types]);
    typeSet = new Set(raw.filter((x) => typeof x === 'string' && x).map((x) => x.toLowerCase()));
    if (!typeSet.size) typeSet = null;
  }
  const fromSeq = (o.fromSeq === undefined || o.fromSeq === null) ? null : toFiniteInt(o.fromSeq);
  const toSeq = (o.toSeq === undefined || o.toSeq === null) ? null : toFiniteInt(o.toSeq);
  const needle = (typeof o.text === 'string' && o.text.trim()) ? o.text.trim().toLowerCase() : null;

  return list.filter((e) => {
    if (typeSet) {
      const type = eventTypeKey(e).toLowerCase();
      const key = (type === 'winkit' && typeof e.event === 'string') ? type + ':' + e.event.toLowerCase() : type;
      if (!typeSet.has(type) && !typeSet.has(key)) return false;
    }
    const seq = eventSeq(e);
    if (fromSeq !== null && (seq === null || seq < fromSeq)) return false;
    if (toSeq !== null && (seq === null || seq > toSeq)) return false;
    if (needle) {
      let hay = '';
      try { hay = JSON.stringify(e).toLowerCase(); } catch { hay = ''; }
      hay += ' ' + humanLine(e).toLowerCase();
      if (hay.indexOf(needle) === -1) return false;
    }
    return true;
  });
}
