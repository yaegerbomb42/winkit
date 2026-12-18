// DRIVE multiplayer.
// Two additive layers share the WonderMP /mp room:
//  - race mode: MultiplayerSession (pure message logic for checkpoint races)
//  - ghost mode: DriveMp (three.js ghost cars + world-seed sync for free driving)
// Host shares the world seed; offline/VPS-down resolves to local mode and
// single-player is untouched.
// Multiplayer glue for DRIVE over the shared WonderMP /mp contract.
// Pure message handling + interpolation live here (headless-testable); the
// three.js car visuals live in remote.ts, the lobby UI in ui.ts/main.ts.
//
// Protocol used on top of WonderMP's mp:msg relay:
//   race:start  {seed, gates, spacing, startInMs, nonce}   host -> all
//   car         {x,y,z,yaw,p,r,v,prog,fin,t}                each client, ~15 Hz
//   finish      {timeMs}                                   each client, once
//   results     [{id,name,timeMs}]                         host -> all (optional)
//   lobby:seed  {seed}                                     host -> lobby
//   race:info   {seed}                                     host heartbeat while racing
import * as THREE from 'three';
import { clamp } from './noise';

export interface MPPlayer { id: string; name: string; host?: boolean; ready?: boolean; connected?: boolean; }
export interface MPRoom { code: string; game?: string; players: MPPlayer[]; hostId: string; status?: string; maxPlayers?: number; }

export interface MPStatus {
  online?: boolean; reason?: string; code?: string; playerId?: string;
  hostLeft?: boolean; newHostId?: string; closed?: boolean;
}

export interface MPMsg { event: string; data?: unknown; from?: string; fromName?: string; }

export interface WonderMPClientLike {
  online: boolean;
  mode: 'online' | 'local';
  code: string | null;
  playerId: string | null;
  isHost: boolean;
  room: MPRoom | null;
  send(event: string, data: unknown): boolean;
  setState(state: unknown): boolean;
  setReady(ready: boolean): void;
  leave(): void;
  inviteUrl(): string;
}

export interface WonderMPJoinOptions {
  game: string; name?: string; maxPlayers?: number; code?: string; create?: boolean;
  onRoom?: (room: MPRoom) => void;
  onMsg?: (msg: MPMsg) => void;
  onState?: (state: unknown, from: string) => void;
  onStatus?: (status: MPStatus) => void;
}

export interface WonderMPGlobal {
  VERSION?: number;
  ORIGIN?: string;
  join(opts: WonderMPJoinOptions): Promise<WonderMPClientLike>;
  create(opts: WonderMPJoinOptions): Promise<WonderMPClientLike>;
  mountPill?(client: WonderMPClientLike, opts?: { label?: string }): HTMLElement;
}

declare global {
  interface Window { WonderMP?: WonderMPGlobal; }
}

/** Wait for /assets/wonder-mp.js to define window.WonderMP (null if absent). */
export function loadWonderMP(timeoutMs = 3500): Promise<WonderMPGlobal | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (window.WonderMP) return Promise.resolve(window.WonderMP);
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      if (window.WonderMP) return resolve(window.WonderMP);
      if (Date.now() - started > timeoutMs) return resolve(null);
      setTimeout(tick, 120);
    };
    tick();
  });
}

export function cleanName(name: string | null | undefined): string {
  const n = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 20);
  return n || 'Racer';
}

// ---------------- race start contract ----------------

export interface RaceStartInfo {
  seed: string;
  gates: number;
  spacing: number;
  startInMs: number;
  nonce: string;
}

const int = (v: unknown, lo: number, hi: number, def: number): number => {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : def;
  return clamp(n, lo, hi);
};
const num = (v: unknown, lo: number, hi: number, def: number): number => {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : def;
  return clamp(n, lo, hi);
};

export function normalizeRaceStart(data: unknown): RaceStartInfo | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (typeof d.seed !== 'string' || !d.seed.trim()) return null;
  return {
    seed: d.seed.trim().slice(0, 32),
    gates: int(d.gates, 1, 12, 6),
    spacing: num(d.spacing, 120, 1200, 420),
    startInMs: num(d.startInMs, 0, 8000, 3200),
    nonce: typeof d.nonce === 'string' ? d.nonce.slice(0, 32) : '',
  };
}

// ---------------- car state ----------------

export interface CarState {
  x: number; y: number; z: number; yaw: number;
  p: number; r: number; v: number;
  prog: number; fin: boolean; t?: number;
}

