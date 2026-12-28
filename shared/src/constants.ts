/** Every number that defines how Winkit plays. Client and server import the same values. */

export const TICK_RATE = 60;
export const DT = 1 / TICK_RATE;
/** Snapshots are sent every N ticks (30 Hz). */
export const SNAPSHOT_EVERY = 2;
/** Entities the receiver cannot see or hear are sent every N ticks (10 Hz). */
export const FAR_SNAPSHOT_EVERY = 6;
export const MAX_PLAYERS = 20;
export const TEAM_SIZE = 10;

export const NET = {
  /** Remote players are rendered this many ticks in the past. */
  interpTicks: 5,
  /** The server never rewinds further than this (250 ms). */
  maxRewindTicks: 15,
  /** Pose history kept per player: enough for rewind and for a killcam clip. */
  historyTicks: 180,
  /** Commands a client may bank after a network hiccup. Caps speed-hack gain. */
  maxCommandBudget: 12,
  maxQueuedCommands: 40,
  /** With no commands for this long the server steps the player with neutral input. */
  starveTicks: 15,
  reconnectSeconds: 20,
} as const;

export type ModeId = "tdm" | "ffa" | "br";
export const MODE_IDS: readonly ModeId[] = ["tdm", "ffa", "br"];
export const isMode = (v: unknown): v is ModeId => MODE_IDS.includes(v as ModeId);
export interface ModeRules {
  id: ModeId; name: string; teams: boolean; scoreToWin: number; timeLimit: number; minPlayers: number;
  /** One life each, last one standing wins, and the blast waves close in. */
  survival: boolean;
  /** Public rooms wait this long after the second player, so a match rarely starts 1v1. */
  wait: number; countdown: number;
}
export const MODES: Record<ModeId, ModeRules> = {
  tdm: { id: "tdm", name: "Team Deathmatch", teams: true, scoreToWin: 50, timeLimit: 600, minPlayers: 2, survival: false, wait: 8, countdown: 5 },
  ffa: { id: "ffa", name: "Free For All", teams: false, scoreToWin: 25, timeLimit: 480, minPlayers: 2, survival: false, wait: 8, countdown: 5 },
  br: { id: "br", name: "Battle Royale", teams: false, scoreToWin: 1, timeLimit: 480, minPlayers: 2, survival: true, wait: 30, countdown: 10 },
};
/** Someone joining a public battle royale late in the wait pushes the start back to at least this. */
export const LATE_JOIN_WAIT = 12;
/** Kill targets a private host may pick. Public matches keep the mode defaults. */
export const SCORE_CHOICES: Record<ModeId, readonly number[]> = { tdm: [10, 25, 50, 75, 100], ffa: [5, 10, 15, 25, 40], br: [1] };
/** Match lengths in seconds a private host may pick. */
export const TIME_CHOICES: readonly number[] = [180, 300, 480, 600, 900];
export interface MatchSettings { mode: ModeId; scoreToWin: number; timeLimit: number }
export const defaultSettings = (mode: ModeId): MatchSettings => ({ mode, scoreToWin: MODES[mode].scoreToWin, timeLimit: MODES[mode].timeLimit });
/** Accepts a host patch or returns null. Unknown keys are ignored; out-of-range values are refused. */
export function sanitizeSettings(cur: MatchSettings, patch: unknown): MatchSettings | null {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return null;
  const p = patch as Record<string, unknown>;
  let mode = cur.mode;
  if (p.mode !== undefined) { if (!isMode(p.mode)) return null; mode = p.mode; }
  const modeChanged = mode !== cur.mode;
  let scoreToWin = modeChanged ? MODES[mode].scoreToWin : cur.scoreToWin;
  let timeLimit = cur.timeLimit;
  if (p.scoreToWin !== undefined) {
    if (typeof p.scoreToWin !== "number" || !SCORE_CHOICES[mode].includes(p.scoreToWin)) return null;
    scoreToWin = p.scoreToWin;
  } else if (!SCORE_CHOICES[mode].includes(scoreToWin)) scoreToWin = MODES[mode].scoreToWin;
  if (p.timeLimit !== undefined) {
    if (typeof p.timeLimit !== "number" || !TIME_CHOICES.includes(p.timeLimit)) return null;
    timeLimit = p.timeLimit;
  }
  if (!TIME_CHOICES.includes(timeLimit)) timeLimit = MODES[mode].timeLimit;
  return { mode, scoreToWin, timeLimit };
}
export const RESPAWN_TIME = 3;
export const SPAWN_PROTECTION = 1.5;
export const ENDED_TIMEOUT = 45;

