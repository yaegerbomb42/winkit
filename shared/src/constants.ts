import { LATER_WEAPONS, TOOL_WEAPONS } from "./armoury";
import { SNIPER_WEAPONS } from "./snipers";

/** Every number that defines how Winkit plays. Client and server import the same values. */

export const TICK_RATE = 60;
export const DT = 1 / TICK_RATE;
/** Snapshots are sent every N ticks (30 Hz). */
export const SNAPSHOT_EVERY = 2;
/** People in one match. */
export const MAX_PLAYERS = 50;
/** Everybody in a public match at the start. Bots take the places that people leave empty. */
export const PUBLIC_SIZE = 50;

export const NET = {
  /** Remote players are rendered this many ticks in the past. */
  interpTicks: 5,
  /** The server never rewinds further than this (250 ms). */
  maxRewindTicks: 15,
  /** Pose history kept per player: enough for rewind and for the ten seconds of a killcam, seen with a slow line. */
  historyTicks: 660,
  /** Commands a client may bank after a network hiccup. Caps speed-hack gain. */
  maxCommandBudget: 12,
  maxQueuedCommands: 40,
  /** With no commands for this long the server steps the player with neutral input. */
  starveTicks: 15,
  reconnectSeconds: 20,
} as const;

/** The one game there is: one life each, last one standing wins, and the blast waves close in. */
export const RULES = {
  name: "Battle Royale", timeLimit: 480, minPlayers: 2,
  /** Seconds a public match gathers people, then the seconds everybody stands ready: a minute in all, which is what menus count down. */
  wait: 50, countdown: 10,
} as const;
/** Someone joining a public battle royale late in the wait pushes the start back to at least this. */
export const LATE_JOIN_WAIT = 12;
/** Match lengths in seconds a private host may pick. */
export const TIME_CHOICES: readonly number[] = [180, 300, 480, 600, 900];
export interface MatchSettings { timeLimit: number }
export const defaultSettings = (): MatchSettings => ({ timeLimit: RULES.timeLimit });
/** Accepts a host patch or returns null. Unknown keys are ignored; out-of-range values are refused. */
export function sanitizeSettings(cur: MatchSettings, patch: unknown): MatchSettings | null {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return null;
  const { timeLimit = cur.timeLimit } = patch as Record<string, unknown>;
  return typeof timeLimit === "number" && TIME_CHOICES.includes(timeLimit) ? { timeLimit } : null;
}
export const RESPAWN_TIME = 3;
export const SPAWN_PROTECTION = 1.5;
export const ENDED_TIMEOUT = 45;

export const BODY = {
  radius: 0.35,
  standHeight: 1.8, crouchHeight: 1.2,
  standEye: 1.64, crouchEye: 1.06, slideEye: 0.86,
} as const;

export const MOVE = {
  walk: 5.4, sprint: 7.8, tacSprint: 9.6, crouch: 2.9, ads: 3.7, climb: 4.2,
  accel: 150, sprintAccel: 110, friction: 120, airAccel: 17,
  gravity: 18, jump: 6.1, maxFall: 36,
  stepHeight: 0.38, snap: 0.24, walkableNormalY: 0.64,
  /** Tactical sprint reserve in seconds, and how fast it refills. */
  tacTime: 4, tacRefill: 0.6,
  /** Crouch at a sprint and you are committed to a slide: letting go does not cut it short, a jump or a second press does. */
  slideMinSpeed: 6.2, slideBoost: 3.4, slideMax: 12.6, slideFriction: 7.4, slideEnd: 3,
  slideTime: 1.2, slideCooldown: 0.45,
  /** Ledges between step height and mantleMax can be climbed; low thin ones are vaulted. */
  mantleMin: 0.45, vaultMax: 1.3, mantleMax: 2.15, mantleReach: 0.75,
  /** Metres to one side by which a window beside the line of approach still counts. */
  mantleAside: 0.6,
  /** On a ladder: how fast the climb picks up, sliding down it with crouch, and how far below its top one starts to climb over the edge. */
  climbAccel: 32, ladderSlide: 8, ladderSlideAccel: 70, ladderOver: 1.05,
  jumpBuffer: 0.12, coyote: 0.09,
} as const;