export function packCarState(
  v: { pos: { x: number; y: number; z: number }; yaw: number; pitchAngle: number; rollAngle: number; speed: number },
  progress: number,
  finished = false,
  timeMs?: number,
): CarState {
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  return {
    x: r2(v.pos.x), y: r2(v.pos.y), z: r2(v.pos.z), yaw: r3(v.yaw),
    p: r3(v.pitchAngle), r: r3(v.rollAngle), v: Math.round(v.speed),
    prog: Math.round(progress * 100) / 100,
    fin: finished,
    ...(finished && Number.isFinite(timeMs) ? { t: Math.round(timeMs as number) } : {}),
  };
}

export function normalizeCarState(data: unknown): CarState | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  const n = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  if (!n(d.x) || !n(d.y) || !n(d.z) || !n(d.yaw)) return null;
  return {
    x: d.x as number, y: d.y as number, z: d.z as number, yaw: d.yaw as number,
    p: n(d.p) ? (d.p as number) : 0, r: n(d.r) ? (d.r as number) : 0,
    v: n(d.v) ? (d.v as number) : 0, prog: n(d.prog) ? (d.prog as number) : 0,
    fin: Boolean(d.fin), t: n(d.t) ? (d.t as number) : undefined,
  };
}

export interface InterpSample { at: number; s: CarState; }

/** Interpolate remote car snapshots ~120 ms in the past (smooth at 15 Hz). */
export function interpolateSamples(samples: InterpSample[], now: number, delayMs = 120): CarState | null {
  const n = samples.length;
  if (!n) return null;
  const target = now - delayMs;
  if (n === 1 || target <= samples[0].at) return samples[0].s;
  const last = samples[n - 1];
  if (target >= last.at) return last.s;
  let lo = 0, hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].at <= target) lo = mid; else hi = mid;
  }
  const a = samples[lo], b = samples[hi];
  const k = clamp((target - a.at) / Math.max(1, b.at - a.at), 0, 1);
  const sa = a.s, sb = b.s;
  let dy = sb.yaw - sa.yaw;
  dy = Math.atan2(Math.sin(dy), Math.cos(dy));
  return {
    x: sa.x + (sb.x - sa.x) * k,
    y: sa.y + (sb.y - sa.y) * k,
    z: sa.z + (sb.z - sa.z) * k,
    yaw: sa.yaw + dy * k,
    p: sa.p + (sb.p - sa.p) * k,
    r: sa.r + (sb.r - sa.r) * k,
    v: sa.v + (sb.v - sa.v) * k,
    prog: sa.prog + (sb.prog - sa.prog) * k,
    fin: sb.fin,
    t: sb.t,
  };
}

// ---------------- results ----------------

export interface RaceResult { id: string; name: string; timeMs: number | null; finished: boolean; }

