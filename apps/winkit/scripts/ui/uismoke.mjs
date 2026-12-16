#!/usr/bin/env node
/*
 * 125-uismoke.mjs — headless UI smoke harness for the winkit observability servers.
 *
 * Boots each sibling server as a subprocess on an ephemeral port against TEMP
 * fixtures (plus one clearly-labeled REAL-READONLY portal row against
 * ~/.winkit), drives headless Chrome over CDP (built-in fetch/WebSocket —
 * no puppeteer), and asserts rendered DOM per surface. Falls back to
 * fetch-level text assertions when no Chrome binary is found (SKIP-BROWSER
 * verdict per surface, stated plainly in the report — never silently).
 *
 *   node sprint/125-uismoke.mjs [--json] [--keep-temp] [--no-real-row]
 *                               [--chrome PATH] [--timeout-ms N]
 *
 * Servers exercised (by subprocess, read-only against fixtures):
 *   99-portal.mjs        #stores #journals #daemon #tail surfaces
 *   80-reportserver.mjs  stores page
 *   92-journalserver.mjs journal analytics page
 *   103-journalserver.mjs live tail page
 * Exit 1 iff any assertion FAILs. Screenshots + temp dirs are removed on exit
 * unless --keep-temp (sizes are reported before removal).
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SECRET = 'SECRET_SMOKE_125';

/* ───────────────────────── pure helpers (unit-tested) ───────────────────────── */

export function defaultChromeProbes() {
  const tried = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ];
  if (process.env.CHROME_PATH) tried.unshift(process.env.CHROME_PATH);
  if (process.env.GOOGLE_CHROME_BIN) tried.unshift(process.env.GOOGLE_CHROME_BIN);
  return tried;
}

export function findChromeBinary(probes = defaultChromeProbes()) {
  // `tried` always reports the full probe list (evidence), `path` is the first hit.
  let found = null;
  for (const p of probes) {
    if (found) continue;
    try {
      if (fs.statSync(p).isFile()) found = p;
    } catch { /* keep probing */ }
  }
  return { path: found, tried: [...probes] };
}

export function decideBrowserLevel(chromePath) {
  return chromePath ? 'cdp' : 'fetch-level';
}

export function parseListeningPort(text) {
  const m = String(text || '').match(/127\.0\.0\.1:(\d{1,5})/);
  return m ? Number(m[1]) : null;
}

