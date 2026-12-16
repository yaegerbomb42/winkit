/*
 * 99-portal.js — unified observability portal page (served by sprint/99-portal.mjs).
 * Copy-adapted from sprint/92-journalreport.js (journals rendering) + stores/daemon
 * surfaces. View-models are IMPORTED from the served sibling modules
 * (./70-report.mjs for stores, ./82-statsview.mjs for journals) — this file adds
 * tab routing, per-tab fetching with honest per-tab error banners, and the
 * 60s auto-refresh (paused while the tab is hidden). All rendering is
 * textContent/creteElement only: loaded data can never inject markup.
 */
import { snapshotToViewModel, formatBytes } from './reportview.mjs';
import { statsToViewModel, fmtDurationMs, fmtCostUsd, fmtRate } from './statsview.mjs';

const REFRESH_SEC = 60;
const TABS = ['stores', 'journals', 'daemon', 'tail'];

function $(id) { return document.getElementById(id); }
function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = text;
  return n;
}
function numText(v) { return v === null || v === undefined ? '—' : String(v); }
function scalarStr(v) {
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v === null || v === undefined) return '—';
  if (Array.isArray(v)) return v.map(scalarStr).filter(Boolean).join(', ');
  if (typeof v === 'object') {
    return Object.entries(v).map(([k, val]) => k + ': ' + scalarStr(val)).join(' · ');
  }
  return '';
}
function showBanner(id, message) {
  const b = $(id);
  if (!b) return;
  b.textContent = message || '';
  b.hidden = !message;
}

/* ── Journals rendering (from 92, unchanged semantics) ───── */
function renderJournals(vm) {
  $('kpiRuns').textContent = numText(vm.totals.runs);
  $('kpiFrames').textContent = numText(vm.totals.frames);
  $('kpiCost').textContent = fmtCostUsd(vm.costTotalUsd);
  $('kpiCostSub').textContent = vm.costTotalUsd === null
    ? 'cost field absent on all runs'
    : 'over ' + numText(vm.totals.runsWithCost) + ' of ' + numText(vm.totals.runs) + ' runs';
  $('kpiErr').textContent = fmtRate(vm.totals.errorRate);
  $('kpiErrSub').textContent = numText(vm.totals.toolErrors) + ' errors / ' + numText(vm.totals.toolResults) + ' results';
  $('kpiDur').textContent = fmtDurationMs(vm.totals.durationMs);
  $('kpiDurSub').textContent = 'wall span ' + fmtDurationMs(vm.totals.fleetWallSpanMs);
  $('metaLine').textContent =
    (vm.generatedAt ? 'generated ' + vm.generatedAt + ' · ' : '') +
    (vm.runsDir ? 'source: ' + vm.runsDir : 'source: loaded report');

  const disc = $('discBanner');
  disc.textContent = '';
  if (vm.discrepancies.length) {
    disc.hidden = false;
    disc.appendChild(el('strong', null, '⚠ Cross-check discrepancies (fleet totals vs per-run sums): '));
    const ul = el('ul', 'disc-list');
    vm.discrepancies.forEach((d) => {
      ul.appendChild(el('li', null,
        d.field + ': fleet ' + numText(d.fleetValue) + ' vs per-run sum ' + numText(d.perRunSum) + ' — ' + d.detail));
    });
    disc.appendChild(ul);
  } else {
    disc.hidden = true;
  }

  const lb = $('leaderboard');
  lb.textContent = '';
  const maxCalls = vm.toolLeaderboard.reduce((a, t) => Math.max(a, t.calls), 0);
  if (!vm.toolLeaderboard.length) {
    lb.appendChild(el('p', 'empty-note', 'No tool calls recorded.'));
  } else {
    vm.toolLeaderboard.slice(0, 10).forEach((t) => {
      const row = el('div', 'bar-row');
      row.appendChild(el('span', 'bar-name mono', t.tool));
      const track = el('span', 'bar-track');
      const fill = el('span', 'bar-fill');
      fill.style.width = (maxCalls > 0 ? Math.round(t.calls / maxCalls * 100) : 0) + '%';
      track.appendChild(fill);
      row.appendChild(track);
      row.appendChild(el('span', 'bar-count mono', '×' + t.calls));
      lb.appendChild(row);
    });
  }

  const chips = $('retryChips');
  chips.textContent = '';
  if (!vm.retryBreakdown.length) {
    chips.appendChild(el('span', 'chip chip-neutral', 'no api_retry frames'));
  } else {
    vm.retryBreakdown.forEach((k) => {
      let cls = 'chip';
      const statusNum = k.status === null ? NaN : Number(k.status);
      if (Number.isFinite(statusNum) && statusNum >= 500) cls += ' chip-warn';
      else if (Number.isFinite(statusNum) && statusNum >= 400) cls += ' chip-danger';
      else cls += ' chip-neutral';
      const label = k.kind + (k.status ? ' (' + k.status + ')' : '') + ' ×' + k.count +
        (k.share !== null ? ' · ' + fmtRate(k.share) + ' of retries' : '');
      chips.appendChild(el('span', cls, label));
    });
  }

  const ct = vm.checkpointTotals;
  $('ckptLine').textContent =
    numText(ct.count) + ' checkpoints · ' + numText(ct.filesChanged) + ' files changed · +' +
    numText(ct.insertions) + ' / −' + numText(ct.deletions) + ' lines';

  const tbody = $('runRows');
  tbody.textContent = '';
  if (!vm.perRun.length) {
    const tr = el('tr');
    const td = el('td', null, 'No runs in this report.');
    td.colSpan = 9;
    tr.appendChild(td);
    tbody.appendChild(tr);
  } else {
    vm.perRun.forEach((r) => {
      const tr = el('tr');
      tr.appendChild(el('td', 'mono', r.shortId));
      tr.appendChild(el('td', null, r.workspaceId));
      tr.appendChild(el('td', null, fmtDurationMs(r.durationMs)));
      tr.appendChild(el('td', null, numText(r.frames)));
      tr.appendChild(el('td', null, numText(r.toolCalls)));
      tr.appendChild(el('td', null, numText(r.errors) + ' (' + fmtRate(r.errorRate) + ')'));
      tr.appendChild(el('td', null, numText(r.apiRetries)));
      tr.appendChild(el('td', null, fmtCostUsd(r.costUsd)));
      tr.appendChild(el('td', null, r.models.length ? r.models.join(', ') : '—'));
      tbody.appendChild(tr);
    });
  }
  $('errorBanner').hidden = true;
  return vm;
}

