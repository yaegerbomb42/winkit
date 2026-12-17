// BossFramework.ts — Reusable Multi-Phase Boss Framework for StickShot: Fracture Protocol
// Manages telegraph animations, health thresholds, phase shifts, and enraged attack routines.
//
// Wave 1 additions: movement / targeting / telegraph metadata on phases and patterns,
// an attack log + per-boss scratch flags, pattern lookup, reset, and a structural
// validator the engine spawn hook can call before spawning any roster entry.

import type { Player } from "../types.ts";

export type BossMovementStyle = 'ground' | 'airborne' | 'burrowed' | 'stationary' | 'teleporting' | 'hover';
export type BossTargeting = 'player' | 'ground' | 'arena' | 'self';
export type BossTelegraphKind = 'line' | 'circle' | 'zone' | 'screen' | 'self';

/**
 * What a pattern execute() body receives as `boss`: the live boss body
 * (an Enemy) or its BossController — bodies only ever read position,
 * facing, HP/enrage state and the scratch flags, and call the two hooks,
 * so every field is optional-bearing. Both Enemy and BossController are
 * structurally assignable.
 */
export interface BossExecuteBoss {
  x?: number;
  y?: number;
  facing?: number;
  currentHp?: number;
  maxHp?: number;
  isEnraged?: boolean;
  flags?: Record<string, unknown>;
  recordAttack?: (patternId: string) => void;
  triggerTelegraph?: (name: string, duration: number) => void;
}

/** Arena bag patterns read/write: zone lists, flags, dimensions. */
export type BossExecuteArena = Record<string, unknown>;

export interface BossAttackPattern {
  id: string;
  name: string;
  cooldown: number;
  telegraphTime: number; // Seconds of visual warning before impact
  duration: number;
  /** What the pattern aims at. Defaults to 'player' when omitted. */
  targeting?: BossTargeting;
  /** Shape of the telegraph the renderer draws. Defaults to 'circle' when omitted. */
  telegraphKind?: BossTelegraphKind;
  /** Expected damage on a clean hit. Omit for pure-control patterns. */
  damage?: number;
  execute: (boss: BossExecuteBoss, player: Player, arena: BossExecuteArena) => void;
}

export interface BossPhaseDef {
  phaseNumber: number;
  hpThresholdPercent: number; // e.g. 0.66 for phase 2 transition at 66% HP
  name: string;
  attackPatterns: BossAttackPattern[];
  speedMultiplier: number;
  defenseBuff: number;
  environmentalHazardsActive: boolean;
  /** How the boss moves during this phase. Omitted on legacy phases. */
  movementStyle?: BossMovementStyle;
  /** One-line arena demand: the positioning this phase forces on the player. */
  arenaDemand?: string;
}

/** True for roster keys that are minibosses (`miniboss_*`); everything else is a major boss. */
export function isMinibossId(id: string): boolean {
  return id.startsWith('miniboss_');
}

export function isMajorBossId(id: string): boolean {
  return !isMinibossId(id);
}

export class BossController {
  public id: string;
  public name: string;
  public currentHp: number;
  public maxHp: number;
  public currentPhaseIndex: number = 0;
  public phases: BossPhaseDef[];
  public isEnraged: boolean = false;
  public state: 'idle' | 'telegraphing' | 'attacking' | 'recovering' = 'idle';
  public activeTelegraph: { name: string; timer: number; maxTimer: number } | null = null;
  /** Pattern ids executed this fight, oldest first, capped at 50 entries. */
  public attackLog: string[] = [];
  /** Per-boss scratch space for pattern state (e.g. once-per-fight rewinds). Cleared by reset(). */
  public flags: Record<string, unknown> = {};

  constructor(id: string, name: string, maxHp: number, phases: BossPhaseDef[]) {
    this.id = id;
    this.name = name;
    this.maxHp = maxHp;
    this.currentHp = maxHp;
    this.phases = phases;
  }

  takeDamage(amount: number): { transitioned: boolean; newPhase?: number } {
    this.currentHp = Math.max(0, this.currentHp - amount);
    const hpRatio = this.currentHp / this.maxHp;

    // Check for phase transitions
    if (this.currentPhaseIndex + 1 < this.phases.length) {
      const nextPhase = this.phases[this.currentPhaseIndex + 1];
      if (nextPhase && hpRatio <= nextPhase.hpThresholdPercent) {
        this.currentPhaseIndex += 1;
        if (this.currentPhaseIndex === this.phases.length - 1) {
          this.isEnraged = true;
        }
        return { transitioned: true, newPhase: this.currentPhaseIndex + 1 };
      }
    }

    return { transitioned: false };
  }

  update(dt: number): void {
    if (this.activeTelegraph) {
      this.activeTelegraph.timer -= dt;
      if (this.activeTelegraph.timer <= 0) {
        this.activeTelegraph = null;
        this.state = 'attacking';
      }
    }
  }

  triggerTelegraph(attackName: string, duration: number): void {
    this.state = 'telegraphing';
    this.activeTelegraph = {
      name: attackName,
      timer: duration,
      maxTimer: duration,
    };
  }