export const TEAM = { none: 0, alpha: 1, bravo: 2 } as const;
export const TEAM_NAMES = ["", "ALPHA", "BRAVO"];

export const BODY = {
  radius: 0.35,
  standHeight: 1.8, crouchHeight: 1.2,
  standEye: 1.64, crouchEye: 1.06, slideEye: 0.86,
  leanOffset: 0.42, leanRoll: 0.22,
} as const;

export const MOVE = {
  walk: 5.4, sprint: 7.8, tacSprint: 9.6, crouch: 2.9, ads: 3.7, climb: 4.2,
  accel: 92, sprintAccel: 62, friction: 64, airAccel: 17,
  gravity: 18, jump: 6.1, maxFall: 36,
  stepHeight: 0.38, snap: 0.24, walkableNormalY: 0.64,
  /** Tactical sprint reserve in seconds, and how fast it refills. */
  tacTime: 4, tacRefill: 0.6,
  slideMinSpeed: 6.2, slideBoost: 2.6, slideMax: 12, slideFriction: 7.4, slideEnd: 3,
  slideTime: 1.05, slideCooldown: 0.45,
  /** Ledges between step height and mantleMax can be climbed; low thin ones are vaulted. */
  mantleMin: 0.45, vaultMax: 1.3, mantleMax: 2.15, mantleReach: 0.75,
  jumpBuffer: 0.12, coyote: 0.09,
} as const;

// ---- Weapons

