// KillcamRecorder.ts — Record notable kills into a replayable vault.
//
// Design: a ring buffer holds the last 6 s of game state (sampled at 10 Hz
// from the live sim: player/enemy/bullet positions, timestamps — recorded
// state, never staged). When a kill matches a "cool kill" trigger, the
// frames around it (3 s before, 1 s after) are frozen into a clip and
// handed to the vault. Replay re-renders the recorded frames
// (see KillcamReplay.ts) — it does not re-simulate combat.
//
// Triggers (explicit, rule-based):
//   boss-kill        — a roster boss went down.
//   multi-kill       — 3+ kills inside a 2.0 s window.
//   long-range       — kill at >= 600 px from the player.
//   explosion-chain  — kill within 1.5 s of a detonated scenery explosion.
//   clutch           — kill while the player is at 1 HP (one heart).
// Priority when several match one kill: boss > multi-kill > explosion-chain
// > long-range > clutch. One clip per triggering kill.
//
// Pure logic — no DOM, no Math.random — so it is fully unit-testable.

export type KillcamTrigger = "multi-kill" | "boss-kill" | "long-range" | "explosion-chain" | "clutch";

export const KILL_TRIGGER_LABELS: Record<KillcamTrigger, string> = {
  "multi-kill": "Multi-kill",
  "boss-kill": "Boss kill",
  "long-range": "Long-range kill",
  "explosion-chain": "Explosion chain",
  clutch: "Clutch kill",
};

export const KILL_TRIGGER_RULES = {
  multiKillWindowS: 2.0,
  multiKillCount: 3,
  longRangePx: 600,
  explosionChainWindowS: 1.5,
  clutchHp: 1,
  preKillS: 3,
  postKillS: 1,
  bufferS: 6,
  sampleHz: 10,
} as const;

export interface KillEvent {
  t: number;
  enemyKind: string;
  isHeadshot: boolean;
  weaponId: string;
  x: number;
  y: number;
  /** Player-to-victim distance in px at the kill. */
  distance: number;
  boss: boolean;
  playerHp: number;
}

export interface KillcamFrame {
  t: number;
  player: { x: number; y: number; hp: number; weapon: string };
  enemies: { kind: string; x: number; y: number; hp: number }[];
  bullets: { x: number; y: number; vx: number; vy: number; fromPlayer: boolean }[];
  /** World bounds (level width/height) for replay scaling. */
  bounds: { w: number; h: number };
}

export interface KillcamClip {
  id: string;
  trigger: KillcamTrigger;
  triggerLabel: string;
  /** 'campaign' | 'free' */
  mode: string;
  /** Mission / room name the kill happened in. */
  location: string;
  createdAt: number;
  frames: KillcamFrame[];
  kills: KillEvent[];
}

export interface KillcamSnapshot {
  player: { x: number; y: number; hp: number; weapon: string };
  enemies: { kind: string; x: number; y: number; hp: number }[];
  bullets: { x: number; y: number; vx: number; vy: number; fromPlayer: boolean }[];
  bounds: { w: number; h: number };
}

const MAX_CLIP_FRAMES =
  Math.ceil((KILL_TRIGGER_RULES.preKillS + KILL_TRIGGER_RULES.postKillS) * KILL_TRIGGER_RULES.sampleHz) + 2;

/** Compact a ring backing array once its expired head passes this many entries. */
const COMPACT_AT = 128;

export class KillcamRecorder {
  private frames: KillcamFrame[] = [];
  private kills: KillEvent[] = [];
  /**
   * Ring-buffer heads: expired frames/kills are dropped by advancing the
   * head instead of Array.shift() (O(n) per shift on a ~60-frame buffer).
   * The backing arrays are compacted once the head grows past COMPACT_AT
   * so they never grow unboundedly.
   */
  private frameHead = 0;
  private killHead = 0;
  private lastExplosionT = -Infinity;
  private pending: { clip: KillcamClip; killT: number; trigger: KillcamTrigger } | null = null;
  private seq = 0;
  private onClipCb: ((clip: KillcamClip) => void) | null = null;

  onClip(cb: (clip: KillcamClip) => void): void {
    this.onClipCb = cb;
  }

  /** Live (unexpired) frames, oldest first. */
  private liveFrames(): KillcamFrame[] {
    return this.frames.slice(this.frameHead);
  }

  /** Live (unexpired) kills, oldest first. */
  private liveKills(): KillEvent[] {
    return this.kills.slice(this.killHead);
  }

  /** Push one sampled frame of live sim state (called ~10 Hz while playing). */
  recordFrame(t: number, snap: KillcamSnapshot): void {
    this.frames.push({ t, ...snap });
    const cutoff = t - KILL_TRIGGER_RULES.bufferS;
    while (this.frameHead < this.frames.length && this.frames[this.frameHead].t < cutoff) this.frameHead++;
    if (this.frameHead > COMPACT_AT) {
      this.frames.splice(0, this.frameHead);
      this.frameHead = 0;
    }
  }

