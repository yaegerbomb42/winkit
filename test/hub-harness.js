// WonderHub (assets/wonder-hub.js) DOM smoke test with minimal DOM shims.
const fs = tools.file_system;
const registryJson = JSON.parse((await fs.read_file({ path: '/home/user/repo/assets/apps-registry.json' })).content);
const hubSrc = (await fs.read_file({ path: '/home/user/repo/assets/wonder-hub.js' })).content;

const results = [];
const t = (n, c, extra) => { results.push({ name: n, pass: !!c, extra: extra === undefined ? null : JSON.stringify(extra).slice(0, 300) }); };

function makeEl(tag) {
  const el = {
    tagName: tag, style: {}, children: [], attributes: {},
    listeners: {},
    set textContent(v) { this._text = v; }, get textContent() { return this._text || ''; },
    set innerHTML(v) { this._html = v; }, get innerHTML() { return this._html || ''; },
    setAttribute(k, v) { this.attributes[k] = v; },
    getAttribute(k) { return this.attributes[k]; },
    hasAttribute(k) { return k in this.attributes; },
    appendChild(c) { this.children.push(c); return c; },
    remove() {},
    addEventListener(ev, cb) { (this.listeners[ev] || (this.listeners[ev] = [])).push(cb); },
    click() { (this.listeners.click || []).forEach(cb => cb({ target: this, stopPropagation() {} })); },
    scrollIntoView() {},
    querySelector() { return makeEl('div'); },
    querySelectorAll() { return []; },
  };
  return el;
}

function makeTimers() {
  const intervals = [];
  const timeouts = [];
  return {
    intervals, timeouts,
    setInterval: (cb) => { intervals.push(cb); return intervals.length; },
    clearInterval: (id) => { intervals[id - 1] = null; },
    setTimeout: (cb) => { timeouts.push(cb); return timeouts.length; },
  };
}

async function micro(n) { for (let i = 0; i < (n || 30); i++) await Promise.resolve(); }

async function tick(tm, rounds) {
  for (let k = 0; k < (rounds || 1); k++) {
    const snap = tm.intervals.slice();
    for (const cb of snap) if (cb) { try { cb(); } catch {} }
    let guard = 0;
    while (tm.timeouts.length && guard++ < 100) {
      const cbs = tm.timeouts.splice(0, tm.timeouts.length);
      for (const cb of cbs) { try { cb(); } catch {} }
    }
    await micro(20);
  }
}

function makeDoc(opts) {
  return {
    opts,
    readyState: 'complete', head: makeEl('head'), body: makeEl('body'),
    createElement: (t2) => makeEl(t2),
    getElementById: () => null,
    querySelector: (sel) => (sel.indexOf('iframe') !== -1
      ? (opts.iframeSrc ? { getAttribute: () => opts.iframeSrc } : null)
      : makeEl('div')),
    querySelectorAll: () => [],
    addEventListener: () => {},
  };
}

const URLSearchParamsShim = class {
  constructor(s) { this.s = s || ''; }
  get(k) {
    const m = this.s.match(new RegExp('[?&]' + k + '=([^&]*)'));
    return m ? m[1] : null;
  }
};

const registryFetch = async (url) => {
  if (url.indexOf('apps-registry.json') !== -1) return { ok: true, status: 200, json: async () => registryJson };
  return { ok: false, status: 404, json: async () => ({}) };
};

try {
  const factory = new Function('window', 'URLSearchParams', hubSrc + '\nreturn window.WonderHub;');
  const tm1 = makeTimers();
  const storage = (() => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; })();
  const win = {
    location: { search: '?app=stickshot-orig', href: 'https://yaegerbomb42.github.io/?app=stickshot-orig' },
    document: makeDoc({ iframeSrc: null }),
    localStorage: storage,
    MutationObserver: class { observe() {} disconnect() {} },
    setInterval: tm1.setInterval, clearInterval: tm1.clearInterval, setTimeout: tm1.setTimeout,
    fetch: registryFetch,
    URLSearchParams: URLSearchParamsShim,
  };
  const hub = factory(win, URLSearchParamsShim);
  t('hub boots without WonderID', !!hub && typeof hub.openPalette === 'function');
  await tick(tm1, 2);
  t('registry loaded', Array.isArray(hub.registry()) && hub.registry().length === 7, hub.registry() && hub.registry().length);
  t('pill appended to body', win.document.body.children.some(c => c.id === 'wonderhub-pill'), win.document.body.children.map(c => c.id));
  hub.toggleFavorite('stickshot-orig');
  t('favorite stored', hub.favorites().indexOf('stickshot-orig') !== -1, hub.favorites());
  hub.toggleFavorite('stickshot-orig');
  t('favorite toggled off', hub.favorites().indexOf('stickshot-orig') === -1, hub.favorites());
  // recents: poller sees a world iframe
  win.document.opts.iframeSrc = '/apps/world/index.html';
  await tick(tm1, 2);
  t('recent recorded from iframe observation', hub.recents().indexOf('world') !== -1, { recents: hub.recents() });

  // deep-link fallback: no matching card elements -> direct navigation
  const tm2 = makeTimers();
  const win2 = {
    location: { search: '', href: 'https://yaegerbomb42.github.io/' },
    document: makeDoc({ iframeSrc: null }),
    localStorage: storage,
    MutationObserver: class { observe() {} disconnect() {} },
    setInterval: tm2.setInterval, clearInterval: tm2.clearInterval, setTimeout: tm2.setTimeout,
    fetch: registryFetch,
    URLSearchParams: URLSearchParamsShim,
  };
  const hub2 = factory(win2, URLSearchParamsShim);
  await tick(tm2, 1);
  let navResult = null;
  win2.location = {
    search: '',
    get href() { return navResult || ''; },
    set href(v) { navResult = v; },
  };
  const modePromise = hub2.activatePod('winkit');
  for (let k = 0; k < 15 && !navResult; k++) {
    const snap = tm2.intervals.slice();
    for (const cb of snap) if (cb) { try { cb(); } catch {} }
    let guard = 0;
    while (tm2.timeouts.length && guard++ < 100) { const cbs = tm2.timeouts.splice(0); for (const cb of cbs) { try { cb(); } catch {} } }
    await micro(20);
  }
  const mode = await Promise.race([modePromise.catch(() => 'err'), (async () => { await micro(60); return 'timeout'; })()]);
  t('deep link falls back to direct nav when no card matches', navResult === '/apps/winkit/index.html', { navResult, mode });
} catch (e) {
  return { crashed: e.message, stack: String(e.stack).split('\n').slice(0, 5), results };
}
const passCount = results.filter(x => x.pass === true).length;
const fails = results.filter(x => x.pass === false);
return { passCount, failCount: fails.length, fails };
