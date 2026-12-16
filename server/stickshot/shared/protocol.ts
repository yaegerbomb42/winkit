/**
 * StickShot online multiplayer protocol (shared by browser client + server).
 *
 * Model: host-authoritative input relay. The room creator's browser (host,
 * slot 0) runs the real engine. Guests (slots 1..3) send their controls;
 * the server relays them to the host, and relays the host's ~20 Hz world
 * snapshots back to every guest. The server never simulates the game; it
 * only owns rooms, slots, reconnect tokens and rate limits.
 *
 * Keep this file free of DOM / Node imports and of TS-only runtime syntax
 * (no enums / namespaces) so Node can run it with type stripping.
 */

export const PROTOCOL_VERSION = 1;
export const MAX_PLAYERS = 4;
export const ROOM_CODE_LENGTH = 4;
/** No 0/O/1/I/L so codes survive being read aloud. */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/** A dropped player keeps their slot this long before it is freed. */
export const RECONNECT_GRACE_MS = 30_000;
export const MAX_NAME_LENGTH = 16;
/** Host snapshot cadence and guest input heartbeat. */
export const SNAPSHOT_HZ = 20;
export const INPUT_HEARTBEAT_MS = 100;
/** Default production server (see DEPLOY-MP.md). */
export const DEFAULT_MP_SERVER_URL = 'https://stickshot.swarmagents.codes';
export const DEFAULT_DEV_MP_SERVER_URL = 'http://localhost:3790';

/** Stick colours by slot (0 = host). Mirrors engine PLAYER_SLOT_COLORS. */
export const SLOT_COLORS: readonly string[] = ['#f3f0e8', '#80ceff', '#ffb347', '#b48cff'];

export const EV = {
  create: 'room:create',
  join: 'room:join',
  /** Join the first room with a free slot, or create one if all are full. */
  autoJoin: 'room:auto',
  leave: 'room:leave',
  state: 'room:state',
  closed: 'room:closed',
  input: 'mp:input',
  snap: 'mp:snap',
  ping: 'mp:ping',
} as const;

export type MpInput = {
  left: boolean;
  right: boolean;
  jump: boolean;
  dash: boolean;
  fire: boolean;
  /** Aim as 0..1 fractions of the shared (host) camera viewport. */
  aimX: number;
  aimY: number;
};

export type PlayerInfo = {
  id: string;
  slot: number;
  name: string;
  color: string;
  connected: boolean;
  host: boolean;
};

export type RoomState = {
  code: string;
  max: number;
  players: PlayerInfo[];
};

export type JoinErrorCode =
  | 'not_found'
  | 'full'
  | 'bad_request'
  | 'version'
  | 'server_full'
  | 'rate_limited';

export type JoinOk = {
  ok: true;
  code: string;
  playerId: string;
  /** Secret reconnect token: send it back in room:join to reclaim the slot. */
  token: string;
  slot: number;
  rejoined: boolean;
  state: RoomState;
};
export type JoinErr = { ok: false; error: JoinErrorCode; message: string };
export type JoinResult = JoinOk | JoinErr;

export type CreateRequest = { v: number; name?: string };
export type JoinRequest = { v: number; code: string; name?: string; token?: string };
/** `code` is optional: a ?room= link targets that room, otherwise auto-join. */
export type AutoJoinRequest = { v: number; name?: string; code?: string };

/** Relayed to the host: one guest's controls. */
export type RelayedInput = { slot: number; inp: MpInput };

export type ClosedReason = 'host_left' | 'expired' | 'kicked';

export const ERROR_MESSAGES: Record<JoinErrorCode, string> = {
  not_found: 'No room with that code. Check the code or ask the host for a new link.',
  full: 'That room already has 4 players.',
  bad_request: 'That request did not look right.',
  version: 'Your game is out of date. Refresh the page.',
  server_full: 'The server is busy. Try again in a minute.',
  rate_limited: 'Too many attempts. Wait a few seconds.',
};

