// FeelDirector.ts — Event-driven game-feel overlay state for StickShot.
// Subscribes to the EventBus (kill / boss / room / wave / achievement events)
// and owns the screen-space juice the sim never touches: kill-streak banners,
// kill flashes, hurt vignette pulses, and the streak chip. Pure state — it
// never touches the canvas or the audio context; draw.ts reads it every frame
// inside drawHud (live: engine.render -> renderHud -> drawHud) and audio.ts
// pokes it for player-hurt / kill flashes via the existing engine->audio calls.
//
// Visual-only: all timing runs off an injectable clock (default performance.now)
// so headless tests can drive it deterministically. No Math.random anywhere.

import { EventBus, type GameEventMap } from "../core/EventBus.ts";
import { DamageNumberPool, type DamageNumber } from "./DamageNumbers.ts";

export const STREAK_WINDOW = 1.4;
export const COMBO_WINDOW = 2.2;
export const BANNER_TTL = 1.15;
export const KILL_FLASH_TTL = 0.22;
export const HURT_TTL = 0.55;

export const STREAK_NAMES = ["", "", "DOUBLE KILL", "TRIPLE KILL", "RAMPAGE", "UNSTOPPABLE"] as const;

export type FeelBanner = {
  text: string;
  sub: string;
  /** 1 = quiet, 5+ = screen-shaking. Drives size + color. */
  tier: number;
  startedAt: number;
  ttl: number;
};

export type FeelDirectorOpts = {
  /** Seconds clock; defaults to performance.now()/1000 (0 when unavailable). */
  now?: () => number;
  /** Subscribe to the EventBus on construction (default true). */
  autoSubscribe?: boolean;
};

function defaultNow(): number {
  try {
    return typeof performance !== "undefined" ? performance.now() / 1000 : 0;
  } catch (err) {
    // A broken clock used to read 0 silently (every timer dead). Log it:
    // 0 is still returned so the game keeps running.
    console.warn("[FeelDirector] clock unavailable, time reads 0:", err);
    return 0;
  }
}

export class FeelDirector {
  private readonly nowFn: () => number;
  private unsubscribers: Array<() => void> = [];
  private streak = 0;
  private lastKillAt = -Infinity;
  private combo = 0;
  private lastComboAt = -Infinity;
  private banner: FeelBanner | null = null;
  private killFlashAt = -Infinity;
  private killFlashHeavy = false;
  private killFlashHeadshot = false;
  private hurtAt = -Infinity;
  private reducedMotion = false;
  private bossKills = 0;
  private totalKills = 0;
  private damagePool = new DamageNumberPool();

  constructor(opts: FeelDirectorOpts = {}) {
    this.nowFn = opts.now ?? defaultNow;
    if (opts.autoSubscribe !== false) this.subscribe();
  }

  now(): number {
    return this.nowFn();
  }

  subscribe(): void {
    this.unsubscribers.push(
      EventBus.on("player:kill", (d) => this.onKill(d)),
      EventBus.on("player:hit", () => this.notePlayerHurt()),
      EventBus.on("enemy:damage", (d) => this.onDamage(d)),
      EventBus.on("boss:defeat", (d) => this.onBossKill(d)),
      // Facade emits boss:death right after boss:defeat for the same kill —
      // flash only, never double-count or double-banner.
      EventBus.on("boss:death", () => {
        this.killFlashAt = this.now();
        this.killFlashHeavy = true;
      }),
      EventBus.on("expedition:room_clear", (d) => this.onRoomClear(d)),
      EventBus.on("endless:wave_start", (d) => this.onWaveStart(d)),
      EventBus.on("achievement:unlocked", (d) => this.onAchievement(d)),
    );
  }

  destroy(): void {
    for (const off of this.unsubscribers) off();
    this.unsubscribers = [];
  }

  reset(): void {
    this.streak = 0;
    this.lastKillAt = -Infinity;
    this.combo = 0;
    this.lastComboAt = -Infinity;
    this.banner = null;
    this.killFlashAt = -Infinity;
    this.hurtAt = -Infinity;
    this.bossKills = 0;
    this.totalKills = 0;
    this.damagePool.reset();
  }

  setReducedMotion(r: boolean): void {
    this.reducedMotion = r;
  }

  isReducedMotion(): boolean {
    return this.reducedMotion;
  }

  // -- event handlers -------------------------------------------------------

  private onKill(d: GameEventMap["player:kill"]): void {
    const t = this.now();
    this.streak = t - this.lastKillAt <= STREAK_WINDOW ? this.streak + 1 : 1;
    this.lastKillAt = t;
    this.combo = t - this.lastComboAt <= COMBO_WINDOW ? this.combo + 1 : 1;
    this.lastComboAt = t;
    this.totalKills += 1;
    this.killFlashAt = t;
    this.killFlashHeavy = false;
    this.killFlashHeadshot = d.isHeadshot;
    if (this.streak >= 2) {
      const tier = Math.min(this.streak, 5);
      this.setBanner({
        text: STREAK_NAMES[tier],
        sub: this.streak >= 5 ? `${this.streak} IN A ROW` : `x${this.streak} STREAK`,
        tier,
        startedAt: t,
        ttl: BANNER_TTL,
      });
    }
  }