/** Tiny HTML→text strip for fetch-level assertions (script/style removed). */
export function stripHtmlToText(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

export function createReport() {
  const rows = [];
  return {
    rows,
    add(surface, name, pass, detail = '') {
      rows.push({ surface, name, pass: !!pass, detail: String(detail || '') });
    },
    counts() {
      let pass = 0, fail = 0;
      for (const r of rows) r.pass ? pass++ : fail++;
      return { pass, fail, total: rows.length };
    },
    exitCode() { return rows.some((r) => !r.pass) ? 1 : 0; },
    table() {
      const lines = [];
      lines.push('surface | assertion | result | detail');
      lines.push('--- | --- | --- | ---');
      for (const r of rows) {
        lines.push(r.surface + ' | ' + r.name + ' | ' + (r.pass ? 'PASS' : 'FAIL') + ' | ' + r.detail.replace(/\|/g, '/'));
      }
      const c = this.counts();
      lines.push('--- | TOTAL ' + c.total + ' | ' + c.pass + ' pass / ' + c.fail + ' fail |');
      return lines.join('\n');
    },
    toJSON(extra = {}) {
      return { generatedAt: new Date().toISOString(), ...extra, counts: this.counts(), exitCode: this.exitCode(), rows };
    }
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ───────────────────────── server lifecycle ───────────────────────── */

export async function bootServer({ script, args = [], label = 'server', timeoutMs = 10000, healthPath = '/api/health' }) {
  const child = spawn(process.execPath, [script, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d.toString('utf8'); });
  child.stderr.on('data', (d) => { err += d.toString('utf8'); });
  let exited = null;
  const exitPromise = new Promise((res) => child.once('exit', (code, signal) => { exited = { code, signal }; res(exited); }));

  const deadline = Date.now() + timeoutMs;
  let port = null;
  while (Date.now() < deadline && !port) {
    port = parseListeningPort(out);
    if (!port) await sleep(50);
  }
  if (!port) {
    child.kill('SIGKILL');
    throw new Error(label + ' did not report a port within ' + timeoutMs + 'ms\nstdout:\n' + out + '\nstderr:\n' + err);
  }
  // Health-wait (any HTTP response < 500 counts as up for boot purposes).
  let healthy = false;
  while (Date.now() < deadline && !healthy) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}${healthPath}`);
      healthy = res.status < 500;
      if (res.text) await res.text().catch(() => {});
    } catch { /* not up yet */ }
    if (!healthy) await sleep(50);
  }
  if (!healthy) {
    child.kill('SIGKILL');
    throw new Error(label + ' did not become healthy at ' + healthPath + '\nstdout:\n' + out + '\nstderr:\n' + err);
  }
  async function stop() {
    if (exited) return { code: exited.code, prompt: true };
    const t0 = Date.now();
    child.kill('SIGTERM');
    const raced = await Promise.race([
      exitPromise.then(() => 'exited'),
      sleep(4000).then(() => 'timeout')
    ]);
    if (raced === 'timeout') {
      try { child.kill('SIGKILL'); } catch { /* gone */ }
      await exitPromise.catch(() => {});
      return { code: exited ? exited.code : null, prompt: false, ms: Date.now() - t0 };
    }
    return { code: exited ? exited.code : null, prompt: true, ms: Date.now() - t0 };
  }
  return { child, port, label, output: () => out + err, stop, exitPromise };
}

/* ───────────────────────── CDP chrome driver ───────────────────────── */

export class CdpBrowser {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.seq = 0;
    this.pending = new Map();
    this.exceptions = [];
    this.consoleErrors = [];
    this.favicon404s = 0;
    this.other404s = [];
    this.ws = null;
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; });
    this.ws.onmessage = (m) => {
      let msg;
      try { msg = JSON.parse(m.data); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        resolve(msg);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params && msg.params.exceptionDetails;
        this.exceptions.push((d && d.exception && d.exception.description) || (d && d.text) || 'exception');
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params && msg.params.type === 'error') {
        this.consoleErrors.push((msg.params.args || []).map((a) => a.value || a.description || '').join(' '));
      } else if (msg.method === 'Network.responseReceived') {
        const r = msg.params && msg.params.response;
        if (r && r.status === 404) {
          if (r.url.includes('favicon.ico')) this.favicon404s++;
          else this.other404s.push(r.url);
        }
      }
    };
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Network.enable');
    return this;
  }
  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve) => {
      this.pending.set(id, { resolve });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evalJs(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) {
      throw new Error('evaluate failed: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 400) + ' :: ' + expr.slice(0, 120));
    }
    return r.result && r.result.result ? r.result.result.value : undefined;
  }
  async navigate(url) {
    await this.send('Page.navigate', { url });
  }
  async waitForEval(expr, desc, timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs;
    let lastErr = null;
    while (Date.now() < deadline) {
      try {
        const v = await this.evalJs(expr);
        if (v) return v;
      } catch (e) { lastErr = e; }
      await sleep(100);
    }
    throw new Error('timeout waiting for: ' + desc + (lastErr ? ' (last: ' + lastErr.message.slice(0, 200) + ')' : ''));
  }
  async screenshot(filePath) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    const resObj = r.result || {};
    const b64 = resObj.data || (resObj.result && resObj.result.data);
    if (!b64) throw new Error('screenshot returned no data');
    const buf = Buffer.from(b64, 'base64');
    await fsp.writeFile(filePath, buf);
    return buf.length;
  }
  errorCounts() {
    return {
      exceptions: this.exceptions.length,
      consoleErrors: this.consoleErrors.length,
      favicon404s: this.favicon404s,
      other404s: this.other404s.length,
      detail: [
        ...this.exceptions.map((e) => 'exception: ' + String(e).slice(0, 160)),
        ...this.consoleErrors.map((e) => 'console: ' + String(e).slice(0, 160)),
        ...this.other404s.map((u) => '404: ' + u)
      ].join(' ;; ').slice(0, 400)
    };
  }
  close() {
    try { this.ws.close(); } catch { /* gone */ }
  }
}

export async function launchChrome(binary, { profileDir, timeoutMs = 10000 } = {}) {
  const dbgPort = await freePort();
  const child = spawn(binary, [
    '--headless=new', '--disable-gpu', '--no-sandbox',
    `--remote-debugging-port=${dbgPort}`,
    `--user-data-dir=${profileDir}`,
    '--window-size=1280,1000',
    'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', () => {});
  child.stderr.on('data', () => {});
  const deadline = Date.now() + timeoutMs;
  let wsUrl = null;
  while (Date.now() < deadline && !wsUrl) {
    try {
      const res = await fetch(`http://127.0.0.1:${dbgPort}/json/list`);
      const targets = await res.json();
      const page = targets.find((t) => t.type === 'page');
      if (page && page.webSocketDebuggerUrl) wsUrl = page.webSocketDebuggerUrl;
    } catch { /* chrome still starting */ }
    if (!wsUrl) await sleep(100);
  }
  if (!wsUrl) {
    try { child.kill('SIGKILL'); } catch { /* gone */ }
    throw new Error('chrome CDP endpoint never came up on port ' + dbgPort);
  }
  const browser = await new CdpBrowser(wsUrl).connect();
  return { child, browser, dbgPort };
}

