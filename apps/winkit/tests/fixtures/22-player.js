/*
 * 22-player.js — WINKIT Journal Replay Theater (classic script: file://-safe, no deps).
 *
 * FONT OF TRUTH: the pure logic below (parseJournal / summarize / filterEvents /
 * humanLine and helpers) is a classic-script mirror of scripts/journal.mjs, because
 * ES-module imports are blocked from file:// pages in browsers. Drift is prevented by a
 * parity test in tests/journal.test.mjs that loads this file in a vm sandbox and
 * deep-compares outputs on shared fixtures. Keep the two in sync.
 *
 * Frame format (public/winkit.mjs RunJournal.append): {...event, seq, t} per NDJSON
 * line in ~/.winkit/runs/<runId>.ndjson — monotonic seq from 1, epoch-ms t.
 *
 * DOM init is guarded so the file can be loaded headlessly (node --check, vm parity).
 * Test seam: globalThis.WinkitPlayerApp = { loadText, buildSampleText, getState, setCursor }.
 */
(function () {
  'use strict';

  /* ══ mirrored pure logic (see 22-journal.mjs — keep in sync) ══ */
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
      var n = /^-?\d+$/.test(v.trim()) ? Number(v.trim()) : NaN;
      if (Number.isFinite(n)) return n;
      var parsed = Date.parse(v);
      return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
  }
  function eventSeq(e) {
    if (!isPlainObject(e)) return null;
    return toFiniteInt(e.seq);
  }
  function eventTime(e) {
    if (!isPlainObject(e)) return null;
    if (e.t !== undefined) { var v1 = toEpochMs(e.t); if (v1 !== null) return v1; }
    if (e.ts !== undefined) { var v2 = toEpochMs(e.ts); if (v2 !== null) return v2; }
    if (e.timestamp !== undefined) { var v3 = toEpochMs(e.timestamp); if (v3 !== null) return v3; }
    return null;
  }
  function eventTypeKey(e) {
    if (!isPlainObject(e)) return 'unknown';
    return (typeof e.type === 'string' && e.type) ? e.type : 'unknown';
  }
  function isCheckpointEvent(e) {
    if (!isPlainObject(e)) return false;
    return e.type === 'checkpoint' || (e.type === 'winkit' && e.event === 'checkpoint');
  }
  function isErrorEvent(e) {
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
      try { var es = JSON.stringify(e.error); if (typeof es === 'string') return es; } catch (err) { /* fall through */ }
    }
    if (e.type === 'tool_result') return 'tool_result failed';
    if (e.type === 'winkit' && e.event === 'exit') return 'exit code ' + String(e.code);
    return (typeof e.event === 'string' && e.event) || eventTypeKey(e);
  }
  function parseJournal(text) {
    var events = [];
    var problems = [];
    var lines = [];
    try {
      if (text === null || text === undefined) return { events: events, problems: problems, lines: lines };
      if (typeof text !== 'string') {
        problems.push({ line: null, level: 'error', reason: 'input is not a string (got ' + typeof text + ')', raw: '' });
        return { events: events, problems: problems, lines: lines };
      }
      var clean = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
      var rawLines = clean.split('\n');
      for (var i = 0; i < rawLines.length; i++) {
        var lineNo = i + 1;
        var raw = rawLines[i];
        if (raw.endsWith('\r')) raw = raw.slice(0, -1);
        if (!raw.trim()) continue;
        var obj;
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
        var seq = eventSeq(obj);
        if (seq === null) {
          problems.push({ line: lineNo, level: 'warning', reason: 'missing or non-numeric seq', raw: raw.slice(0, 200) });
        }
        var type = obj.type;
        if (typeof type !== 'string' || !type) {
          type = 'unknown';
          problems.push({ line: lineNo, level: 'warning', reason: 'missing or non-string type', raw: raw.slice(0, 200) });
        }
        var ev = {};
        Object.keys(obj).forEach(function (k) { ev[k] = obj[k]; });
        ev.seq = seq; ev.t = eventTime(obj); ev.type = type; ev._line = lineNo;
        events.push(ev);
        lines.push(raw);
      }
    } catch (err) {
      problems.push({ line: null, level: 'error', reason: 'parser failure: ' + (err && err.message ? err.message : String(err)), raw: '' });
    }
    return { events: events, problems: problems, lines: lines };
  }
  function toolUseBlocks(e) {
    if (!isPlainObject(e)) return [];
    if (e.type === 'tool_use') return [e];
    var content = (e.message && Array.isArray(e.message.content)) ? e.message.content : (Array.isArray(e.content) ? e.content : []);
    return content.filter(function (b) { return isPlainObject(b) && b.type === 'tool_use'; });
  }
  function asText(v) {
    if (typeof v === 'string') return v;
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    return '';
  }
  function collectBlocks(e) {
    var out = [];
    function push(c, depth) {
      if (depth > 8 || c === null || c === undefined) return;
      if (typeof c === 'string') { if (c) out.push(c); return; }
      if (typeof c === 'number' || typeof c === 'boolean') { out.push(String(c)); return; }
      if (Array.isArray(c)) { c.forEach(function (x) { push(x, depth + 1); }); return; }
      if (isPlainObject(c)) out.push(c);
    }
    if (typeof e.message === 'string') push(e.message, 0);
    else if (isPlainObject(e.message)) push(e.message.content, 0);
    if (e.content !== undefined) push(e.content, 0);
    return out;
  }
  function blockText(b, depth) {
    depth = depth || 0;
    if (depth > 8) return '';
    if (typeof b === 'string') return b;
    if (!isPlainObject(b)) return '';
    if (typeof b.text === 'string') return b.text;
    if (typeof b.content === 'string') return b.content;
    if (Array.isArray(b.content)) return b.content.map(function (x) { return blockText(x, depth + 1); }).filter(Boolean).join(' ');
    return '';
  }
  function contentText(e) {
    return collectBlocks(e).map(function (b) { return blockText(b); }).filter(Boolean).join(' ');
  }
  function thinkingText(e) {
    return collectBlocks(e)
      .filter(function (b) { return isPlainObject(b) && b.type === 'thinking'; })
      .map(function (b) { return truncate(asText(b.thinking) || asText(b.text), 60); })
      .filter(Boolean)
      .join(' ');
  }
  function blockSummary(b, depth) {
    depth = depth || 0;
    if (depth > 8) return '';
    if (typeof b === 'string') return b;
    if (typeof b === 'number' || typeof b === 'boolean') return String(b);
    if (Array.isArray(b)) return b.map(function (x) { return blockSummary(x, depth + 1); }).filter(Boolean).join(' ');
    if (!isPlainObject(b)) return '';
    switch (b.type) {
      case 'text': return asText(b.text);
      case 'thinking': return truncate('💭 ' + (asText(b.thinking) || asText(b.text)), 80);
      case 'tool_use': return '⚙ ' + (asText(b.name) || 'tool') + describeInput(b.input);
      case 'tool_result': {
        var failed = b.is_error === true || b.isError === true;
        var preview = blockText(b);
        if (!preview && Array.isArray(b.content)) {
          var refs = b.content.filter(function (x) { return isPlainObject(x) && x.type === 'tool_reference'; }).map(function (x) { return asText(x.tool_name); }).filter(Boolean);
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
    var keys = ['path', 'file_path', 'filePath', 'command', 'pattern', 'url', 'query'];
    for (var i = 0; i < keys.length; i++) {
      if (typeof input[keys[i]] === 'string' && input[keys[i]]) return ' ' + truncate(input[keys[i]], 60);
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
  var HUMANLINE_LIMIT = 180;
  function humanLine(e) {
    if (!isPlainObject(e)) return '';
    try {
      return humanLineInner(e);
    } catch (err) {
      return truncate(typeof e.type === 'string' && e.type ? e.type : 'unknown', HUMANLINE_LIMIT);
    }
  }
  function humanLineInner(e) {
    var type = eventTypeKey(e);
    if (type === 'assistant') {
      var text = truncate(contentText(e), 140);
      var think = thinkingText(e);
      var head = [text, think ? '💭 ' + think : ''].filter(Boolean).join(' · ');
      var tools = toolUseBlocks(e).map(function (b) { return asText(b.name) || '(unnamed)'; });
      var toolPart = tools.length ? (head ? ' · ' : '') + '⚙ ' + tools.join(', ') : '';
      return truncate(head + toolPart, HUMANLINE_LIMIT) || '(assistant)';
    }
    if (type === 'tool_use') {
      return truncate('tool_use ' + (asText(e.name) || '(unnamed)') + describeInput(e.input), HUMANLINE_LIMIT);
    }
    if (type === 'tool_result') {
      var failed = e.is_error === true || e.isError === true;
      var id = asText(e.toolUseId) || asText(e.tool_use_id) || asText(e.tool_useId);
      var rtext = truncate(contentText(e) || asText(e.text), 110);
      return truncate('tool_result' + (id ? ' ' + id : '') + (failed ? ' FAILED' : ' ok') + (rtext ? ' — ' + rtext : ''), HUMANLINE_LIMIT);
    }
    if (type === 'user') {
      var parts = collectBlocks(e).map(function (b) { return blockSummary(b); }).map(function (s) { return s.trim(); }).filter(Boolean);
      return truncate(parts.join(' · '), HUMANLINE_LIMIT) || 'user';
    }
    if (type === 'system') {
      var ssub = asText(e.subtype);
      var s = 'system' + (ssub ? ':' + ssub : '');
      if (ssub === 'api_retry') {
        var errTxt = asText(e.error) || (isPlainObject(e.error) ? asText(e.error.message) : '');
        if (errTxt) s += ' ' + errTxt;
        var st = scalarOr(e.error_status, '');
        if (st !== '') s += ' (' + st + ')';
        if (typeof e.attempt === 'number') s += ' attempt ' + e.attempt + (typeof e.max_retries === 'number' ? '/' + e.max_retries : '');
        if (typeof e.retry_delay_ms === 'number') s += ' · retry in ' + e.retry_delay_ms + 'ms';
      } else if (ssub === 'init') {
        if (Array.isArray(e.tools)) s += ' · ' + e.tools.length + ' tools';
        if (typeof e.cwd === 'string' && e.cwd) s += ' · ' + e.cwd;
        if (typeof e.model === 'string' && e.model) s += ' · ' + e.model;
      } else if (ssub === 'task_started') {
        s += ' ' + (asText(e.task_type) ? asText(e.task_type) + ': ' : '') + asText(e.description);
      } else if (ssub === 'task_notification') {
        s += ' ' + (asText(e.status) || '') + (asText(e.summary) ? ': ' + asText(e.summary) : '');
      } else {
        var extraSys = asText(e.error) || asText(e.message) || asText(e.text) || asText(e.summary) || asText(e.description);
        if (extraSys) s += ' ' + extraSys;
      }
      return truncate(s, HUMANLINE_LIMIT);
    }
    if (type === 'result') {
      var rs = 'result' + (asText(e.subtype) ? ':' + asText(e.subtype) : '');
      var rtxt = asText(e.result);
      if (rtxt) rs += ' · ' + truncate(rtxt, 90);
      var dur = typeof e.duration_ms === 'number' ? e.duration_ms : (typeof e.duration_api_ms === 'number' ? e.duration_api_ms : null);
      if (dur !== null) rs += ' · ' + dur + 'ms';
      if (typeof e.total_cost_usd === 'number') rs += ' · $' + e.total_cost_usd.toFixed(2);
      return truncate(rs, HUMANLINE_LIMIT);
    }
    if (type === 'winkit') {
      var sub = typeof e.event === 'string' ? e.event : '';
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
          var head2 = asText(e.headSha) || asText(e.targetSha);
          return truncate('rollback' + (head2 ? ' → ' + shortSha(head2) : '') + (scalarOr(e.filesRestored, '') !== '' ? ' · restored ' + e.filesRestored : '') + (scalarOr(e.filesDeleted, '') !== '' ? ' · deleted ' + e.filesDeleted : ''), HUMANLINE_LIMIT);
        }
        case 'vm-idle':
          return truncate('vm idle: ' + asText(e.action), HUMANLINE_LIMIT);
        case 'thermal':
          return truncate('thermal ' + asText(e.direction) + (typeof e.cpus === 'number' ? ' → ' + e.cpus + ' cpu' : ''), HUMANLINE_LIMIT);
        case 'output':
          return truncate(asText(e.text) || asText(e.message), HUMANLINE_LIMIT);
        case 'run:contexts': {
          var partsC = ['winkit:run:contexts'];
          if (typeof e.maxContextTokens === 'number') partsC.push(e.maxContextTokens + ' tok ctx');
          if (Array.isArray(e.contexts)) partsC.push(e.contexts.length + ' contexts');
          if (typeof e.toolSearch === 'string' && e.toolSearch) partsC.push('toolSearch ' + e.toolSearch);
          return truncate(partsC.join(' · '), HUMANLINE_LIMIT);
        }
        case 'run:policy_applied': {
          var partsP = ['winkit:run:policy_applied'];
          if (typeof e.tier === 'string' && e.tier) partsP.push('tier ' + e.tier);
          if (isPlainObject(e.hitl) && typeof e.hitl.mode === 'string' && e.hitl.mode) partsP.push(e.hitl.mode);
          if (typeof e.fingerprint === 'string' && e.fingerprint) partsP.push('fp ' + e.fingerprint);
          return truncate(partsP.join(' · '), HUMANLINE_LIMIT);
        }
        case 'run:jit': {
          var partsJ = ['winkit:run:jit'];
          if (Array.isArray(e.mountedSkills)) partsJ.push(e.mountedSkills.length + ' skills');
          if (Array.isArray(e.mountedMcp)) partsJ.push(e.mountedMcp.length + ' mcp mounted');
          if (isPlainObject(e.tokens) && typeof e.tokens.selected === 'number' && typeof e.tokens.naive === 'number') partsJ.push('toks ' + e.tokens.selected + '/' + e.tokens.naive);
          return truncate(partsJ.join(' · '), HUMANLINE_LIMIT);
        }
        case 'run:brain_context': {
          var partsB = ['winkit:run:brain_context'];
          if (typeof e.used === 'number' && typeof e.budget === 'number') partsB.push('used ' + e.used + '/' + e.budget + ' tok');
          if (typeof e.memories === 'number') partsB.push(e.memories + ' memories');
          return truncate(partsB.join(' · '), HUMANLINE_LIMIT);
        }
        case 'routing_health': {
          var entries = isPlainObject(e.health) ? Object.values(e.health).filter(isPlainObject) : [];
          var errN = entries.filter(function (x) { return x.status === 'error'; }).length;
          return truncate('winkit:routing_health · ' + entries.length + ' providers' + (errN ? ' · ' + errN + ' error' : ''), HUMANLINE_LIMIT);
        }
        case 'approval:flagged':
        case 'approval:pending': {
          var partsA = ['winkit:' + sub];
          var toolA = asText(e.tool);
          if (toolA) partsA.push(toolA);
          if (asText(e.risk)) partsA.push('risk=' + asText(e.risk));
          if (asText(e.mode)) partsA.push('mode=' + asText(e.mode));
          return truncate(partsA.join(' · '), HUMANLINE_LIMIT);
        }
        case 'loopguard': {
          var partsL = ['winkit:loopguard'];
          var toolL = asText(e.tool);
          if (toolL) partsL.push(toolL);
          if (typeof e.strikes === 'number') partsL.push('strikes ' + e.strikes);
          if (asText(e.action)) partsL.push('-> ' + asText(e.action));
          if (Array.isArray(e.reasons) && typeof e.reasons[0] === 'string') partsL.push(e.reasons[0]);
          return truncate(partsL.join(' · '), HUMANLINE_LIMIT);
        }
        default: {
          var extraW = asText(e.message) || asText(e.text) || asText(e.status) || asText(e.action) || asText(e.tool);
          return truncate('winkit' + (sub ? ':' + sub : '') + (extraW ? ' ' + extraW : ''), HUMANLINE_LIMIT);
        }
      }
    }
    if (type === 'error') return truncate('error: ' + (asText(e.message) || asText(e.text) || errorMessage(e)), HUMANLINE_LIMIT);
    if (type === 'log') return truncate(asText(e.line) || asText(e.message), HUMANLINE_LIMIT);
    if (type === 'ready') return truncate('ready' + (asText(e.action) ? ' (' + asText(e.action) + ')' : '') + (asText(e.gpuBackend) ? ' · gpu ' + asText(e.gpuBackend) : ''), HUMANLINE_LIMIT);
    if (type === 'checkpoint') {
      return truncate('checkpoint ' + shortSha(e.postSha || e.sha) + ' · ' + scalarOr(e.filesChanged, '?') + ' files +' + scalarOr(e.insertions, '?') + '/−' + scalarOr(e.deletions, '?'), HUMANLINE_LIMIT);
    }
    var generic = contentText(e) || asText(e.message) || asText(e.text) || asText(e.line) || asText(e.summary) || asText(e.description);
    if (generic) return truncate(type + ': ' + generic, HUMANLINE_LIMIT);
    return truncate(type + (typeof e.event === 'string' ? ':' + e.event : ''), HUMANLINE_LIMIT);
  }
  function summarize(events) {
    var list = Array.isArray(events) ? events.filter(isPlainObject) : [];
    var eventCounts = {};
    var winkitEvents = {};
    var checkpoints = [];
    var errors = [];
    var toolCalls = 0;
    var toolResults = 0;
    var firstSeq = null, lastSeq = null, startT = null, endT = null;
    var seqCounts = new Map();
    list.forEach(function (e) {
      var type = eventTypeKey(e);
      eventCounts[type] = (eventCounts[type] || 0) + 1;
      if (type === 'winkit' && typeof e.event === 'string' && e.event) {
        winkitEvents[e.event] = (winkitEvents[e.event] || 0) + 1;
      }
      var seq = eventSeq(e);
      if (seq !== null) {
        seqCounts.set(seq, (seqCounts.get(seq) || 0) + 1);
        if (firstSeq === null || seq < firstSeq) firstSeq = seq;
        if (lastSeq === null || seq > lastSeq) lastSeq = seq;
      }
      var t = eventTime(e);
      if (t !== null) {
        if (startT === null || t < startT) startT = t;
        if (endT === null || t > endT) endT = t;
      }
      if (isCheckpointEvent(e)) {
        checkpoints.push({
          seq: seq,
          sha: e.postSha || e.sha || null,
          preSha: e.preSha || null,
          filesChanged: e.filesChanged != null ? e.filesChanged : null,
          insertions: e.insertions != null ? e.insertions : null,
          deletions: e.deletions != null ? e.deletions : null,
          t: t
        });
      }
      if (isErrorEvent(e)) {
        errors.push({
          seq: seq,
          msg: errorMessage(e),
          t: t,
          type: type,
          event: typeof e.event === 'string' ? e.event : null
        });
      }
      toolCalls += toolUseBlocks(e).length;
      if (type === 'tool_result') toolResults++;
    });
    var duplicateSeqs = Array.from(seqCounts.entries()).filter(function (pair) { return pair[1] > 1; }).map(function (pair) { return pair[0]; }).sort(function (a, b) { return a - b; });
    var gaps = [];
    if (seqCounts.size > 1) {
      var sorted = Array.from(seqCounts.keys()).sort(function (a, b) { return a - b; });
      for (var i = 1; i < sorted.length; i++) {
        var prev = sorted[i - 1], cur = sorted[i];
        if (cur > prev + 1) gaps.push({ from: prev + 1, to: cur - 1, count: cur - prev - 1 });
      }
    }
    return {
      count: list.length,
      firstSeq: firstSeq,
      lastSeq: lastSeq,
      startT: startT,
      endT: endT,
      durationMs: (startT !== null && endT !== null) ? Math.max(0, endT - startT) : null,
      eventCounts: eventCounts,
      winkitEvents: winkitEvents,
      checkpoints: checkpoints,
      errors: errors,
      toolCalls: toolCalls,
      toolResults: toolResults,
      gaps: gaps,
      duplicateSeqs: duplicateSeqs
    };
  }
  function filterEvents(events, opts) {
    var list = Array.isArray(events) ? events.filter(isPlainObject) : [];
    var o = isPlainObject(opts) ? opts : {};
    var typeSet = null;
    if (o.types != null) {
      var raw = (o.types instanceof Set) ? Array.from(o.types) : (Array.isArray(o.types) ? o.types : [o.types]);
      typeSet = new Set(raw.filter(function (x) { return typeof x === 'string' && x; }).map(function (x) { return x.toLowerCase(); }));
      if (!typeSet.size) typeSet = null;
    }
    var fromSeq = (o.fromSeq === undefined || o.fromSeq === null) ? null : toFiniteInt(o.fromSeq);
    var toSeq = (o.toSeq === undefined || o.toSeq === null) ? null : toFiniteInt(o.toSeq);
    var needle = (typeof o.text === 'string' && o.text.trim()) ? o.text.trim().toLowerCase() : null;
    return list.filter(function (e) {
      if (typeSet) {
        var type = eventTypeKey(e).toLowerCase();
        var key = (type === 'winkit' && typeof e.event === 'string') ? type + ':' + e.event.toLowerCase() : type;
        if (!typeSet.has(type) && !typeSet.has(key)) return false;
      }
      var seq = eventSeq(e);
      if (fromSeq !== null && (seq === null || seq < fromSeq)) return false;
      if (toSeq !== null && (seq === null || seq > toSeq)) return false;
      if (needle) {
        var hay = '';
        try { hay = JSON.stringify(e).toLowerCase(); } catch (err) { hay = ''; }
        hay += ' ' + humanLine(e).toLowerCase();
        if (hay.indexOf(needle) === -1) return false;
      }
      return true;
    });
  }

  globalThis.WinkitJournal22 = {
    parseJournal: parseJournal, summarize: summarize, filterEvents: filterEvents,
    humanLine: humanLine, isErrorEvent: isErrorEvent, isCheckpointEvent: isCheckpointEvent,
    eventSeq: eventSeq, eventTime: eventTime, eventTypeKey: eventTypeKey
  };

  /* ══ built-in sample run (real shapes; deliberate gap + 1 tool error) ══ */
  var SAMPLE_BASE_T = Date.UTC(2026, 11, 15, 9, 0, 0);
  var SAMPLE_OFFSETS = [0, 400, 900, 1600, 2300, 3100, 3900, 4600, 5400, 6400, 7300, 8200, 9100, 10300, 11800, 12600, 14200, 15100, 16800, 17900, 19000, 19800, 20600];
  var SHA_A = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4';
  var SHA_B = 'b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5';
  var SHA_C = 'c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f6';
  function assistantText(text) {
    return { type: 'assistant', message: { id: 'msg_sample_' + text.length, content: [{ type: 'text', text: text }] } };
  }
  function assistantTools(blocks) {
    return { type: 'assistant', message: { content: blocks.map(function (b) { return { type: 'tool_use', id: b[0], name: b[1], input: b[2] }; }) } };
  }
  function toolResult(id, text, isError) {
    var r = { type: 'tool_result', toolUseId: id, content: [{ type: 'text', text: text }] };
    if (isError) r.is_error = true;
    return r;
  }
  function buildSampleFrames() {
    var specs = [
      { type: 'winkit', event: 'run:started', runId: 'run-9f31c2a7', turnId: 'turn-01', detached: true },
      { type: 'winkit', event: 'run:policy_applied', tier: 'guarded', fingerprint: 'fp-8f31c2', hitl: { mode: 'guarded', checkpointBeforeWrite: true } },
      assistantText('Planning the pass: read the daemon route table, then wire the dashboard cards to daemonState().'),
      assistantTools([['tu1', 'Read', { path: 'public/winkit.mjs' }]]),
      toolResult('tu1', 'RunJournal.append: frame = {...event, seq: ++seq, t: Date.now()} …'),
      assistantTools([['tu2', 'Grep', { pattern: 'function daemonState' }]]),
      toolResult('tu2', '12633: function daemonState(w) { … vm, running, activeRunId, idle … }'),
      { type: 'winkit', event: 'stderr', text: 'routing config ignored: legacy flag dropped (pool preset defaulting)' },
      assistantText('daemonState exposes vm, activeRunId and idle.idleMs — enough to drive every card. Editing Telemetry next.'),
      assistantTools([['tu3', 'Edit', { path: 'src/components/Telemetry.tsx' }]]),
      toolResult('tu3', 'ok — 1 file edited, +38 −6'),
      { type: 'winkit', event: 'checkpoint', turnId: 'turn-01', preSha: SHA_A, postSha: SHA_B, filesChanged: 2, insertions: 84, deletions: 12 },
      assistantText('Checkpoint landed. Now running the build to verify the Telemetry change compiles.'),
      assistantTools([['tu4', 'Bash', { command: 'npm run build' }]]),
      toolResult('tu4', 'FAIL src/foo.test.mjs — expected HTTP 200, got 500 (preview proxy ticket expired)', true),
      assistantText('Build route failed on an expired preview ticket. Reading the proxy handler before touching anything else.'),
      assistantTools([['tu5', 'Read', { path: 'src/lib/previewProxy.ts' }]]),
      toolResult('tu5', 'previewTickets.issue(workspaceId, port) … 30s TTL … consumed on WS upgrade'),
      assistantTools([['tu6', 'Edit', { path: 'src/lib/previewProxy.ts' }]]),
      toolResult('tu6', 'ok — ticket TTL refresh added, +21 −3'),
      { type: 'winkit', event: 'checkpoint', turnId: 'turn-02', preSha: SHA_B, postSha: SHA_C, filesChanged: 4, insertions: 131, deletions: 19 },
      assistantText('Second checkpoint verified. Wrapping up: dashboard feed, journal tail, and checkpoint summary are all consistent.'),
      { type: 'winkit', event: 'exit', code: 0 }
    ];
    var seq = 0;
    return specs.map(function (spec, i) {
      seq++;
      if (seq === 17) seq = 19; // deliberate gap: seq 17–18 missing from this sample
      var frame = {};
      Object.keys(spec).forEach(function (k) { frame[k] = spec[k]; });
      frame.seq = seq;
      frame.t = SAMPLE_BASE_T + SAMPLE_OFFSETS[i];
      return frame;
    });
  }
  function buildSampleText() {
    return buildSampleFrames().map(function (f) { return JSON.stringify(f); }).join('\n') + '\n';
  }
  var SAMPLE_NAME = 'sample-run-9f31c2a7.ndjson (built-in)';

  /* ══ player app (browser only) ══ */
  function $(id) { return document.getElementById(id); }
  var reducedMotion = false;
  try {
    reducedMotion = !!(globalThis.matchMedia && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch (e) { reducedMotion = false; }

  var app = {
    name: '',
    events: [],
    rawLines: [],
    problems: [],
    summary: null,
    visible: [],
    cursor: 0,
    playing: false,
    playTimer: null,
    speed: 1,
    view: 'human',
    typeFilter: new Set(),
    search: ''
  };

  function fmtDuration(ms) {
    if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
    var s = ms / 1000;
    if (s < 60) return s.toFixed(s < 10 ? 1 : 0) + 's';
    var m = Math.floor(s / 60);
    return m + 'm ' + pad2(Math.floor(s % 60)) + 's';
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function fmtClockIso(t) {
    if (t === null || t === undefined) return '—';
    try { return new Date(t).toISOString(); } catch (e) { return '—'; }
  }
  function fmtRel(ms) {
    if (ms === null || ms === undefined) return '—';
    return '+' + (ms / 1000).toFixed(1) + 's';
  }
  function announce(msg) {
    var el = $('liveAnnouncer');
    if (!el) return;
    el.textContent = '';
    setTimeout(function () { el.textContent = msg; }, 40);
  }
  function stripPrivate(e) {
    var out = {};
    Object.keys(e).forEach(function (k) { if (k.charAt(0) !== '_') out[k] = e[k]; });
    return out;
  }
  function rawLineFor(e) {
    if (typeof e._line === 'number' && app.rawLines[e._line - 1]) return app.rawLines[e._line - 1];
    return JSON.stringify(stripPrivate(e));
  }

  function computeVisible(keepEvent) {
    var types = app.typeFilter.size ? Array.from(app.typeFilter) : null;
    app.visible = filterEvents(app.events, { types: types, text: app.search || null });
    if (keepEvent) {
      var idx = app.visible.indexOf(keepEvent);
      if (idx >= 0) { app.cursor = idx; return; }
    }
    if (app.cursor > app.visible.length - 1) app.cursor = Math.max(0, app.visible.length - 1);
  }

  function renderStats() {
    var s = app.summary;
    if (!s) return;
    $('statDuration').textContent = fmtDuration(s.durationMs);
    $('statDurationSub').textContent = s.startT !== null ? fmtClockIso(s.startT).slice(11, 19) + ' → ' + fmtClockIso(s.endT).slice(11, 19) : 'no timestamps';
    $('statEvents').textContent = String(s.count);
    $('statEventsSub').textContent = (s.firstSeq !== null ? 'seq ' + s.firstSeq + '–' + s.lastSeq : 'no seqs') + (s.duplicateSeqs.length ? ' · dup seq ' + s.duplicateSeqs.join(', ') : '');
    $('statTools').textContent = String(s.toolCalls);
    $('statToolsSub').textContent = s.toolResults + ' tool_result' + (s.toolResults === 1 ? '' : 's');
    $('statCkpts').textContent = String(s.checkpoints.length);
    $('statCkptsSub').textContent = s.checkpoints.length ? 'latest ' + shortSha(s.checkpoints[s.checkpoints.length - 1].sha) : 'none';

    var errBtn = $('statErrorsBtn');
    $('statErrors').textContent = String(s.errors.length);
    $('statErrorsHint').textContent = s.errors.length ? ('jump to first error · seq ' + (s.errors[0].seq == null ? '?' : s.errors[0].seq)) : 'no errors';
    errBtn.classList.toggle('bad', s.errors.length > 0);
    errBtn.setAttribute('aria-disabled', s.errors.length ? 'false' : 'true');

    var gapBtn = $('statGapsBtn');
    var missing = s.gaps.reduce(function (a, g) { return a + g.count; }, 0);
    $('statGaps').textContent = String(s.gaps.length);
    $('statGapsHint').textContent = s.gaps.length
      ? s.gaps.map(function (g) { return 'seq ' + g.from + '–' + g.to; }).join(', ') + ' missing (' + missing + ')'
      : 'sequence complete';
    gapBtn.classList.toggle('warn', s.gaps.length > 0);
    gapBtn.setAttribute('aria-disabled', s.gaps.length ? 'false' : 'true');
    $('statGaps').parentNode.classList.toggle('warn', s.gaps.length > 0);
  }

  function renderProblems() {
    var banner = $('problemsBanner');
    var errs = app.problems.filter(function (p) { return p.level === 'error'; });
    var warns = app.problems.filter(function (p) { return p.level === 'warning'; });
    if (!app.problems.length) { banner.hidden = true; banner.textContent = ''; return; }
    banner.hidden = false;
    banner.classList.toggle('err', errs.length > 0);
    var parts = [];
    if (errs.length) parts.push(errs.length + ' malformed line' + (errs.length === 1 ? '' : 's') + ' skipped (lines ' + errs.map(function (p) { return p.line == null ? '?' : p.line; }).join(', ') + ')');
    if (warns.length) parts.push(warns.length + ' warning' + (warns.length === 1 ? '' : 's') + ' (missing seq/type — events kept)');
    banner.textContent = '⚠ Parser report: ' + parts.join(' · ') + ' — bad lines never abort playback.';
  }

  function renderChips() {
    var box = $('typeChips');
    box.textContent = '';
    var counts = app.summary ? app.summary.eventCounts : {};
    var types = Object.keys(counts).sort(function (a, b) {
      return (counts[b] - counts[a]) || (a < b ? -1 : 1);
    });
    function chip(label, pressed, onClick, ariaLabel, typeKey) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'fchip';
      b.dataset.type = typeKey;
      b.setAttribute('aria-pressed', pressed ? 'true' : 'false');
      if (ariaLabel) b.setAttribute('aria-label', ariaLabel);
      b.textContent = label;
      b.addEventListener('click', onClick);
      box.appendChild(b);
      return b;
    }
    chip('All · ' + app.events.length, app.typeFilter.size === 0, function () {
      app.typeFilter.clear();
      refreshAfterFilter(null);
    }, 'Show all event types', '__all__');
    types.forEach(function (t) {
      chip(t + ' · ' + counts[t], app.typeFilter.has(t), function () {
        if (app.typeFilter.has(t)) app.typeFilter.delete(t); else app.typeFilter.add(t);
        refreshAfterFilter(null);
      }, 'Filter by type ' + t, t);
    });
  }

  // Update pressed states in place — never rebuild chip DOM under keyboard focus.
  function syncChips() {
    var box = $('typeChips');
    if (!box) return;
    Array.prototype.forEach.call(box.children, function (b) {
      var pressed = b.dataset.type === '__all__'
        ? app.typeFilter.size === 0
        : app.typeFilter.has(b.dataset.type);
      b.setAttribute('aria-pressed', pressed ? 'true' : 'false');
    });
  }

  function pillInfo(e) {
    var type = eventTypeKey(e);
    var label = type;
    var cls = 'tpill ' + type;
    if (type === 'winkit' && typeof e.event === 'string') label = 'winkit:' + e.event;
    if (type === 'tool_result' && (e.is_error === true || e.isError === true)) cls += ' failed';
    return { label: label, cls: cls };
  }

  function rebuildList() {
    var list = $('eventList');
    list.textContent = '';
    app.visible.forEach(function (e, idx) {
      var li = document.createElement('li');
      var row = document.createElement('button');
      row.type = 'button';
      row.className = 'evrow' + (app.view === 'raw' ? ' raw' : '');
      row.dataset.index = String(idx);
      row.setAttribute('aria-label', 'Event ' + (idx + 1) + ', seq ' + (e.seq == null ? 'unknown' : e.seq) + ', ' + eventTypeKey(e));

      var seqEl = document.createElement('span');
      seqEl.className = 'seq';
      seqEl.textContent = e.seq == null ? 'seq —' : '#' + e.seq;

      var body = document.createElement('span');
      body.className = 'body';
      var tline = document.createElement('span');
      tline.className = 'tline';
      tline.textContent = app.view === 'raw' ? rawLineFor(e) : humanLine(e);
      body.appendChild(tline);

      var pill = pillInfo(e);
      var pillEl = document.createElement('span');
      pillEl.className = pill.cls;
      pillEl.textContent = pill.label;

      row.appendChild(seqEl);
      row.appendChild(body);
      row.appendChild(pillEl);
      row.addEventListener('click', function () { setCursor(idx, false); });
      li.appendChild(row);
      list.appendChild(li);
    });
    $('listEmpty').hidden = app.visible.length !== 0;
    $('listCount').textContent = app.visible.length + ' of ' + app.events.length + ' events shown';
    renderMarkers();
  }

  function renderMarkers() {
    var box = $('markers');
    box.textContent = '';
    var n = app.visible.length;
    if (n < 2) return;
    app.visible.forEach(function (e, idx) {
      var isCkpt = isCheckpointEvent(e);
      var isErr = isErrorEvent(e);
      if (!isCkpt && !isErr) return;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'marker' + (isErr && !isCkpt ? ' error' : '');
      btn.style.left = (idx / (n - 1) * 100) + '%';
      var inner = document.createElement('span');
      if (isCkpt) {
        inner.className = 'diamond';
        btn.setAttribute('aria-label', 'Jump to checkpoint at seq ' + (e.seq == null ? '?' : e.seq) + ', sha ' + shortSha(e.postSha || e.sha));
        btn.title = 'Checkpoint seq ' + (e.seq == null ? '?' : e.seq);
      } else {
        inner.className = 'dotm';
        btn.setAttribute('aria-label', 'Jump to error at seq ' + (e.seq == null ? '?' : e.seq));
        btn.title = 'Error seq ' + (e.seq == null ? '?' : e.seq);
      }
      btn.appendChild(inner);
      btn.addEventListener('click', function () { setCursor(idx, true); });
      box.appendChild(btn);
    });
  }

  var EMPTY_SUMMARY = null;
  function currentEvent() {
    return app.visible.length ? app.visible[clampCursor()] : null;
  }
  function clampCursor() {
    if (!app.visible.length) return 0;
    return clamp(app.cursor, 0, app.visible.length - 1);
  }
  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  function renderCursor(scroll) {
    var idx = clampCursor();
    app.cursor = idx;
    var e = currentEvent();
    var scrub = $('scrubber');
    scrub.max = String(Math.max(0, app.visible.length - 1));
    scrub.value = String(idx);
    scrub.disabled = app.visible.length === 0;
    $('playBtn').disabled = app.visible.length === 0;
    $('stepBackBtn').disabled = idx <= 0;
    $('stepFwdBtn').disabled = idx >= app.visible.length - 1;

    Array.prototype.forEach.call($('eventList').children, function (li, i) {
      var row = li.firstChild;
      if (row) row.classList.toggle('cursor', i === idx);
    });

    if (!e) {
      $('readout').textContent = 'no events';
      $('detailKind').textContent = '';
      $('detailMeta').textContent = '—';
      $('detailHuman').textContent = 'No event selected — the current filter matches nothing.';
      $('detailJson').textContent = '{}';
      scrub.setAttribute('aria-valuetext', 'No events');
      return;
    }

    $('readout').textContent = (idx + 1) + ' / ' + app.visible.length + ' · seq ' + (e.seq == null ? '—' : e.seq);
    var pill = pillInfo(e);
    $('detailKind').textContent = pill.label;
    var rel = (app.summary && app.summary.startT !== null && e.t !== null) ? fmtRel(e.t - app.summary.startT) : '—';
    $('detailMeta').textContent =
      'seq ' + (e.seq == null ? '—' : e.seq) +
      ' · ' + fmtClockIso(e.t) +
      ' · ' + rel +
      ' · line ' + (e._line == null ? '—' : e._line);
    $('detailHuman').textContent = humanLine(e);
    $('detailJson').textContent = JSON.stringify(stripPrivate(e), null, 2);
    scrub.setAttribute('aria-valuetext',
      'Event ' + (idx + 1) + ' of ' + app.visible.length + ', seq ' + (e.seq == null ? 'unknown' : e.seq) + ', ' + pill.label);
    syncPlayBtn();

    if (scroll) {
      var li = $('eventList').children[idx];
      if (li) li.scrollIntoView({ block: 'nearest', behavior: reducedMotion ? 'auto' : 'smooth' });
    }
  }

  function setCursor(idx, announceJump) {
    if (!app.visible.length) return;
    app.cursor = clamp(idx, 0, app.visible.length - 1);
    renderCursor(true);
    if (announceJump) {
      var e = currentEvent();
      if (e) announce('Jumped to event ' + (app.cursor + 1) + ' of ' + app.visible.length + ', seq ' + (e.seq == null ? 'unknown' : e.seq) + ', ' + humanLine(e));
    }
  }

  function refreshAfterFilter(keepEvent) {
    var keep = keepEvent || currentEvent();
    computeVisible(keep);
    syncChips();
    rebuildList();
    renderCursor(true);
  }

  /* ── transport ─────────────────────────────────────────── */
  function syncPlayBtn() {
    var b = $('playBtn');
    if (app.playing) {
      b.textContent = '❚❚ Pause';
      b.setAttribute('aria-label', 'Pause playback');
      b.setAttribute('aria-pressed', 'true');
    } else {
      var atEnd = app.visible.length > 0 && app.cursor >= app.visible.length - 1;
      b.textContent = atEnd ? '↺ Replay' : '▶ Play';
      b.setAttribute('aria-label', atEnd ? 'Replay from the start' : 'Play');
      b.setAttribute('aria-pressed', 'false');
    }
  }
  function stopPlayback() {
    app.playing = false;
    if (app.playTimer) { clearInterval(app.playTimer); app.playTimer = null; }
    syncPlayBtn();
  }
  function startPlayback() {
    if (!app.visible.length) return;
    if (app.cursor >= app.visible.length - 1) app.cursor = 0;
    app.playing = true;
    if (app.playTimer) clearInterval(app.playTimer);
    var delay = Math.max(60, Math.round(1000 / app.speed));
    app.playTimer = setInterval(function () {
      if (app.cursor >= app.visible.length - 1) { stopPlayback(); renderCursor(false); return; }
      app.cursor++;
      renderCursor(true);
      syncPlayBtn();
    }, delay);
    syncPlayBtn();
    renderCursor(true);
  }
  function togglePlay() {
    if (app.playing) { stopPlayback(); announce('Playback paused at event ' + (app.cursor + 1) + '.'); }
    else startPlayback();
  }

  /* ── jump helpers (stats buttons) ──────────────────────── */
  function clearFilters() {
    app.typeFilter.clear();
    app.search = '';
    $('searchInput').value = '';
  }
  function jumpToEventObject(target, what) {
    clearFilters();
    computeVisible(null);
    var idx = app.visible.indexOf(target);
    if (idx < 0) { announce(what + ' is not in the current journal.'); return; }
    syncChips();
    rebuildList();
    stopPlayback();
    setCursor(idx, false);
    syncPlayBtn();
    announce(what + ' — event ' + (idx + 1) + ' of ' + app.visible.length + ', seq ' + (target.seq == null ? 'unknown' : target.seq) + ': ' + humanLine(target));
  }
  function jumpToFirstError() {
    var s = app.summary;
    if (!s || !s.errors.length) { announce('No errors in this journal.'); return; }
    var first = s.errors[0];
    var target = null;
    for (var i = 0; i < app.events.length; i++) {
      if (eventSeq(app.events[i]) === first.seq && isErrorEvent(app.events[i])) { target = app.events[i]; break; }
    }
    if (!target) target = app.events.filter(isErrorEvent)[0];
    if (target) jumpToEventObject(target, 'First error');
  }
  function jumpToFirstGap() {
    var s = app.summary;
    if (!s || !s.gaps.length) { announce('No sequence gaps in this journal.'); return; }
    var gap = s.gaps[0];
    var target = null;
    for (var i = 0; i < app.events.length; i++) {
      var sq = eventSeq(app.events[i]);
      if (sq !== null && sq > gap.to) { target = app.events[i]; break; }
    }
    if (target) jumpToEventObject(target, 'After gap seq ' + gap.from + '–' + gap.to + ' (missing ' + gap.count + ')');
  }

  /* ── loading ───────────────────────────────────────────── */
  function loadText(text, name) {
    stopPlayback();
    var parsed = parseJournal(text);
    app.name = name || 'journal';
    app.events = parsed.events;
    app.rawLines = parsed.lines;
    app.problems = parsed.problems;
    app.summary = summarize(parsed.events);
    clearFilters();
    app.cursor = 0;
    $('fileName').textContent = app.name + ' · ' + parsed.events.length + ' events';
    renderStats();
    renderProblems();
    computeVisible(null);
    renderChips();
    rebuildList();
    renderCursor(false);
    syncPlayBtn();
    var s = app.summary;
    announce('Loaded ' + app.name + ': ' + s.count + ' events, duration ' + fmtDuration(s.durationMs) +
      ', ' + s.checkpoints.length + ' checkpoints, ' + s.errors.length + ' errors' +
      (s.gaps.length ? ', ' + s.gaps.length + ' seq gap(s)' : '') +
      (parsed.problems.some(function (p) { return p.level === 'error'; }) ? ', with malformed lines skipped (see parser report)' : '') + '.');
  }
  function loadFile(file) {
    if (!file) return;
    if (typeof file.text === 'function') {
      file.text().then(function (text) { loadText(text, file.name || 'dropped journal'); }, function () {
        announce('Could not read ' + (file.name || 'file') + '.');
      });
    } else {
      var reader = new FileReader();
      reader.onload = function () { loadText(String(reader.result || ''), file.name || 'dropped journal'); };
      reader.onerror = function () { announce('Could not read ' + (file.name || 'file') + '.'); };
      reader.readAsText(file);
    }
  }

  function init() {
    loadText(buildSampleText(), SAMPLE_NAME);

    var scrub = $('scrubber');
    scrub.addEventListener('input', function () {
      app.cursor = parseInt(scrub.value, 10) || 0;
      renderCursor(false);
    });
    scrub.addEventListener('keydown', function (e) {
      if (e.key === ' ' || e.key === 'Spacebar') {
        e.preventDefault();
        togglePlay();
      }
      // ArrowLeft/Right, PageUp/Down, Home/End are native on range inputs and
      // fire 'input', which moves the cursor — exactly the scrub behavior wanted.
    });
    $('playBtn').addEventListener('click', togglePlay);
    $('stepBackBtn').addEventListener('click', function () { setCursor(app.cursor - 1, false); });
    $('stepFwdBtn').addEventListener('click', function () { setCursor(app.cursor + 1, false); });
    $('speedSelect').addEventListener('change', function () {
      app.speed = parseFloat(this.value) || 1;
      if (app.playing) { var was = app.cursor; stopPlayback(); app.cursor = was; startPlayback(); }
    });
    $('searchInput').addEventListener('input', function () {
      app.search = this.value;
      refreshAfterFilter(null);
    });
    $('viewHumanBtn').addEventListener('click', function () { setView('human'); });
    $('viewRawBtn').addEventListener('click', function () { setView('raw'); });
    $('statErrorsBtn').addEventListener('click', jumpToFirstError);
    $('statGapsBtn').addEventListener('click', jumpToFirstGap);
    $('sampleBtn').addEventListener('click', function () { loadText(buildSampleText(), SAMPLE_NAME); });

    var dz = $('dropzone');
    var fileInput = $('fileInput');
    $('openFileBtn').addEventListener('click', function () { fileInput.click(); });
    fileInput.addEventListener('change', function () {
      if (fileInput.files && fileInput.files[0]) loadFile(fileInput.files[0]);
      fileInput.value = '';
    });
    ['dragenter', 'dragover'].forEach(function (evName) {
      dz.addEventListener(evName, function (e) { e.preventDefault(); dz.classList.add('drag'); });
    });
    ['dragleave', 'drop'].forEach(function (evName) {
      dz.addEventListener(evName, function (e) { e.preventDefault(); dz.classList.remove('drag'); });
    });
    dz.addEventListener('drop', function (e) {
      var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) loadFile(f);
    });

    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      var ae = document.activeElement;
      var tag = ae && ae.tagName ? ae.tagName.toLowerCase() : '';
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (app.playing) stopPlayback();
    });
  }
  function setView(v) {
    app.view = v;
    $('viewHumanBtn').setAttribute('aria-pressed', v === 'human' ? 'true' : 'false');
    $('viewRawBtn').setAttribute('aria-pressed', v === 'raw' ? 'true' : 'false');
    rebuildList();
    renderCursor(true);
  }

  globalThis.WinkitPlayerApp = {
    loadText: loadText,
    buildSampleText: buildSampleText,
    buildSampleFrames: buildSampleFrames,
    setCursor: function (idx) { setCursor(idx, false); },
    togglePlay: togglePlay,
    getState: function () {
      return {
        name: app.name,
        events: app.events.length,
        visible: app.visible.length,
        cursor: app.cursor,
        playing: app.playing,
        view: app.view,
        summary: app.summary ? {
          count: app.summary.count,
          durationMs: app.summary.durationMs,
          checkpoints: app.summary.checkpoints.length,
          errors: app.summary.errors.length,
          gaps: app.summary.gaps.length,
          toolCalls: app.summary.toolCalls
        } : null
      };
    }
  };

  if (typeof document !== 'undefined' && document.getElementById && document.getElementById('scrubber')) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }
})();
