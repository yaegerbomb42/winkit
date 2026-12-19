/**
 * StickShot arena simulation — pure, socket-free, deterministic-ish.
 *
 * One Arena = one persistent open world. Humans and bots are identical
 * combatants; bots are just players whose inputs come from the AI below.
 * Fixed timestep (TICK_HZ); the socket layer (index.ts) owns timing,
 * this module owns rules. Everything is validated/clamped here too, so
 * a hostile client can only ever send legal inputs.
 */

import {
  MAX_BOTS,
  NEUTRAL_INPUT,
  PLAYER_COLORS,
  RESPAWN_SECONDS,
  TARGET_COMBATANTS,
  TICK_HZ,
  WORLD,
  type ArenaEvent,
  type ArenaInput,
  type BombSnap,
  type CrateSnap,
  type ItemKind,
  type ItemSnap,
  type Platform,
  type PlayerSnap,
  type ProjectileSnap,
  type Snapshot,
  type WorldDef,
} from '../shared/protocol.ts';

/* ---------------- tuning ---------------- */
export const TUNING = {
  playerW: 36,
  playerH: 64,
  maxHp: 100,
  gravity: 2200,
  moveSpeed: 390,
  bootsSpeed: 510,
  groundAccel: 4200,
  airAccel: 2600,
  jumpVel: 990,
  doubleJumpVel: 900,
  maxFall: 1450,
  coyote: 0.09,
  dodgeSpeed: 800,
  dodgeTime: 0.22,
  dodgeCooldown: 1.1,
  shieldMeterMax: 100,
  shieldDrain: 42, // per second while held
  shieldRegen: 24,
  shieldBlockFrac: 0.15, // damage that leaks through a frontal block
  meleeDamage: 26,
  meleeRange: 92,
  meleeCooldown: 0.42,
  gunDamage: 9,
  gunCooldown: 0.16,
  rapidCooldown: 0.08,
  bulletSpeed: 1550,
  bulletLife: 0.9,
  magazine: 12,
  reloadTime: 1.1,
  // Weapons (input.weapon): 0 pistol above, 1 shotgun, 2 sniper, 3 grenade.
  shotgunPellets: 6,
  shotgunSpread: 0.19, // radians, pellets fan across +/- this
  shotgunDamage: 6, // per pellet, before range falloff
  shotgunLife: 0.32,
  shotgunCooldown: 0.73,
  shotgunAmmoCost: 2,
  shotgunRecoil: 300,
  sniperDamage: 42,
  sniperSpeed: 2400,
  sniperLife: 1.1,
  sniperCooldown: 1.08,
  sniperAmmoCost: 3,
  sniperRecoil: 360,
  grenadeCooldown: 1.15,
  // Destructible cover crates (56x56, top-left coords in snapshot).
  crateSize: 56,
  crateHp: 115,
  crateRespawn: 20,
  bombCooldown: 4,
  bombFuse: 1.6,
  bombRadius: 155,
  bombDamage: 56,
  bigBombRadius: 235,
  bigBombDamage: 82,
  respawnTime: RESPAWN_SECONDS,
  spawnShieldTime: 2,
  itemRespawnMin: 13,
  itemRespawnMax: 22,
} as const;

/** Crate top-left spots: symmetric pairs inside the keeps and flanking the
 * ground cover walls, sitting on the ground (top y=1080, so y=1080-56). */
export const CRATE_SPOTS: readonly { x: number; y: number }[] = [
  { x: 320, y: 1024 }, { x: 2824, y: 1024 }, // inside left / right keep
  { x: 500, y: 1024 }, { x: 2644, y: 1024 }, // beside cover walls 640 / 2528
  { x: 1092, y: 1024 }, { x: 2052, y: 1024 }, // beside cover walls 1180 / 1988
];

const BOT_NAMES = [
  'Rookie', 'Vex', 'Pixel', 'Dash', 'Nova', 'Echo', 'Bolt', 'Rogue',
  'Fable', 'Onyx', 'Juno', 'Kite', 'Moss', 'Rune', 'Sable', 'Talon',
];

type Effect = { kind: ItemKind; left: number };

type BotBrain = {
  skill: number; // 0..1
  reaction: number; // seconds between decisions / before firing
  aimErr: number; // radians of aim error, re-rolled per decision
  aggression: number; // 0..1
  thinkIn: number;
  targetId: string | null;
  goalX: number;
  goalY: number;
  goalItem: boolean;
  /** Goal is the far side of a crate (hurt bot taking cover). */
  goalCover: boolean;
  /** Chosen weapon id, re-decided only on decision ticks (hysteresis). */
  weapon: number;
  /** Tick until which a grenade choice is held before re-rolling. */
  weaponHoldUntil: number;
  strafeDir: number;
  strafeIn: number;
  visibleFor: number;
  shieldHold: number;
  pulse: Partial<Record<'jump' | 'dodge' | 'attack' | 'bomb', boolean>>;
  stuckX: number;
  stuckT: number;
  wanderUntil: number;
  jumpHold: number;
  jumpDelay: number;
  wanderSeed: number;
};

export type Combatant = {
  id: string;
  name: string;
  color: string;
  bot: boolean;
  x: number; y: number; vx: number; vy: number;
  hp: number;
  overshield: number;
  face: number;
  aimAngle: number;
  grounded: boolean;
  coyote: number;
  risingFromJump: boolean;
  jumps: number;
  dead: boolean;
  respawnIn: number;
  dodgeT: number;
  dodgeCd: number;
  shieldMeter: number;
  shieldRegenDelay: number;
  shielding: boolean;
  spawnShield: number;
  meleeCd: number;
  gunCd: number;
  /** Selected weapon id 0..3 (mirrors latest input.weapon). */
  weapon: number;
  ammo: number;
  reloadIn: number;
  bombCd: number;
  effects: Effect[];
  kills: number;
  deaths: number;
  lastAttacker: string | null;
  input: ArenaInput;
  prevInput: ArenaInput;
  /** Highest accepted client input seq (0 = none yet); stale inputs drop. */
  lastInputSeq: number;
  brain: BotBrain | null;
};

type Projectile = {
  id: number; owner: string; x: number; y: number; vx: number; vy: number;
  life: number; maxLife: number; dmg: number; kind: 'pistol' | 'shotgun' | 'sniper';
};
type Crate = { x: number; y: number; hp: number; respawnIn: number };
type Bomb = { id: number; owner: string; x: number; y: number; vx: number; vy: number; big: boolean; fuse: number };
type Item = { id: number; kind: ItemKind; x: number; y: number; spawnIdx: number };

