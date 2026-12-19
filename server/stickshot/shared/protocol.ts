/**
 * StickShot arena protocol v2 (shared by browser client + server).
 *
 * Model: SERVER-AUTHORITATIVE persistent open arena. One global world
 * (overflow shard only past MAX_HUMANS_PER_ARENA humans). Clicking Start
 * joins instantly; bots fill the world to ~TARGET_COMBATANTS so there is
 * always a fight, and leave as humans arrive. The server simulates
 * everything (physics, combat, bots, items) at TICK_HZ and broadcasts
 * snapshots at SNAPSHOT_HZ. Clients only send inputs and render/interpolate.
 *
 * Flow:
 *   client --join {v, name}--> server --ack {ok, playerId, world}-->
 *   client --input {seq, ...}--> server   (~30 Hz, latest wins)
 *   server --snap--> all clients in arena (20 Hz, volatile)
 *
 * Keep this file free of DOM / Node imports and of TS-only runtime syntax
 * (no enums / namespaces) so Node can run it with type stripping and the
 * browser can inline it verbatim.
 */

export const PROTOCOL_VERSION = 2;
export const MAX_NAME_LENGTH = 16;
/** Server simulation rate (fixed timestep). */
export const TICK_HZ = 30;
/** Snapshot broadcast rate. */
export const SNAPSHOT_HZ = 20;
/** Humans per arena before an overflow shard opens. */
export const MAX_HUMANS_PER_ARENA = 24;
/** Bots fill the world up to this many total combatants. */
export const TARGET_COMBATANTS = 8;
/** Hard cap on bots in one arena (empty world => this many bots). */
export const MAX_BOTS = 10;
/** Seconds from death to respawn (instant-feel arena pacing). */
export const RESPAWN_SECONDS = 1;
/** Default production server. */
export const DEFAULT_MP_SERVER_URL = 'https://stickshot.swarmagents.codes';
export const DEFAULT_DEV_MP_SERVER_URL = 'http://localhost:3790';

export const EV = {
  join: 'join',
  leave: 'leave',
  input: 'input',
  rename: 'rename',
  snap: 'snap',
  ping: 'ping',
} as const;

/* ------------------------------------------------------------------ */
/* World geometry (shared data: server collides, client renders)       */
/* Coordinates: x right, y DOWN (canvas-style). Units are world px.     */
/* A combatant's x,y is its CENTER.                                     */
/* ------------------------------------------------------------------ */

export type Rect = { x: number; y: number; w: number; h: number };
/** Solid platform/block. `oneWay` platforms only collide from above. */
export type Platform = Rect & { oneWay?: boolean; kind?: 'ground' | 'platform' | 'wall' | 'tower' };
export type Hazard = Rect & { kind: 'spikes' | 'lava'; dps: number };
export type BouncePad = Rect & { power: number };

export type ItemKind = 'health' | 'shield' | 'rapid' | 'triple' | 'bigbomb' | 'boots';

/** Weapon ids carried on ArenaInput.weapon / PlayerSnap.weapon. */
export const WEAPON_NAMES = ['Pistol', 'Shotgun', 'Sniper', 'Grenade'] as const;
export type WeaponId = 0 | 1 | 2 | 3;
export type ItemSpawn = { x: number; y: number; kinds: ItemKind[] };

export type WorldDef = {
  width: number;
  height: number;
  platforms: Platform[];
  hazards: Hazard[];
  pads: BouncePad[];
  /** Respawn points, spread across the map. */
  spawns: { x: number; y: number }[];
  itemSpawns: ItemSpawn[];
};

/**
 * The arena: 3200x1200 side-view map. Ground with two hazard pits, a
 * central tower (high ground), flanking multi-level platforms, cover
 * walls, bounce pads to reach the top. Layout is symmetric-ish so no
 * spawn side is strictly better.
 */