  /** A scenery explosion detonated at `t` (EventBus 'scenery:destroyed'). */
  recordExplosion(t: number): void {
    this.lastExplosionT = t;
  }

  /**
   * A kill happened. Returns the trigger when this kill is a "cool kill"
   * (a clip is then built and emitted via onClip once the 1 s post-kill
   * tail has been recorded); null otherwise.
   */
  recordKill(ev: KillEvent, mode: string, location: string): KillcamTrigger | null {
    this.kills.push(ev);
    const cutoff = ev.t - KILL_TRIGGER_RULES.multiKillWindowS;
    while (this.killHead < this.kills.length && this.kills[this.killHead].t < cutoff) this.killHead++;
    if (this.killHead > COMPACT_AT) {
      this.kills.splice(0, this.killHead);
      this.killHead = 0;
    }

    let trigger: KillcamTrigger | null = null;
    if (ev.boss) trigger = "boss-kill";
    else if (this.kills.length - this.killHead >= KILL_TRIGGER_RULES.multiKillCount) trigger = "multi-kill";
    else if (ev.t - this.lastExplosionT <= KILL_TRIGGER_RULES.explosionChainWindowS) trigger = "explosion-chain";
    else if (ev.distance >= KILL_TRIGGER_RULES.longRangePx) trigger = "long-range";
    else if (ev.playerHp <= KILL_TRIGGER_RULES.clutchHp) trigger = "clutch";
    if (!trigger) return null;

    const start = ev.t - KILL_TRIGGER_RULES.preKillS;
    const clipFrames = this.liveFrames().filter((f) => f.t >= start && f.t <= ev.t);
    const clip: KillcamClip = {
      id: `kc_${Date.now()}_${this.seq++}`,
      trigger,
      triggerLabel: KILL_TRIGGER_LABELS[trigger],
      mode,
      location,
      createdAt: Date.now(),
      frames: clipFrames.slice(-MAX_CLIP_FRAMES),
      kills: this.liveKills(),
    };
    this.pending = { clip, killT: ev.t, trigger };
    return trigger;
  }

  /**
   * Advance the recorder clock: finalise a pending clip once its 1 s
   * post-kill tail has been recorded (appends tail frames, then emits).
   */
  tick(now: number): void {
    if (!this.pending) return;
    if (now < this.pending.killT + KILL_TRIGGER_RULES.postKillS) return;
    const { clip, killT } = this.pending;
    this.pending = null;
    const tail = this.liveFrames().filter((f) => f.t > killT && f.t <= killT + KILL_TRIGGER_RULES.postKillS);
    clip.frames = [...clip.frames, ...tail].slice(-MAX_CLIP_FRAMES);
    this.onClipCb?.(clip);
  }

  /** Buffered frame count (ring buffer size, for tests / diagnostics). */
  bufferedFrames(): number {
    return this.frames.length - this.frameHead;
  }

  pendingClip(): boolean {
    return this.pending !== null;
  }
}

/** Minimal localStorage-shaped store (injectable for tests). */
export interface KillcamStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const KILLCAM_VAULT_KEY = "stickshot-killcam-vault-v1";
export const KILLCAM_VAULT_MAX = 20;

/**
 * The vault: clips persisted locally (own localStorage key, additive to
 * the V3 save system — the save file itself is untouched). Ring eviction:
 * the oldest clip drops when the vault is full.
 */
export class KillcamVault {
  private storage: KillcamStorage;

  constructor(storage?: KillcamStorage) {
    this.storage =
      storage ??
      (typeof globalThis.localStorage !== "undefined"
        ? (globalThis.localStorage as KillcamStorage)
        : new (class implements KillcamStorage {
            private map = new Map<string, string>();
            getItem(k: string) { return this.map.get(k) ?? null; }
            setItem(k: string, v: string) { this.map.set(k, v); }
            removeItem(k: string) { this.map.delete(k); }
          })());
  }

  list(): KillcamClip[] {
    try {
      const raw = this.storage.getItem(KILLCAM_VAULT_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as KillcamClip[];
      return Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      // A corrupt vault used to read as empty with no signal.
      console.warn("[killcam] vault read failed, starting empty:", err);
      return [];
    }
  }

  add(clip: KillcamClip): KillcamClip[] {
    const clips = this.list();
    clips.push(clip);
    const kept = clips.slice(-KILLCAM_VAULT_MAX);
    this.persist(kept);
    return kept;
  }

  remove(id: string): KillcamClip[] {
    const clips = this.list().filter((c) => c.id !== id);
    this.persist(clips);
    return clips;
  }

  clear(): void {
    this.storage.removeItem(KILLCAM_VAULT_KEY);
  }

  count(): number {
    return this.list().length;
  }

  private persist(clips: KillcamClip[]): void {
    try {
      this.storage.setItem(KILLCAM_VAULT_KEY, JSON.stringify(clips));
    } catch (err) {
      // private mode / quota exceeded — vault stays in memory only, but
      // the loss is logged instead of silent.
      console.warn("[killcam] vault persist failed, staying in-memory only:", err);
    }
  }
}