/* ───────────────────────── fetch-level fallback ───────────────────────── */

export async function fetchLevelCheck(url) {
  const res = await fetch(url);
  const html = await res.text();
  return { status: res.status, text: stripHtmlToText(html), html };
}

/* ───────────────────────── main smoke run ───────────────────────── */

const L = (o) => JSON.stringify(o);
const T0 = 1765800000000;

async function hashFileShort(file) {
  try {
    const buf = await fsp.readFile(file);
    return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16) + ':' + buf.length;
  } catch {
    return 'unreadable';
  }
}

export async function runSmoke(opts = {}) {
  const report = createReport();
  const timeoutMs = opts.timeoutMs || 8000;
  const keepTemp = !!opts.keepTemp;
  const includeReal = opts.realRow !== false;
  const baseTmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'winkit-125-smoke-'));
  const shotsDir = path.join(baseTmp, 'shots');
  await fsp.mkdir(shotsDir, { recursive: true });
  const homeDir = path.join(baseTmp, 'home');
  const runsDir = path.join(homeDir, 'runs');
  await fsp.mkdir(runsDir, { recursive: true });
  await fsp.writeFile(path.join(homeDir, 'notes.txt'), 'fixture file content with ' + SECRET + ' inside');

  const runA = 'aaaaaaaa-run-a';
  const journalFile = path.join(runsDir, runA + '.ndjson');
  await fsp.writeFile(journalFile, [
    L({ type: 'system', subtype: 'init', model: 'model-a', cwd: '/workspace', tools: ['Bash'], seq: 1, t: T0 }),
    L({ type: 'winkit', event: 'run:started', runId: runA, seq: 2, t: T0 + 100 }),
    L({ type: 'assistant', message: { content: [{ type: 'text', text: 'hello ' + SECRET }] }, seq: 3, t: T0 + 200 }),
    L({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'ls ' + SECRET } }] }, seq: 4, t: T0 + 300 }),
    L({ type: 'user', message: { content: [{ tool_use_id: 'tu1', type: 'tool_result', content: 'ok' }] }, seq: 5, t: T0 + 400 }),
    L({ type: 'winkit', event: 'checkpoint', turnId: 't1', preSha: 'a1', postSha: 'b2', filesChanged: 1, insertions: 2, deletions: 0, seq: 6, t: T0 + 500 }),
    L({ type: 'result', subtype: 'success', result: 'done', total_cost_usd: 0.25, seq: 7, t: T0 + 600 }),
    L({ type: 'winkit', event: 'exit', code: 0, seq: 8, t: T0 + 700 })
  ].join('\n') + '\n');
  await fsp.writeFile(path.join(runsDir, runA + '.meta.json'), JSON.stringify({
    runId: runA, status: 'completed', workspaceId: 'default', prompt: 'hidden ' + SECRET, lastSeq: 8
  }));

  const chromeFound = opts.chromePath !== undefined ? { path: opts.chromePath, tried: [opts.chromePath].filter(Boolean) } : findChromeBinary();
  const level = decideBrowserLevel(chromeFound.path);
  const info = {
    browserLevel: level,
    chromeBinary: chromeFound.path || null,
    chromeTried: chromeFound.tried,
    shots: [],
    surfaces: {}
  };

  const servers = [];
  async function boot(label, script, args) {
    const s = await bootServer({ script: path.join(HERE, script), args, label, timeoutMs });
    servers.push(s);
    return s;
  }

  let browser = null;
  let chromeChild = null;
  const errSnapshot = () => browser ? browser.errorCounts() : { exceptions: 0, consoleErrors: 0, favicon404s: 0, other404s: 0, detail: '' };
  function recordErrors(surface, before) {
    const now = errSnapshot();
    const fresh = {
      exceptions: now.exceptions - before.exceptions,
      consoleErrors: now.consoleErrors - before.consoleErrors,
      other404s: now.other404s - before.other404s
    };
    report.add(surface, 'no page exceptions/console errors (favicon 404 tolerated)', fresh.exceptions === 0 && fresh.consoleErrors === 0 && fresh.other404s === 0,
      'exceptions=' + fresh.exceptions + ' consoleErrors=' + fresh.consoleErrors + ' other404s=' + fresh.other404s + ' favicon404s=' + now.favicon404s +
      (now.detail ? ' | ' + now.detail.slice(0, 200) : ''));
    return fresh;
  }
  async function shot(surface, browserInst) {
    const file = path.join(shotsDir, surface.replace(/[^a-z0-9]+/gi, '-') + '.png');
    try {
      const size = await browserInst.screenshot(file);
      info.shots.push({ surface, file: path.basename(file), bytes: size });
      return size;
    } catch (e) {
      info.shots.push({ surface, file: path.basename(file), bytes: 0, error: String(e && e.message || e).slice(0, 120) });
      return 0;
    }
  }

  try {
    if (level === 'cdp') {
      const launched = await launchChrome(chromeFound.path, { profileDir: path.join(baseTmp, 'chrome-profile') });
      browser = launched.browser;
      chromeChild = launched.child;
    }

    /* ── Portal (fixture): stores / journals / daemon-DOWN / tail ── */
    const closedPort = await freePort();
    const portal = await boot('portal-fixture', 'portal.mjs', [
      '--port', '0', '--home', homeDir, '--runs-dir', runsDir,
      '--daemon-url', `http://127.0.0.1:${closedPort}`, '--tail-poll-ms', '50', '--heartbeat-ms', '1000'
    ]);
    const portalBase = `http://127.0.0.1:${portal.port}`;

    if (browser) {
      // #stores
      let snap = errSnapshot();
      await browser.navigate(portalBase + '/#stores');
      await browser.waitForEval(`document.getElementById('skStores') && document.getElementById('skStores').textContent !== '—'`, 'stores KPIs rendered');
      const skStores = await browser.evalJs(`document.getElementById('skStores').textContent`);
      const skVerdict = await browser.evalJs(`document.getElementById('skVerdict').textContent`);
      const storesText = await browser.evalJs(`document.body.innerText`);
      const storesRows = await browser.evalJs(`document.querySelectorAll('#storesRows tr').length`);
      report.add('portal#stores', 'KPI tiles present (stores=1 state-home)', skStores === '1' && storesRows >= 1, 'skStores=' + skStores + ' rows=' + storesRows);
      report.add('portal#stores', 'WARN no-backups verdict shown', skVerdict === 'WARN', 'verdict=' + skVerdict);
      report.add('portal#stores', 'secret absent from rendered page', !storesText.includes(SECRET));
      await shot('portal-stores', browser);
      recordErrors('portal#stores', snap);

      // #journals — counts must match the live API.
      snap = errSnapshot();
      await browser.navigate(portalBase + '/#journals');
      await browser.waitForEval(`document.getElementById('kpiRuns').textContent === '1'`, 'journals KPIs rendered');
      const apiStats = await (await fetch(portalBase + '/api/journals/stats')).json();
      const kpiRuns = await browser.evalJs(`document.getElementById('kpiRuns').textContent`);
      const kpiFrames = await browser.evalJs(`document.getElementById('kpiFrames').textContent`);
      const kpiCost = await browser.evalJs(`document.getElementById('kpiCost').textContent`);
      report.add('portal#journals', 'KPI counts match /api/stats (runs/frames/cost)',
        Number(kpiRuns) === apiStats.stats.fleet.runs && Number(kpiFrames) === apiStats.stats.fleet.frames && kpiCost === '$0.25',
        'dom runs/frames/cost=' + kpiRuns + '/' + kpiFrames + '/' + kpiCost + ' api=' + apiStats.stats.fleet.runs + '/' + apiStats.stats.fleet.frames + '/' + apiStats.stats.fleet.totalCostUsd);
      await shot('portal-journals', browser);
      recordErrors('portal#journals', snap);

      // #daemon DOWN (daemon-url points at a closed port)
      snap = errSnapshot();
      await browser.navigate(portalBase + '/#daemon');
      await browser.waitForEval(`document.getElementById('daemonBadge').textContent === 'DOWN'`, 'daemon DOWN badge');
      const daemonLine = await browser.evalJs(`document.getElementById('daemonStatusLine').textContent`);
      report.add('portal#daemon', 'DOWN badge honest when daemon absent', daemonLine.includes('unreachable'), daemonLine.slice(0, 140));
      recordErrors('portal#daemon', snap);

      // #tail LIVE + frames + pause/resume + tab-switch cleanup (server-side counts)
      snap = errSnapshot();
      await browser.navigate(portalBase + '/#tail');
      await browser.waitForEval(`document.getElementById('tailPill').textContent === 'LIVE'`, 'tail LIVE pill');
      await browser.waitForEval(`document.querySelectorAll('#tailStream .frame-row').length >= 8`, 'tail replay rows');
      const rowsBefore = await browser.evalJs(`document.querySelectorAll('#tailStream .frame-row').length`);
      await fsp.appendFile(journalFile, L({ type: 'log', line: 'smoke-live-append', seq: 9, t: T0 + 800 }) + '\n');
      await browser.waitForEval(`document.querySelectorAll('#tailStream .frame-row').length >= ${rowsBefore + 1}`, 'live appended row');
      await browser.evalJs(`document.getElementById('tailPauseBtn').click()`);
      await browser.waitForEval(`document.getElementById('tailPill').textContent === 'PAUSED'`, 'tail paused pill');
      await browser.evalJs(`document.getElementById('tailPauseBtn').click()`);
      await browser.waitForEval(`document.getElementById('tailPill').textContent === 'LIVE'`, 'tail resumed pill');
      const tailHealth = await (await fetch(portalBase + '/api/health')).json();
      report.add('portal#tail', 'LIVE pill + frames render + pause/resume',
        tailHealth.tail.subscribers >= 1, 'rows=' + rowsBefore + '->' + (rowsBefore + 1) + ' subscribers=' + tailHealth.tail.subscribers);
      await browser.evalJs(`document.getElementById('tab-stores').click()`);
      await sleep(600);
      const afterSwitch = await (await fetch(portalBase + '/api/health')).json();
      report.add('portal#tail', 'tab switch closes EventSource (server subscribers back to 0)',
        afterSwitch.tail.subscribers === 0 && afterSwitch.tail.watchers === 0,
        'tail=' + JSON.stringify(afterSwitch.tail));
      await shot('portal-tail', browser);
      recordErrors('portal#tail', snap);
    } else {
      const storesHtml = await fetchLevelCheck(portalBase + '/#stores');
      report.add('portal#stores', 'fetch-level: page shell served', storesHtml.status === 200 && storesHtml.text.includes('Stores'), 'SKIP-BROWSER');
      const apiStats = await (await fetch(portalBase + '/api/journals/stats')).json();
      report.add('portal#journals', 'fetch-level: /api/stats shape', apiStats.stats && apiStats.stats.fleet.runs === 1, 'SKIP-BROWSER');
      const dh = await (await fetch(portalBase + '/api/daemon/health')).json();
      report.add('portal#daemon', 'fetch-level: daemon-down honest shape', dh.ok === false, 'SKIP-BROWSER');
    }

    /* ── Portal daemon LIVE row (temp daemon) ── */
    const tempDaemon = http.createServer((rq, rs) => {
      rs.writeHead(200, { 'content-type': 'application/json' });
      rs.end(JSON.stringify({ status: 'ready', ready: true, degraded: false, checks: { daemon: { up: true }, docker: { status: 'ok' } }, reasons: [], version: 'temp', uptimeMs: 99 }));
    });
    await new Promise((res) => tempDaemon.listen(0, '127.0.0.1', res));
    const tempDaemonPort = tempDaemon.address().port;
    const portalLive = await boot('portal-daemon-live', 'portal.mjs', [
      '--port', '0', '--home', homeDir, '--runs-dir', runsDir, '--daemon-url', `http://127.0.0.1:${tempDaemonPort}`
    ]);
    try {
      if (browser) {
        const snapL = errSnapshot();
        await browser.navigate(`http://127.0.0.1:${portalLive.port}/#daemon`);
        await browser.waitForEval(`document.getElementById('daemonBadge').textContent === 'LIVE'`, 'daemon LIVE badge');
        const checks = await browser.evalJs(`document.querySelectorAll('#daemonChecks tr').length`);
        report.add('portal#daemon-live', 'LIVE badge + checks table with temp daemon', checks >= 2, 'check rows=' + checks);
        recordErrors('portal#daemon-live', snapL);
      } else {
        const dh = await (await fetch(`http://127.0.0.1:${portalLive.port}/api/daemon/health`)).json();
        report.add('portal#daemon-live', 'fetch-level: daemon proxy ok', dh.ok === true, 'SKIP-BROWSER');
      }
    } finally {
      await new Promise((res) => tempDaemon.close(() => res()));
    }

    /* ── 80 stores server page ── */
    try { const s80 = await boot('stores-80', 'reportserver.mjs', ['--port', '0', '--home', homeDir]);
    if (browser) {
      const snap80 = errSnapshot();
      await browser.navigate(`http://127.0.0.1:${s80.port}/`);
      await browser.waitForEval(`document.body && (document.body.innerText.includes('state-home') || document.body.innerText.includes('NO-BACKUPS-EXIST') || document.body.innerText.includes('store(s) inventoried'))`, '80 page rendered stores');
      await browser.waitForEval(`document.body.innerText.includes('State home (live)')`, '80 stores table row rendered');
      const bodyText = await browser.evalJs(`document.body.innerText`);
      report.add('stores80', 'page renders state-home store + verdict/risk section present',
        bodyText.includes('State home (live)') && bodyText.includes('UNENCRYPTED CREDENTIAL-BEARING STORES'), 'text snippet: ' + bodyText.replace(/\s+/g, ' ').slice(0, 140));
      report.add('stores80', 'secret absent from rendered page', !bodyText.includes(SECRET));
      await shot('stores80', browser);
      recordErrors('stores80', snap80);
    } else {
      const chk = await fetchLevelCheck(`http://127.0.0.1:${s80.port}/`);
      report.add('stores80', 'fetch-level: page shell served 200', chk.status === 200, 'SKIP-BROWSER');
    } } catch (e) { report.add('stores80', 'surface completed', false, String((e && e.message) || e).slice(0, 220)); }

    /* ── 92 journal server page ── */
    try { const s92 = await boot('journals-92', 'journalserver.mjs', ['--port', '0', '--runs-dir', runsDir]);
    if (browser) {
      const snap92 = errSnapshot();
      await browser.navigate(`http://127.0.0.1:${s92.port}/`);
      await browser.waitForEval(`document.getElementById('kpiRuns') && document.getElementById('kpiRuns').textContent === '1'`, '92 KPIs rendered');
      const k92 = await browser.evalJs(`document.getElementById('kpiRuns').textContent + '/' + document.getElementById('kpiFrames').textContent + '/' + document.getElementById('kpiCost').textContent`);
      report.add('journals92', 'KPIs match fixture (1 run / 9 frames incl. append / $0.25)', k92 === '1/9/$0.25', 'kpi=' + k92);
      await shot('journals92', browser);
      recordErrors('journals92', snap92);
    } else {
      const chk = await fetchLevelCheck(`http://127.0.0.1:${s92.port}/`);
      report.add('journals92', 'fetch-level: page shell served 200', chk.status === 200, 'SKIP-BROWSER');
    } } catch (e) { report.add('journals92', 'surface completed', false, String((e && e.message) || e).slice(0, 220)); }

    /* ── 103 tail server page ── */
    try { const s103 = await boot('tail-103', 'journaltail-server.mjs', ['--port', '0', '--runs-dir', runsDir, '--poll-ms', '100', '--heartbeat-ms', '1000']);
    if (browser) {
      const snap103 = errSnapshot();
      await browser.navigate(`http://127.0.0.1:${s103.port}/`);
      await browser.waitForEval(`document.getElementById('connPill') && document.getElementById('connPill').textContent === 'LIVE'`, '103 LIVE pill');
      await browser.waitForEval(`document.querySelectorAll('.frame-row').length >= 9`, '103 frames rendered');
      const rows103 = await browser.evalJs(`document.querySelectorAll('.frame-row').length`);
      report.add('tail103', 'LIVE pill + replayed frames render', rows103 >= 9, 'rows=' + rows103);
      await shot('tail103', browser);
      recordErrors('tail103', snap103);
    } else {
      const chk = await fetchLevelCheck(`http://127.0.0.1:${s103.port}/`);
      report.add('tail103', 'fetch-level: page shell served 200', chk.status === 200, 'SKIP-BROWSER');
    } } catch (e) { report.add('tail103', 'surface completed', false, String((e && e.message) || e).slice(0, 220)); }

    /* ── REAL-READONLY portal row ── */
    if (includeReal) {
      const realHome = path.join(os.homedir(), '.winkit');
      const newest = fs.readdirSync(path.join(realHome, 'runs')).filter((f) => f.endsWith('.ndjson')).sort();
      const newestFile = newest.length ? path.join(realHome, 'runs', newest[newest.length - 1]) : null;
      const hashBefore = newestFile ? await hashFileShort(newestFile) : 'none';
      let realPortal = null;
      try {
        realPortal = await boot('portal-real-readonly', 'portal.mjs', ['--port', '0', '--home', realHome]);
        try {
        const apiStats = await (await fetch(`http://127.0.0.1:${realPortal.port}/api/journals/stats`)).json();
        if (browser) {
          const snapR = errSnapshot();
          await browser.navigate(`http://127.0.0.1:${realPortal.port}/#journals`);
          await browser.waitForEval(`document.getElementById('kpiRuns') && document.getElementById('kpiRuns').textContent !== '—'`, 'real KPIs rendered');
          const rk = await browser.evalJs(`document.getElementById('kpiRuns').textContent + '/' + document.getElementById('kpiFrames').textContent + '/' + document.getElementById('kpiCost').textContent`);
          const expect = apiStats.stats.fleet.runs + '/' + apiStats.stats.fleet.frames + '/' + (apiStats.stats.fleet.totalCostUsd === null ? '—' : '$' + Number(apiStats.stats.fleet.totalCostUsd).toFixed(2));
          report.add('portal#real-readonly', 'real KPIs match live /api/stats (read-only row)', rk === expect, 'dom=' + rk + ' api=' + expect);
          await shot('portal-real', browser);
          recordErrors('portal#real-readonly', snapR);
        } else {
          report.add('portal#real-readonly', 'fetch-level: /api/stats fleet shape', apiStats.stats && apiStats.stats.fleet.runs > 0, 'SKIP-BROWSER runs=' + (apiStats.stats && apiStats.stats.fleet.runs));
        }
        } finally {
          if (realPortal) {
            const stopRes = await realPortal.stop();
            report.add('portal#real-readonly', 'real portal SIGTERM prompt exit', stopRes.prompt && stopRes.code === 0, 'code=' + stopRes.code + ' prompt=' + stopRes.prompt);
          }
          const hashAfter = newestFile ? await hashFileShort(newestFile) : 'none';
          report.add('portal#real-readonly', 'real journal file hash unchanged (read-only proof)', hashBefore === hashAfter, hashBefore + ' -> ' + hashAfter);
        }
      } catch (e) { report.add('portal#real-readonly', 'surface completed', false, String((e && e.message) || e).slice(0, 220)); }
    }

    // Teardown promptness for every booted server (103-hang class guard).
    for (const s of servers) {
      const res = await s.stop();
      report.add('teardown:' + s.label, 'SIGTERM prompt exit', res.prompt && res.code === 0, 'code=' + res.code + ' prompt=' + res.prompt + ' ms=' + (res.ms != null ? res.ms : '?'));
    }
  } catch (e) {
    report.add('harness', 'run completed without harness exception', false, String(e && e.stack ? e.stack : e).slice(0, 300));
  } finally {
    for (const s of servers) { try { await s.stop(); } catch { /* already down */ } }
    if (browser) browser.close();
    if (chromeChild) {
      try { chromeChild.kill('SIGTERM'); } catch { /* gone */ }
      await sleep(300);
      try { chromeChild.kill('SIGKILL'); } catch { /* gone */ }
    }
    info.keptTemp = keepTemp;
    info.tempDir = keepTemp ? baseTmp : '(removed)';
    if (!keepTemp) {
      await fsp.rm(baseTmp, { recursive: true, force: true }).catch((e) => {
        console.error('[uismoke] temp cleanup failed (left in place): ' + (e && e.message ? e.message : String(e)));
      });
    }
  }
  return { report, info };
}