export function aggregateResults(players: MPPlayer[], finishes: Map<string, number>): RaceResult[] {
  const out: RaceResult[] = players.map((p) => {
    const t = finishes.get(p.id);
    return { id: p.id, name: p.name, timeMs: t ?? null, finished: t != null };
  });
  out.sort((a, b) => {
    if (a.finished && b.finished) return (a.timeMs as number) - (b.timeMs as number);
    if (a.finished !== b.finished) return a.finished ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  return out;
}

// ---------------- session ----------------

export interface SessionHandlers {
  onRoom?(room: MPRoom): void;
  onStatus?(status: MPStatus): void;
  onRaceStart?(info: RaceStartInfo): void;
  onCar?(id: string, name: string, state: CarState): void;
  onPlayerGone?(id: string): void;
  onFinish?(id: string, name: string, timeMs: number): void;
  onResults?(results: RaceResult[]): void;
  onSeed?(seed: string): void;
  onNotice?(text: string): void;
}

export class MultiplayerSession {
  mp: WonderMPClientLike | null = null;
  room: MPRoom | null = null;
  finishes = new Map<string, number>();
  raceStarted = false;
  raceInfo: RaceStartInfo | null = null;
  private handlers: SessionHandlers;
  private pendingRoom: MPRoom | null = null;
  private pendingMsgs: MPMsg[] = [];
  private known = new Set<string>();
  private lastNonce = '';

  constructor(handlers: SessionHandlers = {}) { this.handlers = handlers; }

  attach(mp: WonderMPClientLike) {
    this.mp = mp;
    if (mp.room) this.handleRoom(mp.room); else if (this.pendingRoom) this.handleRoom(this.pendingRoom);
    const queued = this.pendingMsgs.splice(0);
    for (const m of queued) this.handleMsg(m);
  }

  get online(): boolean { return !!this.mp?.online; }
  get playerId(): string | null { return this.mp?.playerId ?? null; }
  get isHost(): boolean { return !!this.room && this.room.hostId === this.playerId; }
  get code(): string | null { return this.room?.code ?? this.mp?.code ?? null; }

  send(event: string, data: unknown): boolean { return this.mp?.send(event, data) ?? false; }
  setReady(ready: boolean) { this.mp?.setReady(ready); }
  leave() { this.mp?.leave(); }
  inviteUrl(): string {
    if (this.mp) return this.mp.inviteUrl();
    if (typeof location !== 'undefined') return location.href;
    return '';
  }

  handleRoom(room: MPRoom) {
    if (!this.mp) { this.pendingRoom = room; return; }
    const next = new Set(room.players.map((p) => p.id));
    for (const id of this.known) if (!next.has(id)) this.handlers.onPlayerGone?.(id);
    this.known = next;
    this.room = room;
    this.handlers.onRoom?.(room);
  }

  handleStatus(status: MPStatus) {
    this.handlers.onStatus?.(status);
  }

  /** Room-scoped events are only trustworthy from the host (or before a room exists). */
  private fromHost(msg: MPMsg): boolean {
    return !this.room || !msg.from || msg.from === this.room.hostId;
  }

  /** Sender must still be on the room roster (drops in-flight msgs from players who left). */
  private inRoom(id: string | undefined): boolean {
    if (!id) return false;
    const players = this.room?.players;
    if (!players?.length) return true;
    return players.some((p) => p.id === id);
  }

  handleMsg(msg: MPMsg) {
    if (!this.mp) { this.pendingMsgs.push(msg); return; }
    const d = (msg.data ?? {}) as Record<string, unknown>;
    switch (msg.event) {
      case 'race:start': {
        if (!this.fromHost(msg)) return;
        const info = normalizeRaceStart(d);
        if (!info) return;
        if (info.nonce && info.nonce === this.lastNonce) return;
        this.lastNonce = info.nonce;
        this.raceStarted = true;
        this.raceInfo = info;
        this.finishes.clear();
        this.handlers.onRaceStart?.(info);
        break;
      }
      case 'car': {
        if (!msg.from || msg.from === this.playerId || !this.inRoom(msg.from)) return;
        const state = normalizeCarState(d);
        if (state) this.handlers.onCar?.(msg.from, cleanName(msg.fromName), state);
        break;
      }
      case 'finish': {
        const from = msg.from;
        if (!from || !this.inRoom(from)) return;
        if (typeof d.timeMs !== 'number' || !Number.isFinite(d.timeMs) || d.timeMs < 0) return;
        this.finishes.set(from, d.timeMs);
        this.handlers.onFinish?.(from, cleanName(msg.fromName), d.timeMs);
        break;
      }
      case 'results': {
        if (!this.fromHost(msg)) return;
        const results: RaceResult[] = [];
        for (const raw of Array.isArray(d.results) ? d.results : []) {
          if (!raw || typeof raw !== 'object') continue;
          const r = raw as Record<string, unknown>;
          if (typeof r.id !== 'string' || !r.id || typeof r.name !== 'string') continue;
          const t = typeof r.timeMs === 'number' && Number.isFinite(r.timeMs) && r.timeMs >= 0 ? r.timeMs : null;
          results.push({ id: r.id, name: cleanName(r.name), timeMs: t, finished: t != null });
        }
        if (results.length) this.handlers.onResults?.(results);
        break;
      }
      case 'lobby:seed': {
        if (!this.fromHost(msg)) return;
        if (typeof d.seed === 'string' && d.seed.trim()) this.handlers.onSeed?.(d.seed.trim().slice(0, 32));
        break;
      }
      case 'race:info': {
        if (!this.raceStarted) this.handlers.onNotice?.('A race is already in progress in this room.');
        break;
      }
      case 'notice': {
        if (typeof d.text === 'string') this.handlers.onNotice?.(d.text.slice(0, 120));
        break;
      }
    }
  }

  /** Host starts a race on every client with a shared seed + countdown. */
  startRace(seed: string, gates: number, spacing: number, startInMs = 3200): RaceStartInfo {
    // Build the payload through the same normalizer receivers use, so the
    // host's own course can never differ from what the clients reconstruct.
    const info = normalizeRaceStart({
      seed: seed.trim().slice(0, 32) || 'alpine-7',
      gates, spacing, startInMs,
      nonce: Math.random().toString(36).slice(2, 10),
    }) ?? { seed: 'alpine-7', gates: 6, spacing: 420, startInMs, nonce: '' };
    this.send('race:start', info);
    this.lastNonce = info.nonce;
    this.raceStarted = true;
    this.raceInfo = info;
    this.finishes.clear();
    this.handlers.onRaceStart?.(info);
    return info;
  }

  reportFinish(timeMs: number): boolean {
    const id = this.playerId;
    if (id) this.finishes.set(id, timeMs);
    return this.send('finish', { timeMs: Math.round(timeMs) });
  }

  standings(ownTimeMs?: number): RaceResult[] {
    const players = this.room?.players?.length
      ? this.room.players
      : [{ id: this.playerId ?? 'local', name: 'You' }];
    const fin = new Map(this.finishes);
    if (ownTimeMs != null && this.playerId && !fin.has(this.playerId)) fin.set(this.playerId, ownTimeMs);
    return aggregateResults(players, fin);
  }

  /** Reset for a new room/race without dropping the connection. */
  resetRace() {
    this.raceStarted = false;
    this.raceInfo = null;
    this.finishes.clear();
    this.lastNonce = '';
  }
}

export interface GhostState {
  x: number; y: number; z: number;
  yaw: number; pitch: number; roll: number;
  speed: number; seed: string;
}

interface MpClient {
  online: boolean; code: string | null;
  send(event: string, data: unknown): boolean;
  inviteUrl(): string; leave(): void;
}

const COLORS = [0x4db2ff, 0xff4dd2, 0x7dff4d, 0xffd24d, 0xb24dff, 0x4dffd2];

interface Ghost {
  group: THREE.Group;
  target: GhostState;
  name: string;
  seen: number;
}

export class DriveMp {
  client: MpClient | null = null;
  ghosts = new Map<string, Ghost>();
  private group = new THREE.Group();
  private lastSend = 0;
  onSeed: ((seed: string) => void) | null = null;
  onStatus: ((text: string) => void) | null = null;
  private seed = '';

  constructor(private sceneRoot: THREE.Group) {
    this.sceneRoot.add(this.group);
  }

  get online() { return !!this.client?.online; }
  get code() { return this.client?.code ?? null; }

  async join(seed: string, code?: string): Promise<boolean> {
    this.seed = seed;
    if (!window.WonderMP) { this.onStatus?.('MP unavailable (offline)'); return false; }
    try {
      this.client = await window.WonderMP.join({
        game: 'drive',
        name: localStorage.getItem('wondermp_name') || 'Driver',
        maxPlayers: 8,
        ...(code ? { code } : {}),
        onRoom: (room) => {
          const n = room.players?.length ?? 1;
          this.onStatus?.(this.online
            ? `ROOM ${room.code} · ${n} driver${n === 1 ? '' : 's'} — share the link`
            : 'Solo (offline)');
          // prune ghosts who left
          const ids = new Set((room.players ?? []).map(p => p.id));
          for (const [id, g] of this.ghosts) if (!ids.has(id)) { this.group.remove(g.group); this.ghosts.delete(id); }
        },
        onMsg: (msg) => {
          const { event, data, from, fromName } = msg as { event: string; data: GhostState; from: string; fromName?: string };
          if (event !== 'ghost' || !data) return;
          if (data.seed && data.seed !== this.seed) this.onSeed?.(data.seed);
          this.upsertGhost(from, fromName || 'Driver', data);
        },
        onStatus: () => {},
      });
    } catch {
      this.onStatus?.('MP unavailable (offline)');
      return false;
    }
    if (this.online) {
      const url = new URL(location.href);
      if (this.code) { url.searchParams.set('room', this.code); history.replaceState(null, '', url); }
    }
    return this.online;
  }

  inviteUrl(): string {
    return this.client?.inviteUrl() ?? location.href;
  }

  setSeed(seed: string) { this.seed = seed; }

  /** Call each frame while driving; throttled to ~12 Hz. */
  tick(now: number, s: GhostState) {
    this.seed = s.seed;
    if (this.online && now - this.lastSend > 80) {
      this.lastSend = now;
      this.client!.send('ghost', s);
    }
    // interpolate ghosts toward last reported state, fade stale ones
    for (const [id, g] of this.ghosts) {
      if (now - g.seen > 6000) { this.group.remove(g.group); this.ghosts.delete(id); continue; }
      const p = g.group.position, t = g.target;
      p.x += (t.x - p.x) * 0.25; p.y += (t.y - p.y) * 0.25; p.z += (t.z - p.z) * 0.25;
      g.group.rotation.set(t.pitch, t.yaw, t.roll, 'YXZ');
    }
  }

  private upsertGhost(id: string, name: string, s: GhostState) {
    let g = this.ghosts.get(id);
    if (!g) {
      const color = COLORS[this.ghosts.size % COLORS.length];
      const group = new THREE.Group();
      const mat = new THREE.MeshStandardMaterial({
        color, transparent: true, opacity: 0.45, roughness: 0.4, metalness: 0.2, depthWrite: false,
      });
      const body = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.55, 4.4), mat);
      body.position.y = 0.55;
      const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.5, 2.0), mat);
      cabin.position.set(0, 1.05, -0.2);
      group.add(body, cabin);
      group.position.set(s.x, s.y, s.z);
      this.group.add(group);
      g = { group, target: s, name, seen: performance.now() };
      this.ghosts.set(id, g);
    }
    g.target = s;
    g.seen = performance.now();
  }
}
