// Race course + timing + best-time storage + ghost replay.
// Pure logic only (no DOM / three.js) so every rule here is headless-testable:
// deterministic gates from the road spline, ordered checkpoint detection,
// lap timing/splits, localStorage best records and best-run ghost sampling.
import { RoadNetwork } from './road';
import { clamp } from './noise';

export interface Gate {
  index: number;
  s: number;
  x: number; y: number; z: number;
  tx: number; tz: number;   // forward (direction of travel)
  nx: number; nz: number;   // right-hand normal
  halfW: number;
}

export interface Vec3 { x: number; y: number; z: number; }

export interface CourseOptions {
  gateCount?: number; // checkpoints including the finish gate
  spacing?: number;   // metres between gates
  startS?: number;    // road parameter of the start line
}

export const DEFAULT_GATES = 6;
export const DEFAULT_SPACING = 420;

/** A race stage laid out along the main highway. Deterministic for a seed. */
export class Course {
  seed: string;
  start: Gate;
  gates: Gate[] = [];
  spacing: number;
  constructor(roads: RoadNetwork, seed: string, opts: CourseOptions = {}) {
    this.seed = seed;
    this.spacing = opts.spacing ?? DEFAULT_SPACING;
    const startS = opts.startS ?? 0;
    const gateCount = clamp(Math.round(opts.gateCount ?? DEFAULT_GATES), 1, 12);
    const segs = roads.segs.filter((s) => s.road === 0).sort((a, b) => a.s - b.s);
    if (!segs.length) throw new Error('course: no main-road segments');
    const nearest = (s: number) => {
      let best = segs[0];
      let bd = Infinity;
      for (const seg of segs) {
        const d = Math.abs(seg.s - s);
        if (d < bd) { bd = d; best = seg; }
      }
      return best;
    };
    const toGate = (seg: (typeof segs)[number], index: number): Gate => ({
      index, s: seg.s, x: seg.x, y: seg.y, z: seg.z,
      tx: seg.tx, tz: seg.tz, nx: seg.nx, nz: seg.nz, halfW: seg.halfW,
    });
    this.start = toGate(nearest(startS), -1);
    let prevS = this.start.s;
    for (let i = 1; i <= gateCount; i++) {
      const g = toGate(nearest(startS + i * this.spacing), i - 1);
      // The generated road window can end before the stage does; never emit
      // two checkpoints on the same segment (crossing one would credit both).
      if (g.s <= prevS) break;
      this.gates.push(g);
      prevS = g.s;
    }
  }

  get checkpointCount(): number { return this.gates.length; }

  /** 0..gateCount progress along the course for a world position. */
  progressAt(pos: Vec3, nextGate: number): number {
    if (nextGate >= this.gates.length) return this.gates.length;
    const g = this.gates[nextGate];
    const d = Math.hypot(pos.x - g.x, pos.z - g.z);
    return nextGate + clamp(1 - d / this.spacing, 0, 0.98);
  }
}

export interface CheckpointEvent { type: 'checkpoint'; gate: number; splitMs: number; totalMs: number; }
export interface FinishEvent { type: 'finish'; totalMs: number; splits: number[]; }
export type RaceEvent = CheckpointEvent | FinishEvent;

/** Ordered checkpoint state machine. One instance per run. */
export class RaceLogic {
  course: Course;
  status: 'idle' | 'racing' | 'finished' = 'idle';
  startedAt = 0;
  elapsedMs = 0;
  nextGate = 0;
  splits: number[] = [];
  private prevAlong = NaN;

  constructor(course: Course) { this.course = course; }

  start(now: number) {
    this.status = 'racing';
    this.startedAt = now;
    this.elapsedMs = 0;
    this.nextGate = 0;
    this.splits = [];
    this.prevAlong = NaN;
  }

  update(now: number, pos: Vec3): RaceEvent | null {
    if (this.status !== 'racing') return null;
    const g = this.course.gates[this.nextGate];
    if (!g) return null;
    const dx = pos.x - g.x, dz = pos.z - g.z;
    const along = dx * g.tx + dz * g.tz;
    const lat = dx * g.nx + dz * g.nz;
    const dist = Math.hypot(dx, dz);
    const hasPrev = Number.isFinite(this.prevAlong);
    const crossed = hasPrev && this.prevAlong < 0 && along >= 0 && Math.abs(lat) <= g.halfW + 9;
    const near = dist < Math.min(16, g.halfW + 8);
    this.prevAlong = along;
    if (!crossed && !near) return null;

    const totalMs = now - this.startedAt;
    this.splits.push(totalMs);
    this.nextGate++;
    this.prevAlong = NaN;
    if (this.nextGate >= this.course.gates.length) {
      this.status = 'finished';
      this.elapsedMs = totalMs;
      return { type: 'finish', totalMs, splits: [...this.splits] };
    }
    return { type: 'checkpoint', gate: this.nextGate, splitMs: totalMs, totalMs };
  }

