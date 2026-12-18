/**
 * Browser side of StickShot online play: one Socket.IO connection to the
 * relay (shared/protocol-v1.ts). Handles create/join, transparent reconnects
 * (re-joins with the slot's secret token), input throttling + heartbeat,
 * host snapshot upload and RTT pings. UI lives in main.ts / LobbyUI.ts.
 */

import { io, type Socket } from 'socket.io-client';
import {
  DEFAULT_MP_PATH,
  EV,
  INPUT_HEARTBEAT_MS,
  PROTOCOL_VERSION,
  inputsEqual,
  type ClosedReason,
  type JoinResult,
  type MpEndpoint,
  type MpInput,
  type RelayedInput,
  type RoomState,
} from '../../shared/protocol-v1.ts';
import type { NetSnapshot } from './snapshot';

export type ConnStatus = 'connecting' | 'online' | 'reconnecting' | 'offline';

export type MpCallbacks = {
  onState: (state: RoomState) => void;
  onInput: (slot: number, inp: MpInput) => void;
  onSnapshot: (snap: NetSnapshot) => void;
  onClosed: (reason: ClosedReason | 'rejoin_failed') => void;
  onStatus: (status: ConnStatus) => void;
  onPing?: (ms: number) => void;
};

export type Session = { code: string; token: string; playerId: string; slot: number; host: boolean };

const SESSION_KEY = 'stickshot.mp.session';
export const UNREACHABLE_MESSAGE = 'The online server is unreachable right now. Solo play still works. Try again in a bit.';

/** Minimal sessionStorage surface, injectable so clients can be isolated in tests. */
export type SessionStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function browserSession(): SessionStore | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

