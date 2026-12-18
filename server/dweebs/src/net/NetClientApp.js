// NetClientApp.js — the real client behind the APP→NET contract.
//
// NetClient (src/net) speaks the wire: rooms by code, slots, ticks, snapshots. The
// app shell speaks the UI: rooms by name, players, ready buttons, online counts.
// This file is the translation point, and its API IS the contract published in
// COORDINATION.md — MockNetClient is the drop-in twin for offline/fault-injection.
//
// What it does, in join order:
//   1. opens a real WebSocket to the server (or a public ?server= override),
//   2. sends name/type/color + token, gets a slot back,
//   3. maps the server's `room` message to the {code,players,settings} shape lobby
//      renders, where `you`/`host`/`ping` make the READY button work,
//   4. relays the server's `online` broadcast so the Play Online screen shows the
//      live number without joining anything.
// No accounts anywhere: identity is a name + a reconnect token in localStorage, the
// same as the character select. Delete your cookies and you are a new dweeb.

/* global CustomEvent, localStorage, setTimeout, clearTimeout */

import { PROTOCOL_VERSION, MAX_PLAYERS, RECONNECT_HOLD_MS, makeRoomCode, isRoomCode } from './protocol.js';
import { NetClient, defaultUrl } from './NetClient.js';
import { SimAdapter } from '../sim/simAdapter.js';

const TOKEN_KEY = 'dweebs.token';
const JOIN_RETRY_MS = 800;         // QA's dropped-join finding: a lost join must retry
const ONLINE_STALE_MS = 6000;      // no broadcast in a while → the number is a guess
// Reconnect backoff after a dropped socket: ~45 s of tries in total, which outlasts the
// server's slot hold (RECONNECT_HOLD_MS) so a phone that blips through a tunnel keeps its
// dweeb, and a server that restarts (deploy) is found again without a page reload.
/** Server error codes (protocol ERR) → the APP contract's codes + player-facing words. */
const JOIN_ERRORS = {
  room_not_found: ['ROOM_NOT_FOUND', 'Room not found'],
  server_full: ['ROOM_FULL', 'The servers are full right now'],
  not_in_room: ['NOT_CONNECTED', 'Not in a room'],
};
export const RECONNECT_DELAYS_MS = [600, 1200, 2400, 4000, 6000, 8000, 10000, 12000];

