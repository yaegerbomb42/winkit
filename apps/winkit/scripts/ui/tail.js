/*
 * 103-journaltail.js — live journal tail page (served by sprint/103-journalserver.mjs).
 * Picks a run from /api/runs, streams frames over SSE (/api/runs/:id/tail),
 * renders them textContent-only with human/raw views, a client-side type
 * filter, hover/up-scroll auto-scroll pause, and seq-resume reconnection:
 * EventSource reconnects automatically after drops (pill shows RECONNECTING),
 * and Pause disconnects deliberately — resuming reconnects at ?fromSeq=<lastSeq>
 * so nothing is lost; rendered frames are deduped by seq across reconnects.
 * Frames are buffered (max 500) so filter/raw toggles re-render instantly;
 * rendered lines are removed from the DOM beyond the same cap.
 */

const MAX_BUFFER = 500;

const state = {
  runId: 'latest',
  es: null,
  lastSeq: 0,
  frames: [],        // {seq,type,human,raw}
  paused: false,     // deliberate pause (EventSource closed)
  stick: true,       // auto-scroll anchored to bottom
  hover: false,      // pointer over the stream pauses auto-scroll
  gaps: 0,
  malformed: 0
};

function $(id) { return document.getElementById(id); }
function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = text;
  return n;
}

function pill(text, cls) {
  const p = $('connPill');
  p.textContent = text;
  p.className = 'pill' + (cls ? ' ' + cls : '');
}
function setMeta() {
  $('metaInfo').textContent =
    'run ' + state.runId + ' · last seq ' + state.lastSeq +
    ' · ' + state.frames.length + ' frame(s) buffered' +
    ' · gaps ' + state.gaps + ' · malformed ' + state.malformed +
    (state.paused ? ' · PAUSED (resume reconnects at fromSeq=' + state.lastSeq + ')' : '');
}

function passesFilter(f) {
  const q = state.filter.trim().toLowerCase();
  if (!q) return true;
  const hay = (f.type + ' ' + f.human + ' ' + (f.raw || '')).toLowerCase();
  return hay.includes(q);
}
state.filter = '';

function streamEl() { return $('stream'); }
function nearBottom() {
  const s = streamEl();
  return s.scrollHeight - s.scrollTop - s.clientHeight < 80;
}
function maybeScroll() {
  const s = streamEl();
  if (state.stick && !state.hover) s.scrollTop = s.scrollHeight;
  $('jumpBtn').hidden = state.stick && !state.hover;
}
function frameRow(f) {
  const rawMode = $('rawToggle').checked;
  const row = el('div', 'frame-row' + (rawMode ? ' raw' : ''));
  row.appendChild(el('span', 'seq', f.seq === null || f.seq === undefined ? 'seq —' : '#' + f.seq));
  const pillEl = el('span', 'tpill ' + f.type, f.type);
  row.appendChild(pillEl);
  row.appendChild(el('span', 'txt', rawMode ? (f.raw || f.human) : f.human));
  return row;
}
function renderAll() {
  const s = streamEl();
  s.textContent = '';
  const visible = state.frames.filter(passesFilter);
  if (!visible.length) {
    s.appendChild(el('div', 'stream-empty',
      state.frames.length ? 'No buffered frames match the filter.' : 'No frames yet — waiting for the stream…'));
    return;
  }
  const frag = document.createDocumentFragment();
  visible.forEach((f) => frag.appendChild(frameRow(f)));
  s.appendChild(frag);
  if (state.stick && !state.hover) s.scrollTop = s.scrollHeight;
  $('jumpBtn').hidden = state.stick && !state.hover;
}

function appendFrame(f) {
  const seq = (typeof f.seq === 'number') ? f.seq : null;
  if (seq !== null) {
    if (seq <= state.lastSeq) return; // dedupe across reconnect replays
    state.lastSeq = seq;
  }
  state.frames.push(f);
  while (state.frames.length > MAX_BUFFER) state.frames.shift();
  if (state.paused) { setMeta(); return; }
  if (!passesFilter(f)) { setMeta(); return; }
  const s = streamEl();
  const empty = s.querySelector('.stream-empty');
  if (empty) empty.remove();
  s.appendChild(frameRow(f));
  while (s.children.length > MAX_BUFFER) s.removeChild(s.firstChild);
  maybeScroll();
  setMeta();
}