export type WeaponId = "rifle" | "sniper" | "bow" | "tomahawk" | "minigun" | "knife" | "pistol";
/** Weapons you may pick in Team Deathmatch and Free For All. Battle royale starts with a pistol and a knife. */
export const LOADOUT: readonly WeaponId[] = ["rifle", "sniper", "bow", "tomahawk", "minigun"];
export interface WeaponDef {
  id: WeaponId; name: string; summary: string;
  /** What finished someone, for the kill feed. */
  verb: string;
  magazine: number;
  /** Seconds between shots while fire is held. */
  interval: number; reload: number; reloadEmpty: number; adsTime: number;
  /** Seconds after sprinting before it can fire. */
  sprintOut: number;
  /** Field of view while aiming, as a fraction of normal. */
  zoom: number;
  range: number; falloffStart: number; falloffEnd: number; falloffMin: number;
  damage: { head: number; chest: number; stomach: number; arms: number; legs: number };
  /** Fixed recoil pattern, radians per shot: [up, right]. Repeats its tail. */
  recoil: ReadonlyArray<readonly [number, number]>;
  recoilHip: number; recoilCrouch: number; recoilRecover: number;
  /** Hip-fire bloom in radians, a fixed sequence per shot. */
  hipSpreadFirst: number; hipSpreadStep: number; hipSpreadMax: number; moveSpread: number; airSpread: number;
  /** Spread that aiming does not remove. */
  adsSpread: number; sway: number;
  /** Movement speed while carrying it. */
  speed: number;
  /** Seconds of spin-up before the first shot. */
  spin: number;
  /** Set for things that fly instead of hitting at once: metres per second, and pull in m/s². */
  flight: { speed: number; gravity: number; radius: number } | null;
  /** How far it is heard, in metres. */
  sound: number;
}
const RIFLE_RECOIL: WeaponDef["recoil"] = [
  [0.0075, 0], [0.0085, 0.0008], [0.0092, -0.0012], [0.0092, 0.0016], [0.0088, 0.0024], [0.008, 0.0032],
  [0.007, 0.0034], [0.006, 0.0026], [0.0052, 0.0006], [0.0046, -0.0022], [0.0042, -0.0038], [0.004, -0.0044],
  [0.0038, -0.0042], [0.0036, -0.0028], [0.0036, -0.0002], [0.0036, 0.0026], [0.0034, 0.004], [0.0034, 0.0042],
  [0.0034, 0.0032], [0.0034, 0.0004], [0.0034, -0.0024], [0.0034, -0.0036],
];
export const WEAPONS: readonly WeaponDef[] = [
  {
    id: "rifle", name: "Assault Rifle", verb: "shot", summary: "Exact when aimed, steady when held. Good everywhere.",
    magazine: 30, interval: 60 / 720, reload: 1.8, reloadEmpty: 2.2, adsTime: 0.17, sprintOut: 0.11, zoom: 0.78,
    range: 300, falloffStart: 45, falloffEnd: 95, falloffMin: 0.78, damage: { head: 72, chest: 28, stomach: 28, arms: 21, legs: 18 },
    recoil: RIFLE_RECOIL, recoilHip: 1.25, recoilCrouch: 0.82, recoilRecover: 9,
    hipSpreadFirst: 0.004, hipSpreadStep: 0.0032, hipSpreadMax: 0.022, moveSpread: 0.012, airSpread: 0.03, adsSpread: 0, sway: 0.0013,
    speed: 1, spin: 0, flight: null, sound: 180,
  },
  {
    id: "sniper", name: "Bolt-Action Sniper", verb: "sniped", summary: "One round to the chest or head is enough. Hopeless from the hip.",
    magazine: 5, interval: 1.05, reload: 2.4, reloadEmpty: 2.9, adsTime: 0.24, sprintOut: 0.18, zoom: 0.24,
    range: 600, falloffStart: 400, falloffEnd: 600, falloffMin: 0.9, damage: { head: 250, chest: 120, stomach: 105, arms: 75, legs: 60 },
    recoil: [[0.034, 0.004], [0.034, -0.004]], recoilHip: 1.3, recoilCrouch: 0.8, recoilRecover: 7,
    hipSpreadFirst: 0.055, hipSpreadStep: 0, hipSpreadMax: 0.055, moveSpread: 0.03, airSpread: 0.05, adsSpread: 0, sway: 0.0016,
    speed: 0.95, spin: 0, flight: null, sound: 260,
  },
  {
    id: "bow", name: "Hunting Bow", verb: "shot an arrow through", summary: "Arrows leave at 150 m/s, nearly silent, two a second. Lead a little.",
    magazine: 10, interval: 0.46, reload: 1.1, reloadEmpty: 1.3, adsTime: 0.12, sprintOut: 0.08, zoom: 0.7,
    range: 320, falloffStart: 300, falloffEnd: 320, falloffMin: 1, damage: { head: 160, chest: 74, stomach: 66, arms: 48, legs: 42 },
    recoil: [[0.004, 0.001], [0.004, -0.001]], recoilHip: 1, recoilCrouch: 0.8, recoilRecover: 12,
    hipSpreadFirst: 0.006, hipSpreadStep: 0, hipSpreadMax: 0.006, moveSpread: 0.006, airSpread: 0.012, adsSpread: 0, sway: 0.0009,
    speed: 1.08, spin: 0, flight: { speed: 150, gravity: 9, radius: 0.07 }, sound: 22,
  },
  {
    id: "tomahawk", name: "Tomahawks", verb: "axed", summary: "Five to throw. They stick where they land: walk over them to take them back.",
    magazine: 5, interval: 0.4, reload: 4.5, reloadEmpty: 4.5, adsTime: 0.1, sprintOut: 0.04, zoom: 0.86,
    range: 200, falloffStart: 190, falloffEnd: 200, falloffMin: 1, damage: { head: 200, chest: 105, stomach: 100, arms: 70, legs: 60 },
    recoil: [[0.003, 0], [0.003, 0]], recoilHip: 1, recoilCrouch: 1, recoilRecover: 12,
    hipSpreadFirst: 0.002, hipSpreadStep: 0, hipSpreadMax: 0.002, moveSpread: 0.002, airSpread: 0.004, adsSpread: 0, sway: 0.0004,
    speed: 1.14, spin: 0, flight: { speed: 52, gravity: 12, radius: 0.16 }, sound: 16,
  },
  {
    id: "minigun", name: "Pocket Minigun", verb: "shredded", summary: "Absurdly small. 1,500 rounds a minute after a short spin-up. Get close.",
    magazine: 150, interval: 60 / 1500, reload: 3, reloadEmpty: 3.2, adsTime: 0.2, sprintOut: 0.14, zoom: 0.88,
    range: 160, falloffStart: 14, falloffEnd: 45, falloffMin: 0.5, damage: { head: 21, chest: 13, stomach: 13, arms: 10, legs: 9 },
    recoil: [[0.0016, 0.0006], [0.0016, -0.0007], [0.0014, 0.0009], [0.0014, -0.0008]], recoilHip: 1.1, recoilCrouch: 0.7, recoilRecover: 10,
    hipSpreadFirst: 0.02, hipSpreadStep: 0.0004, hipSpreadMax: 0.03, moveSpread: 0.006, airSpread: 0.015, adsSpread: 0.011, sway: 0.001,
    speed: 0.93, spin: 0.28, flight: null, sound: 160,
  },
  {
    id: "knife", name: "Knife", verb: "stabbed", summary: "Close work. Fast, quiet, and useless past a couple of metres.",
    magazine: 12, interval: 0.42, reload: 0.9, reloadEmpty: 0.9, adsTime: 0.1, sprintOut: 0.04, zoom: 0.92,
    range: 2.55, falloffStart: 2.2, falloffEnd: 2.55, falloffMin: 0.7, damage: { head: 110, chest: 55, stomach: 50, arms: 40, legs: 35 },
    recoil: [[0.002, 0], [0.002, 0]], recoilHip: 1, recoilCrouch: 1, recoilRecover: 14,
    hipSpreadFirst: 0, hipSpreadStep: 0, hipSpreadMax: 0, moveSpread: 0, airSpread: 0, adsSpread: 0, sway: 0.0004,
    speed: 1.16, spin: 0, flight: null, sound: 8,
  },
  {
    id: "pistol", name: "Pistol", verb: "shot", summary: "The sidearm everyone starts a battle royale with. Honest, and outclassed by anything you find.",
    magazine: 12, interval: 0.22, reload: 1.35, reloadEmpty: 1.7, adsTime: 0.14, sprintOut: 0.08, zoom: 0.82,
    range: 90, falloffStart: 18, falloffEnd: 42, falloffMin: 0.55, damage: { head: 68, chest: 26, stomach: 24, arms: 18, legs: 16 },
    recoil: [[0.012, 0.001], [0.013, -0.0014], [0.012, 0.0018], [0.011, -0.001]], recoilHip: 1.2, recoilCrouch: 0.85, recoilRecover: 10,
    hipSpreadFirst: 0.008, hipSpreadStep: 0.004, hipSpreadMax: 0.028, moveSpread: 0.014, airSpread: 0.03, adsSpread: 0.002, sway: 0.0012,
    speed: 1.08, spin: 0, flight: null, sound: 90,
  },
];
export const WP = { rifle: 0, sniper: 1, bow: 2, tomahawk: 3, minigun: 4, knife: 5, pistol: 6 } as const satisfies Record<WeaponId, number>;
export const isLoadout = (w: number) => w >= 0 && w < LOADOUT.length;
export const clampLoadout = (a: unknown) => (isLoadout(a as number) ? (a as number) : 0);
/** Kills that no weapon made. Sent where a weapon index would be. */
export const CAUSE = { stomp: 100, blast: 101 } as const;
export const RECOIL_DELAY = 0.11;
export const clampWeapon = (a: unknown) => (Number.isInteger(a) && (a as number) >= 0 && (a as number) < WEAPONS.length ? (a as number) : 0);