  getCurrentPhase(): BossPhaseDef {
    const phase = this.phases[this.currentPhaseIndex];
    if (!phase) throw new Error(`[BossController] ${this.id}: no phase at index ${this.currentPhaseIndex}`);
    return phase;
  }

  /** Record that a pattern fired. Called by pattern execute() bodies. */
  recordAttack(patternId: string): void {
    this.attackLog.push(patternId);
    if (this.attackLog.length > 50) this.attackLog.shift();
  }

  /** Every attack pattern across all phases, in phase order. */
  getAllAttackPatterns(): BossAttackPattern[] {
    return this.phases.flatMap((phase) => phase.attackPatterns);
  }

  getPatternById(patternId: string): BossAttackPattern | undefined {
    return this.getAllAttackPatterns().find((pattern) => pattern.id === patternId);
  }

  /** First pattern of the current phase (the phase's opening attack). */
  getCurrentAttackPattern(): BossAttackPattern | undefined {
    return this.getCurrentPhase().attackPatterns[0];
  }

  /** Restore a fresh-fight state so one controller instance can be re-spawned. */
  reset(): void {
    this.currentHp = this.maxHp;
    this.currentPhaseIndex = 0;
    this.isEnraged = false;
    this.state = 'idle';
    this.activeTelegraph = null;
    this.attackLog = [];
    this.flags = {};
  }

  /**
   * Structural validation for a roster entry. Returns a list of problems;
   * an empty list means the entry follows the roster format and is safe for
   * the engine spawn hook to resolve. Covers: non-empty id/name, positive
   * maxHp, at least one phase, phase numbers sequential from 1, first phase
   * threshold exactly 1.0, thresholds strictly decreasing, every phase with
   * at least one pattern, globally unique pattern ids, positive cooldowns,
   * telegraph shorter than duration, and positive damage when present.
   */
  validate(): string[] {
    const errors: string[] = [];
    if (!this.id) errors.push('boss id must be a non-empty string');
    if (!this.name) errors.push('boss name must be a non-empty string');
    if (!(this.maxHp > 0)) errors.push(`boss ${this.id}: maxHp must be > 0, got ${this.maxHp}`);
    if (!Array.isArray(this.phases) || this.phases.length === 0) {
      errors.push(`boss ${this.id}: must define at least one phase`);
      return errors;
    }
    const seenPatternIds = new Set<string>();
    let prevThreshold = Infinity;
    this.phases.forEach((phase, index) => {
      const label = `boss ${this.id} phase ${phase.phaseNumber}`;
      if (phase.phaseNumber !== index + 1) {
        errors.push(`${label}: phaseNumber must be ${index + 1}, got ${phase.phaseNumber}`);
      }
      if (index === 0 && phase.hpThresholdPercent !== 1.0) {
        errors.push(`${label}: first phase hpThresholdPercent must be 1.0, got ${phase.hpThresholdPercent}`);
      }
      if (!(phase.hpThresholdPercent > 0) || phase.hpThresholdPercent > 1) {
        errors.push(`${label}: hpThresholdPercent must be in (0, 1], got ${phase.hpThresholdPercent}`);
      }
      if (index > 0 && phase.hpThresholdPercent >= prevThreshold) {
        errors.push(`${label}: hpThresholdPercent must decrease each phase, got ${phase.hpThresholdPercent} after ${prevThreshold}`);
      }
      prevThreshold = phase.hpThresholdPercent;
      if (!(phase.speedMultiplier > 0)) {
        errors.push(`${label}: speedMultiplier must be > 0, got ${phase.speedMultiplier}`);
      }
      if (phase.defenseBuff < 0) {
        errors.push(`${label}: defenseBuff must be >= 0, got ${phase.defenseBuff}`);
      }
      if (!Array.isArray(phase.attackPatterns) || phase.attackPatterns.length === 0) {
        errors.push(`${label}: must define at least one attack pattern`);
        return;
      }
      for (const pattern of phase.attackPatterns) {
        const plabel = `${label} pattern '${pattern.id}'`;
        if (!pattern.id) {
          errors.push(`${label}: pattern id must be a non-empty string`);
        } else if (seenPatternIds.has(pattern.id)) {
          errors.push(`${label}: duplicate pattern id '${pattern.id}'`);
        } else {
          seenPatternIds.add(pattern.id);
        }
        if (!pattern.name) errors.push(`${plabel}: name must be a non-empty string`);
        if (!(pattern.cooldown > 0)) {
          errors.push(`${plabel}: cooldown must be > 0, got ${pattern.cooldown}`);
        }
        if (!(pattern.telegraphTime > 0)) {
          errors.push(`${plabel}: telegraphTime must be > 0, got ${pattern.telegraphTime}`);
        }
        if (!(pattern.duration > pattern.telegraphTime)) {
          errors.push(`${plabel}: duration (${pattern.duration}) must exceed telegraphTime (${pattern.telegraphTime})`);
        }
        if (pattern.damage !== undefined && !(pattern.damage > 0)) {
          errors.push(`${plabel}: damage must be > 0 when present, got ${pattern.damage}`);
        }
        if (typeof pattern.execute !== 'function') {
          errors.push(`${plabel}: execute must be a function`);
        }
      }
    });
    return errors;
  }
}