/* ── Stores rendering (70 view-model) ────────────────────── */
function renderStores(vm) {
  $('skStores').textContent = numText(vm.totals.stores);
  $('skStoresSub').textContent = numText(vm.totals.backupStores) + ' backup stores';
  $('skBytes').textContent = formatBytes(vm.totals.backupBytes);
  $('skCred').textContent = numText(vm.totals.credentialBearingStores);
  $('skVerdict').textContent = vm.verdict || '—';
  const b = vm.ageBuckets || {};
  $('storesAge').textContent =
    'age: fresh ≤7d ' + numText(b.fresh7d) + ' · 8–30d ' + numText(b.week30d) +
    ' · stale ' + numText(b.stale) + ' · unknown ' + numText(b.unknown) +
    ' · manifests ' + numText(vm.totals.manifests) + ' · blobs ' + numText(vm.totals.blobs);

  const risk = $('storesRisk');
  risk.textContent = '';
  if (vm.riskList && vm.riskList.length) {
    risk.hidden = false;
    risk.appendChild(el('strong', null, '⚠ Unencrypted credential-bearing stores (' + vm.riskList.length + '): '));
    const ul = el('ul', 'disc-list');
    vm.riskList.forEach((r) => ul.appendChild(el('li', null, r.kind + ': ' + r.path)));
    risk.appendChild(ul);
  } else {
    risk.hidden = true;
  }

  const tbody = $('storesRows');
  tbody.textContent = '';
  if (!vm.stores.length) {
    const tr = el('tr');
    const td = el('td', null, 'No stores discovered.');
    td.colSpan = 8;
    tr.appendChild(td);
    tbody.appendChild(tr);
  } else {
    vm.stores.forEach((s) => {
      const tr = el('tr');
      tr.appendChild(el('td', null, s.kind));
      const pathTd = el('td', 'path mono', s.path);
      pathTd.title = s.path;
      tr.appendChild(pathTd);
      tr.appendChild(el('td', null, formatBytes(s.bytes)));
      tr.appendChild(el('td', null, numText(s.manifests)));
      tr.appendChild(el('td', null, numText(s.blobs)));
      tr.appendChild(el('td', null, s.encryptionLabel || '—'));
      tr.appendChild(el('td', null, numText(s.ageDays)));
      tr.appendChild(el('td', null, s.credentialBearing ? 'yes' : '—'));
      tbody.appendChild(tr);
    });
  }
  $('storesMeta').textContent =
    (vm.generatedAt ? 'generated ' + vm.generatedAt + ' · ' : '') + 'source: ' + (vm.source || 'live /api/stores');
  return vm;
}