function closeSource() {
  if (state.es) {
    try { state.es.close(); } catch { /* gone */ }
    state.es = null;
  }
}

function connect() {
  closeSource();
  state.paused = false;
  $('pauseBtn').textContent = '❚❚ Pause';
  $('pauseBtn').setAttribute('aria-pressed', 'false');
  $('connectBtn').textContent = 'Disconnect';
  const id = state.runId;
  const es = new EventSource('/api/runs/' + encodeURIComponent(id) + '/tail?fromSeq=' + state.lastSeq);
  state.es = es;
  pill('CONNECTING', 'pill-reconnecting');
  es.onopen = () => { pill('LIVE', 'pill-live'); setMeta(); };
  es.addEventListener('frame', (ev) => {
    let f;
    try { f = JSON.parse(ev.data); } catch { return; }
    appendFrame(f);
  });
  es.addEventListener('meta', (ev) => {
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    if (m.kind === 'gap') state.gaps++;
    else if (m.kind === 'malformed') state.malformed++;
    setMeta();
  });
  es.onerror = () => {
    if (state.paused) return;
    if (es.readyState === 2) pill('DISCONNECTED', 'pill-down');
    else pill('RECONNECTING', 'pill-reconnecting');
  };
}

function disconnect(paused) {
  closeSource();
  state.paused = !!paused;
  $('pauseBtn').textContent = paused ? '▶ Resume' : '❚❚ Pause';
  $('pauseBtn').setAttribute('aria-pressed', paused ? 'true' : 'false');
  $('connectBtn').textContent = 'Connect';
  pill(paused ? 'PAUSED' : 'DISCONNECTED', paused ? 'pill-reconnecting' : 'pill-down');
  setMeta();
}

async function populateRuns() {
  const picker = $('runPicker');
  try {
    const res = await fetch('/api/runs', { headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const runs = Array.isArray(data.runs) ? data.runs : [];
    runs.forEach((r) => {
      const opt = document.createElement('option');
      opt.value = r.runId;
      opt.textContent = r.shortId + ' · ' + (r.status || 'no-meta') + ' · ' + r.workspaceId +
        (r.hasJournal ? '' : ' · orphan meta');
      picker.appendChild(opt);
    });
  } catch (e) {
    setMeta();
    $('metaInfo').textContent = 'run list unavailable (' + (e && e.message ? e.message : String(e)) +
      ') — "Latest run (auto)" still works';
  }
}

function init() {
  const picker = $('runPicker');
  picker.addEventListener('change', () => {
    state.runId = picker.value;
    state.lastSeq = 0;
    state.frames = [];
    state.gaps = 0;
    state.malformed = 0;
    renderAll();
    connect();
    setMeta();
  });
  $('connectBtn').addEventListener('click', () => {
    if (state.es && !state.paused) disconnect(false);
    else connect();
  });
  $('pauseBtn').addEventListener('click', () => {
    if (state.paused) connect();
    else disconnect(true);
  });
  $('filterInput').addEventListener('input', (e) => {
    state.filter = e.target.value || '';
    renderAll();
  });
  $('rawToggle').addEventListener('change', renderAll);

  const s = streamEl();
  s.addEventListener('scroll', () => {
    state.stick = nearBottom();
    $('jumpBtn').hidden = state.stick && !state.hover;
  });
  s.addEventListener('mouseenter', () => { state.hover = true; $('jumpBtn').hidden = false; });
  s.addEventListener('mouseleave', () => {
    state.hover = false;
    state.stick = nearBottom();
    maybeScroll();
  });
  $('jumpBtn').addEventListener('click', () => {
    state.stick = true;
    state.hover = false;
    s.scrollTop = s.scrollHeight;
    $('jumpBtn').hidden = true;
  });

  populateRuns();
  renderAll();
  connect();
}

init();