export const WORLD: WorldDef = {
  width: 3200,
  height: 1200,
  platforms: [
    // Ground segments (gaps = hazard pits at x 780..1020 and 2180..2420)
    { x: 0, y: 1080, w: 780, h: 120, kind: 'ground' },
    { x: 1020, y: 1080, w: 1160, h: 120, kind: 'ground' },
    { x: 2420, y: 1080, w: 780, h: 120, kind: 'ground' },
    // Pit floors (below hazards, so falling in hurts but is escapable)
    { x: 780, y: 1160, w: 240, h: 40, kind: 'ground' },
    { x: 2180, y: 1160, w: 240, h: 40, kind: 'ground' },
    // Outer walls
    { x: -40, y: 0, w: 40, h: 1200, kind: 'wall' },
    { x: 3200, y: 0, w: 40, h: 1200, kind: 'wall' },
    // Central tower: base block + top platform (high ground)
    { x: 1480, y: 820, w: 240, h: 260, kind: 'tower' },
    { x: 1400, y: 560, w: 400, h: 28, kind: 'platform' },
    { x: 1560, y: 588, w: 80, h: 232, kind: 'tower' },
    // Tower approach steps
    { x: 1240, y: 700, w: 180, h: 24, oneWay: true, kind: 'platform' },
    { x: 1780, y: 700, w: 180, h: 24, oneWay: true, kind: 'platform' },
    // Mid platforms over the pits (risky item spots)
    { x: 800, y: 860, w: 200, h: 24, oneWay: true, kind: 'platform' },
    { x: 2200, y: 860, w: 200, h: 24, oneWay: true, kind: 'platform' },
    { x: 820, y: 640, w: 160, h: 24, oneWay: true, kind: 'platform' },
    { x: 2220, y: 640, w: 160, h: 24, oneWay: true, kind: 'platform' },
    // Flank structures: left keep + right keep (multi-level)
    { x: 180, y: 900, w: 320, h: 24, oneWay: true, kind: 'platform' },
    { x: 180, y: 924, w: 28, h: 156, kind: 'wall' },
    { x: 472, y: 924, w: 28, h: 156, kind: 'wall' },
    { x: 120, y: 700, w: 260, h: 24, oneWay: true, kind: 'platform' },
    { x: 2700, y: 900, w: 320, h: 24, oneWay: true, kind: 'platform' },
    { x: 2700, y: 924, w: 28, h: 156, kind: 'wall' },
    { x: 2992, y: 924, w: 28, h: 156, kind: 'wall' },
    { x: 2820, y: 700, w: 260, h: 24, oneWay: true, kind: 'platform' },
    // Cover walls on the ground (break line of sight)
    { x: 640, y: 940, w: 32, h: 140, kind: 'wall' },
    { x: 2528, y: 940, w: 32, h: 140, kind: 'wall' },
    { x: 1180, y: 960, w: 32, h: 120, kind: 'wall' },
    { x: 1988, y: 960, w: 32, h: 120, kind: 'wall' },
    // High sniping ledges
    { x: 60, y: 440, w: 220, h: 24, oneWay: true, kind: 'platform' },
    { x: 2920, y: 440, w: 220, h: 24, oneWay: true, kind: 'platform' },
    { x: 1050, y: 420, w: 200, h: 24, oneWay: true, kind: 'platform' },
    { x: 1950, y: 420, w: 200, h: 24, oneWay: true, kind: 'platform' },
  ],
  hazards: [
    { x: 780, y: 1128, w: 240, h: 32, kind: 'spikes', dps: 55 },
    { x: 2180, y: 1128, w: 240, h: 32, kind: 'lava', dps: 70 },
  ],
  pads: [
    { x: 740, y: 1064, w: 64, h: 16, power: 1150 },
    { x: 2396, y: 1064, w: 64, h: 16, power: 1150 },
    { x: 1236, y: 1064, w: 64, h: 16, power: 1250 },
    { x: 308, y: 1064, w: 64, h: 16, power: 1050 },
    { x: 2828, y: 1064, w: 64, h: 16, power: 1050 },
  ],
  spawns: [
    { x: 160, y: 1000 }, { x: 560, y: 1000 }, { x: 900, y: 780 },
    { x: 1330, y: 620 }, { x: 1600, y: 480 }, { x: 1870, y: 620 },
    { x: 2300, y: 780 }, { x: 2640, y: 1000 }, { x: 3040, y: 1000 },
    { x: 340, y: 820 }, { x: 2860, y: 820 }, { x: 1600, y: 1000 },
  ],
  itemSpawns: [
    { x: 1600, y: 520, kinds: ['triple', 'bigbomb', 'rapid'] }, // tower top: best loot, exposed
    { x: 900, y: 820, kinds: ['health', 'shield', 'rapid'] },   // over spike pit
    { x: 2300, y: 820, kinds: ['health', 'shield', 'boots'] },   // over lava pit
    { x: 340, y: 860, kinds: ['health', 'boots', 'shield'] },    // left keep
    { x: 2860, y: 860, kinds: ['health', 'boots', 'shield'] },   // right keep
    { x: 170, y: 400, kinds: ['rapid', 'triple'] },              // sniper ledges
    { x: 3030, y: 400, kinds: ['rapid', 'triple'] },
    { x: 1150, y: 380, kinds: ['bigbomb', 'shield'] },
    { x: 2050, y: 380, kinds: ['bigbomb', 'shield'] },
    { x: 1600, y: 1040, kinds: ['health'] },                     // ground center
  ],
};