/* ── Daemon rendering ────────────────────────────────────── */
function renderDaemon(data) {
  const badge = $('daemonBadge');
  const daemon = (data && data.daemon && typeof data.daemon === 'object') ? data.daemon : null;
  let badgeText = 'UNKNOWN';
  let badgeCls = 'dbadge';
  if (!data || data.ok !== true) {
    badgeText = 'DOWN';
    badgeCls += ' dbadge-down';
  } else if (daemon && daemon.status === 'ready') {
    badgeText = 'LIVE';
    badgeCls += ' dbadge-live';
  } else if (daemon && daemon.status === 'degraded') {
    badgeText = 'DEGRADED';
    badgeCls += ' dbadge-degraded';
  } else if (daemon && typeof daemon.status === 'string' && daemon.status) {
    badgeText = daemon.status.toUpperCase();
    badgeCls += ' dbadge-down';
  } else {
    badgeText = 'UNKNOWN';
  }
  badge.textContent = badgeText;
  badge.className = badgeCls;

  if (!data || data.ok !== true) {
    $('daemonStatusLine').textContent =
      'unreachable — ' + ((data && data.error) || 'no response') +
      (data && data.detail ? ' (' + data.detail + ')' : '') +
      (data && data.daemonUrl ? ' · ' + data.daemonUrl : '');
    showBanner('daemonBanner',
      'Daemon health unavailable (portal probe failed: ' + ((data && data.error) || 'unknown error') + '). ' +
      'If the daemon is running, its /health may require a paired session; check the daemon directly. ' +
      'Stores/Journals tabs are unaffected.');
  } else {
    $('daemonStatusLine').textContent =
      'status ' + (daemon.status || 'ok') +
      ' · version ' + (daemon.version || '—') +
      ' · probe ' + (data.latencyMs != null ? data.latencyMs + 'ms' : '—') +
      ' · upstream HTTP ' + (data.upstreamStatus ?? '—') +
      ' · ' + (data.daemonUrl || '');
    showBanner('daemonBanner', '');
  }

  const tbody = $('daemonChecks');
  tbody.textContent = '';
  const checks = (daemon && daemon.checks && typeof daemon.checks === 'object') ? daemon.checks : {};
  const entries = Object.entries(checks);
  if (!entries.length) {
    const tr = el('tr');
    tr.appendChild(el('td', null, '—'));
    tr.appendChild(el('td', null, data && data.ok ? 'no checks reported' : 'no data (daemon down)'));
    tbody.appendChild(tr);
  } else {
    entries.forEach(([name, val]) => {
      const tr = el('tr');
      tr.appendChild(el('td', 'mono', name));
      tr.appendChild(el('td', null, scalarStr(val)));
      tbody.appendChild(tr);
    });
  }

  const reasonsUl = $('daemonReasons');
  reasonsUl.textContent = '';
  const reasons = daemon && Array.isArray(daemon.reasons) ? daemon.reasons.filter((r) => typeof r === 'string') : [];
  if (reasons.length) {
    reasons.forEach((r) => reasonsUl.appendChild(el('li', null, r)));
  } else {
    reasonsUl.appendChild(el('li', null, data && data.ok ? 'no reasons reported' : 'probe failed — see banner above'));
  }
  return data;
}

/* ── per-tab fetching (independent failures) ─────────────── */
let currentTab = 'stores';
let countdown = REFRESH_SEC;
const loaded = { stores: false, journals: false, daemon: false, tail: false };
let journalsLive = false;

