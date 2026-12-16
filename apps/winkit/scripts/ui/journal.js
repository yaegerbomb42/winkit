/*
 * 92-journalreport.js — live journal analytics page script (ES module, served by
 * sprint/92-journalserver.mjs). Copy-adapted from sprint/82-journalreport.js:
 * rendering is unchanged (textContent-only); the view-model is now IMPORTED from
 * the served ./82-statsview.mjs instead of mirrored, and data comes live from
 * GET /api/stats with:
 *   - an initial fetch on load (embedded demo shows instantly, then live replaces it)
 *   - 60s auto-refresh countdown, PAUSED while the tab is hidden
 *   - Refresh button busts the server cache (?fresh=1)
 *   - on ANY fetch failure: an honest "SERVER DATA UNAVAILABLE" banner over the
 *     demo/loaded data — live data is never faked
 * Drag-drop / file-picker / demo loading are retained from the 82 page.
 */
import { statsToViewModel, fmtDurationMs, fmtCostUsd, fmtRate } from './statsview.mjs';

const REFRESH_SEC = 60;

function $(id) { return document.getElementById(id); }
function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = text;
  return n;
}
function numText(v) { return v === null || v === undefined ? '—' : String(v); }

function renderModel(vm) {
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

function showError(message) {
  const b = $('errorBanner');
  b.textContent = 'Could not render that report: ' + message;
  b.hidden = false;
}

function loadStatsObject(obj) {
  try {
    return renderModel(statsToViewModel(obj));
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

/* ── live fetching + refresh countdown ───────────────────── */
let countdown = REFRESH_SEC;
let liveActive = false;

function refreshInfoText() {
  if (document.hidden) return 'auto-refresh paused (tab hidden)';
  return liveActive ? 'live · next refresh in ' + countdown + 's' : 'demo/file data · live fetch unavailable';
}

function setSourceNote(text) {
  const n = $('sourceNote');
  if (n) n.textContent = text;
  const ri = $('refreshInfo');
  if (ri) ri.textContent = refreshInfoText();
}

function showServerBanner(message) {
  const b = $('serverBanner');
  b.textContent = message;
  b.hidden = !message;
}

async function fetchLive(fresh) {
  const url = '/api/stats' + (fresh ? '?fresh=1' : '');
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error('GET ' + url + ' -> HTTP ' + res.status);
  const data = await res.json();
  // Envelope: {stats, meta:{cachedAt,cacheAgeSec,fresh}} — fall back to bare stats if older shape.
  const statsObj = (data && data.stats && typeof data.stats === 'object') ? data.stats : data;
  const rendered = loadStatsObject(statsObj);
  if (!rendered) throw new Error('server returned an unrenderable stats payload');
  liveActive = true;
  countdown = REFRESH_SEC;
  showServerBanner('');
  const meta = (data && data.meta) || {};
  setSourceNote('LIVE from /api/stats' +
    (meta.cachedAt ? ' · cached at ' + meta.cachedAt + ' (age ' + (meta.cacheAgeSec ?? 0) + 's)' : '') +
    ' · auto-refresh every ' + REFRESH_SEC + 's');
  return rendered;
}

function handleFetchFailure(e) {
  liveActive = false;
  showServerBanner(
    'SERVER DATA UNAVAILABLE — showing embedded demo / loaded file data (not live). ' +
    'Start sprint/92-journalserver.mjs and reload. Error: ' + (e && e.message ? e.message : String(e)));
  setSourceNote('Showing embedded demo / loaded file data (live fetch failed — see banner above).');
}

/* Test seam: render a stats object directly (used by headless smokes). */
globalThis.WinkitStats92 = { render: loadStatsObject, statsToViewModel };

function init() {
  const demoHost = $('demoStats');
  function loadDemo() {
    if (!demoHost) return;
    liveActive = false;
    showServerBanner('');
    setSourceNote('Showing the embedded real-fleet summary (generated from ~/.winkit/runs — see footer to regenerate).');
    loadStatsText(demoHost.textContent || '');
  }
  $('demoBtn').addEventListener('click', loadDemo);
  $('refreshBtn').addEventListener('click', () => {
    fetchLive(true).catch(handleFetchFailure);
  });

  const dz = $('dropzone');
  const fileInput = $('fileInput');
  $('openFileBtn').addEventListener('click', () => fileInput.click());
  function handleFile(file) {
    if (!file) return;
    const done = (text) => {
      liveActive = false;
      showServerBanner('');
      setSourceNote('Showing loaded file: ' + (file.name || 'journal report'));
      loadStatsText(text);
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

  // Demo first (instant paint), then live replace when the server answers.
  loadDemo();
  fetchLive(false).catch(handleFetchFailure);

  // 60s countdown; paused entirely while the tab is hidden.
  setInterval(() => {
    if (!liveActive || document.hidden) return;
    countdown--;
    const ri = $('refreshInfo');
    if (ri) ri.textContent = refreshInfoText();
    if (countdown <= 0) fetchLive(false).catch(handleFetchFailure);
  }, 1000);
  document.addEventListener('visibilitychange', () => {
    const ri = $('refreshInfo');
    if (ri) ri.textContent = refreshInfoText();
    if (!document.hidden && liveActive && countdown <= 0) fetchLive(false).catch(handleFetchFailure);
  });
}

init();