export function loadSession(store: SessionStore | null = browserSession()): Session | null {
  try {
    const raw = store?.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

function saveSession(s: Session | null, store: SessionStore | null) {
  try {
    if (!store) return;
    if (s) store.setItem(SESSION_KEY, JSON.stringify(s));
    else store.removeItem(SESSION_KEY);
  } catch { /* private mode */ }
}

export class MultiplayerClient {
  readonly url: string;
  /** Socket.IO path on that origin (the relay may share a host with other apps). */
  readonly path: string;
  private socket: Socket | null = null;
  private cb: MpCallbacks;
  private store: SessionStore | null;
  private session: Session | null = null;
  private name = '';
  private lastInput: MpInput | null = null;
  private lastSentAt = 0;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private pinger: ReturnType<typeof setInterval> | null = null;
  private everConnected = false;
  private rejoining = false;

  constructor(target: string | MpEndpoint, cb: MpCallbacks, store: SessionStore | null = browserSession()) {
    this.url = typeof target === 'string' ? target : target.url;
    this.path = typeof target === 'string' ? DEFAULT_MP_PATH : target.path || DEFAULT_MP_PATH;
    this.cb = cb;
    this.store = store;
  }

  get current(): Session | null {
    return this.session;
  }

  get connected(): boolean {
    return !!this.socket?.connected;
  }

  /** Open the socket. Rejects with a friendly message if the server can't be reached. */
  connect(timeoutMs = 7000): Promise<void> {
    if (this.socket?.connected) return Promise.resolve();
    this.cb.onStatus('connecting');
    const s = io(this.url, {
      path: this.path,
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 500,
      reconnectionDelayMax: 3000,
      timeout: timeoutMs,
      autoConnect: true,
    });
    this.socket = s;

    s.on(EV.state, (st: RoomState) => this.cb.onState(st));
    s.on(EV.input, (m: RelayedInput) => this.cb.onInput(m.slot, m.inp));
    s.on(EV.snap, (snap: NetSnapshot) => this.cb.onSnapshot(snap));
    s.on(EV.closed, (m: { reason: ClosedReason }) => {
      this.endSession();
      this.cb.onClosed(m?.reason ?? 'host_left');
    });
    // Rejoin on the socket's own `connect`, not the manager's `reconnect`:
    // the latter fires before `socket.connected` is true on some Socket.IO
    // versions, which made the rejoin RPC fail with a bogus "unreachable".
    s.on('connect', () => {
      if (!this.everConnected) return; // initial handshake is handled by `ok`
      this.cb.onStatus('online');
      void this.rejoin();
    });
    s.on('disconnect', () => {
      if (this.everConnected) this.cb.onStatus(this.session ? 'reconnecting' : 'offline');
    });

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => fail(), timeoutMs + 500);
      const ok = () => {
        clearTimeout(timer);
        s.off('connect_error', fail);
        this.everConnected = true;
        this.cb.onStatus('online');
        this.startPings();
        resolve();
      };
      const fail = () => {
        clearTimeout(timer);
        s.off('connect', ok);
        if (this.everConnected) return;
        s.removeAllListeners();
        s.io.removeAllListeners();
        s.close();
        this.socket = null;
        this.cb.onStatus('offline');
        reject(new Error(UNREACHABLE_MESSAGE));
      };
      s.once('connect', ok);
      s.once('connect_error', fail);
    });
  }

  async create(name: string): Promise<JoinResult> {
    this.name = name;
    const res = await this.call(EV.create, { v: PROTOCOL_VERSION, name });
    if (res.ok) this.beginSession(res, true);
    return res;
  }

  async join(code: string, name: string): Promise<JoinResult> {
    this.name = name;
    const prev = loadSession(this.store);
    const token = prev && prev.code === code.toUpperCase() ? prev.token : undefined;
    const res = await this.call(EV.join, { v: PROTOCOL_VERSION, code, name, token });
    if (res.ok) this.beginSession(res, res.state.players.find((p) => p.id === res.playerId)?.host ?? false);
    return res;
  }

  /**
   * One-click join: the server puts us in the first room with a free spot or
   * creates one. `code` is the optional ?room= share link; if we already have
   * a session there, use the token to reclaim our slot after a page refresh.
   */
  async autoJoin(name: string, code?: string): Promise<JoinResult> {
    this.name = name;
    if (code) {
      const prev = loadSession(this.store);
      if (prev && prev.code === code.toUpperCase()) {
        const reclaimed = await this.join(code, name);
        if (reclaimed.ok) return reclaimed;
      }
    }
    const res = await this.call(EV.autoJoin, { v: PROTOCOL_VERSION, name, code });
    if (res.ok) this.beginSession(res, res.state.players.find((p) => p.id === res.playerId)?.host ?? false);
    return res;
  }

  /** Guest: queue the latest controls (sent on change, max ~30/s, plus heartbeat). */
  sendInput(inp: MpInput) {
    const now = performance.now();
    const changed = !this.lastInput || !inputsEqual(inp, this.lastInput);
    this.lastInput = { ...inp };
    if (changed && now - this.lastSentAt > 33) this.flushInput(now);
  }

  /** Host: push one encoded world snapshot to every guest. */
  sendSnapshot(snap: NetSnapshot) {
    if (this.session?.host && this.socket?.connected) this.socket.volatile.emit(EV.snap, snap);
  }

  leave() {
    const s = this.socket;
    const wasInRoom = !!s?.connected && !!this.session;
    this.endSession();
    this.stopTimers();
    const close = () => {
      if (!s || this.socket !== s) return;
      s.removeAllListeners();
      s.io.removeAllListeners();
      s.close();
      this.socket = null;
    };
    if (wasInRoom) {
      // Wait for the server's ack before closing, otherwise the leave packet
      // can be dropped and the slot lingers for the whole reconnect grace.
      let done = false;
      const finish = () => { if (!done) { done = true; close(); } };
      try { s!.emit(EV.leave, finish); } catch { /* ignore */ }
      setTimeout(finish, 500);
    } else {
      close();
    }
    this.cb.onStatus('offline');
  }

  private flushInput(now = performance.now()) {
    if (!this.lastInput || !this.socket?.connected || !this.session || this.session.host) return;
    this.socket.emit(EV.input, this.lastInput);
    this.lastSentAt = now;
  }

  private beginSession(res: Extract<JoinResult, { ok: true }>, host: boolean) {
    this.session = { code: res.code, token: res.token, playerId: res.playerId, slot: res.slot, host };
    saveSession(this.session, this.store);
    this.cb.onState(res.state);
    if (!host && !this.heartbeat) {
      this.heartbeat = setInterval(() => {
        if (performance.now() - this.lastSentAt >= INPUT_HEARTBEAT_MS - 5) this.flushInput();
      }, INPUT_HEARTBEAT_MS);
    }
  }

  private endSession() {
    this.session = null;
    saveSession(null, this.store);
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
  }

  private async rejoin() {
    const s = this.session;
    if (!s || this.rejoining) return;
    this.rejoining = true;
    try {
      const res = await this.call(EV.join, { v: PROTOCOL_VERSION, code: s.code, name: this.name, token: s.token });
      if (res.ok) {
        this.session = { ...s, slot: res.slot };
        this.cb.onState(res.state);
      } else {
        this.endSession();
        this.cb.onClosed('rejoin_failed');
      }
    } finally {
      this.rejoining = false;
    }
  }

  private startPings() {
    if (this.pinger || !this.cb.onPing) return;
    this.pinger = setInterval(() => {
      const s = this.socket;
      if (!s?.connected) return;
      const t0 = performance.now();
      s.timeout(3000).emit(EV.ping, 0, (err: unknown) => {
        if (!err) this.cb.onPing?.(Math.round(performance.now() - t0));
      });
    }, 2000);
  }

  private stopTimers() {
    if (this.pinger) clearInterval(this.pinger);
    this.pinger = null;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
  }

  private call(ev: string, payload: unknown): Promise<JoinResult> {
    const s = this.socket;
    if (!s?.connected) return Promise.resolve({ ok: false, error: 'bad_request', message: UNREACHABLE_MESSAGE });
    return new Promise((resolve) => {
      s.timeout(6000).emit(ev, payload, (err: unknown, res: JoinResult) => {
        if (err) resolve({ ok: false, error: 'bad_request', message: 'The server did not answer. Try again.' });
        else resolve(res);
      });
    });
  }
}
