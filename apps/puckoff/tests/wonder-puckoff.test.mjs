// WonderPuckOFF companion tests: additive lobby UI, presence, relay, offline.
// Runs apps/puckoff/wonder-puckoff.js in a tiny fake DOM + fake WonderMP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const pod = join(here, '..');
const source = readFileSync(join(pod, 'wonder-puckoff.js'), 'utf8');
const html = readFileSync(join(pod, 'index.html'), 'utf8');
const PANEL_ID = 'wmp-puckoff-panel';

/* ---------- tiny DOM ---------- */
class FakeNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attributes = {};
    this.listeners = {};
    this.style = {};
    this._text = '';
    this.value = '';
    this.hidden = false;
    this.disabled = false;
    this.id = '';
  }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
    if (k === 'id') this.id = String(v);
    if (k === 'hidden') this.hidden = true;
    if (k === 'value') this.value = String(v);
  }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null; }
  appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
  removeChild(child) { const i = this.children.indexOf(child); if (i >= 0) this.children.splice(i, 1); child.parentNode = null; return child; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  addEventListener(type, fn) { (this.listeners[type] || (this.listeners[type] = [])).push(fn); }
  removeEventListener(type, fn) {
    const list = this.listeners[type] || [];
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }
  dispatch(type, extra) {
    const event = Object.assign({ type, target: this, _stopped: false, stopPropagation() { this._stopped = true; } }, extra);
    for (const fn of this.listeners[type] || []) fn(event);
    return event;
  }
  select() {}
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this._text = String(v); this.children = []; }
}

function walk(node, out = []) {
  out.push(node);
  for (const child of node.children) walk(child, out);
  return out;
}
function findBy(node, pred) { return walk(node).find(pred) || null; }
function byId(doc, id) { return findBy(doc.body, (n) => n.id === id); }
function byText(node, text) { return findBy(node, (n) => n.tagName === 'BUTTON' && n.textContent === text); }
function byAria(node, label) { return findBy(node, (n) => n.attributes['aria-label'] === label); }

/* ---------- fake WonderMP ---------- */
function makeWonderMP() {
  const calls = { joins: [] };
  function clientFor(opts) {
    const client = {
      opts, online: true, reconnecting: false, mode: 'online',
      code: 'ABCD', playerId: 'p1', isHost: true, room: null,
      sent: [], states: [], readyCalls: [], left: false,
      inviteUrl() { return 'https://example.test/apps/puckoff/?room=' + this.code; },
      send(event, data) { this.sent.push({ event, data }); return true; },
      setState(state) { this.states.push(state); return true; },
      setReady(v) { this.readyCalls.push(v); },
      leave() { this.left = true; },
    };
    const room = {
      code: 'ABCD', game: 'puckoff', hostId: 'p1', status: 'open',
      players: [
        { id: 'p1', slot: 0, name: opts.name, host: true, ready: false, connected: true },
        { id: 'p2', slot: 1, name: 'Bob', host: false, ready: true, connected: true },
      ],
    };
    client.room = room;
    opts.onRoom(room);
    return client;
  }
  return {
    calls,
    join(opts) { calls.joins.push(opts); return Promise.resolve(clientFor(opts)); },
    create(opts) { opts.create = true; return this.join(opts); },
  };
}

/* ---------- sandbox ---------- */
function boot(opts = {}) {
  const doc = {
    readyState: 'complete',
    body: new FakeNode('body'),
    createElement: (tag) => new FakeNode(tag),
    getElementById: (id) => byId(doc, id),
    addEventListener() {},
    execCommand() { return true; },
  };
  const store = new Map();
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  const copied = [];
  const navigator = { clipboard: { writeText: (t) => { copied.push(t); return Promise.resolve(); } } };
  const location = {
    search: opts.search || '',
    href: 'https://example.test/apps/puckoff/' + (opts.search || ''),
    hostname: 'example.test',
    origin: 'https://example.test',
  };
  const timers = [];
  const setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
  const clearTimeout = (id) => { if (timers[id - 1]) timers[id - 1] = null; };
  const win = { innerWidth: opts.width || 1280, location, navigator, localStorage };
  if (!opts.offline) win.WonderMP = makeWonderMP();
  const sandbox = {
    window: win, document: doc, location, navigator, localStorage,
    URLSearchParams, URL, setTimeout, clearTimeout,
    console: { log() {}, warn() {}, error() {} },
  };
  vm.runInNewContext(source, sandbox, { filename: 'wonder-puckoff.js' });
  return { sandbox, doc, win, mp: win.WonderMP, copied, timers };
}
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
const panelOf = (doc) => byId(doc, PANEL_ID);