// ---- Weapons

export type WeaponId = "rifle" | "sniper" | "bow" | "tomahawk" | "minigun" | "knife" | "pistol"
  | "shotgun" | "smg" | "marksman" | "revolver" | "launcher"
  | "lmg" | "burst" | "double" | "crossbow" | "carbine" | "lever" | "machine" | "rail"
  | "stars" | "smoker" | "blowdart"
  | "skyglass" | "sixfoot" | "desert" | "slug" | "whisper" | "saddle" | "coil" | "stitch" | "quarrel" | "needle"
  | "rivet";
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
  /** Set for rounds that hit at once but fall on the way, as a sniper's do: metres per second, and pull in m/s². See ballistics.ts. */
  bullet?: { speed: number; gravity: number };
  /** How far it is heard, in metres. */
  sound: number;
  /** Set for guns that throw a handful of shot: how many, and the cone they fill in radians. Damage is per pellet. */
  pellets?: { count: number; cone: number };
  /** Set for things that go off where they land: damage at the centre, falling to nothing at the radius. */
  blast?: { radius: number; damage: number };
  /** Set for guns that fire a few rounds per pull: how many, and the wait after the last. With `aimed`, only down the sights. */
  salvo?: { count: number; wait: number; aimed: boolean };
  /** Spins up afresh for every shot, instead of staying ready. */
  charges?: boolean;
  /** Set for guns fed one round at a time, which can stop and fire half full: seconds spent before the first and after the last, together. */
  oneByOne?: number;
  /** How many times its damage it does to what people build. */
  breach?: number;
  /** Goes through the bodywork of a vehicle, which then spares its driver nothing. */
  pierces?: boolean;
  /** Goes on hurting after the hit: health per second, and for how long. Another hit starts the time again, it does not add up. */
  poison?: { perSecond: number; seconds: number };
  /** Leaves a cloud nobody sees through where it lands: how wide in metres, and for how long. */
  smoke?: { radius: number; seconds: number };
}
const RIFLE_RECOIL: WeaponDef["recoil"] = [
  [0.0075, 0], [0.0085, 0.0008], [0.0092, -0.0012], [0.0092, 0.0016], [0.0088, 0.0024], [0.008, 0.0032],
  [0.007, 0.0034], [0.006, 0.0026], [0.0052, 0.0006], [0.0046, -0.0022], [0.0042, -0.0038], [0.004, -0.0044],
  [0.0038, -0.0042], [0.0036, -0.0028], [0.0036, -0.0002], [0.0036, 0.0026], [0.0034, 0.004], [0.0034, 0.0042],
  [0.0034, 0.0032], [0.0034, 0.0004], [0.0034, -0.0024], [0.0034, -0.0036],
];
export const WEAPONS: readonly WeaponDef[] = [
  {
    id: "rifle", name: "Assault Rifle", verb: "shot", summary: "Steady when held. Good at most distances, best at none.",
    magazine: 30, interval: 60 / 640, reload: 1.8, reloadEmpty: 2.2, adsTime: 0.17, sprintOut: 0.11, zoom: 0.78,
    range: 300, falloffStart: 34, falloffEnd: 85, falloffMin: 0.62, damage: { head: 48, chest: 24, stomach: 23, arms: 19, legs: 17 },
    recoil: RIFLE_RECOIL, recoilHip: 1.25, recoilCrouch: 0.82, recoilRecover: 9,
    hipSpreadFirst: 0.004, hipSpreadStep: 0.0032, hipSpreadMax: 0.022, moveSpread: 0.012, airSpread: 0.03, adsSpread: 0.0012, sway: 0.0013,
    speed: 1, spin: 0, flight: null, sound: 180,
  },
  {
    id: "sniper", name: "Bolt-Action Sniper", verb: "sniped", summary: "One round to the chest or head is enough, if you allow for the drop. Hopeless from the hip.",
    magazine: 5, interval: 1.25, reload: 2.4, reloadEmpty: 2.9, adsTime: 0.34, sprintOut: 0.22, zoom: 0.24,
    range: 600, falloffStart: 400, falloffEnd: 600, falloffMin: 0.9, damage: { head: 250, chest: 120, stomach: 90, arms: 70, legs: 60 },
    recoil: [[0.034, 0.004], [0.034, -0.004]], recoilHip: 1.3, recoilCrouch: 0.8, recoilRecover: 7,
    hipSpreadFirst: 0.055, hipSpreadStep: 0, hipSpreadMax: 0.055, moveSpread: 0.03, airSpread: 0.05, adsSpread: 0, sway: 0.0016,
    speed: 0.95, spin: 0, flight: null, bullet: { speed: 380, gravity: 12 }, sound: 260,
  },
  {
    id: "bow", name: "Hunting Bow", verb: "shot an arrow through", summary: "Arrows leave at 150 m/s, nearly silent. Two to the body, or one to the head.",
    magazine: 10, interval: 0.62, reload: 1.1, reloadEmpty: 1.3, adsTime: 0.12, sprintOut: 0.08, zoom: 0.7,
    range: 320, falloffStart: 70, falloffEnd: 160, falloffMin: 0.8, damage: { head: 150, chest: 72, stomach: 64, arms: 46, legs: 40 },
    recoil: [[0.004, 0.001], [0.004, -0.001]], recoilHip: 1, recoilCrouch: 0.8, recoilRecover: 12,
    hipSpreadFirst: 0.006, hipSpreadStep: 0, hipSpreadMax: 0.006, moveSpread: 0.006, airSpread: 0.012, adsSpread: 0, sway: 0.0009,
    speed: 1.08, spin: 0, flight: { speed: 150, gravity: 9, radius: 0.07 }, sound: 22,
  },
  {
    id: "tomahawk", name: "Tomahawks", verb: "axed", summary: "Five to throw: two to the body, or one to the head. They stick where they land: stand beside one and take it back.",
    magazine: 5, interval: 0.55, reload: 4.5, reloadEmpty: 4.5, adsTime: 0.1, sprintOut: 0.04, zoom: 0.86,
    range: 200, falloffStart: 190, falloffEnd: 200, falloffMin: 1, damage: { head: 200, chest: 90, stomach: 80, arms: 60, legs: 50 },
    recoil: [[0.003, 0], [0.003, 0]], recoilHip: 1, recoilCrouch: 1, recoilRecover: 12,
    hipSpreadFirst: 0.002, hipSpreadStep: 0, hipSpreadMax: 0.002, moveSpread: 0.002, airSpread: 0.004, adsSpread: 0, sway: 0.0004,
    speed: 1.14, spin: 0, flight: { speed: 52, gravity: 12, radius: 0.16 }, sound: 16,
  },
  {
    id: "minigun", name: "Pocket Minigun", verb: "shredded", summary: "Absurdly small. 1,500 rounds a minute after a short spin-up. Get close.",
    magazine: 150, interval: 60 / 1500, reload: 3, reloadEmpty: 3.2, adsTime: 0.2, sprintOut: 0.14, zoom: 0.88,
    range: 160, falloffStart: 16, falloffEnd: 45, falloffMin: 0.45, damage: { head: 20, chest: 14, stomach: 13, arms: 11, legs: 10 },
    recoil: [[0.0016, 0.0006], [0.0016, -0.0007], [0.0014, 0.0009], [0.0014, -0.0008]], recoilHip: 1.1, recoilCrouch: 0.7, recoilRecover: 10,
    hipSpreadFirst: 0.02, hipSpreadStep: 0.0004, hipSpreadMax: 0.03, moveSpread: 0.006, airSpread: 0.015, adsSpread: 0.011, sway: 0.001,
    speed: 0.89, spin: 0.25, flight: null, sound: 160,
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
    id: "pistol", name: "Pistol", verb: "shot", summary: "The sidearm everyone starts a battle royale with. Quick up close, weak far away.",
    magazine: 12, interval: 0.18, reload: 1.35, reloadEmpty: 1.7, adsTime: 0.14, sprintOut: 0.08, zoom: 0.82,
    range: 90, falloffStart: 22, falloffEnd: 48, falloffMin: 0.55, damage: { head: 68, chest: 26, stomach: 24, arms: 18, legs: 16 },
    recoil: [[0.012, 0.001], [0.013, -0.0014], [0.012, 0.0018], [0.011, -0.001]], recoilHip: 1.2, recoilCrouch: 0.85, recoilRecover: 10,
    hipSpreadFirst: 0.008, hipSpreadStep: 0.004, hipSpreadMax: 0.028, moveSpread: 0.014, airSpread: 0.03, adsSpread: 0.002, sway: 0.0012,
    speed: 1.08, spin: 0, flight: null, sound: 90,
  },
  {
    id: "shotgun", name: "Pump Shotgun", verb: "blew away", summary: "Ten pellets at once. One good hit up close ends it; past a dozen metres it only stings.",
    magazine: 6, interval: 0.82, reload: 2.4, reloadEmpty: 2.8, adsTime: 0.16, sprintOut: 0.1, zoom: 0.86,
    range: 60, falloffStart: 7, falloffEnd: 24, falloffMin: 0.25, damage: { head: 15, chest: 11, stomach: 10, arms: 8, legs: 8 },
    recoil: [[0.03, 0.004], [0.03, -0.005]], recoilHip: 1.15, recoilCrouch: 0.8, recoilRecover: 8,
    hipSpreadFirst: 0.006, hipSpreadStep: 0, hipSpreadMax: 0.006, moveSpread: 0.008, airSpread: 0.02, adsSpread: 0, sway: 0.0012,
    speed: 1.02, spin: 0, flight: null, sound: 170, pellets: { count: 10, cone: 0.044 }, oneByOne: 0.55,
  },
  {
    id: "smg", name: "Submachine Gun", verb: "sprayed", summary: "Fires on the move without drifting much. Rules a room, loses a field.",
    magazine: 32, interval: 60 / 900, reload: 1.5, reloadEmpty: 1.85, adsTime: 0.13, sprintOut: 0.05, zoom: 0.84,
    range: 140, falloffStart: 15, falloffEnd: 42, falloffMin: 0.5, damage: { head: 32, chest: 18, stomach: 17, arms: 14, legs: 13 },
    recoil: [[0.0052, 0.001], [0.0055, -0.0016], [0.005, 0.0022], [0.0046, 0.0012], [0.0042, -0.0024], [0.004, 0.002], [0.004, -0.0018]], recoilHip: 1.05, recoilCrouch: 0.82, recoilRecover: 11,
    hipSpreadFirst: 0.007, hipSpreadStep: 0.0016, hipSpreadMax: 0.022, moveSpread: 0.004, airSpread: 0.018, adsSpread: 0.0035, sway: 0.0011,
    speed: 1.1, spin: 0, flight: null, sound: 120,
  },
  {
    id: "marksman", name: "Marksman Rifle", verb: "picked off", summary: "A short scope and heavy rounds, one after another. Two to the head or three to the body.",
    magazine: 12, interval: 0.23, reload: 2, reloadEmpty: 2.4, adsTime: 0.2, sprintOut: 0.14, zoom: 0.42,
    range: 450, falloffStart: 130, falloffEnd: 260, falloffMin: 0.8, damage: { head: 96, chest: 42, stomach: 39, arms: 31, legs: 28 },
    recoil: [[0.017, 0.002], [0.018, -0.0026], [0.017, 0.003], [0.016, -0.002]], recoilHip: 1.4, recoilCrouch: 0.75, recoilRecover: 8,
    hipSpreadFirst: 0.034, hipSpreadStep: 0.008, hipSpreadMax: 0.056, moveSpread: 0.02, airSpread: 0.045, adsSpread: 0.0004, sway: 0.0015,
    speed: 0.97, spin: 0, flight: null, sound: 220,
  },
  {
    id: "revolver", name: "Hand Cannon", verb: "gunned down", summary: "Six heavy rounds and a kick like a mule. Two to the body if you can hold it still.",
    magazine: 6, interval: 0.42, reload: 2.1, reloadEmpty: 2.3, adsTime: 0.16, sprintOut: 0.08, zoom: 0.76,
    range: 160, falloffStart: 30, falloffEnd: 70, falloffMin: 0.6, damage: { head: 98, chest: 54, stomach: 50, arms: 38, legs: 34 },
    recoil: [[0.034, 0.005], [0.036, -0.006]], recoilHip: 1.2, recoilCrouch: 0.8, recoilRecover: 7,
    hipSpreadFirst: 0.012, hipSpreadStep: 0.01, hipSpreadMax: 0.04, moveSpread: 0.016, airSpread: 0.035, adsSpread: 0.0008, sway: 0.0014,
    speed: 1.06, spin: 0, flight: null, sound: 190,
  },
  {
    id: "launcher", name: "Grenade Launcher", verb: "blew up", summary: "Lobs a grenade that goes off on whatever it touches. Mind your own feet.",
    magazine: 3, interval: 1.05, reload: 3.4, reloadEmpty: 3.6, adsTime: 0.2, sprintOut: 0.16, zoom: 0.85,
    range: 160, falloffStart: 159, falloffEnd: 160, falloffMin: 1, damage: { head: 40, chest: 40, stomach: 40, arms: 30, legs: 30 },
    recoil: [[0.024, 0.003], [0.024, -0.003]], recoilHip: 1.1, recoilCrouch: 0.8, recoilRecover: 7,
    hipSpreadFirst: 0.008, hipSpreadStep: 0, hipSpreadMax: 0.008, moveSpread: 0.008, airSpread: 0.015, adsSpread: 0.001, sway: 0.0012,
    speed: 0.95, spin: 0, flight: { speed: 40, gravity: 14, radius: 0.12 }, sound: 90, blast: { radius: 5.5, damage: 78 }, oneByOne: 0.75,
  },
  ...LATER_WEAPONS,
  ...SNIPER_WEAPONS,
  ...TOOL_WEAPONS,
];
export const WP = { rifle: 0, sniper: 1, bow: 2, tomahawk: 3, minigun: 4, knife: 5, pistol: 6, shotgun: 7, smg: 8, marksman: 9, revolver: 10, launcher: 11,
  lmg: 12, burst: 13, double: 14, crossbow: 15, carbine: 16, lever: 17, machine: 18, rail: 19,
  stars: 20, smoker: 21, blowdart: 22,
  skyglass: 23, sixfoot: 24, desert: 25, slug: 26, whisper: 27, saddle: 28, coil: 29, stitch: 30, quarrel: 31, needle: 32,
  rivet: 33 } as const satisfies Record<WeaponId, number>;