const err = (code, message) => { const e = new Error(message || code); e.code = code; return e; };
const tidyName = n => (String(n ?? '').trim().slice(0, 12) || 'dweeb');
import { VALID_TYPES } from '../player/characterList.js';
const tidyType = t => (VALID_TYPES.includes(t) ? t : 'cube');
const tidyColor = c => (/^#[0-9a-f]{6}$/i.test(c || '') ? c : '#8ec7ff');

/**
 * @param {object} [opts]
 * @param {string|null} [opts.serverUrl]  ws URL ('' = same-origin /ws via defaultUrl)
 * @param {string} [opts.playerName]
 */
export class NetClientApp {
  constructor({ serverUrl, playerName = 'dweeb' } = {}) {
    this.serverUrl = serverUrl || null;   // null = auto (same-origin in prod, :8787 in dev)
    this.playerName = tidyName(playerName);
    this.connected = false;
    this.room = null;             // APP shape {code,players,settings}, or null
    this.online = { humans: 0, rooms: 0, matches: 0, openRooms: 0, stale: true };
    this._wire = null;            // the NetClient underneath
    this._sim = null;             // SimAdapter prediction sim in the browser
    this._handlers = new Map();   // on() subscriptions
    this._profile = { name: this.playerName, archetype: 'cube', color: '#8ec7ff' };
    this._pending = null;         // the join in flight, if any
    this._lastOnlineAt = 0;
    this._closed = false;
    this._lastJoin = null;
    this._reconnecting = false;   // a backoff loop is running
    this._reconnectTimer = null;
    this._reconnectAttempt = 0;
    this._savedToken = '';        // last server-issued reconnect token (see _token)
    // Back on the network (wifi returns, laptop wakes): skip the rest of the backoff wait.
    this._onBrowserOnline = () => { if (this._reconnecting) this._reconnectNow(); };
    if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('online', this._onBrowserOnline);
  }

  get mocked() { return false; }
  get rttMs() { return Math.round(this._wire?.rttMs ?? -1); }

  /* ── in-match surface (the view cutover seam) ─────────────────────────────
   * The wire client owns prediction/reconciliation; these forward the exact
   * calls main.js needs: controller input in, frame update, entity render,
   * authoritative events out. Offline play never touches this object. */
  setInput(input) { this._wire?.setInput?.(input); }
  update(dt) { this._wire?.update?.(dt); }
  renderEntities() { return this._wire?.renderEntities?.(); }
  takeAuthoritative() { return this._wire?.takeAuthoritative?.() ?? []; }
  myEntityId() { return this._wire?.myAuthority?.()?.id ?? null; }

  /** Subscribe; returns an unsubscribe function (mirrors MockNetClient.on). */
  on(type, fn) {
    const h = e => fn(e.detail);
    if (!this._handlers.has(type)) this._handlers.set(type, new Set());
    this._handlers.get(type).add(h);
    return () => this._handlers.get(type)?.delete(h);
  }
  _emit(type, detail) {
    const set = this._handlers.get(type);
    if (!set) return;
    for (const h of [...set]) { try { h(new CustomEvent(type, { detail })); } catch { /* a UI handler must never kill the client */ } }
  }

  /** Open the socket (idempotent) and keep it open for the online count. */
  async connect() {
    if (this.connected && this._wire) return;
    this._closed = false;
    await this._openWire();
    this.connected = true;
    this._emit('connected', { mocked: false });
  }

  /**
   * Open one wire and resolve once its socket is open. Every status callback is bound to
   * the wire that produced it, so a stale socket closing late (the one we just replaced, a
   * failed attempt) can never knock the live connection over or start a second reconnect.
   */
  async _openWire() {
    this._closeWire();
    const sim = await SimAdapter.create({ players: MAX_PLAYERS, seed: (Date.now() % 2147483647) || 1 });
    this._sim = sim;
    const url = this.serverUrl || defaultUrl(typeof location !== 'undefined' ? location.search : '');
    let opened = false;
    let settle = null;              // the open promise's status hook, until it settles
    const wire = new NetClient({
      sim, url, codec: 'bin',
      onRoom: m => { if (wire === this._wire) this._onRoomMessage(m); },
      onStatus: s => {
        if (wire !== this._wire) return;             // a replaced/abandoned socket
        if (!opened) { settle?.(s); return; }
        this._onWireStatus(s);
      },
      // Forward in-match sim events to the app layer instead of dropping them:
      // the view cutover (syncViewFromState) consumes these once wired.
      onEvent: m => { if (wire === this._wire) this._emit('event', m); },
    });
    wire.onOnline = m => { if (wire === this._wire) this._onOnlineMessage(m); };
    this._wire = wire;
    await new Promise((resolve, reject) => {
      const fail = () => {
        clearTimeout(to);
        settle = null;
        if (wire === this._wire) this._closeWire();
        reject(err('SERVER_UNREACHABLE', 'Could not reach the server'));
      };
      const to = setTimeout(fail, 8000);
      settle = s => {
        if (s === 'connected') { opened = true; settle = null; clearTimeout(to); resolve(); }
        else if (s === 'disconnected' || (typeof s === 'string' && s.startsWith('error'))) fail();
      };
      try { wire.connect(); } catch { fail(); }
    });
  }

  _onWireStatus(s) {
    if (s === 'disconnected') {
      this.connected = false;
      this._closeWire();
      if (this._closed || this._reconnecting) return;
      this._emit('disconnected', { reason: 'network' });
      // Reconnect with the token; the server holds the slot for RECONNECT_HOLD_MS.
      this._scheduleReconnect(0);
      return;
    }
    if (s === 'room_full') {
      if (this._pending) this._failPending(err('ROOM_FULL', 'That room is full'));
      return;
    }
    if (typeof s === 'string' && s.startsWith('error')) {
      const code = s.slice('error:'.length);
      // A server refusal answers the join in flight: fail it now with the real reason
      // instead of re-sending it every 800 ms until the 10 s deadline.
      if (code && this._pending) {
        const known = JOIN_ERRORS[code];
        this._failPending(err(known?.[0] || 'JOIN_FAILED', known?.[1] || `Could not join (${code})`));
        return;
      }
      if (code) this._emit('error', { code: (JOIN_ERRORS[code]?.[0]) || 'SERVER_ERROR', message: JOIN_ERRORS[code]?.[1] || `Server said: ${code}` });
      else this._emit('error', { code: 'SERVER_UNREACHABLE', message: 'Connection error' });
    }
  }

  /** One step of the backoff loop; gives up (loudly) after RECONNECT_DELAYS_MS runs out. */
  _scheduleReconnect(attempt) {
    clearTimeout(this._reconnectTimer);
    if (this._closed) { this._reconnecting = false; return; }
    if (attempt >= RECONNECT_DELAYS_MS.length) {
      this._reconnecting = false;
      this._emit('error', { code: 'SERVER_UNREACHABLE', message: 'Lost the server. Check your connection and try again.' });
      return;
    }
    this._reconnecting = true;
    this._reconnectAttempt = attempt;
    const delayMs = RECONNECT_DELAYS_MS[attempt];
    this._emit('reconnecting', { attempt: attempt + 1, delayMs });
    this._reconnectTimer = setTimeout(() => this._tryReconnect(attempt), delayMs);
  }

  _reconnectNow() {
    clearTimeout(this._reconnectTimer);
    this._tryReconnect(this._reconnectAttempt);
  }

  _tryReconnect(attempt) {
    if (this._closed) { this._reconnecting = false; return; }
    this._openWire().then(() => {
      this._reconnecting = false;
      this.connected = true;
      this._emit('connected', { reconnected: true });
      this._rejoin();
    }).catch(() => this._scheduleReconnect(attempt + 1));
  }

  /**
   * Put the player back where they were. The room CODE is the identity that survives: a
   * quick-play room is rejoined by its code (not re-matched into a stranger's room), and
   * the join carries create=true so a server that restarted re-opens the same code — the
   * invite link the friends already have keeps working. The stored token reclaims the slot.
   */
  _rejoin() {
    if (!this.room && !this._lastJoin) return;
    const code = this.room?.code || this._lastJoin?.code || '';
    const profile = this._lastJoin?.profile || this._profile;
    const again = code ? this._joinOnce('create', code, profile) : this._joinOnce('quick', '', profile);
    again.catch(() => {
      this.room = null;
      this._emit('error', { code: 'ROOM_NOT_FOUND', message: 'Your room closed while you were away.' });
      this._emit('left', { reason: 'room-lost' });
    });
  }

  _closeWire() {
    if (this._wire?.token) this._savedToken = this._wire.token;
    try { this._wire?.close(); } catch { /* already gone */ }
    this._wire = null;
  }

  // ─── joins ────────────────────────────────────────────────────────────────

  /** Private room for friends, by invite code. */
  async createRoom(profile = {}) { return this._joinOnce('create', this._newCode(), profile); }
  /** Join a friend's room by its code. */
  async joinRoom(code, profile = {}) {
    const wanted = String(code || '').toUpperCase();
    if (!isRoomCode(wanted)) throw err('ROOM_NOT_FOUND', 'Room not found');
    return this._joinOnce('join', wanted, profile);
  }
  /** PLAY NOW: the server picks the room, never the player. */
  async quickPlay(profile = {}) { return this._joinOnce('quick', '', profile); }

  /** A fresh invite code from the server's own alphabet (letters only, no I/L/O): the server
   * rejects anything else as "bad code", so a private alphabet here broke most Create Room taps. */
  _newCode() { return makeRoomCode(); }

  _applyProfile(profile = {}) {
    if (profile.name) this._profile.name = tidyName(profile.name);
    if (profile.archetype) this._profile.archetype = tidyType(profile.archetype);
    if (profile.color) this._profile.color = tidyColor(profile.color);
    this.playerName = this._profile.name;
  }

  async _joinOnce(kind, code, profile = {}) {
    this._applyProfile(profile);
    await this.connect();
    if (this._pending) this._failPending(err('NOT_CONNECTED', 'Already joining a room'));
    this._lastJoin = { kind, code, profile: { ...this._profile } };
    return new Promise((resolve, reject) => {
      this._pending = { kind, code, resolve, reject, timer: null, deadline: null };
      const attempt = () => {
        if (!this._pending || !this._wire?.connected) return;
        try {
          if (kind === 'quick') this._sendQuick(this._profile);
          else this._sendJoin(kind === 'create', code, this._profile);
        } catch { /* the retry timer covers a failed send */ }
        this._pending.timer = setTimeout(attempt, JOIN_RETRY_MS);
      };
      attempt();
      // A join that never answers in 10 s is not "slow", it is lost.
      this._pending.deadline = setTimeout(() => {
        if (this._pending) this._failPending(err('SERVER_UNREACHABLE', 'The server did not answer'));
      }, 10000);
    });
  }

  _token() {
    // The wire's own token, else the one remembered from the last wire (it survives a
    // reconnect even where localStorage is unavailable: private mode, sandboxed iframes).
    const mem = this._wire?.token || this._savedToken || '';
    try { return mem || localStorage.getItem(TOKEN_KEY) || ''; } catch { return mem; }
  }

  _sendJoin(create, code, profile) {
    const w = this._wire;
    w.room = code; w.create = create;
    w.name = profile.name; w.type = profile.archetype; w.color = profile.color;
    w.token = this._token();
    w.join();
  }

  _sendQuick(profile) {
    const w = this._wire;
    w.name = profile.name; w.type = profile.archetype; w.color = profile.color;
    w.token = this._token();
    w.send({ t: 'quick', token: w.token, name: w.name, type: w.type, color: w.color });
  }


  _failPending(e) {
    const p = this._pending;
    this._pending = null;
    if (p) { clearTimeout(p.timer); clearTimeout(p.deadline); p.reject(e); }
  }

  _finishPending(room) {
    const p = this._pending;
    if (!p) return;
    this._pending = null;
    clearTimeout(p.timer); clearTimeout(p.deadline);
    p.resolve(room);
  }

  // ─── wire → APP ───────────────────────────────────────────────────────────

  _onRoomMessage(m) {
    // The hello handshake's empty room is not a room; a real one always has a code.
    if (m.phase === 'hello' || !m.room) return;
    const host = typeof m.host === 'number' ? m.host : -1;
    const mySlot = this._wire?.slot ?? -1;
    this.room = {
      code: m.room,
      phase: m.phase,
      players: (m.players || []).map(p => ({
        id: 'p-' + p.slot,
        name: tidyName(p.name),
        archetype: tidyType(p.type),
        color: tidyColor(p.color),
        ready: !!p.ready,
        ping: this._wire ? Math.round(this._wire.rttMs) : null,
        host: p.slot === host,
        you: p.slot === mySlot,
        bot: !!p.bot,
        connected: p.connected !== false,
      })),
      settings: {
        stocks: Number(m.settings?.stocks) || 3,
        time: Number(m.settings?.time) || 120,
        items: m.settings?.items !== false,
        bots: Number(m.settings?.bots) || 0,
      },
    };
    this._emit('room', this.roomSnapshot());
    if (this._pending) this._finishPending(this.roomSnapshot());
  }

  _onOnlineMessage(m) {
    this.online = {
      humans: Number(m.humans) || 0, rooms: Number(m.rooms) || 0,
      matches: Number(m.matches) || 0, openRooms: Number(m.openRooms) || 0,
      seatsPerRoom: Number(m.seatsPerRoom) || MAX_PLAYERS,
      who: Array.isArray(m.who) ? m.who.map(String).slice(0, 32) : [],
      stale: false,
    };
    this._lastOnlineAt = Date.now();
    this._emit('online', { ...this.online });
  }

  /** The Play Online screen's number, never blocked on being in a room. */
  onlineSnapshot() {
    const stale = Date.now() - this._lastOnlineAt > ONLINE_STALE_MS;
    return { ...this.online, stale };
  }

  // ─── room mutations ───────────────────────────────────────────────────────

  setReady(ready) { this._wire?.setReady?.(!!ready); }

  updateProfile({ name, archetype, color } = {}) {
    this._applyProfile({ name, archetype, color });
    // The server takes identity at join; a lobby rename is a re-join away. The UI
    // applies it locally at once so the name field never lies to the player.
    if (this.room) {
      const me = this.room.players.find(p => p.you);
      if (me) {
        me.name = this._profile.name; me.archetype = this._profile.archetype; me.color = this._profile.color;
        this._emit('room', this.roomSnapshot());
      }
    }
  }

  updateSettings(patch = {}) {
    if (!this.room) return;
    const clean = {};
    if (patch.stocks !== undefined && [1, 3, 5].includes(Number(patch.stocks))) clean.stocks = Number(patch.stocks);
    if (patch.time !== undefined && [60, 120, 300].includes(Number(patch.time))) clean.time = Number(patch.time);
    if (patch.items !== undefined) clean.items = !!patch.items;
    if (patch.bots !== undefined && [0, 1, 3, 7].includes(Number(patch.bots))) clean.bots = Number(patch.bots);
    if (!Object.keys(clean).length) return;
    // Optimistic: the host sees the rule change at once; the server's broadcast
    // confirms it (or corrects a non-host's wishful click).
    Object.assign(this.room.settings, clean);
    this._emit('room', this.roomSnapshot());
    this._wire?.send?.({ t: 'settings', ...clean });
  }

  /** Plain, JSON-safe copy — the UI renders this directly. */
  roomSnapshot() {
    if (!this.room) return null;
    return JSON.parse(JSON.stringify(this.room));
  }

  leave() {
    try { this._wire?.leave?.(); } catch { /* already gone */ }
    this.room = null;
    this._lastJoin = null;
    if (this._pending) this._failPending(err('NOT_CONNECTED', 'Left the room'));
    this._emit('left', {});
  }

  disconnect() {
    this._closed = true;
    this._reconnecting = false;
    clearTimeout(this._reconnectTimer);
    if (this._pending) this._failPending(err('NOT_CONNECTED', 'Disconnected'));
    this._closeWire();
    this.connected = false;
    this.room = null;
    this._emit('disconnected', { reason: 'client-leave' });
  }

  /** Simulate a drop for the reconnect toasts (mirrors MockNetClient.simulateDrop). */
  simulateDrop() { this._onWireStatus('disconnected'); }

  /** Tear down for good (tests, page unload): no socket, no timers, no listeners. */
  destroy() {
    this.disconnect();
    if (typeof window !== 'undefined' && window.removeEventListener) window.removeEventListener('online', this._onBrowserOnline);
  }
}

export { PROTOCOL_VERSION, MAX_PLAYERS, RECONNECT_HOLD_MS };