/* ---------- static wiring ---------- */
test('index.html loads wonder-mp.js and the companion without touching the bundle', () => {
  assert.match(html, /<script[^>]+src="[^"]*wonder-mp\.js"/);
  assert.match(html, /<script[^>]+src="\.\/wonder-puckoff\.js"/);
  assert.match(html, /src="\.\/static\/js\/main\.34875941\.js"/);
  new vm.Script(source); // companion parses
});

/* ---------- offline ---------- */
test('offline: no WonderMP library means no panel and no side effects', () => {
  const { doc, sandbox } = boot({ offline: true });
  assert.equal(panelOf(doc), null);
  assert.equal(sandbox.window.WonderPuckoffMP, undefined);
});

test('offline fallback client keeps the panel honest and the game usable', async () => {
  const { doc, mp } = boot();
  mp.join = (opts) => {
    const client = {
      online: false, reconnecting: false, mode: 'local', code: null, playerId: null,
      isHost: false, room: null, inviteUrl: () => '',
      send: () => false, setState: () => false, setReady() {}, leave() {},
    };
    opts.onStatus({ online: false, reason: 'VPS connection timed out' });
    opts.onRoom({ code: null, game: 'puckoff', status: 'local', players: [{ id: 'local', name: 'Player', host: true, ready: true, connected: true }] });
    return Promise.resolve(client);
  };
  await flush();
  byText(panelOf(doc), 'Create room').dispatch('click');
  await flush();
  const status = findBy(panelOf(doc), (n) => /Solo \(offline\)/.test(n.textContent));
  assert.ok(status, 'offline status is shown');
  assert.equal(byText(panelOf(doc), 'Ready').parentNode.parentNode.hidden, true, 'lobby controls stay hidden while offline');
  assert.equal(byAria(panelOf(doc), 'Invite link').parentNode.hidden, true, 'invite row stays hidden while offline');
});

/* ---------- room create / join ---------- */
test('create room calls WonderMP.join with the puckoff lobby key', async () => {
  const { doc, mp } = boot();
  byText(panelOf(doc), 'Create room').dispatch('click');
  await flush();
  assert.equal(mp.calls.joins.length, 1);
  const opts = mp.calls.joins[0];
  assert.equal(opts.game, 'puckoff');
  assert.equal(opts.create, true);
  assert.equal(opts.name, 'Player');
  assert.equal(opts.maxPlayers, 4);
});

test('join by code and quick play pass the right options', async () => {
  const { doc, mp } = boot();
  const code = byAria(panelOf(doc), 'Room code');
  code.value = 'wxyz';
  code.dispatch('input');
  assert.equal(code.value, 'WXYZ');
  byText(panelOf(doc), 'Join').dispatch('click');
  await flush();
  assert.equal(mp.calls.joins[0].code, 'WXYZ');
  byText(panelOf(doc), 'Quick play').dispatch('click');
  await flush();
  assert.equal(mp.calls.joins.length, 2);
  assert.ok(!mp.calls.joins[1].code);
  assert.ok(!mp.calls.joins[1].create);
});

test('?room= deep link auto-joins that room', async () => {
  const { mp } = boot({ search: '?room=deep' });
  await flush();
  assert.equal(mp.calls.joins.length, 1);
  assert.equal(mp.calls.joins[0].code, 'DEEP');
});

