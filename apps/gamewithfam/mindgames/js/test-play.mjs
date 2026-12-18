// Headless play-through of all 10 mind games: stubs just enough DOM to run the
// real play() loops to completion and asserts they terminate with a number.
// Imported (and awaited) by test.mjs so `node js/test.mjs` covers it.
import { GAMES } from './games/index.js';
import { TIMEOUT } from './ctx.js';

// ---- tiny DOM -----------------------------------------------------------------
class DomNode {}
class ClassList {
  constructor() { this.s = new Set(); }
  add(...c) { c.forEach((x) => this.s.add(x)); }
  remove(...c) { c.forEach((x) => this.s.delete(x)); }
  toggle(c, force) { const on = force === undefined ? !this.s.has(c) : !!force; on ? this.s.add(c) : this.s.delete(c); return on; }
  contains(c) { return this.s.has(c); }
}
class El extends DomNode {
  constructor(tag) {
    super();
    this.tagName = String(tag || 'div').toUpperCase();
    this.children = [];
    this.classList = new ClassList();
    this._style = {};
    this._style.setProperty = (k, v) => { this._style[k] = v; };
    this.style = this._style;
    this._attrs = {};
    this._listeners = {};
    this._text = '';
    this._html = '';
    this.disabled = false;
    this.hidden = false;
  }
  set className(v) { this.classList = new ClassList(); String(v).split(/\s+/).filter(Boolean).forEach((c) => this.classList.add(c)); }
  get className() { return [...this.classList.s].join(' '); }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text; }
  set innerHTML(v) {
    this._html = String(v);
    // Real markup isn't needed; svg()/list code only needs a firstChild with
    // setAttribute/style to poke at.
    this.children = this._html ? [new El('span')] : [];
  }
  get innerHTML() { return this._html; }
  setAttribute(k, v) { this._attrs[k] = v; if (k === 'hidden') this.hidden = true; }
  getAttribute(k) { return this._attrs[k]; }
  append(...nodes) {
    for (const n of nodes) this.children.push(typeof n === 'string' ? Object.assign(new DomNode(), { textContent: n }) : n);
  }
  replaceChildren(...nodes) { this.children = []; this._html = ''; this.append(...nodes); }
  remove() {}
  addEventListener(ev, fn, opts = {}) {
    const wrap = opts.once ? (e) => { this.removeEventListener(ev, wrap); fn(e); } : fn;
    (this._listeners[ev] = this._listeners[ev] || []).push(wrap);
  }
  removeEventListener(ev, fn) { const a = this._listeners[ev] || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); }
  dispatch(ev, arg = {}) {
    (this._listeners[ev] || []).forEach((f) => f(arg));
    if (typeof this['on' + ev] === 'function') this['on' + ev](arg);
  }
  get firstChild() { return this.children[0] || null; }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  get offsetWidth() { return 100; }
}
const appEl = new El('div');
const documentStub = {
  createElement: (t) => new El(t),
  createTextNode: (t) => Object.assign(new DomNode(), { textContent: String(t) }),
  querySelector: (sel) => (sel === '#app' ? appEl : null),
  querySelectorAll: () => [],
};
globalThis.document = documentStub;
globalThis.Node = DomNode;

// ---- fake runtime ---------------------------------------------------------------
function findByClass(root, cls) {
  if (root.classList && root.classList.contains(cls)) return root;
  for (const c of root.children || []) { const hit = findByClass(c, cls); if (hit) return hit; }
  return null;
}

export async function runPlayTests() {
  let fails = 0;
  let checks = 0;
  const check = (ok, msg) => { checks++; if (!ok) { fails++; console.log('FAIL', msg); } };

  for (const game of GAMES) {
    let chooseCalls = 0;
    let races = 0;
    let digitEntry = 0;
    let lastSlots = -1;
    const stage = new El('main');
    const hud = { set() {}, urgent() {} };
    const fx = { good() {}, bad() {}, tick() {}, click() {} };
    const ctx = {
      stage, hud, fx, TIMEOUT,
      aborted: false,
      abort() { this.aborted = true; },
      sleep: () => Promise.resolve(),
      choose(items = [], keymap = {}) {
        if (++chooseCalls > 5000) throw new Error(game.id + ': choose() runaway (possible infinite loop)');
        const vals = items.map(([, v]) => v);
        if (game.id === 'digits') {
          const slots = findByClass(stage, 'slots');
          const n = slots ? slots.children.length : 0;
          // New round ⇒ new slot elements even when the length repeats.
          const first = slots && slots.firstChild;
          if (first !== lastSlots) { lastSlots = first; digitEntry = 0; }
          if (digitEntry < n) { digitEntry++; return Promise.resolve(vals.find((v) => typeof v === 'number')); }
          return Promise.resolve(vals.includes('ok') ? 'ok' : vals[0]);
        }
        if (game.id === 'nback') return Promise.resolve(chooseCalls % 4 === 0 ? 'm' : TIMEOUT);
        // Mostly-perfect chimp play with an occasional wrong tap so strikes end it.
        if (game.id === 'chimp') return Promise.resolve(vals.length > 1 && chooseCalls % 7 === 0 ? vals[1] : vals[0]);
        return Promise.resolve(vals.length ? vals[0] : TIMEOUT);
      },
      timer() {
        const t = {
          expired: false, left: () => 0, stop() {},
          race(p) {
            races++;
            if (races > 4) { t.expired = true; return Promise.resolve(TIMEOUT); }
            return p;
          },
        };
        t.end = Promise.resolve(null);
        return t;
      },
    };
    try {
      const raw = await game.play(ctx);
      check(typeof raw === 'number' && Number.isFinite(raw), `${game.id}: play() terminates with a finite raw score (${raw})`);
    } catch (e) {
      check(false, `${game.id}: play() threw: ${e && e.message}`);
    }
  }
  console.log(fails ? `${fails} play-through failures` : `all ${GAMES.length} games play through headlessly (${checks} checks)`);
  if (fails) throw new Error(fails + ' play-through failures');
}

// Boot the real app shell (main.js runs home() on import) with a storage stub,
// then boot it again over corrupt/foreign storage to prove it self-heals.
export async function runMainBootTest() {
  let fails = 0;
  let checks = 0;
  const check = (ok, msg) => { checks++; if (!ok) { fails++; console.log('FAIL', msg); } };
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  globalThis.window = { scrollTo() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.addEventListener = () => {};
  globalThis.removeEventListener = () => {};

  await import('./main.js');
  check(appEl.children.length > 0, 'home screen renders on first boot');

  store.set('mindgames.v1', '{"runs":5,"best":"nope"}'); // valid JSON, wrong shape
  await import('./main.js?corrupt-storage');
  check(appEl.children.length > 0, 'home screen survives corrupt saved profile');

  console.log(fails ? `${fails} boot failures` : `app shell boots cleanly (${checks} checks)`);
  if (fails) throw new Error(fails + ' boot failures');
}