function refreshInfoText() {
  if (document.hidden) return 'auto-refresh paused (tab hidden)';
  return 'next refresh in ' + countdown + 's';
}
function updateRefreshInfo() {
  const ri = $('refreshInfo');
  if (ri) ri.textContent = refreshInfoText();
}
function resetCountdown() {
  countdown = REFRESH_SEC;
  updateRefreshInfo();
}

async function fetchStores(fresh) {
  try {
    const res = await fetch('/api/stores' + (fresh ? '?fresh=1' : ''), { headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error('GET /api/stores -> HTTP ' + res.status);
    const data = await res.json();
    renderStores(snapshotToViewModel(data.snapshot));
    showBanner('storesBanner', '');
  } catch (e) {
    showBanner('storesBanner', 'Stores data unavailable: ' + (e && e.message ? e.message : String(e)) +
      ' — other tabs are unaffected.');
  }
}

async function fetchJournals(fresh) {
  try {
    const res = await fetch('/api/journals/stats' + (fresh ? '?fresh=1' : ''), { headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error('GET /api/journals/stats -> HTTP ' + res.status);
    const data = await res.json();
    const statsObj = (data && data.stats && typeof data.stats === 'object') ? data.stats : data;
    renderJournals(statsToViewModel(statsObj));
    journalsLive = true;
    loaded.journals = true;
    showBanner('serverBanner', '');
    const meta = (data && data.meta) || {};
    setSourceNote('LIVE from /api/journals/stats' +
      (meta.cachedAt ? ' · cached at ' + meta.cachedAt + ' (age ' + (meta.cacheAgeSec ?? 0) + 's)' : ''));
  } catch (e) {
    showBanner('serverBanner',
      'SERVER DATA UNAVAILABLE — showing embedded demo / loaded file data (not live). ' +
      'Start sprint/99-portal.mjs and reload. Error: ' + (e && e.message ? e.message : String(e)));
    setSourceNote('Showing embedded demo / loaded file data (live fetch failed — see Journals banner).');
  }
}

async function fetchDaemon(fresh) {
  try {
    const res = await fetch('/api/daemon/health' + (fresh ? '?fresh=1' : ''), { headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error('GET /api/daemon/health -> HTTP ' + res.status);
    renderDaemon(await res.json());
  } catch (e) {
    renderDaemon({
      ok: false, error: 'daemon unreachable',
      detail: 'portal proxy fetch failed: ' + (e && e.message ? e.message : String(e))
    });
  }
}

function fetchActiveTab(fresh) {
  if (currentTab === 'stores') return fetchStores(fresh);
  if (currentTab === 'journals') return fetchJournals(fresh);
  if (currentTab === 'tail') {
    if (!tailState.paused && !tailCtl.isConnected()) tailConnect();
    return Promise.resolve();
  }
  return fetchDaemon(fresh);
}

/* ── journals file/demo loading (from 92) ────────────────── */
function setSourceNote(text) {
  const n = $('sourceNote');
  if (n) n.textContent = text;
}
function showError(message) {
  const b = $('errorBanner');
  b.textContent = 'Could not render that report: ' + message;
  b.hidden = false;
}
function loadStatsObject(obj) {
  try {
    return renderJournals(statsToViewModel(obj));
  } catch (e) {
    showError(e && e.message ? e.message : String(e));
    return null;
  }
}
function loadStatsText(text) {
  let obj;
  try {
    obj = JSON.parse(text);
  } catch (e) {
    showError('invalid JSON — ' + (e && e.message ? e.message : String(e)));
    return null;
  }
  return loadStatsObject(obj);
}

/* ── live tail (SSE) ───────────────────────────────────────
 * Controller factory is exported as a test seam (globalThis.WinkitPortalTail):
 * it owns the EventSource lifecycle + seq dedupe, so tab-switch cleanup can be
 * asserted with a fake EventSource recording close() calls. Entering the Tail
 * tab connects (or resumes at the cursor); LEAVING it always disconnects —
 * no EventSource ever outlives its tab. */
function createTailController(deps) {
  let es = null;
  let lastSeq = 0;
  let connected = false;
  function notifyState(text, cls) { if (deps.onState) deps.onState(text, cls); }
  return {
    connect(runId) {
      if (es) { try { es.close(); } catch { /* gone */ } }
      const url = '/api/journals/tail?run=' + encodeURIComponent(runId) + '&fromSeq=' + lastSeq;
      es = deps.sourceFactory(url);
      connected = true;
      notifyState('CONNECTING', 'pill-reconnecting');
      es.onopen = () => notifyState('LIVE', 'pill-live');
      es.addEventListener('frame', (ev) => {
        let f;
        try { f = JSON.parse(ev.data); } catch { return; }
        if (typeof f.seq === 'number') {
          if (f.seq <= lastSeq) return; // dedupe across reconnect replays
          lastSeq = f.seq;
        }
        if (deps.onFrame) deps.onFrame(f);
      });
      es.addEventListener('meta', (ev) => {
        let m;
        try { m = JSON.parse(ev.data); } catch { return; }
        if (deps.onMeta) deps.onMeta(m);
      });
      es.onerror = () => {
        if (es && es.readyState === 2) { connected = false; notifyState('DISCONNECTED', 'pill-down'); }
        else notifyState('RECONNECTING', 'pill-reconnecting');
      };
    },
    disconnect() {
      if (es) { try { es.close(); } catch { /* gone */ } es = null; }
      connected = false;
      notifyState('DISCONNECTED', 'pill-down');
    },
    isConnected() { return connected && !!es; },
    getLastSeq() { return lastSeq; },
    resetCursor() { lastSeq = 0; }
  };
}
globalThis.WinkitPortalTail = { createTailController };

const TAIL_MAX = 500;
const tailState = { frames: [], filter: '', stick: true, hover: false, gaps: 0, malformed: 0, paused: false, runId: 'latest' };
const tailCtl = createTailController({
  sourceFactory: (url) => new EventSource(url),
  onFrame: (f) => appendTailFrame(f),
  onMeta: (m) => {
    if (m.kind === 'gap') tailState.gaps++;
    else if (m.kind === 'malformed') tailState.malformed++;
    setTailMeta();
  },
  onState: (text, cls) => {
    const p = $('tailPill');
    if (p) { p.textContent = text; p.className = 'pill ' + (cls || ''); }
  }
});

function setTailMeta() {
  const m = $('tailMeta');
  if (m) {
    m.textContent = 'run ' + tailState.runId + ' · last seq ' + tailCtl.getLastSeq() +
      ' · ' + tailState.frames.length + ' frame(s) buffered · gaps ' + tailState.gaps +
      ' · malformed ' + tailState.malformed +
      (tailState.paused ? ' · PAUSED (resume reconnects at fromSeq=' + tailCtl.getLastSeq() + ')' : '');
  }
}
function tailPasses(f) {
  const q = tailState.filter.trim().toLowerCase();
  if (!q) return true;
  return (f.type + ' ' + f.human + ' ' + (f.raw || '')).toLowerCase().includes(q);
}
function tailRow(f) {
  const rawMode = $('tailRawToggle').checked;
  const row = el('div', 'frame-row' + (rawMode ? ' raw' : ''));
  row.appendChild(el('span', 'seq', f.seq === null || f.seq === undefined ? 'seq —' : '#' + f.seq));
  row.appendChild(el('span', 'tpill ' + f.type, f.type));
  row.appendChild(el('span', 'txt', rawMode ? (f.raw || f.human) : f.human));
  return row;
}
function renderTailAll() {
  const s = $('tailStream');
  s.textContent = '';
  const visible = tailState.frames.filter(tailPasses);
  if (!visible.length) {
    s.appendChild(el('div', 'stream-empty',
      tailState.frames.length ? 'No buffered frames match the filter.' : 'No frames yet — waiting for the stream…'));
    return;
  }
  const frag = document.createDocumentFragment();
  visible.forEach((f) => frag.appendChild(tailRow(f)));
  s.appendChild(frag);
  if (tailState.stick && !tailState.hover) s.scrollTop = s.scrollHeight;
  $('tailJumpBtn').hidden = tailState.stick && !tailState.hover;
}
function appendTailFrame(f) {
  tailState.frames.push(f);
  while (tailState.frames.length > TAIL_MAX) tailState.frames.shift();
  if (!tailState.paused && tailPasses(f)) {
    const s = $('tailStream');
    const empty = s.querySelector('.stream-empty');
    if (empty) empty.remove();
    s.appendChild(tailRow(f));
    while (s.children.length > TAIL_MAX) s.removeChild(s.firstChild);
    if (tailState.stick && !tailState.hover) s.scrollTop = s.scrollHeight;
    $('tailJumpBtn').hidden = tailState.stick && !tailState.hover;
  }
  setTailMeta();
}
function tailConnect() {
  tailState.paused = false;
  $('tailPauseBtn').textContent = '❚❚ Pause';
  $('tailPauseBtn').setAttribute('aria-pressed', 'false');
  $('tailConnectBtn').textContent = 'Disconnect';
  showBanner('tailBanner', '');
  tailCtl.connect(tailState.runId);
  setTailMeta();
}
function tailDisconnect(paused) {
  tailCtl.disconnect();
  tailState.paused = !!paused;
  $('tailPauseBtn').textContent = paused ? '▶ Resume' : '❚❚ Pause';
  $('tailPauseBtn').setAttribute('aria-pressed', paused ? 'true' : 'false');
  $('tailConnectBtn').textContent = 'Connect';
  if (paused) {
    const p = $('tailPill');
    p.textContent = 'PAUSED';
    p.className = 'pill pill-reconnecting';
  }
  setTailMeta();
}
async function populateTailRuns() {
  const picker = $('tailRunSelect');
  try {
    const res = await fetch('/api/journals/runs', { headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    (Array.isArray(data.runs) ? data.runs : []).forEach((r) => {
      const opt = document.createElement('option');
      opt.value = r.runId;
      opt.textContent = r.shortId + ' · ' + (r.status || 'no-meta') + ' · ' + r.workspaceId;
      picker.appendChild(opt);
    });
  } catch (e) {
    showBanner('tailBanner', 'Run list unavailable (' + (e && e.message ? e.message : String(e)) +
      ') — "Latest run (auto)" still works.');
  }
}
function bindTailControls() {
  const picker = $('tailRunSelect');
  picker.addEventListener('change', () => {
    tailState.runId = picker.value;
    tailState.frames = [];
    tailState.gaps = 0;
    tailState.malformed = 0;
    tailCtl.resetCursor();
    renderTailAll();
    tailConnect();
  });
  $('tailConnectBtn').addEventListener('click', () => {
    if (tailCtl.isConnected()) tailDisconnect(false);
    else tailConnect();
  });
  $('tailPauseBtn').addEventListener('click', () => {
    if (tailState.paused) tailConnect();
    else tailDisconnect(true);
  });
  $('tailFilter').addEventListener('input', (e) => {
    tailState.filter = e.target.value || '';
    renderTailAll();
  });
  $('tailRawToggle').addEventListener('change', renderTailAll);
  const s = $('tailStream');
  s.addEventListener('scroll', () => {
    tailState.stick = s.scrollHeight - s.scrollTop - s.clientHeight < 80;
    $('tailJumpBtn').hidden = tailState.stick && !tailState.hover;
  });
  s.addEventListener('mouseenter', () => { tailState.hover = true; $('tailJumpBtn').hidden = false; });
  s.addEventListener('mouseleave', () => {
    tailState.hover = false;
    tailState.stick = s.scrollHeight - s.scrollTop - s.clientHeight < 80;
    if (tailState.stick) s.scrollTop = s.scrollHeight;
    $('tailJumpBtn').hidden = tailState.stick;
  });
  $('tailJumpBtn').addEventListener('click', () => {
    tailState.stick = true;
    tailState.hover = false;
    s.scrollTop = s.scrollHeight;
    $('tailJumpBtn').hidden = true;
  });
}

/* ── tabs + hash routing ─────────────────────────────────── */
function tabFromHash() {
  const h = (location.hash || '').replace(/^#/, '');
  return TABS.includes(h) ? h : 'stores';
}
function activate(tab, pushHash = true) {
  const prevTab = currentTab;
  currentTab = TABS.includes(tab) ? tab : 'stores';
  // Leaving the Tail tab ALWAYS closes its EventSource (no leaked streams);
  // returning reconnects at the seq cursor unless the user paused deliberately.
  if (prevTab === 'tail' && currentTab !== 'tail') tailCtl.disconnect();
  TABS.forEach((t) => {
    const btn = $('tab-' + t);
    const on = t === currentTab;
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
    btn.tabIndex = on ? 0 : -1;
    $('panel-' + t).hidden = !on;
  });
  if (pushHash && location.hash !== '#' + currentTab) {
    history.replaceState(null, '', '#' + currentTab);
  }
  resetCountdown();
  if (currentTab === 'stores' && !loaded.stores) { loaded.stores = true; fetchStores(false); }
  if (currentTab === 'journals' && !journalsLive) fetchJournals(false);
  if (currentTab === 'daemon' && !loaded.daemon) { loaded.daemon = true; fetchDaemon(false); }
  if (currentTab === 'tail') {
    if (!loaded.tail) { loaded.tail = true; populateTailRuns(); }
    if (!tailState.paused && !tailCtl.isConnected()) tailConnect();
  }
}

function init() {
  const tabsNav = document.querySelector('.tabs');
  TABS.forEach((t) => {
    $('tab-' + t).addEventListener('click', () => activate(t));
  });
  tabsNav.addEventListener('keydown', (e) => {
    const idx = TABS.indexOf(currentTab);
    let next = null;
    if (e.key === 'ArrowRight') next = TABS[(idx + 1) % TABS.length];
    else if (e.key === 'ArrowLeft') next = TABS[(idx - 1 + TABS.length) % TABS.length];
    else if (e.key === 'Home') next = TABS[0];
    else if (e.key === 'End') next = TABS[TABS.length - 1];
    if (next) {
      e.preventDefault();
      activate(next);
      $('tab-' + next).focus();
    }
  });
  window.addEventListener('hashchange', () => activate(tabFromHash(), false));

  $('refreshBtn').addEventListener('click', () => {
    resetCountdown();
    fetchActiveTab(true);
  });

  // Journals file/demo (shared dropzone above the tabs).
  const demoHost = $('demoStats');
  function loadDemo() {
    if (!demoHost) return;
    showBanner('serverBanner', '');
    setSourceNote('Showing the embedded real-fleet summary (generated from ~/.winkit/runs — see footer to regenerate).');
    loadStatsText(demoHost.textContent || '');
  }
  $('demoBtn').addEventListener('click', () => { loadDemo(); activate('journals'); });

  const dz = $('dropzone');
  const fileInput = $('fileInput');
  $('openFileBtn').addEventListener('click', () => fileInput.click());
  function handleFile(file) {
    if (!file) return;
    const done = (text) => {
      showBanner('serverBanner', '');
      setSourceNote('Showing loaded file: ' + (file.name || 'journal report'));
      loadStatsText(text);
      activate('journals');
    };
    if (typeof file.text === 'function') {
      file.text().then(done, () => showError('could not read ' + (file.name || 'file')));
    } else {
      const reader = new FileReader();
      reader.onload = () => done(String(reader.result || ''));
      reader.onerror = () => showError('could not read ' + (file.name || 'file'));
      reader.readAsText(file);
    }
  }
  fileInput.addEventListener('change', () => {
    if (fileInput.files && fileInput.files[0]) handleFile(fileInput.files[0]);
    fileInput.value = '';
  });
  ['dragenter', 'dragover'].forEach((n) => {
    dz.addEventListener(n, (e) => { e.preventDefault(); dz.classList.add('drag'); });
  });
  ['dragleave', 'drop'].forEach((n) => {
    dz.addEventListener(n, (e) => { e.preventDefault(); dz.classList.remove('drag'); });
  });
  dz.addEventListener('drop', (e) => {
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) handleFile(f);
  });

  bindTailControls();
  loadDemo(); // instant paint for the Journals panel (hidden unless active)
  activate(tabFromHash(), false);

  setInterval(() => {
    if (document.hidden) return; // paused while tab hidden
    countdown--;
    updateRefreshInfo();
    if (countdown <= 0) {
      resetCountdown();
      fetchActiveTab(false);
    }
  }, 1000);
  document.addEventListener('visibilitychange', () => {
    updateRefreshInfo();
    if (!document.hidden && countdown <= 0) { resetCountdown(); fetchActiveTab(false); }
  });
}

init();