  /** Per-hit damage numbers: feed the pool from the engine's enemy:damage emit. */
  private onDamage(d: GameEventMap["enemy:damage"]): void {
    this.damagePool.syncClock(this.now());
    this.damagePool.spawn(d.x, d.y, d.damage, { crit: d.head });
  }

  private onBossKill(d: GameEventMap["boss:defeat"]): void {
    const t = this.now();
    this.bossKills += 1;
    this.killFlashAt = t;
    this.killFlashHeavy = true;
    this.killFlashHeadshot = false;
    this.setBanner({
      text: "BOSS DOWN",
      sub: d.bossId ? d.bossId.toUpperCase().replace(/_/g, " ") : "THE ROOM IS YOURS",
      tier: 6,
      startedAt: t,
      ttl: BANNER_TTL + 0.45,
    });
  }

  private onRoomClear(d: GameEventMap["expedition:room_clear"]): void {
    this.setBanner({
      text: "SECTOR CLEAR",
      sub: d.roomType ? d.roomType.toUpperCase() : "",
      tier: 2,
      startedAt: this.now(),
      ttl: BANNER_TTL,
    });
  }

  private onWaveStart(d: GameEventMap["endless:wave_start"]): void {
    this.setBanner({
      text: d.isBoss ? "BOSS WAVE" : `WAVE ${d.wave}`,
      sub: d.isBoss ? "SOMETHING BIG IS COMING" : `${d.enemyCount} HOSTILES`,
      tier: d.isBoss ? 4 : 1,
      startedAt: this.now(),
      ttl: BANNER_TTL,
    });
  }

  private onAchievement(d: GameEventMap["achievement:unlocked"]): void {
    this.setBanner({
      text: d.title.toUpperCase(),
      sub: `ACHIEVEMENT · +${d.credits} CREDITS`,
      tier: 2,
      startedAt: this.now(),
      ttl: BANNER_TTL + 0.3,
    });
  }

  private setBanner(b: FeelBanner): void {
    // A louder banner always wins; an equal-or-quieter one never clobbers
    // the banner already on screen.
    if (this.banner && this.now() - this.banner.startedAt < this.banner.ttl && b.tier <= this.banner.tier) return;
    this.banner = b;
  }

  // -- pokes from audio.ts (engine -> audio call sites, no engine edits) -----

  /**
   * Player took damage. The engine emits 'player:hit' from every HP-damage
   * path (hurtActor / hazard ticks) and this subscribes to it; audio.hurt()
   * also pokes this directly (same idempotent timestamp write — the
   * feel-audio test pins the audio path, so both stay).
   */
  notePlayerHurt(): void {
    this.hurtAt = this.now();
  }

  /** A kill landed (engine calls audio.kill() on every killEnemy). */
  noteKillFlash(heavy: boolean): void {
    this.killFlashAt = this.now();
    this.killFlashHeavy = heavy;
  }

  // -- read state (draw.ts) --------------------------------------------------

  getStreak(): number {
    return this.now() - this.lastKillAt <= STREAK_WINDOW ? this.streak : 0;
  }

  getCombo(): number {
    return this.now() - this.lastComboAt <= COMBO_WINDOW ? this.combo : 0;
  }

  getTotalKills(): number {
    return this.totalKills;
  }

  getBossKills(): number {
    return this.bossKills;
  }

  getBanner(): FeelBanner | null {
    if (!this.banner) return null;
    if (this.now() - this.banner.startedAt >= this.banner.ttl) return null;
    return this.banner;
  }

  /** 0..1 fullscreen kill-flash alpha (gold for headshots, white otherwise). */
  getKillFlashAlpha(): number {
    const age = this.now() - this.killFlashAt;
    if (age < 0 || age >= KILL_FLASH_TTL) return 0;
    const base = 1 - age / KILL_FLASH_TTL;
    if (this.reducedMotion) return 0;
    return base * (this.killFlashHeavy ? 0.22 : this.killFlashHeadshot ? 0.18 : 0.12);
  }

  /** 0..1 red edge-vignette alpha after the player is hurt. */
  getHurtAlpha(): number {
    const age = this.now() - this.hurtAt;
    if (age < 0 || age >= HURT_TTL) return 0;
    const base = 1 - age / HURT_TTL;
    return base * (this.reducedMotion ? 0.22 : 0.5);
  }

  /** Persistent streak chip while a streak is alive: { streak, frac } (frac = time left). */
  getStreakChip(): { streak: number; frac: number } | null {
    const s = this.getStreak();
    if (s < 2) return null;
    const frac = Math.max(0, (this.lastKillAt + STREAK_WINDOW - this.now()) / STREAK_WINDOW);
    return { streak: s, frac };
  }

  /** Live floating damage numbers (world-space), oldest first. */
  getDamageNumbers(): DamageNumber[] {
    this.damagePool.syncClock(this.now());
    return this.damagePool.list();
  }
}

/**
 * Live singleton. Imported by draw.ts (read every frame in drawHud) and by
 * audio.ts (hurt/kill pokes). Subscribes to the EventBus at module load, so
 * the moment the engine runs, kills feed the overlays with no engine edits.
 */
export const feelDirector = new FeelDirector();