/** Scoped snipers hide the gun behind the glass and throw a glint when they aim. */
export const SCOPED: ReadonlySet<number> = new Set([WP.sniper, WP.skyglass, WP.sixfoot, WP.desert, WP.slug, WP.whisper, WP.saddle, WP.coil, WP.stitch, WP.quarrel, WP.needle]);
/** One round to the chest is enough. */
export const ONE_SHOT: ReadonlySet<number> = new Set([WP.sniper, WP.skyglass, WP.sixfoot]);
/** Kills that no weapon made. Sent where a weapon index would be. */
export const CAUSE = { blast: 101, bolt: 102, dog: 103, roadkill: 104, fuel: 105, sentry: 106, drone: 107, gunship: 108, camera: 109 } as const;
/** Metres. A gun heard less far than this does not mark whoever fires it on anybody's map. */
export const QUIET = 60;
export const RECOIL_DELAY = 0.11;
export const clampWeapon = (a: unknown) => (Number.isInteger(a) && (a as number) >= 0 && (a as number) < WEAPONS.length ? (a as number) : 0);

// ---- Powers: rare, found only in crates that fall out of the sky. Each has its own key

export type PowerId = "pounce" | "flash" | "mega" | "shield";
export interface PowerDef { id: PowerId; name: string; key: string; /** Uses in one crate. */ uses: number; duration: number; summary: string }
export const POWERS: readonly PowerDef[] = [
  { id: "pounce", name: "Boost Jump", key: "F", uses: 3, duration: 0, summary: "Three huge jumps." },
  { id: "flash", name: "Adrenaline", key: "X", uses: 1, duration: 9, summary: "Run 50% faster." },
  { id: "mega", name: "Heavy Rounds", key: "Z", uses: 1, duration: 18, summary: "+25% damage. Bullets bounce." },
  { id: "shield", name: "Shield", key: "G", uses: 1, duration: 21, summary: "+75 health." },
];
/** Distinct colours for HUD icons and the glow around a player using that power. */
export const POWER_COLOR = ["#5ad0ff", "#ffe14a", "#ff7a2e", "#7dff6a"] as const;
export const POWER_HEX = [0x5ad0ff, 0xffe14a, 0xff7a2e, 0x7dff6a] as const;
export const PW = { pounce: 0, flash: 1, mega: 2, shield: 3 } as const satisfies Record<PowerId, number>;
export const POWER = {
  pounceUp: 10.8, pounceForward: 9.5, flashSpeed: 12, flashAccel: 110, flashExit: 9.6,
  megaRadius: 0.03, megaDamage: 1.25, bounces: 1,
  shieldHealth: 75,
  /** Seconds between two boost jumps, and the most uses of one power anybody can carry. */
  pounceGap: 1.2, maxUses: 6,
} as const;