  progress(pos: Vec3): number { return this.course.progressAt(pos, this.nextGate); }
}

export function formatTime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const total = Math.floor(ms);
  const m = Math.floor(total / 60000);
  const s = Math.floor((total % 60000) / 1000);
  const cs = Math.floor((total % 1000) / 10);
  return `${m}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

export function formatDelta(ms: number): string {
  const sign = ms < 0 ? '-' : '+';
  return sign + formatTime(Math.abs(ms));
}

// ---------------- best times ----------------

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface GhostFrame { t: number; x: number; y: number; z: number; yaw: number; }

const finiteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Drop corrupt frames, restore time order and cap the replay length. */
function cleanGhost(frames: unknown): GhostFrame[] {
  if (!Array.isArray(frames)) return [];
  return (frames as GhostFrame[])
    .filter((f) => !!f && typeof f === 'object' && finiteNum(f.t) && f.t >= 0 && finiteNum(f.x) && finiteNum(f.y) && finiteNum(f.z) && finiteNum(f.yaw))
    .sort((a, b) => a.t - b.t)
    .slice(0, GHOST_MAX);
}

export interface BestRecord {
  timeMs: number;
  splits: number[];
  ghost: GhostFrame[];
  date: number;
  seed: string;
  gates: number;
}

export class BestStore {
  constructor(private storage: StorageLike | null) {}

  key(seed: string, gates: number): string { return `drive:best:v1:${encodeURIComponent(seed)}:${gates}`; }

  get(seed: string, gates: number): BestRecord | null {
    if (!this.storage) return null;
    try {
      const raw = this.storage.getItem(this.key(seed, gates));
      if (!raw) return null;
      const rec = JSON.parse(raw) as BestRecord;
      if (!rec || !Number.isFinite(rec.timeMs) || rec.timeMs <= 0) return null;
      rec.ghost = cleanGhost(rec.ghost);
      rec.splits = Array.isArray(rec.splits) ? rec.splits.filter(finiteNum) : [];
      return rec;
    } catch { return null; }
  }

  /** Store a run if it beats the previous best. Returns the standing best. */
  submit(seed: string, gates: number, timeMs: number, splits: number[], ghost: GhostFrame[]): { best: BestRecord; isBest: boolean } {
    const prev = this.get(seed, gates);
    if (prev && prev.timeMs <= timeMs) return { best: prev, isBest: false };
    const rec: BestRecord = { timeMs, splits: splits.filter(finiteNum), ghost: cleanGhost(ghost), date: Date.now(), seed, gates };
    try { this.storage?.setItem(this.key(seed, gates), JSON.stringify(rec)); } catch { /* quota / private mode */ }
    return { best: rec, isBest: true };
  }

  clear(seed: string, gates: number) {
    try { this.storage?.removeItem?.(this.key(seed, gates)); } catch { /* ignore */ }
  }
}

// ---------------- ghost recording / replay ----------------

export const GHOST_DT = 0.1;   // 10 Hz samples
export const GHOST_MAX = 2400; // 4 minutes

const r2 = (v: number) => Math.round(v * 100) / 100;
const r3 = (v: number) => Math.round(v * 1000) / 1000;

export class GhostRecorder {
  frames: GhostFrame[] = [];
  private last = -Infinity;
  record(t: number, x: number, y: number, z: number, yaw: number) {
    if (this.frames.length >= GHOST_MAX) return;
    if (!(t >= this.last + GHOST_DT)) return;
    this.last = t;
    this.frames.push({ t: r3(t), x: r2(x), y: r2(y), z: r2(z), yaw: r3(yaw) });
  }
}

/** Interpolated ghost pose at elapsed seconds (shortest-path yaw). */
export function sampleGhost(frames: GhostFrame[], t: number): GhostFrame | null {
  const n = frames.length;
  if (!n) return null;
  if (t <= frames[0].t) return frames[0];
  const last = frames[n - 1];
  if (t >= last.t) return last;
  let lo = 0, hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= t) lo = mid; else hi = mid;
  }
  const a = frames[lo], b = frames[hi];
  const k = clamp((t - a.t) / Math.max(1e-4, b.t - a.t), 0, 1);
  let dy = b.yaw - a.yaw;
  dy = Math.atan2(Math.sin(dy), Math.cos(dy));
  return { t, x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k, yaw: a.yaw + dy * k };
}