/* ── CLI ─────────────────────────────────────────────────── */

export function parseArgs(argv) {
  const args = { json: false, keepTemp: false, realRow: true, chromePath: undefined, timeoutMs: 8000, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.indexOf('=');
    const flag = eq > 0 ? a.slice(0, eq) : a;
    const next = () => {
      if (eq > 0) return a.slice(eq + 1);
      const v = argv[++i];
      if (v === undefined) throw new Error('missing value for ' + flag);
      return v;
    };
    switch (flag) {
      case '--json': args.json = true; break;
      case '--keep-temp': args.keepTemp = true; break;
      case '--no-real-row': args.realRow = false; break;
      case '--real-row': args.realRow = true; break;
      case '--chrome': args.chromePath = next(); break;
      case '--timeout-ms': {
        const n = Number(next());
        if (!Number.isFinite(n) || n <= 0) throw new Error('--timeout-ms needs a number > 0');
        args.timeoutMs = n;
        break;
      }
      case '--help': case '-h': args.help = true; break;
      default: throw new Error('unknown argument: ' + a);
    }
  }
  return args;
}

const USAGE = [
  'Usage: node sprint/125-uismoke.mjs [--json] [--keep-temp] [--no-real-row] [--chrome PATH] [--timeout-ms N]',
  'Boots 99/80/92/103 servers on ephemeral ports against temp fixtures (+ one labeled',
  'real-readonly portal row), drives headless Chrome via CDP (or fetch-level checks',
  'when no Chrome binary is found), prints a surface|assertion|pass/fail table.',
  'Exit 1 iff any assertion FAILs.'
].join('\n');

