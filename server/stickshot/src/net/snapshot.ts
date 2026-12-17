/**
 * Snapshot shaping for online play (pure; unit-tested in node).
 *
 * Host side: `SnapshotEncoder` rounds coordinates and only ships the static
 * platform list every Nth frame (or when the level changes), which keeps a
 * 20 Hz stream to three guests small.
 * Guest side: `SnapshotBuffer` keeps the last few snapshots and renders a
 * little in the past (`INTERP_DELAY_MS`), interpolating sticks / enemies /
 * camera between the two bracketing snapshots so jitter and dropped
 * (volatile) packets don't show.
 */

import type { GameSnapshot } from '../coop';

export type NetPlayer = NonNullable<GameSnapshot['players']>[number];
export type NetSnapshot = GameSnapshot & {
  /** Host sequence number. */
  seq: number;
  /** True when `platforms` is omitted and the guest should keep its cache. */
  noPlat?: boolean;
};

export const INTERP_DELAY_MS = 100;
export const PLATFORM_EVERY = 10;

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;

export class SnapshotEncoder {
  private seq = 0;
  private levelKey = '';

  encode(s: GameSnapshot): NetSnapshot {
    const seq = ++this.seq;
    const key = `${s.missionNo}|${s.missionName}|${s.levelW}x${s.levelH}|${s.platforms.length}`;
    const sendPlat = key !== this.levelKey || seq % PLATFORM_EVERY === 1;
    this.levelKey = key;
    const pl = (p: GameSnapshot['p1']) => ({ ...p, x: r1(p.x), y: r1(p.y), aim: r2(p.aim), walk: r2(p.walk), hp: r1(p.hp) });
    return {
      ...s,
      seq,
      camX: r1(s.camX),
      camY: r1(s.camY),
      p1: pl(s.p1),
      p2: s.p2 ? pl(s.p2) : null,
      players: (s.players ?? []).map((p) => ({ ...p, x: r1(p.x), y: r1(p.y), aim: r2(p.aim), walk: r2(p.walk), hp: r1(p.hp) })),
      enemies: s.enemies.map((e) => ({ ...e, x: r1(e.x), y: r1(e.y), hp: r1(e.hp) })),
      bullets: s.bullets.map((b) => ({ x: r1(b.x), y: r1(b.y), vx: Math.round(b.vx), vy: Math.round(b.vy), fromPlayer: b.fromPlayer })),
      platforms: sendPlat ? s.platforms : [],
      noPlat: sendPlat ? undefined : true,
    };
  }
}

/** Players from a snapshot, falling back to legacy p1/p2 for old hosts. */
export function snapshotPlayers(s: GameSnapshot): NetPlayer[] {
  if (s.players && s.players.length) return s.players;
  const out: NetPlayer[] = [{ slot: 0, color: '#f3f0e8', ...s.p1 }];
  if (s.p2) out.push({ slot: 1, color: '#80ceff', ...s.p2 });
  return out;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export class SnapshotBuffer {
  private buf: { t: number; s: NetSnapshot }[] = [];
  private platforms: GameSnapshot['platforms'] = [];
  private lastSeq = 0;
  readonly delay: number;

  constructor(delay = INTERP_DELAY_MS) {
    this.delay = delay;
  }

  get size(): number {
    return this.buf.length;
  }

  /** Newest snapshot received (or null). */
  latest(): NetSnapshot | null {
    return this.buf.length ? this.buf[this.buf.length - 1].s : null;
  }

  push(s: NetSnapshot, now: number) {
    if (typeof s.seq === 'number') {
      if (s.seq <= this.lastSeq && this.lastSeq - s.seq < 1000) return; // stale / reordered
      this.lastSeq = s.seq;
    }
    if (!s.noPlat && Array.isArray(s.platforms)) this.platforms = s.platforms;
    this.buf.push({ t: now, s });
    if (this.buf.length > 8) this.buf.shift();
  }

  clear() {
    this.buf = [];
    this.platforms = [];
    this.lastSeq = 0;
  }

  /** Interpolated view for wall-clock `now` (renders `delay` ms behind). */
  sample(now: number): GameSnapshot | null {
    if (!this.buf.length) return null;
    const target = now - this.delay;
    let a = this.buf[0];
    let b = this.buf[this.buf.length - 1];
    if (target <= a.t) b = a;
    else if (target >= b.t) a = b;
    else {
      for (let i = 0; i < this.buf.length - 1; i++) {
        if (this.buf[i].t <= target && this.buf[i + 1].t >= target) {
          a = this.buf[i];
          b = this.buf[i + 1];
          break;
        }
      }
    }
    const span = b.t - a.t;
    const k = span > 0 ? Math.min(1, Math.max(0, (target - a.t) / span)) : 1;
    return blend(a.s, b.s, k, this.platforms);
  }
}

function blend(a: NetSnapshot, b: NetSnapshot, k: number, platforms: GameSnapshot['platforms']): GameSnapshot {
  const sameLevel = a.missionNo === b.missionNo && a.missionName === b.missionName && a.levelW === b.levelW;
  const t = sameLevel ? k : 1;
  const pa = new Map(snapshotPlayers(a).map((p) => [p.slot, p]));
  const players = snapshotPlayers(b).map((p) => {
    const q = pa.get(p.slot);
    if (!q || !q.alive || !p.alive) return p;
    return { ...p, x: lerp(q.x, p.x, t), y: lerp(q.y, p.y, t) };
  });
  const enemies = b.enemies.map((e, i) => {
    const q = a.enemies[i];
    if (!q || q.kind !== e.kind || Math.abs(q.x - e.x) > 200) return e;
    return { ...e, x: lerp(q.x, e.x, t), y: lerp(q.y, e.y, t) };
  });
  return {
    ...b,
    camX: lerp(a.camX, b.camX, t),
    camY: lerp(a.camY, b.camY, t),
    players,
    p1: players[0] ?? b.p1,
    enemies,
    platforms: b.noPlat || !b.platforms.length ? platforms : b.platforms,
  };
}
