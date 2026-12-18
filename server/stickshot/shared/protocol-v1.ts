/**
 * Protocol v1 (host-authoritative 4-player rooms) — preserved from PR #9.
 * The live server/pod speak protocol v2 (shared/protocol.ts, open arena).
 * This file is the wire contract for the recovered client in src/ and the
 * preserved relay in server/relay-v1.ts; nothing deployed imports it.
 */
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
/**
 * Default production relay (see DEPLOY-MP.md). Reuses the TLS certificate of
 * an existing proxy host so no new certificate or DNS record is needed; the
 * game itself is served only from https://yaegerbomb42.github.io.
 */
export const DEFAULT_MP_SERVER_URL = 'https://147-224-158-118.sslip.io';
export const DEFAULT_DEV_MP_SERVER_URL = 'http://localhost:3790';
/** Socket.IO path of the relay when it is the only thing on that origin. */
export const DEFAULT_MP_PATH = '/socket.io/';
/**
 * Socket.IO path of the dedicated stickshot-mp relay behind the shared sslip
 * host. Needs the /stickshot/socket.io/ location in the proxy (DEPLOY-MP.md);
 * until it exists the client falls back to DEFAULT_MP_PATH, where yaeger-api
 * serves a compatible StickShot room relay.
 */
export const DEDICATED_MP_PATH = '/stickshot/socket.io/';

/** One realtime relay the browser can try: Socket.IO origin + path. */
export type MpEndpoint = { url: string; path: string; label: string };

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

/** Normalise a Socket.IO path: leading and trailing slash, never empty. */
export function normalizeMpPath(raw: string | undefined | null): string {
  const p = (raw ?? '').trim();
  if (!p || p === '/') return DEFAULT_MP_PATH;
  return ('/' + p.replace(/^\/+|\/+$/g, '') + '/').replace(/\/{2,}/g, '/');
}

/**
 * Parse an http(s) relay URL into an endpoint. A bare origin means the
 * default /socket.io/ path; any other path is the Socket.IO path itself
 * (e.g. https://host/stickshot/socket.io/). Anything else returns null.
 */
export function parseEndpoint(raw: unknown, label: string): MpEndpoint | null {
  if (typeof raw !== 'string' || !/^https?:\/\//i.test(raw.trim())) return null;
  try {
    const u = new URL(raw.trim());
    return { url: u.origin, path: normalizeMpPath(u.pathname), label };
  } catch {
    return null;
  }
}

/**
 * Relays to try, in order. An explicit ?mp= override (http/https only) or the
 * build-time VITE_MP_SERVER_URL wins outright; localhost pages use the local
 * dev relay; production tries the dedicated stickshot-mp relay first and then
 * yaeger-api's compatible relay on the same TLS host.
 */
export function resolveServerEndpoints(opts: { search?: string; envUrl?: string; hostname?: string }): MpEndpoint[] {
  let fromQuery: MpEndpoint | null = null;
  try {
    fromQuery = parseEndpoint(new URLSearchParams(opts.search ?? '').get('mp'), 'override');
  } catch { /* ignore */ }
  if (fromQuery) return [fromQuery];
  const fromEnv = parseEndpoint(opts.envUrl, 'build');
  if (fromEnv) return [fromEnv];
  const h = opts.hostname ?? '';
  if (h === 'localhost' || h === '127.0.0.1') return [{ url: DEFAULT_DEV_MP_SERVER_URL, path: DEFAULT_MP_PATH, label: 'dev' }];
  return [
    { url: DEFAULT_MP_SERVER_URL, path: DEDICATED_MP_PATH, label: 'stickshot-mp' },
    { url: DEFAULT_MP_SERVER_URL, path: DEFAULT_MP_PATH, label: 'yaeger-api' },
  ];
}

/** Origin of the first relay to try (kept for callers that only need a URL). */
export function resolveServerUrl(opts: { search?: string; envUrl?: string; hostname?: string }): string {
  return resolveServerEndpoints(opts)[0].url;
}

/** Engine.IO polling handshake URL used to check a relay before connecting. */
export function handshakeUrl(ep: MpEndpoint): string {
  return ep.url.replace(/\/+$/, '') + normalizeMpPath(ep.path) + '?EIO=4&transport=polling';
}

/** True when a handshake body is a real Engine.IO v4 open packet. */
export function isEngineIoOpen(body: unknown): boolean {
  if (typeof body !== 'string' || body.charAt(0) !== '0') return false;
  try {
    const open = JSON.parse(body.slice(1)) as { sid?: unknown };
    return typeof open.sid === 'string' && open.sid.length > 0;
  } catch {
    return false;
  }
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