export async function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    process.stderr.write(String(e && e.message ? e.message : e) + '\n' + USAGE);
    return 2;
  }
  if (args.help) { process.stdout.write(USAGE + '\n'); return 0; }
  const { report, info } = await runSmoke({
    keepTemp: args.keepTemp,
    realRow: args.realRow,
    chromePath: args.chromePath,
    timeoutMs: args.timeoutMs
  });
  if (args.json) {
    process.stdout.write(JSON.stringify(report.toJSON({ browserLevel: info.browserLevel, chromeBinary: info.chromeBinary, shots: info.shots }), null, 2) + '\n');
  } else {
    process.stdout.write(report.table() + '\n');
    process.stdout.write('browser level: ' + info.browserLevel + (info.chromeBinary ? ' (' + info.chromeBinary + ')' : ' (no Chrome binary found; tried: ' + info.chromeTried.join(', ') + ')') + '\n');
    if (info.shots.length) {
      process.stdout.write('screenshots (temp, removed unless --keep-temp):\n');
      for (const s of info.shots) process.stdout.write('  ' + s.surface + ' -> ' + s.file + ' (' + s.bytes + ' bytes)\n');
    }
  }
  return report.exitCode();
}

const IS_MAIN = (() => {
  try {
    return !!process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
  } catch {
    return false;
  }
})();

if (IS_MAIN) {
  main().then(
    (code) => { process.exitCode = code; },
    (err) => { process.stderr.write('uismoke failed: ' + (err && err.stack ? err.stack : String(err)) + '\n'); process.exitCode = 2; }
  );
}