/** Upper-case, strip separators; null unless it is a valid code. */
export function normalizeRoomCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.toUpperCase().replace(/[\s\-_]/g, '');
  if (s.length !== ROOM_CODE_LENGTH) return null;
  for (const ch of s) if (!ROOM_CODE_ALPHABET.includes(ch)) return null;
  return s;
}

/** Random room code from `rng` (defaults to Math.random). */
export function randomRoomCode(rng: () => number = Math.random): string {
  let s = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    s += ROOM_CODE_ALPHABET[Math.floor(rng() * ROOM_CODE_ALPHABET.length) % ROOM_CODE_ALPHABET.length];
  }
  return s;
}

/** Printable, trimmed, length-capped display name. */
export function sanitizeName(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  // Drop control chars and angle brackets (names are rendered in the DOM/canvas).
  const s = raw.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH);
  return s || fallback;
}

const clamp01 = (n: unknown): number => {
  const v = typeof n === 'number' && Number.isFinite(n) ? n : 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
};

/** Coerce untrusted input into a well-formed MpInput (null if not an object). */
export function sanitizeInput(raw: unknown): MpInput | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  return {
    left: r.left === true,
    right: r.right === true,
    jump: r.jump === true,
    dash: r.dash === true,
    fire: r.fire === true,
    aimX: clamp01(r.aimX),
    aimY: clamp01(r.aimY),
  };
}

export function inputsEqual(a: MpInput, b: MpInput): boolean {
  return a.left === b.left && a.right === b.right && a.jump === b.jump && a.dash === b.dash &&
    a.fire === b.fire && Math.abs(a.aimX - b.aimX) < 0.002 && Math.abs(a.aimY - b.aimY) < 0.002;
}

/** Shareable invite link: <page>?room=CODE (keeps other query params). */
export function roomLink(pageUrl: string, code: string): string {
  const u = new URL(pageUrl);
  u.hash = '';
  u.searchParams.set('room', code);
  return u.toString();
}

/** ?room=XXXX from a location.search string, normalised (or null). */
export function roomFromSearch(search: string): string | null {
  try {
    return normalizeRoomCode(new URLSearchParams(search).get('room'));
  } catch {
    return null;
  }
}

/**
 * Pick the realtime server URL. Order: explicit ?mp= override (http/https
 * only), build-time VITE_MP_SERVER_URL, localhost dev default, production.
 */
export function resolveServerUrl(opts: { search?: string; envUrl?: string; hostname?: string }): string {
  const fromQuery = (() => {
    try {
      const v = new URLSearchParams(opts.search ?? '').get('mp');
      if (v && /^https?:\/\//i.test(v)) return v.replace(/\/+$/, '');
    } catch { /* ignore */ }
    return null;
  })();
  if (fromQuery) return fromQuery;
  if (opts.envUrl && /^https?:\/\//i.test(opts.envUrl)) return opts.envUrl.replace(/\/+$/, '');
  const h = opts.hostname ?? '';
  if (h === 'localhost' || h === '127.0.0.1') return DEFAULT_DEV_MP_SERVER_URL;
  return DEFAULT_MP_SERVER_URL;
}

/** Simple token bucket for per-socket rate limits (server + tests). */
export class TokenBucket {
  private tokens: number;
  private last: number;
  readonly capacity: number;
  readonly perSecond: number;
  constructor(capacity: number, perSecond: number, now: number) {
    this.capacity = capacity;
    this.perSecond = perSecond;
    this.tokens = capacity;
    this.last = now;
  }
  take(now: number, n = 1): boolean {
    const dt = Math.max(0, now - this.last) / 1000;
    this.last = now;
    this.tokens = Math.min(this.capacity, this.tokens + dt * this.perSecond);
    if (this.tokens < n) return false;
    this.tokens -= n;
    return true;
  }
}