// ---- Items lying around the map

export type ItemKind = "med" | "armor" | WeaponId;
export const ITEMS: Record<ItemKind, { name: string; respawn: number }> = {
  med: { name: "Field kit", respawn: 180 }, armor: { name: "Armour plate", respawn: 180 },
  rifle: { name: "Assault Rifle", respawn: 180 }, sniper: { name: "Bolt-Action Sniper", respawn: 180 }, bow: { name: "Hunting Bow", respawn: 180 },
  tomahawk: { name: "Tomahawks", respawn: 180 }, minigun: { name: "Pocket Minigun", respawn: 180 }, knife: { name: "Knife", respawn: 180 }, pistol: { name: "Pistol", respawn: 180 },
  shotgun: { name: "Pump Shotgun", respawn: 180 }, smg: { name: "Submachine Gun", respawn: 180 }, marksman: { name: "Marksman Rifle", respawn: 180 }, revolver: { name: "Hand Cannon", respawn: 180 }, launcher: { name: "Grenade Launcher", respawn: 180 },
  lmg: { name: "Light Machine Gun", respawn: 180 }, burst: { name: "Burst Rifle", respawn: 180 }, double: { name: "Double Barrel", respawn: 180 }, crossbow: { name: "Crossbow", respawn: 180 },
  carbine: { name: "Silenced Carbine", respawn: 180 }, lever: { name: "Lever-Action", respawn: 180 }, machine: { name: "Machine Pistol", respawn: 180 }, rail: { name: "Charge Rifle", respawn: 180 },
  stars: { name: "Ninja Stars", respawn: 180 }, smoker: { name: "Smoke Machine", respawn: 180 }, blowdart: { name: "Blowgun", respawn: 180 },
  skyglass: { name: "Observatory Glass", respawn: 180 }, sixfoot: { name: "Six-Foot Rifle", respawn: 180 }, desert: { name: "Desert Scope", respawn: 180 }, slug: { name: "Slug Lance", respawn: 180 },
  whisper: { name: "Whisper Needle", respawn: 180 }, saddle: { name: "Saddle Glass", respawn: 180 }, coil: { name: "Coil Eye", respawn: 180 }, stitch: { name: "Stitch Scope", respawn: 180 },
  quarrel: { name: "Quarrel Glass", respawn: 180 }, needle: { name: "Needle Drum", respawn: 180 }, rivet: { name: "Rivet Gun", respawn: 180 },
};
export const ITEM_REACH = 1.7, ARMOR_MAX = 175;
export const isWeaponItem = (k: ItemKind): k is WeaponId => k in WP;
export const weaponOfItem = (k: ItemKind) => (isWeaponItem(k) ? WP[k] : -1);

export const HEALTH = 100;
export const LEG = {
  perHit: 0.5, recoverPerSecond: 0.045, seriousHits: 2, seriousFloor: 0.35,
  speedPenalty: 0.38, accelPenalty: 0.5,
} as const;

export const SOUND = { footstep: 24, sprintStep: 32, crouchStep: 6 } as const;
export const DECAL = { max: 256, life: 40 } as const;

/** Button bits in a command. */
export const BTN = {
  fire: 1, ads: 2, jump: 4, crouch: 8, sprint: 16, tac: 32, reload: 64, pounce: 128,
  flash: 1024, mega: 2048, shield: 4096, use: 8192, swap: 16384,
} as const;