/** Combatant colours, assigned round-robin by join order. */
export const PLAYER_COLORS: readonly string[] = [
  '#f3f0e8', '#80ceff', '#ffb347', '#b48cff', '#7dff9a', '#ff7d9c',
  '#ffe97d', '#7df2ff', '#c0ff7d', '#ff9c7d', '#9c7dff', '#7dffd4',
];

/* ------------------------------------------------------------------ */
/* Messages                                                            */
/* ------------------------------------------------------------------ */

export type JoinRequest = {
  v: number;
  name?: string;
  room?: string;
  /** Reconnect token from a previous join — restores room + score. */
  session?: string;
};

export type JoinOk = {
  ok: true;
  playerId: string;
  /** Arena/shard index (0 = main world, -1 = private room). */
  arena: number;
  /** Private room code the player joined, or null for the global open arena. */
  room: string | null;
  world: WorldDef;
  tickHz: number;
  snapshotHz: number;
  /** Reconnect token: send it back on join to keep room + score. */
  session: string;
  /** Server-sanitised display name. */
  name: string;
};
export type JoinErr = { ok: false; error: 'version' | 'bad_request' | 'rate_limited' | 'server_full'; message: string };
export type JoinResult = JoinOk | JoinErr;

/** One client's controls. Booleans are held-state; server edge-detects. */
export type ArenaInput = {
  seq: number;
  left: boolean;
  right: boolean;
  jump: boolean;
  dodge: boolean;
  shield: boolean;
  /** Melee swing. */
  attack: boolean;
  /** Gun fire (hold for auto until magazine empty). */
  fire: boolean;
  /** Throw bomb. */
  bomb: boolean;
  /** Aim direction, radians (0 = right, positive = down, canvas-style). */
  aimAngle: number;
  /** Selected weapon: 0 Pistol, 1 Shotgun, 2 Sniper, 3 Grenade (fire throws). */
  weapon: number;
};

export const NEUTRAL_INPUT: ArenaInput = {
  seq: 0, left: false, right: false, jump: false, dodge: false,
  shield: false, attack: false, fire: false, bomb: false, aimAngle: 0, weapon: 0,
};

export type PlayerSnap = {
  id: string;
  name: string;
  color: string;
  bot: boolean;
  x: number; y: number; vx: number; vy: number;
  hp: number;
  /** Overshield pool (shield-cell pickup), absorbs damage before hp. */
  overshield: number;
  /** Facing: -1 left, 1 right. */
  face: number;
  aimAngle: number;
  grounded: boolean;
  dead: boolean;
  /** Seconds until respawn (0 when alive). */
  respawnIn: number;
  dodging: boolean;
  shielding: boolean;
  /** Spawn-protection shield active. */
  spawnShield: boolean;
  ammo: number;
  /** Selected weapon id (see WEAPON_NAMES). */
  weapon: number;
  reloading: boolean;
  bombReady: boolean;
  /** Active timed effects with seconds remaining. */
  effects: { kind: ItemKind; left: number }[];
  kills: number;
  deaths: number;
};