// ---- Powers: everyone has all four, each on its own key and its own clock

export type PowerId = "pounce" | "flash" | "mega" | "giant";
export interface PowerDef { id: PowerId; name: string; key: string; cooldown: number; duration: number; summary: string }
export const POWERS: readonly PowerDef[] = [
  { id: "pounce", name: "Pounce", key: "F", cooldown: 7, duration: 0, summary: "Leap over a building, the way you are heading." },
  { id: "flash", name: "Flash Run", key: "X", cooldown: 9, duration: 1.25, summary: "A second and a quarter at three times sprinting speed." },
  { id: "mega", name: "Mega Rounds", key: "Z", cooldown: 20, duration: 7.5, summary: "Huge bullets that hit half again as hard and bounce off walls twice." },
  { id: "giant", name: "Giant", key: "G", cooldown: 32, duration: 6.5, summary: "Five times your size with 200 extra health. Step on people." },
];
/** Distinct colours for HUD icons and the glow around a player using that power. */
export const POWER_COLOR = ["#5ad0ff", "#ffe14a", "#ff7a2e", "#7dff6a"] as const;
export const POWER_HEX = [0x5ad0ff, 0xffe14a, 0xff7a2e, 0x7dff6a] as const;
export const PW = { pounce: 0, flash: 1, mega: 2, giant: 3 } as const satisfies Record<PowerId, number>;
export const POWER = {
  pounceUp: 15.5, pounceForward: 13, flashSpeed: 24, flashAccel: 420, flashExit: 12,
  megaRadius: 0.2, megaDamage: 1.5, bounces: 2,
  giantSize: 5, giantHealth: 200, giantSpeed: 1.55, giantJump: 1.5, giantGrow: 14,
  /** Collision radius of a full-size giant: slimmer than it looks, so streets stay passable. */
  giantRadius: 1.05,
  stompRadius: 1.7, stompDamage: 200, deniedCooldown: 0.5,
} as const;