/* ---------- presence ---------- */
test('presence list shows players, host and ready badges; ready toggles', async () => {
  const { doc, mp, win } = boot();
  byText(panelOf(doc), 'Create room').dispatch('click');
  await flush();
  const panel = panelOf(doc);
  assert.equal(byText(panel, 'Ready').parentNode.parentNode.hidden, false, 'lobby is visible when online');
  assert.equal(byText(panel, 'Ready').parentNode.parentNode.style.display, 'flex');
  const presence = byAria(panel, 'Players in room');
  assert.match(presence.textContent, /Player/);
  assert.match(presence.textContent, /Bob/);
  assert.match(presence.textContent, /host/);
  assert.match(presence.textContent, /ready/);
  byText(panel, 'Ready').dispatch('click');
  const client = win.WonderPuckoffMP.client;
  assert.deepEqual(client.readyCalls, [true]);
});

/* ---------- invite ---------- */
test('invite link is the ?room= URL and copies to the clipboard', async () => {
  const { doc, copied } = boot();
  byText(panelOf(doc), 'Create room').dispatch('click');
  await flush();
  const panel = panelOf(doc);
  const invite = byAria(panel, 'Invite link');
  assert.equal(invite.value, 'https://example.test/apps/puckoff/?room=ABCD');
  byText(panel, 'Copy').dispatch('click');
  assert.deepEqual(copied, [invite.value]);
});

/* ---------- relay ---------- */
test('message relay sends chat and renders incoming events', async () => {
  const { doc, mp, win } = boot();
  byText(panelOf(doc), 'Create room').dispatch('click');
  await flush();
  const panel = panelOf(doc);
  const chat = byAria(panel, 'Message room');
  chat.value = 'hello arena';
  byText(panel, 'Send').dispatch('click');
  const client = win.WonderPuckoffMP.client;
  assert.equal(client.sent.length, 1);
  assert.equal(client.sent[0].event, 'chat');
  assert.equal(client.sent[0].data.text, 'hello arena');

  let relayed = null;
  win.WonderPuckoffMP.onMsg((m) => { relayed = m; });
  mp.calls.joins[0].onMsg({ event: 'chat', data: { text: 'yo' }, fromName: 'Bob' });
  assert.equal(relayed.event, 'chat');
  assert.match(panel.textContent, /Bob: yo/);
});

test('state relay: host snapshot on room, incoming state, and API relayState', async () => {
  const { doc, mp, win } = boot();
  byText(panelOf(doc), 'Create room').dispatch('click');
  await flush();
  const client = win.WonderPuckoffMP.client;
  assert.ok(client.states.length >= 1, 'host publishes a lobby snapshot');
  const snapshot = client.states[0];
  assert.equal(snapshot.game, 'puckoff');
  assert.equal(snapshot.code, 'ABCD');
  assert.equal(snapshot.players.length, 2);

  let received = null;
  win.WonderPuckoffMP.onState((s) => { received = s; });
  mp.calls.joins[0].onState({ turn: 3 }, 'p1');
  assert.deepEqual(received, { turn: 3 });
  assert.match(panelOf(doc).textContent, /State relay: host snapshot/);

  assert.equal(win.WonderPuckoffMP.relayState({ score: [1, 0] }), true);
  assert.deepEqual(client.states[client.states.length - 1], { score: [1, 0] });
});

/* ---------- isolation + lifecycle ---------- */
test('panel swallows game key/click events while typing', async () => {
  const { doc } = boot();
  byText(panelOf(doc), 'Create room').dispatch('click');
  await flush();
  const event = panelOf(doc).dispatch('keydown', { key: 'w' });
  assert.equal(event._stopped, true);
});

test('leave disconnects and restoring the lobby is idempotent', async () => {
  const { doc, win, sandbox } = boot();
  byText(panelOf(doc), 'Create room').dispatch('click');
  await flush();
  const client = win.WonderPuckoffMP.client;
  byText(panelOf(doc), 'Leave').dispatch('click');
  assert.equal(client.left, true);
  assert.equal(win.WonderPuckoffMP.client, null);
  // running the companion again must not stack a second panel
  vm.runInNewContext(source, sandbox);
  assert.equal(walk(doc.body).filter((n) => n.id === PANEL_ID).length, 1);
});