export type ProjectileSnap = {
  id: number; owner: string; x: number; y: number; vx: number; vy: number;
  /** Which gun fired it ('pistol' | 'shotgun' | 'sniper'), for rendering. */
  kind: string;
};
/** Destructible cover crate; x,y is the top-left corner (56x56). Destroyed
 * crates are omitted from the snapshot until they respawn. */
export type CrateSnap = { x: number; y: number; hp: number };
export type BombSnap = { id: number; owner: string; x: number; y: number; vx: number; vy: number; big: boolean; fuse: number };
export type ItemSnap = { id: number; kind: ItemKind; x: number; y: number };

export type ArenaEvent =
  | { type: 'kill'; killer: string; killerName: string; victim: string; victimName: string; weapon: string }
  | { type: 'join'; id: string; name: string; bot: boolean }
  | { type: 'leave'; id: string; name: string }
  | { type: 'respawn'; id: string }
  | { type: 'pickup'; id: string; kind: ItemKind }
  | { type: 'explosion'; x: number; y: number; radius: number }
  | { type: 'hit'; id: string; by: string; dmg: number };

export type Snapshot = {
  tick: number;
  /** Server time (ms epoch) when the snapshot was taken. */
  time: number;
  /** Arena/shard index (-1 = private room; see JoinOk.room). */
  arena: number;
  humans: number;
  bots: number;
  players: PlayerSnap[];
  crates: CrateSnap[];
  projectiles: ProjectileSnap[];
  bombs: BombSnap[];
  items: ItemSnap[];
  events: ArenaEvent[];
};

/* ------------------------------------------------------------------ */
/* Validation / helpers (untrusted input in, clean data out)           */
/* ------------------------------------------------------------------ */

const ROOM_CODE = /^[A-Z0-9][A-Z0-9-]{2,11}$/;

/**
 * Canonical private-room code, or null when absent/invalid. Uppercased and
 * trimmed so invite links are case-insensitive; 3-12 chars of A-Z, 0-9, '-'
 * starting with a letter or digit.
 */
export function sanitizeRoomCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toUpperCase();
  return ROOM_CODE.test(s) ? s : null;
}

/** Printable, trimmed, length-capped display name. */
export function sanitizeName(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const s = raw.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH);
  return s || fallback;
}

const bool = (v: unknown): boolean => v === true;

/** Coerce untrusted input into a well-formed ArenaInput (null if not an object). */
export function sanitizeArenaInput(raw: unknown): ArenaInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const seqRaw = typeof r.seq === 'number' && Number.isFinite(r.seq) ? Math.floor(r.seq) : 0;
  const aimRaw = typeof r.aimAngle === 'number' && Number.isFinite(r.aimAngle) ? r.aimAngle : 0;
  const weaponRaw = typeof r.weapon === 'number' && Number.isFinite(r.weapon) ? Math.floor(r.weapon) : 0;
  // Normalise aim to (-PI, PI].
  let aim = aimRaw % (Math.PI * 2);
  if (aim > Math.PI) aim -= Math.PI * 2;
  if (aim <= -Math.PI) aim += Math.PI * 2;
  return {
    seq: Math.max(0, Math.min(seqRaw, 2 ** 31 - 1)),
    left: bool(r.left), right: bool(r.right), jump: bool(r.jump),
    dodge: bool(r.dodge), shield: bool(r.shield), attack: bool(r.attack),
    fire: bool(r.fire), bomb: bool(r.bomb),
    aimAngle: aim,
    weapon: Math.max(0, Math.min(3, weaponRaw)),
  };
}

/**
 * Pick the realtime server URL. Order: explicit ?mp= override (http/https
 * only), build-time env URL, localhost dev default, production.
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