// ---- Items lying around the map

export type ItemKind = "med" | "armor" | "core" | WeaponId;
export const ITEMS: Record<ItemKind, { name: string; respawn: number }> = {
  med: { name: "Field kit", respawn: 180 }, armor: { name: "Armour plate", respawn: 180 }, core: { name: "Power core", respawn: 180 },
  rifle: { name: "Assault Rifle", respawn: 180 }, sniper: { name: "Bolt-Action Sniper", respawn: 180 }, bow: { name: "Hunting Bow", respawn: 180 },
  tomahawk: { name: "Tomahawks", respawn: 180 }, minigun: { name: "Pocket Minigun", respawn: 180 }, knife: { name: "Knife", respawn: 180 }, pistol: { name: "Pistol", respawn: 180 },
};
export const ITEM_REACH = 1.7, ARMOR_MAX = 175;
export const isWeaponItem = (k: ItemKind): k is WeaponId => k in WP;
export const weaponOfItem = (k: ItemKind) => (isWeaponItem(k) ? WP[k] : -1);

export const HEALTH = 100;
/** Health comes back by itself after a while without being hit. Not in battle royale. */
export const REGEN = { delay: 5, perSecond: 22 } as const;
export const LEG = {
  perHit: 0.5, recoverPerSecond: 0.045, seriousHits: 2, seriousFloor: 0.35,
  speedPenalty: 0.38, accelPenalty: 0.5,
} as const;

export const SOUND = { footstep: 24, sprintStep: 32, crouchStep: 6 } as const;
export const DECAL = { max: 256, life: 40 } as const;

/** Button bits in a command. */
export const BTN = {
  fire: 1, ads: 2, jump: 4, crouch: 8, sprint: 16, tac: 32, reload: 64, pounce: 128, leanL: 256, leanR: 512,
  flash: 1024, mega: 2048, giant: 4096, use: 8192, swap: 16384,
} as const;