export type ArenaOptions = {
  world?: WorldDef;
  rng?: () => number;
  targetCombatants?: number;
  maxBots?: number;
  /** Set false for tests that want a bot-free arena. */
  botFill?: boolean;
  /** Prefix for combatant ids so ids stay unique across arenas in one server. */
  idPrefix?: string;
};

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const dist2 = (ax: number, ay: number, bx: number, by: number) => (ax - bx) ** 2 + (ay - by) ** 2;

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Arena {
  readonly world: WorldDef;
  tick = 0;
  players = new Map<string, Combatant>();
  private projectiles: Projectile[] = [];
  crates: Crate[] = CRATE_SPOTS.map((c) => ({ x: c.x, y: c.y, hp: TUNING.crateHp, respawnIn: 0 }));
  private bombs: Bomb[] = [];
  private items: Item[] = [];
  private itemTimers: number[];
  private events: ArenaEvent[] = [];
  private rng: () => number;
  private target: number;
  private maxBots: number;
  private botFill: boolean;
  private nextId = 1;
  private nextEntityId = 1;
  private colorIdx = 0;
  private botNameIdx = 0;
  private fillCheckIn = 0;
  private idPrefix: string;

  constructor(opts: ArenaOptions = {}) {
    this.world = opts.world ?? WORLD;
    this.rng = opts.rng ?? mulberry32((Math.random() * 2 ** 31) | 0);
    this.target = opts.targetCombatants ?? TARGET_COMBATANTS;
    this.maxBots = opts.maxBots ?? MAX_BOTS;
    this.botFill = opts.botFill ?? true;
    this.idPrefix = opts.idPrefix ?? '';
    this.itemTimers = this.world.itemSpawns.map((_, i) => 1 + i * 0.7 + this.rng() * 3);
    this.adjustBots();
  }

  get humans(): number {
    let n = 0;
    for (const p of this.players.values()) if (!p.bot) n++;
    return n;
  }
  get bots(): number {
    return this.players.size - this.humans;
  }

  /* ---------------- membership ---------------- */

  addHuman(name: string): Combatant {
    const p = this.spawnCombatant(name, false);
    this.events.push({ type: 'join', id: p.id, name: p.name, bot: false });
    this.adjustBots();
    return p;
  }

  removePlayer(id: string): boolean {
    const p = this.players.get(id);
    if (!p) return false;
    this.players.delete(id);
    if (!p.bot) this.events.push({ type: 'leave', id: p.id, name: p.name });
    this.adjustBots();
    return true;
  }

  /** Rename a seated human (mid-session display name change). */
  renamePlayer(id: string, name: string): boolean {
    const p = this.players.get(id);
    if (!p || p.bot || p.name === name) return !!p;
    p.name = name;
    return true;
  }

  hasPlayer(id: string): boolean {
    return this.players.has(id);
  }

  setInput(id: string, input: ArenaInput): void {
    const p = this.players.get(id);
    if (!p || p.bot) return;
    // Drop stale/reordered inputs so an old packet can't overwrite a newer
    // one. seq 0 is the neutral/unsequenced input and always applies; a seq
    // far behind the last one is a client restart/wrap, not a reorder.
    if (
      input.seq > 0 &&
      p.lastInputSeq > 0 &&
      input.seq <= p.lastInputSeq &&
      p.lastInputSeq - input.seq < 1_000_000
    ) return;
    if (input.seq > 0) p.lastInputSeq = input.seq;
    p.input = input;
  }

  /** Discard pending events (nobody human is watching this arena). */
  drainEvents(): void {
    this.events = [];
  }

  /** Desired bot count: fill to target, never above maxBots, 0 once humans >= target. */
  desiredBots(): number {
    if (!this.botFill) return 0;
    return clamp(this.target - this.humans, 0, this.maxBots);
  }

  private adjustBots(): void {
    const want = this.desiredBots();
    while (this.bots < want) {
      const name = BOT_NAMES[this.botNameIdx++ % BOT_NAMES.length];
      const p = this.spawnCombatant(name, true);
      this.events.push({ type: 'join', id: p.id, name: p.name, bot: true });
    }
    while (this.bots > want) {
      // Remove the bot with the fewest kills (least disruptive), prefer dead ones.
      let victim: Combatant | null = null;
      for (const p of this.players.values()) {
        if (!p.bot) continue;
        if (!victim || (p.dead && !victim.dead) || (p.dead === victim.dead && p.kills < victim.kills)) victim = p;
      }
      if (!victim) break;
      this.players.delete(victim.id);
    }
  }

  private spawnCombatant(name: string, bot: boolean): Combatant {
    const id = `${this.idPrefix}${bot ? 'b' : 'p'}${this.nextId++}`;
    const spot = this.pickSpawn();
    const skill = 0.35 + this.rng() * 0.55;
    const p: Combatant = {
      id, name, bot,
      color: PLAYER_COLORS[this.colorIdx++ % PLAYER_COLORS.length],
      x: spot.x, y: spot.y, vx: 0, vy: 0,
      hp: TUNING.maxHp, overshield: 0, face: this.rng() < 0.5 ? -1 : 1, aimAngle: 0,
      grounded: false, coyote: 0, risingFromJump: false, jumps: 0, dead: false, respawnIn: 0,
      dodgeT: 0, dodgeCd: 0, shieldMeter: TUNING.shieldMeterMax, shieldRegenDelay: 0,
      shielding: false, spawnShield: TUNING.spawnShieldTime,
      meleeCd: 0, gunCd: 0, weapon: 0, ammo: TUNING.magazine, reloadIn: 0, bombCd: 0,
      effects: [], kills: 0, deaths: 0, lastAttacker: null,
      input: { ...NEUTRAL_INPUT }, prevInput: { ...NEUTRAL_INPUT }, lastInputSeq: 0,
      brain: bot ? {
        skill,
        reaction: 0.42 - skill * 0.26,
        aimErr: 0.16 - skill * 0.11,
        aggression: 0.35 + this.rng() * 0.6,
        thinkIn: this.rng() * 0.3,
        targetId: null, goalX: spot.x, goalY: spot.y, goalItem: false, goalCover: false,
        weapon: 0, weaponHoldUntil: 0,
        strafeDir: this.rng() < 0.5 ? -1 : 1, strafeIn: 1 + this.rng() * 2,
        visibleFor: 0, shieldHold: 0, pulse: {},
        stuckX: spot.x, stuckT: 0, wanderUntil: 0, jumpHold: 0, jumpDelay: 0, wanderSeed: this.rng() * 1000,
      } : null,
    };
    this.players.set(id, p);
    return p;
  }

  /** Spawn point maximising distance to the nearest living enemy. */
  private pickSpawn(): { x: number; y: number } {
    let best = this.world.spawns[0];
    let bestScore = -1;
    for (const s of this.world.spawns) {
      let nearest = Infinity;
      for (const p of this.players.values()) {
        if (p.dead) continue;
        nearest = Math.min(nearest, dist2(s.x, s.y, p.x, p.y));
      }
      const score = nearest + this.rng() * 40_000; // jitter so ties vary
      if (score > bestScore) { bestScore = score; best = s; }
    }
    return best;
  }

  /* ---------------- main step ---------------- */

  step(dt: number = 1 / TICK_HZ): void {
    this.tick++;
    this.fillCheckIn -= dt;
    if (this.fillCheckIn <= 0) { this.fillCheckIn = 1; this.adjustBots(); }

    for (const p of this.players.values()) {
      if (p.bot && p.brain && !p.dead) this.botThink(p, dt);
    }
    for (const p of this.players.values()) this.stepPlayer(p, dt);
    for (const c of this.crates) {
      if (c.hp <= 0 && c.respawnIn > 0) {
        c.respawnIn -= dt;
        if (c.respawnIn <= 0) c.hp = TUNING.crateHp;
      }
    }
    this.stepProjectiles(dt);
    this.stepBombs(dt);
    this.stepItems(dt);
    if (this.events.length > 300) this.events.splice(0, this.events.length - 300);
  }

  private stepPlayer(p: Combatant, dt: number): void {
    const inp = p.input;
    const prev = p.prevInput;
    // Timers
    p.dodgeCd = Math.max(0, p.dodgeCd - dt);
    p.meleeCd = Math.max(0, p.meleeCd - dt);
    p.gunCd = Math.max(0, p.gunCd - dt);
    p.bombCd = Math.max(0, p.bombCd - dt);
    p.spawnShield = Math.max(0, p.spawnShield - dt);
    p.coyote = Math.max(0, p.coyote - dt);
    p.effects = p.effects.filter((e) => (e.left -= dt) > 0);
    if (p.reloadIn > 0) {
      p.reloadIn -= dt;
      if (p.reloadIn <= 0) p.ammo = TUNING.magazine;
    }
    // Shield meter regen
    p.shieldRegenDelay = Math.max(0, p.shieldRegenDelay - dt);
    if (!p.shielding && p.shieldRegenDelay <= 0) {
      p.shieldMeter = Math.min(TUNING.shieldMeterMax, p.shieldMeter + TUNING.shieldRegen * dt);
    }

    p.weapon = clamp(Math.floor(inp.weapon ?? 0), 0, 3);
    if (p.dead) {
      p.respawnIn -= dt;
      p.shielding = false;
      if (p.respawnIn <= 0) this.respawn(p);
      p.prevInput = { ...inp };
      return;
    }

    p.aimAngle = inp.aimAngle;
    const moveDir = (inp.right ? 1 : 0) - (inp.left ? 1 : 0);
    if (moveDir !== 0) p.face = moveDir;
    else if (Math.cos(inp.aimAngle) !== 0) p.face = Math.cos(inp.aimAngle) > 0 ? 1 : -1;

    // Dodge / dash (i-frames while dodgeT > 0)
    if (inp.dodge && !prev.dodge && p.dodgeCd <= 0 && p.dodgeT <= 0) {
      p.dodgeT = TUNING.dodgeTime;
      p.dodgeCd = TUNING.dodgeCooldown;
      const dir = moveDir !== 0 ? moveDir : p.face;
      p.vx = dir * TUNING.dodgeSpeed;
      p.vy = Math.min(p.vy, 0);
      p.face = dir;
    }
    const dodging = p.dodgeT > 0;
    if (dodging) p.dodgeT -= dt;

    // Shield (frontal block, drains meter, slows movement)
    p.shielding = inp.shield && !dodging && p.shieldMeter > 0;
    if (p.shielding) {
      p.shieldMeter = Math.max(0, p.shieldMeter - TUNING.shieldDrain * dt);
      p.shieldRegenDelay = 0.8;
      if (p.shieldMeter <= 0) p.shielding = false;
    }

    // Horizontal movement
    if (!dodging) {
      const boots = p.effects.some((e) => e.kind === 'boots');
      const speed = (boots ? TUNING.bootsSpeed : TUNING.moveSpeed) * (p.shielding ? 0.35 : 1);
      const target = moveDir * speed;
      const accel = p.grounded ? TUNING.groundAccel : TUNING.airAccel;
      const dv = clamp(target - p.vx, -accel * dt, accel * dt);
      // Don't let air control instantly kill dodge/knockback momentum.
      if (p.grounded || Math.abs(p.vx) <= speed || moveDir !== 0) p.vx += dv;
    }

    // Jump / double jump (edge-triggered)
    if (inp.jump && !prev.jump && !dodging) {
      if (p.grounded || p.coyote > 0) {
        p.vy = -TUNING.jumpVel;
        p.jumps = 1;
        p.risingFromJump = true;
        p.grounded = false;
        p.coyote = 0;
      } else if (p.jumps < 2) {
        p.vy = -TUNING.doubleJumpVel;
        p.jumps = 2;
        p.risingFromJump = true;
      }
    }
    // Variable jump height: release early = shorter hop. Only applies to
    // jump velocity, never to bounce pads / knockback.
    if (p.risingFromJump && !inp.jump && p.vy < -360) p.vy = -360;
    if (p.vy >= -360) p.risingFromJump = false;

    // Gravity
    p.vy = Math.min(TUNING.maxFall, p.vy + TUNING.gravity * dt);

    this.moveAndCollide(p, dt);

    // Bounce pads
    for (const pad of this.world.pads) {
      if (this.overlaps(p, pad) && p.vy >= -80) {
        p.vy = -pad.power;
        p.risingFromJump = false;
        p.jumps = 1; // keep the double jump for after the bounce
        p.grounded = false;
      }
    }
    // Hazards
    for (const hz of this.world.hazards) {
      if (this.overlaps(p, hz)) {
        this.damage(p, hz.dps * dt, null, hz.kind, p.x, { bypassShield: true });
        if (p.dead) break;
      }
    }
    if (!p.dead && p.y > this.world.height + 240) {
      this.damage(p, 9999, null, 'fall', p.x, { bypassShield: true, bypassDodge: true });
    }

    if (!p.dead) {
      if (inp.attack && !prev.attack) this.melee(p);
      if (inp.fire) this.fire(p);
      if (inp.bomb && !prev.bomb) this.throwBomb(p);
    }
    p.prevInput = { ...inp };
  }

  private overlaps(p: Combatant, r: { x: number; y: number; w: number; h: number }): boolean {
    const hw = TUNING.playerW / 2;
    const hh = TUNING.playerH / 2;
    return p.x + hw > r.x && p.x - hw < r.x + r.w && p.y + hh > r.y && p.y - hh < r.y + r.h;
  }

  private moveAndCollide(p: Combatant, dt: number): void {
    const hw = TUNING.playerW / 2;
    const hh = TUNING.playerH / 2;
    const wasGrounded = p.grounded;

    // X axis (solid only; one-way platforms never block horizontally)
    p.x += p.vx * dt;
    for (const plat of this.world.platforms) {
      if (plat.oneWay || !this.overlaps(p, plat)) continue;
      if (p.vx > 0) p.x = plat.x - hw;
      else if (p.vx < 0) p.x = plat.x + plat.w + hw;
      else p.x = p.x < plat.x + plat.w / 2 ? plat.x - hw : plat.x + plat.w + hw;
      p.vx = 0;
    }
    p.x = clamp(p.x, hw, this.world.width - hw);

    // Y axis
    const prevBottom = p.y + hh;
    p.y += p.vy * dt;
    p.grounded = false;
    for (const plat of this.world.platforms) {
      if (!this.overlaps(p, plat)) continue;
      if (plat.oneWay) {
        // Land only when falling onto the top surface.
        if (p.vy >= 0 && prevBottom <= plat.y + 14) {
          p.y = plat.y - hh;
          p.vy = 0;
          p.grounded = true;
        }
        continue;
      }
      if (p.vy > 0 && prevBottom <= plat.y + 18) {
        p.y = plat.y - hh;
        p.vy = 0;
        p.grounded = true;
      } else if (p.vy < 0 && p.y - hh < plat.y + plat.h && prevBottom - TUNING.playerH >= plat.y + plat.h - 18) {
        p.y = plat.y + plat.h + hh;
        p.vy = 0;
      } else if (p.vy >= 0) {
        // Deep overlap (knockback into geometry): push up out.
        p.y = plat.y - hh;
        p.vy = 0;
        p.grounded = true;
      }
    }
    if (p.grounded) {
      p.jumps = 0;
      p.coyote = TUNING.coyote;
    } else if (wasGrounded && p.vy >= 0) {
      p.coyote = Math.max(p.coyote, TUNING.coyote);
    }
  }

  /* ---------------- combat ---------------- */

  private melee(p: Combatant): void {
    if (p.meleeCd > 0 || p.shielding) return;
    p.meleeCd = TUNING.meleeCooldown;
    for (const t of this.players.values()) {
      if (t === p || t.dead) continue;
      const dx = t.x - p.x;
      const dy = t.y - p.y;
      if (dx * dx + dy * dy > TUNING.meleeRange ** 2) continue;
      const ang = Math.atan2(dy, dx);
      let diff = Math.abs(ang - p.aimAngle) % (Math.PI * 2);
      if (diff > Math.PI) diff = Math.PI * 2 - diff;
      if (diff > 1.25 && Math.sign(dx) !== p.face) continue;
      t.vx += Math.cos(ang) * 430;
      t.vy = Math.min(t.vy, -180);
      this.damage(t, TUNING.meleeDamage, p.id, 'melee', p.x);
    }
  }

  private fire(p: Combatant): void {
    if (p.gunCd > 0 || p.shielding || p.reloadIn > 0) return;
    const rapid = p.effects.some((e) => e.kind === 'rapid');
    const weapon = clamp(Math.floor(p.input.weapon ?? 0), 0, 3);
    p.weapon = weapon;
    // Rapid shortens every weapon's cycle; triple-shot is pistol-only.
    const cdScale = rapid ? 0.55 : 1;
    const spawn = (angle: number, speed: number, life: number, dmg: number, kind: Projectile['kind']) => {
      this.projectiles.push({
        id: this.nextEntityId++, owner: p.id,
        x: p.x + Math.cos(p.aimAngle) * 30,
        y: p.y - 6 + Math.sin(p.aimAngle) * 30,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        life, maxLife: life, dmg, kind,
      });
    };
    const spendAmmo = (cost: number): boolean => {
      if (p.ammo < cost) { p.reloadIn = TUNING.reloadTime; return false; }
      p.ammo -= cost;
      if (p.ammo <= 0) p.reloadIn = TUNING.reloadTime;
      return true;
    };
    const recoil = (power: number) => {
      p.vx -= Math.cos(p.aimAngle) * power;
      p.vy -= Math.sin(p.aimAngle) * power * 0.6;
    };

    if (weapon === 3) {
      // Grenade: fire lobs a bomb on the gun cycle, no bombCd gate and no
      // ammo cost (the E-key bomb keeps its own long cooldown).
      p.gunCd = TUNING.grenadeCooldown * cdScale;
      this.throwBomb(p, true);
      return;
    }
    if (weapon === 1) {
      if (!spendAmmo(TUNING.shotgunAmmoCost)) return;
      p.gunCd = TUNING.shotgunCooldown * cdScale;
      const n = TUNING.shotgunPellets;
      for (let i = 0; i < n; i++) {
        const off = -TUNING.shotgunSpread + (2 * TUNING.shotgunSpread * i) / (n - 1);
        spawn(p.aimAngle + off + (this.rng() - 0.5) * 0.02,
          TUNING.bulletSpeed, TUNING.shotgunLife, TUNING.shotgunDamage, 'shotgun');
      }
      recoil(TUNING.shotgunRecoil);
      return;
    }
    if (weapon === 2) {
      if (!spendAmmo(TUNING.sniperAmmoCost)) return;
      p.gunCd = TUNING.sniperCooldown * cdScale;
      spawn(p.aimAngle, TUNING.sniperSpeed, TUNING.sniperLife, TUNING.sniperDamage, 'sniper');
      recoil(TUNING.sniperRecoil);
      return;
    }
    // Pistol (weapon 0): the original gun.
    if (!spendAmmo(1)) return;
    const triple = p.effects.some((e) => e.kind === 'triple');
    p.gunCd = rapid ? TUNING.rapidCooldown : TUNING.gunCooldown;
    const angles = triple ? [-0.09, 0, 0.09] : [0];
    for (const off of angles) {
      spawn(p.aimAngle + off + (this.rng() - 0.5) * 0.03,
        TUNING.bulletSpeed, TUNING.bulletLife, TUNING.gunDamage, 'pistol');
    }
  }

  private throwBomb(p: Combatant, viaWeapon = false): void {
    if (p.shielding) return;
    if (!viaWeapon) {
      if (p.bombCd > 0) return;
      p.bombCd = TUNING.bombCooldown;
    }
    const bigIdx = p.effects.findIndex((e) => e.kind === 'bigbomb');
    const big = bigIdx >= 0;
    if (big) p.effects.splice(bigIdx, 1);
    const speed = 780;
    this.bombs.push({
      id: this.nextEntityId++, owner: p.id,
      x: p.x + Math.cos(p.aimAngle) * 26,
      y: p.y - 14 + Math.sin(p.aimAngle) * 26,
      vx: Math.cos(p.aimAngle) * speed + p.vx * 0.35,
      vy: Math.sin(p.aimAngle) * speed - 160,
      big, fuse: TUNING.bombFuse,
    });
  }

  /** Damage a crate; destroyed crates vanish and respawn after a delay. */
  private damageCrate(c: Crate, amount: number): void {
    if (c.hp <= 0 || amount <= 0) return;
    c.hp -= amount;
    if (c.hp <= 0) { c.hp = 0; c.respawnIn = TUNING.crateRespawn; }
  }

  private stepProjectiles(dt: number): void {
    const alive: Projectile[] = [];
    for (const pr of this.projectiles) {
      pr.life -= dt;
      if (pr.life <= 0) continue;
      // Shotgun pellets lose punch with range (full up close, ~35% at max).
      const dmg = pr.kind === 'shotgun'
        ? pr.dmg * (0.35 + 0.65 * clamp(pr.life / pr.maxLife, 0, 1))
        : pr.dmg;
      // Substep in <=16px chunks: a sniper round moves 80px/tick and would
      // otherwise tunnel through 56px crates, cover walls, and players.
      const dist = Math.hypot(pr.vx, pr.vy) * dt;
      const chunks = Math.max(1, Math.ceil(dist / 16));
      let consumed = false;
      for (let i = 0; i < chunks && !consumed; i++) {
        pr.x += (pr.vx * dt) / chunks;
        pr.y += (pr.vy * dt) / chunks;
        if (pr.x < 0 || pr.x > this.world.width || pr.y < -200 || pr.y > this.world.height) {
          consumed = true;
          break;
        }
        for (const plat of this.world.platforms) {
          if (plat.oneWay) continue;
          if (pr.x >= plat.x && pr.x <= plat.x + plat.w && pr.y >= plat.y && pr.y <= plat.y + plat.h) {
            consumed = true;
            break;
          }
        }
        if (consumed) break;
        // Destructible cover: intact crates stop shots and take the damage.
        for (const c of this.crates) {
          if (c.hp <= 0) continue;
          if (pr.x >= c.x && pr.x <= c.x + TUNING.crateSize &&
              pr.y >= c.y && pr.y <= c.y + TUNING.crateSize) {
            this.damageCrate(c, dmg);
            consumed = true;
            break;
          }
        }
        if (consumed) break;
        for (const t of this.players.values()) {
          if (t.dead || t.id === pr.owner) continue;
          if (Math.abs(pr.x - t.x) < 24 && Math.abs(pr.y - t.y) < 38) {
            t.vx += Math.sign(pr.vx) * (pr.kind === 'sniper' ? 240 : 90);
            this.damage(t, dmg, pr.owner, pr.kind, pr.x - Math.sign(pr.vx) * 40);
            consumed = true;
            break;
          }
        }
      }
      if (!consumed) alive.push(pr);
    }
    this.projectiles = alive;
  }

  private stepBombs(dt: number): void {
    const alive: Bomb[] = [];
    for (const b of this.bombs) {
      b.fuse -= dt;
      b.vy = Math.min(TUNING.maxFall, b.vy + TUNING.gravity * 0.85 * dt);
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      // Bounce off solid geometry (point vs rect, resolve on smallest axis)
      for (const plat of this.world.platforms) {
        if (b.x < plat.x - 6 || b.x > plat.x + plat.w + 6 || b.y < plat.y - 6 || b.y > plat.y + plat.h + 6) continue;
        if (plat.oneWay && b.vy < 0) continue;
        const topDist = Math.abs(b.y - (plat.y - 6));
        const botDist = Math.abs(b.y - (plat.y + plat.h + 6));
        const leftDist = Math.abs(b.x - (plat.x - 6));
        const rightDist = Math.abs(b.x - (plat.x + plat.w + 6));
        const m = Math.min(topDist, botDist, leftDist, rightDist);
        if (m === topDist && b.vy > 0) { b.y = plat.y - 6; b.vy = -b.vy * 0.45; b.vx *= 0.8; }
        else if (m === botDist && b.vy < 0) { b.y = plat.y + plat.h + 6; b.vy = -b.vy * 0.45; }
        else if (m === leftDist) { b.x = plat.x - 6; b.vx = -b.vx * 0.5; }
        else { b.x = plat.x + plat.w + 6; b.vx = -b.vx * 0.5; }
      }
      b.x = clamp(b.x, 8, this.world.width - 8);
      if (b.fuse <= 0 || b.y > this.world.height + 100) {
        this.explode(b);
        continue;
      }
      alive.push(b);
    }
    this.bombs = alive;
  }

  private explode(b: Bomb): void {
    const radius = b.big ? TUNING.bigBombRadius : TUNING.bombRadius;
    const maxDmg = b.big ? TUNING.bigBombDamage : TUNING.bombDamage;
    this.events.push({ type: 'explosion', x: Math.round(b.x), y: Math.round(b.y), radius });
    for (const c of this.crates) {
      if (c.hp <= 0) continue;
      const d = Math.sqrt(dist2(b.x, b.y, c.x + TUNING.crateSize / 2, c.y + TUNING.crateSize / 2));
      if (d > radius + TUNING.crateSize / 2) continue;
      this.damageCrate(c, maxDmg * clamp(1 - d / (radius + TUNING.crateSize / 2), 0.15, 1));
    }
    for (const t of this.players.values()) {
      if (t.dead) continue;
      const d = Math.sqrt(dist2(b.x, b.y, t.x, t.y));
      if (d > radius + 20) continue;
      const frac = clamp(1 - d / (radius + 20), 0.15, 1);
      const ang = Math.atan2(t.y - b.y, t.x - b.x);
      t.vx += Math.cos(ang) * 620 * frac;
      t.vy = Math.min(t.vy, -420 * frac);
      const self = t.id === b.owner;
      this.damage(t, maxDmg * frac * (self ? 0.5 : 1), self ? null : b.owner, 'bomb', b.x);
    }
  }

  private damage(
    t: Combatant, amount: number, attackerId: string | null, weapon: string,
    sourceX: number, opts: { bypassShield?: boolean; bypassDodge?: boolean } = {},
  ): void {
    if (t.dead || amount <= 0) return;
    if (t.spawnShield > 0 && weapon !== 'fall') return;
    if (t.dodgeT > 0 && !opts.bypassDodge) return; // dodge i-frames
    let dmg = amount;
    // Frontal shield block: source must be on the side the player faces.
    if (t.shielding && !opts.bypassShield && (sourceX - t.x) * t.face > -12) {
      dmg *= TUNING.shieldBlockFrac;
      t.shieldMeter = Math.max(0, t.shieldMeter - amount * 0.85);
      t.shieldRegenDelay = 0.8;
      if (t.shieldMeter <= 0) t.shielding = false;
    }
    if (t.overshield > 0) {
      const absorbed = Math.min(t.overshield, dmg);
      t.overshield -= absorbed;
      dmg -= absorbed;
    }
    t.hp -= dmg;
    if (attackerId) t.lastAttacker = attackerId;
    if (dmg >= 1 && attackerId) {
      this.events.push({ type: 'hit', id: t.id, by: attackerId, dmg: Math.round(dmg) });
    }
    if (t.hp <= 0) this.kill(t, attackerId ?? t.lastAttacker, weapon);
  }

  private kill(t: Combatant, killerId: string | null, weapon: string): void {
    t.dead = true;
    t.hp = 0;
    t.deaths++;
    t.respawnIn = TUNING.respawnTime;
    t.shielding = false;
    t.dodgeT = 0;
    t.effects = [];
    t.overshield = 0;
    const killer = killerId && killerId !== t.id ? this.players.get(killerId) : undefined;
    if (killer) killer.kills++;
    this.events.push({
      type: 'kill',
      killer: killer?.id ?? '',
      killerName: killer?.name ?? (weapon === 'lava' ? 'the lava' : weapon === 'spikes' ? 'the spikes' : 'the arena'),
      victim: t.id, victimName: t.name, weapon,
    });
    t.lastAttacker = null;
  }

  private respawn(p: Combatant): void {
    const spot = this.pickSpawn();
    p.x = spot.x; p.y = spot.y; p.vx = 0; p.vy = 0;
    p.hp = TUNING.maxHp;
    p.overshield = 0;
    p.dead = false;
    p.respawnIn = 0;
    p.ammo = TUNING.magazine;
    p.reloadIn = 0;
    p.shieldMeter = TUNING.shieldMeterMax;
    p.spawnShield = TUNING.spawnShieldTime;
    p.effects = [];
    this.events.push({ type: 'respawn', id: p.id });
  }

  /* ---------------- items ---------------- */

  private stepItems(dt: number): void {
    for (let i = 0; i < this.world.itemSpawns.length; i++) {
      if (this.items.some((it) => it.spawnIdx === i)) continue;
      this.itemTimers[i] -= dt;
      if (this.itemTimers[i] <= 0) {
        const s = this.world.itemSpawns[i];
        const kind = s.kinds[Math.floor(this.rng() * s.kinds.length) % s.kinds.length];
        this.items.push({ id: this.nextEntityId++, kind, x: s.x, y: s.y, spawnIdx: i });
      }
    }
    const remaining: Item[] = [];
    for (const it of this.items) {
      let taken = false;
      for (const p of this.players.values()) {
        if (p.dead) continue;
        if (dist2(it.x, it.y, p.x, p.y) < 52 ** 2) {
          this.applyItem(p, it.kind);
          this.events.push({ type: 'pickup', id: p.id, kind: it.kind });
          this.itemTimers[it.spawnIdx] =
            TUNING.itemRespawnMin + this.rng() * (TUNING.itemRespawnMax - TUNING.itemRespawnMin);
          taken = true;
          break;
        }
      }
      if (!taken) remaining.push(it);
    }
    this.items = remaining;
  }

  private applyItem(p: Combatant, kind: ItemKind): void {
    const timed = (k: ItemKind, secs: number) => {
      const ex = p.effects.find((e) => e.kind === k);
      if (ex) ex.left = Math.max(ex.left, secs);
      else p.effects.push({ kind: k, left: secs });
    };
    switch (kind) {
      case 'health': p.hp = Math.min(TUNING.maxHp, p.hp + 45); break;
      case 'shield':
        p.overshield = Math.min(50, p.overshield + 50);
        p.shieldMeter = TUNING.shieldMeterMax;
        break;
      case 'rapid': timed('rapid', 12); break;
      case 'triple': timed('triple', 12); break;
      case 'boots': timed('boots', 14); break;
      case 'bigbomb': timed('bigbomb', 25); break;
    }
  }

  /* ---------------- line of sight ---------------- */

  /** Segment vs solid platforms (one-way platforms don't block sight/bullets). */
  hasLos(ax: number, ay: number, bx: number, by: number): boolean {
    for (const plat of this.world.platforms) {
      if (plat.oneWay) continue;
      if (segmentHitsRect(ax, ay, bx, by, plat)) return false;
    }
    // Intact crates are real cover: they break line of sight too.
    for (const c of this.crates) {
      if (c.hp <= 0) continue;
      if (segmentHitsRect(ax, ay, bx, by,
        { x: c.x, y: c.y, w: TUNING.crateSize, h: TUNING.crateSize })) return false;
    }
    return true;
  }

  private groundBelow(x: number, y: number, maxDrop: number): boolean {
    for (const plat of this.world.platforms) {
      if (x >= plat.x && x <= plat.x + plat.w && plat.y >= y && plat.y <= y + maxDrop) return true;
    }
    return false;
  }

  /* ---------------- bot AI ---------------- */

  private botThink(p: Combatant, dt: number): void {
    const b = p.brain!;
    const inp: ArenaInput = { ...NEUTRAL_INPUT, seq: this.tick };
    // Clear one-tick pulses from last tick.
    b.pulse = {};

    b.thinkIn -= dt;
    b.strafeIn -= dt;
    if (b.strafeIn <= 0) {
      b.strafeDir = -b.strafeDir;
      b.strafeIn = 0.7 + this.rng() * 1.6;
    }

    // --- decision tick ---
    if (b.thinkIn <= 0) {
      b.thinkIn = b.reaction * (0.8 + this.rng() * 0.5);
      // Pick target: nearest visible, else nearest overall.
      let bestVis: Combatant | null = null;
      let bestVisD = Infinity;
      let bestAny: Combatant | null = null;
      let bestAnyD = Infinity;
      for (const t of this.players.values()) {
        if (t === p || t.dead) continue;
        const d = dist2(p.x, p.y, t.x, t.y);
        if (d < bestAnyD) { bestAnyD = d; bestAny = t; }
        if (d < 1150 ** 2 && d < bestVisD && this.hasLos(p.x, p.y - 6, t.x, t.y - 6)) {
          bestVisD = d; bestVis = t;
        }
      }
      const target = bestVis ?? bestAny;
      b.targetId = target?.id ?? null;

      // Weapon by target range, decided only here (hysteresis bands stop
      // flicker at the boundaries): shotgun close, sniper far, occasional
      // grenade at mid range (held a few seconds once picked), else pistol.
      if (target) {
        const d = Math.sqrt(Math.min(bestVis ? bestVisD : Infinity, bestAnyD));
        const cur = b.weapon;
        if (d < 300 || (cur === 1 && d < 360)) b.weapon = 1;
        else if (d > 750 || (cur === 2 && d > 660)) b.weapon = 2;
        else if (d >= 300 && d <= 700) {
          if (cur === 3 && this.tick < b.weaponHoldUntil) b.weapon = 3;
          else if (this.rng() < 0.2) { b.weapon = 3; b.weaponHoldUntil = this.tick + 75; }
          else b.weapon = 0;
        } else b.weapon = 0;
      }

      // Goal: health when hurt, else cover when hurt, else target, else wander.
      b.goalItem = false;
      b.goalCover = false;
      const health = this.items.find((it) => it.kind === 'health' || it.kind === 'shield');
      if (p.hp < 38 && health) {
        b.goalX = health.x; b.goalY = health.y; b.goalItem = true;
      } else if (p.hp < 45 && target) {
        // Take cover: stand on the far side of the nearest intact crate
        // from the target, so the crate breaks line of sight / eats shots.
        let crate: Crate | null = null;
        let cd = Infinity;
        for (const c of this.crates) {
          if (c.hp <= 0) continue;
          const d = dist2(p.x, p.y, c.x + TUNING.crateSize / 2, c.y + TUNING.crateSize / 2);
          if (d < cd) { cd = d; crate = c; }
        }
        if (crate) {
          const cx = crate.x + TUNING.crateSize / 2;
          const side = cx >= target.x ? 1 : -1;
          b.goalX = cx + side * (TUNING.crateSize / 2 + 26);
          b.goalY = crate.y + TUNING.crateSize / 2;
          b.goalCover = true;
        } else {
          b.goalX = target.x; b.goalY = target.y;
        }
      } else if (target && (bestVis || bestAnyD < 2400 ** 2)) {
        b.goalX = target.x; b.goalY = target.y;
      } else if (this.tick > b.wanderUntil || Math.hypot(b.goalX - p.x, b.goalY - p.y) < 90) {
        // Persistent wander goal (re-rolling every think tick = jitter in place).
        const spots = [...this.world.spawns, ...this.world.itemSpawns];
        const s = spots[Math.floor(this.rng() * spots.length) % spots.length];
        b.goalX = s.x; b.goalY = s.y;
        b.wanderUntil = this.tick + 30 * 5;
      }

      // Occasional bomb lob at a mid-range target.
      if (target && bestVis && p.bombCd <= 0 && b.weapon !== 3) {
        const d = Math.sqrt(bestVisD);
        if (d > 260 && d < 700 && this.rng() < 0.16 + b.aggression * 0.22) b.pulse.bomb = true;
      }
    }

    const target = b.targetId ? this.players.get(b.targetId) : undefined;
    const liveTarget = target && !target.dead ? target : undefined;
    const tDist = liveTarget ? Math.hypot(liveTarget.x - p.x, liveTarget.y - p.y) : Infinity;
    const tLos = liveTarget ? this.hasLos(p.x, p.y - 6, liveTarget.x, liveTarget.y - 6) : false;
    b.visibleFor = tLos ? b.visibleFor + dt : 0;
    if (liveTarget && !b.goalItem && !b.goalCover) { b.goalX = liveTarget.x; b.goalY = liveTarget.y; }

    // --- movement ---
    const dx = b.goalX - p.x;
    const dy = b.goalY - p.y;
    let move = 0;
    if (b.goalCover) {
      // Head for the crate's far side, then stay there (crouch behind it).
      if (Math.abs(dx) > 18) move = Math.sign(dx);
    } else if (liveTarget && tLos && !b.goalItem) {
      // Combat spacing + strafe.
      if (tDist < 200) move = -Math.sign(liveTarget.x - p.x);
      else if (tDist > 480) move = Math.sign(dx);
      else move = b.strafeDir;
    } else if (Math.abs(dx) > 36) {
      move = Math.sign(dx);
    }
    // Don't walk into hazard pits: jump them (or turn if it's wide).
    if (move !== 0 && p.grounded) {
      const aheadX = p.x + move * 70;
      const inHazard = this.world.hazards.some(
        (hz) => aheadX > hz.x - 10 && aheadX < hz.x + hz.w + 10 && p.y + 40 > hz.y - 130,
      );
      const noGround = !this.groundBelow(aheadX, p.y + 30, 260);
      if (inHazard || noGround) b.pulse.jump = true;
    }
    // Climb toward a higher goal; double-jump if still short.
    if (dy < -80 && Math.abs(dx) < 420) {
      if (p.grounded) b.pulse.jump = true;
      else if (p.vy > -60 && p.jumps < 2 && dy < -60) b.pulse.jump = true;
    }
    // Wall hop: pushing into geometry -> jump, then double-jump to clear it.
    if (move !== 0 && Math.abs(p.vx) < 55) {
      if (p.grounded) b.pulse.jump = true;
      else if (p.vy > -120 && p.jumps < 2) b.pulse.jump = true;
    }
    // Stuck detection: barely moved while trying -> hop and reverse.
    b.stuckT += dt;
    if (b.stuckT > 1.2) {
      if (Math.abs(p.x - b.stuckX) < 24 && move !== 0 && p.grounded) {
        b.pulse.jump = true;
        b.strafeDir = -b.strafeDir;
      }
      b.stuckX = p.x;
      b.stuckT = 0;
    }
    // Bounce-pad assist: if goal is far above and a pad is near, head for it.
    if (dy < -260 && p.grounded) {
      let pad: { x: number; y: number } | null = null;
      let pd = Infinity;
      for (const pdDef of this.world.pads) {
        const d = Math.abs(pdDef.x + pdDef.w / 2 - p.x);
        if (d < pd) { pd = d; pad = { x: pdDef.x + pdDef.w / 2, y: pdDef.y }; }
      }
      if (pad && pd > 30 && pd < 520) move = Math.sign(pad.x - p.x);
    }

    inp.left = move < 0;
    inp.right = move > 0;
    // Hold jump for full height (a 1-tick pulse gets variable-jump-cut
    // into a hop that can't clear walls). Double jump needs a release
    // tick first so the sim's edge detection sees a fresh press.
    if (b.pulse.jump) {
      if (p.input.jump && !p.grounded) { b.jumpDelay = 1; b.jumpHold = 0; }
      else b.jumpHold = 0.38;
    }
    if (b.jumpDelay > 0) {
      b.jumpDelay--;
      if (b.jumpDelay === 0) b.jumpHold = 0.38;
      inp.jump = false;
    } else {
      inp.jump = b.jumpHold > 0;
      b.jumpHold = Math.max(0, b.jumpHold - dt);
    }

    // --- aim & weapons ---
    inp.weapon = b.weapon;
    if (liveTarget) {
      const projSpeed = b.weapon === 2 ? TUNING.sniperSpeed : TUNING.bulletSpeed;
      const lead = clamp(tDist / projSpeed, 0, 0.6) * (0.4 + b.skill * 0.5);
      const ax = liveTarget.x + liveTarget.vx * lead;
      const ay = liveTarget.y - 6 + liveTarget.vy * lead * 0.5;
      const err = (this.rng() - 0.5) * 2 * b.aimErr;
      inp.aimAngle = Math.atan2(ay - (p.y - 6), ax - p.x) + err;
      if (b.pulse.bomb || b.weapon === 3) inp.aimAngle -= 0.55; // lob it
      const fireRange = b.weapon === 1 ? 520 : b.weapon === 2 ? 1600 : b.weapon === 3 ? 760 : 980;
      if (tLos && tDist < fireRange && b.visibleFor > b.reaction * 0.7) inp.fire = true;
      if (tDist < 84 && p.meleeCd <= 0 && this.rng() < 0.5 + b.aggression * 0.5) b.pulse.attack = true;
    } else {
      inp.aimAngle = move !== 0 ? (move > 0 ? 0 : Math.PI) : p.face > 0 ? 0 : Math.PI;
    }
    inp.attack = !!b.pulse.attack;
    inp.bomb = !!b.pulse.bomb;

    // --- defence: dodge or shield incoming fire ---
    let threat = false;
    for (const pr of this.projectiles) {
      if (pr.owner === p.id) continue;
      const d = Math.hypot(pr.x - p.x, pr.y - p.y);
      if (d > 210) continue;
      const heading = (p.x - pr.x) * pr.vx + (p.y - pr.y) * pr.vy;
      if (heading > 0) { threat = true; break; }
    }
    if (threat && p.dodgeCd <= 0 && this.rng() < 0.25 + b.skill * 0.5) {
      inp.dodge = true;
      if (move === 0) { inp.left = p.face > 0; inp.right = p.face < 0; }
    } else if (threat && p.shieldMeter > 25 && this.rng() < 0.3 + b.skill * 0.4) {
      b.shieldHold = 0.35 + this.rng() * 0.4;
    }
    if (b.shieldHold > 0) {
      b.shieldHold -= dt;
      inp.shield = true;
      inp.fire = false;
      if (liveTarget) p.face = liveTarget.x >= p.x ? 1 : -1;
    }

    p.input = inp;
  }

  /* ---------------- snapshot ---------------- */

  snapshot(arenaIndex: number, time: number, drainEvents = true): Snapshot {
    const r1 = (n: number) => Math.round(n * 10) / 10;
    const players: PlayerSnap[] = [...this.players.values()].map((p) => ({
      id: p.id, name: p.name, color: p.color, bot: p.bot,
      x: r1(p.x), y: r1(p.y), vx: Math.round(p.vx), vy: Math.round(p.vy),
      hp: Math.max(0, Math.round(p.hp)),
      overshield: Math.round(p.overshield),
      face: p.face, aimAngle: Math.round(p.aimAngle * 1000) / 1000,
      grounded: p.grounded, dead: p.dead,
      respawnIn: Math.round(Math.max(0, p.respawnIn) * 10) / 10,
      dodging: p.dodgeT > 0, shielding: p.shielding,
      spawnShield: p.spawnShield > 0,
      ammo: p.ammo, weapon: p.weapon, reloading: p.reloadIn > 0, bombReady: p.bombCd <= 0,
      effects: p.effects.map((e) => ({ kind: e.kind, left: Math.round(e.left * 10) / 10 })),
      kills: p.kills, deaths: p.deaths,
    }));
    const crates: CrateSnap[] = this.crates
      .filter((c) => c.hp > 0)
      .map((c) => ({ x: c.x, y: c.y, hp: Math.round(c.hp) }));
    const projectiles: ProjectileSnap[] = this.projectiles.map((pr) => ({
      id: pr.id, owner: pr.owner, x: r1(pr.x), y: r1(pr.y), vx: Math.round(pr.vx), vy: Math.round(pr.vy),
      kind: pr.kind,
    }));
    const bombs: BombSnap[] = this.bombs.map((b) => ({
      id: b.id, owner: b.owner, x: r1(b.x), y: r1(b.y), vx: Math.round(b.vx), vy: Math.round(b.vy),
      big: b.big, fuse: Math.round(b.fuse * 100) / 100,
    }));
    const items: ItemSnap[] = this.items.map((it) => ({ id: it.id, kind: it.kind, x: it.x, y: it.y }));
    const events = drainEvents ? this.events : [...this.events];
    if (drainEvents) this.events = [];
    return {
      tick: this.tick, time, arena: arenaIndex,
      humans: this.humans, bots: this.bots,
      players, crates, projectiles, bombs, items, events,
    };
  }
}

function segmentHitsRect(
  ax: number, ay: number, bx: number, by: number,
  r: { x: number; y: number; w: number; h: number },
): boolean {
  // Slab method; shrink slightly so grazing a platform edge still counts as sight.
  const pad = 2;
  const minX = r.x + pad, maxX = r.x + r.w - pad;
  const minY = r.y + pad, maxY = r.y + r.h - pad;
  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;
  if (Math.abs(dx) < 1e-9) {
    if (ax < minX || ax > maxX) return false;
  } else {
    let ta = (minX - ax) / dx;
    let tb = (maxX - ax) / dx;
    if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
    if (t0 > t1) return false;
  }
  if (Math.abs(dy) < 1e-9) {
    if (ay < minY || ay > maxY) return false;
  } else {
    let ta = (minY - ay) / dy;
    let tb = (maxY - ay) / dy;
    if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
    if (t0 > t1) return false;
  }
  return t1 > 0.02 && t0 < 0.98;
}

export type { Platform };
