import type { EnemyKind, Level, MissionEventDef, PickupKind, Plate, Platform, Prop, PropKind, Rect, ThemeId, Wave } from "./types";

function ground(x: number, w: number): Platform {
  return { x, y: 656, w, h: 80, oneWay: false };
}

function slab(x: number, y: number, w: number, oneWay = true): Platform {
  return { x, y, w, h: 16, oneWay };
}

function block(x: number, y: number, w: number, h: number): Platform {
  return { x, y, w, h, oneWay: false };
}

function bounce(x: number, y: number, w: number, power = -1080): Platform {
  return { x, y, w, h: 14, oneWay: false, bounce: power };
}

function mover(x: number, y: number, w: number, ax: number, ay: number, period: number, phase = 0, oneWay = true): Platform {
  return { x, y, w, h: 16, oneWay, moving: { ax, ay, period, phase }, ox: x, oy: y };
}

function spikes(x: number, w: number, y = 704): Rect {
  return { x, y, w, h: 16 };
}

function foe(kind: EnemyKind, x: number, y: number, target = false) {
  return { kind, x, y, target };
}

function item(kind: PickupKind, x: number, y: number) {
  return { kind, x, y };
}

function prop(kind: PropKind, x: number, y: number, w: number, h: number): Prop {
  return { kind, x, y, w, h };
}

/** Co-op pressure plate (must be held with its partner plate). */
function plate(x: number, y: number, w: number, group: number): Plate {
  return { x, y, w, h: 8, group };
}

/** Shutter that stays solid until its plate group is held simultaneously. */
function gate(x: number, y: number, w: number, h: number, group: number): Platform {
  return { x, y, w, h, oneWay: false, gateGroup: group };
}

function pack(
  theme: ThemeId,
  width: number,
  platforms: Platform[],
  extra: {
    height?: number;
    spikes?: Rect[];
    props?: Prop[];
    foes?: { kind: EnemyKind; x: number; y: number; target?: boolean }[];
    pickups?: { kind: PickupKind; x: number; y: number }[];
    exit: Rect;
    spawn?: { x: number; y: number };
    waves?: Wave[];
    events?: MissionEventDef[];
    plates?: Plate[];
    gates?: Platform[];
    hostages?: { x: number; y: number }[];
    core?: Rect & { hp: number };
  },
): Level {
  return {
    width,
    height: extra.height ?? 720,
    theme,
    platforms,
    spikes: extra.spikes ?? [],
    props: extra.props ?? [],
    enemySpawns: extra.foes ?? [],
    pickups: extra.pickups ?? [],
    exit: extra.exit,
    spawn: extra.spawn ?? { x: 80, y: 500 },
    waves: extra.waves,
    events: extra.events,
    plates: extra.plates,
    gates: extra.gates,
    hostages: extra.hostages,
    core: extra.core,
  };
}

/** 01 — short street. Teach run, jump, shoot, door. */
export function levelAlley(): Level {
  return pack("city", 2480, [
    ground(0, 1680),
    block(480, 600, 96, 56),
    slab(780, 540, 150),
    slab(980, 430, 130),
    block(1280, 608, 40, 48),
    block(1480, 580, 28, 76),
    slab(1720, 540, 110),
    slab(1880, 450, 100),
    ground(2040, 440),
  ], {
    spikes: [spikes(1680, 360)],
    props: [
      prop("lamp", 220, 560, 10, 96),
      prop("lamp", 860, 560, 10, 96),
      prop("lamp", 1520, 560, 10, 96),
      prop("crate", 360, 624, 36, 32),
      prop("crate", 2140, 624, 40, 32),
      prop("rail", 780, 540, 150, 8),
    ],
    foes: [
      foe("walker", 400, 600),
      foe("walker", 920, 600),
      foe("shooter", 1020, 380),
      foe("walker", 1420, 600),
      foe("jumper", 1760, 490),
    ],
    pickups: [item("health", 1000, 392)],
    exit: { x: 2320, y: 560, w: 56, h: 96 },
    // A drone drops in over the spike run once you're committed past it.
    events: [
      { atX: 1240, delay: 0.4, spawn: [foe("drone", 1240, 160)], shout: "AMBUSH" },
      // BACK ALLEY — rear ambush from the mouth of the alley
      { atX: 700, delay: 0.3, spawn: [foe("walker", 140, 600), foe("walker", 560, 600)], shout: "BACK ALLEY" },
    ],
  });
}

/** 02 — enclosed yard. Clear every hostile. Shooters on balconies. */
export function levelCourtyard(): Level {
  return pack("city", 2080, [
    ground(0, 2080),
    block(0, 260, 48, 396),
    block(2032, 260, 48, 396),
    slab(48, 400, 340),
    block(48, 416, 22, 240),
    slab(1692, 400, 340),
    block(2010, 416, 22, 240),
    slab(620, 500, 840),
    slab(780, 360, 520),
    block(340, 600, 36, 56),
    block(980, 608, 52, 48),
    block(1540, 600, 36, 56),
    block(1180, 320, 28, 40),
  ], {
    props: [
      prop("lamp", 200, 560, 10, 96),
      prop("lamp", 1880, 560, 10, 96),
      prop("banner", 1000, 280, 18, 70),
      prop("crate", 500, 624, 40, 32),
      prop("crate", 1400, 624, 36, 32),
      prop("window", 80, 300, 40, 48),
      prop("window", 1960, 300, 40, 48),
      prop("rail", 48, 400, 340, 8),
      prop("rail", 1692, 400, 340, 8),
    ],
    foes: [
      foe("walker", 260, 600),
      foe("walker", 720, 600),
      foe("walker", 1280, 600),
      foe("walker", 1680, 600),
      foe("shooter", 180, 350),
      foe("shooter", 1840, 350),
      foe("shooter", 980, 310),
      foe("jumper", 900, 450),
      foe("turret", 1180, 600),
    ],
    pickups: [item("health", 1000, 322)],
    exit: { x: 1920, y: 560, w: 56, h: 96 },
    // Halfway across the yard, runners pour in from the far gate.
    events: [
      { atX: 1000, delay: 0.5, spawn: [foe("jumper", 1700, 560), foe("walker", 1980, 600)], shout: "BACKUP" },
      // BALCONY — balcony shooter drops in with a floor walker
      { atX: 500, delay: 0.4, spawn: [foe("shooter", 200, 350), foe("walker", 400, 600)], shout: "BALCONY" },
      // ROSTER'S END — door rush from both balconies
      { onExitOpen: true, spawn: [foe("jumper", 300, 450), foe("jumper", 1700, 450)], shout: "ROSTER'S END" },
    ],
  });
}

/** 03 — spike pits, movers, a bounce. Platforming first. */
export function levelGaps(): Level {
  return pack("yard", 4120, [
    ground(0, 520),
    slab(560, 540, 90),
    slab(700, 430, 90),
    ground(880, 300),
    block(1040, 576, 32, 80),
    mover(1280, 500, 110, 160, 0, 3.4),
    slab(1620, 400, 90),
    ground(1760, 260),
    bounce(2140, 600, 72),
    slab(2320, 430, 90),
    slab(2480, 320, 90),
    ground(2660, 220),
    slab(2680, 500, 160),
    slab(2920, 540, 80),
    slab(3060, 430, 80),
    slab(3200, 330, 90),
    mover(3380, 400, 90, 0, 90, 2.8),
    slab(3540, 500, 100),
    ground(3680, 440),
    block(3920, 576, 36, 80),
  ], {
    spikes: [
      spikes(520, 360),
      spikes(1180, 580),
      spikes(2020, 640),
      spikes(2880, 800),
    ],
    props: [
      prop("tank", 200, 596, 70, 60),
      prop("antenna", 980, 500, 8, 156),
      prop("antenna", 2740, 420, 8, 80),
      prop("crate", 180, 624, 36, 32),
      prop("vent", 1900, 616, 48, 40),
    ],
    foes: [
      foe("walker", 300, 600),
      foe("shooter", 1080, 520),
      foe("jumper", 720, 380),
      foe("jumper", 1640, 350),
      foe("drone", 2140, 280),
      foe("shooter", 2740, 450),
      foe("jumper", 3080, 380),
      foe("walker", 3800, 600),
    ],
    pickups: [
      item("health", 1780, 616),
      item("health", 3220, 292),
    ],
    events: [
      // PITFALL — first pit crossing; a drone and a jumper drop in over the gap
      { atX: 560, delay: 0.3, spawn: [foe("drone", 700, 280), foe("jumper", 900, 380)], shout: "PITFALL" },
      // CROSSFIRE — pincer across the bounce-pad stretch, one shooter behind and one ahead
      { atX: 2100, delay: 0.6, spawn: [foe("shooter", 1760, 450), foe("shooter", 2680, 450)], shout: "CROSSFIRE" },
      // LAST LEAP — door rush on the final ledge
      { onExitOpen: true, spawn: [foe("jumper", 3700, 380), foe("walker", 3900, 600)], shout: "LAST LEAP" },
    ],
    exit: { x: 3980, y: 560, w: 56, h: 96 },
  });
}

/** 04 — stacked warehouse shelves. Five intel caches. */
export function levelArchive(): Level {
  return pack("archive", 2680, [
    ground(0, 2680),
    block(0, 180, 36, 476),
    block(2644, 180, 36, 476),
    slab(36, 540, 200),
    slab(36, 420, 180),
    slab(36, 300, 200),
    slab(360, 520, 280),
    slab(520, 400, 220),
    slab(360, 280, 200),
    slab(700, 240, 160),
    block(860, 240, 28, 300),
    slab(980, 500, 260),
    slab(1280, 400, 240),
    slab(1560, 300, 200),
    slab(1840, 420, 220),
    slab(2100, 300, 220),
    slab(2320, 500, 200),
    block(1180, 600, 40, 56),
    block(1720, 608, 36, 48),
    bounce(1480, 640, 64),
  ], {
    props: [
      prop("window", 80, 200, 36, 44),
      prop("window", 160, 200, 36, 44),
      prop("window", 2480, 200, 36, 44),
      prop("crate", 300, 624, 40, 32),
      prop("crate", 340, 592, 28, 32),
      prop("crate", 2000, 624, 36, 32),
      prop("rail", 36, 540, 200, 8),
      prop("rail", 36, 420, 180, 8),
      prop("rail", 36, 300, 200, 8),
    ],
    foes: [
      foe("walker", 480, 600),
      foe("walker", 1400, 600),
      foe("shooter", 560, 350),
      foe("shooter", 1320, 350),
      foe("shooter", 2140, 250),
      foe("jumper", 1000, 450),
      foe("turret", 2320, 600),
    ],
    pickups: [
      item("intel", 80, 262),
      item("intel", 420, 242),
      item("intel", 740, 202),
      item("intel", 1600, 262),
      item("intel", 2160, 262),
      item("health", 1860, 382),
    ],
    // First cache trips the alarm; opening the door draws a drone to it.
    events: [
      { afterIntel: 1, delay: 0.8, spawn: [foe("walker", 300, 600), foe("walker", 2360, 600)], shout: "LOCKDOWN" },
      { onExitOpen: true, spawn: [foe("drone", 2440, 260)], shout: "THEY KNOW" },
      // STACKS BURN — mid-haul lockdown over the aisles
      { afterIntel: 3, delay: 0.7, spawn: [foe("drone", 1300, 300), foe("shooter", 1800, 350)], shout: "STACKS BURN" },
      // HEAD CLERK — full-haul guard on the floor
      { afterIntel: 5, delay: 1.0, spawn: [foe("brute", 1400, 600), foe("walker", 400, 600)], shout: "HEAD CLERK" },
    ],
    exit: { x: 2500, y: 560, w: 56, h: 96 },
  });
}

/** 05 — compact roof arena. Survive waves, then the hatch opens. */
export function levelWatch(): Level {
  return pack("roof", 1560, [
    ground(0, 1560),
    block(0, 340, 40, 316),
    block(1520, 340, 40, 316),
    slab(40, 430, 240),
    slab(1280, 430, 240),
    slab(520, 510, 520),
    block(700, 576, 110, 80),
    block(280, 608, 40, 48),
    block(1240, 608, 40, 48),
  ], {
    props: [
      prop("antenna", 180, 280, 8, 150),
      prop("antenna", 1360, 250, 8, 180),
      prop("tank", 620, 456, 64, 54),
      prop("vent", 980, 470, 50, 40),
      prop("crate", 420, 624, 36, 32),
      prop("crate", 1100, 624, 36, 32),
      prop("rail", 40, 430, 240, 8),
      prop("rail", 1280, 430, 240, 8),
    ],
    foes: [],
    pickups: [item("health", 760, 470), item("health", 80, 392)],
    events: [
      // ROOF RATS — air cover drops in when you push the right flank
      { atX: 1300, delay: 0.5, spawn: [foe("drone", 400, 240), foe("drone", 1200, 240)], shout: "ROOF RATS" },
      // HATCH RUSH — hatch rush when the clock dies
      { onExitOpen: true, spawn: [foe("brute", 1400, 560), foe("walker", 80, 600)], shout: "HATCH RUSH" },
    ],
    exit: { x: 1420, y: 560, w: 56, h: 96 },
    spawn: { x: 760, y: 430 },
    waves: [
      { at: 0.4, foes: [foe("walker", 80, 600), foe("walker", 1400, 600)] },
      { at: 8, foes: [foe("walker", 80, 600), foe("shooter", 1400, 380)] },
      { at: 16, foes: [foe("jumper", 200, 380), foe("walker", 1400, 600), foe("walker", 80, 600)] },
      { at: 24, foes: [foe("shooter", 80, 380), foe("shooter", 1400, 380)] },
      { at: 32, foes: [foe("jumper", 200, 380), foe("jumper", 1280, 380), foe("walker", 80, 600)] },
      { at: 40, foes: [foe("brute", 1400, 560), foe("walker", 80, 600)] },
    ],
  });
}

/** 06 — sewer pipes, acid, drones, bounce. */
export function levelPipes(): Level {
  return pack("sewer", 3560, [
    ground(0, 620),
    block(180, 0, 720, 300),
    block(420, 300, 22, 70),
    block(620, 300, 22, 110),
    bounce(760, 600, 70),
    slab(920, 500, 110),
    ground(1080, 520),
    block(1080, 0, 560, 310),
    block(1220, 310, 20, 90),
    block(1420, 310, 20, 130),
    block(1580, 310, 20, 70),
    mover(1720, 490, 100, 150, 0, 3.1),
    slab(2040, 400, 90),
    ground(2180, 420),
    block(2180, 0, 40, 220),
    slab(2420, 520, 140),
    slab(2620, 400, 130),
    slab(2820, 300, 140),
    bounce(2480, 640, 64),
    ground(3040, 520),
    block(3280, 520, 36, 136),
  ], {
    spikes: [spikes(620, 460), spikes(1600, 580), spikes(2600, 440)],
    props: [
      prop("pipe", 240, 300, 80, 18),
      prop("pipe", 520, 300, 120, 18),
      prop("pipe", 1180, 310, 90, 16),
      prop("pipe", 1480, 310, 70, 16),
      prop("vent", 200, 616, 48, 40),
      prop("vent", 2300, 616, 48, 40),
      prop("crate", 120, 624, 36, 32),
    ],
    foes: [
      foe("walker", 360, 600),
      foe("jumper", 940, 450),
      foe("walker", 1300, 600),
      foe("drone", 1500, 360),
      foe("drone", 1900, 300),
      foe("shooter", 2460, 470),
      foe("jumper", 2640, 350),
      foe("turret", 3100, 600),
      foe("walker", 3360, 600),
    ],
    pickups: [
      item("health", 940, 462),
      item("health", 2840, 262),
    ],
    exit: { x: 3420, y: 560, w: 56, h: 96 },
    // A drone sweeps the dark stretch once you're deep in the line.
    events: [
      { atX: 1800, delay: 0.5, spawn: [foe("drone", 2100, 240)], shout: "DARK ONE" },
      // LOW WATER — pipe ambush in the low run
      { atX: 900, delay: 0.4, spawn: [foe("jumper", 1000, 450), foe("walker", 700, 600)], shout: "LOW WATER" },
      // OUTFLOW — grate rush at the outlet
      { onExitOpen: true, spawn: [foe("drone", 3200, 260), foe("shooter", 3100, 470)], shout: "OUTFLOW" },
    ],
  });
}

/** 07 — piers over black water. Bounce the gaps, drones overhead. */
export function levelDocks(): Level {
  return pack("docks", 3720, [
    ground(0, 520),
    block(280, 600, 48, 56),
    slab(360, 520, 140),
    ground(980, 420),
    block(1120, 576, 36, 80),
    slab(1280, 500, 160),
    bounce(640, 600, 70),
    slab(780, 470, 100),
    mover(1520, 480, 110, 150, 0, 3.2),
    slab(1840, 400, 100),
    bounce(2020, 600, 70),
    slab(2180, 460, 90),
    ground(2360, 380),
    slab(2480, 520, 180),
    block(2680, 600, 40, 56),
    slab(2920, 500, 90),
    bounce(3080, 600, 64),
    slab(3220, 430, 90),
    ground(3380, 340),
    block(3520, 576, 32, 80),
  ], {
    spikes: [
      spikes(520, 460),
      spikes(1400, 960),
      spikes(2740, 640),
    ],
    props: [
      prop("crate", 160, 624, 40, 32),
      prop("crate", 200, 592, 32, 32),
      prop("crate", 2500, 624, 36, 32),
      prop("tank", 1200, 596, 70, 60),
      prop("lamp", 140, 560, 10, 96),
      prop("lamp", 2500, 560, 10, 96),
      prop("antenna", 2600, 480, 8, 80),
      prop("vent", 3440, 616, 48, 40),
    ],
    foes: [
      foe("walker", 220, 600),
      foe("jumper", 800, 420),
      foe("shooter", 1320, 450),
      foe("drone", 1680, 300),
      foe("drone", 2100, 280),
      foe("walker", 2500, 600),
      foe("jumper", 2940, 450),
      foe("shooter", 2500, 470),
      foe("turret", 3480, 600),
      foe("walker", 3600, 600),
    ],
    pickups: [
      item("health", 800, 432),
      item("health", 2500, 482),
    ],
    events: [
      // TIDE IN — drone pair sweeps the open-water gap
      { atX: 1000, delay: 0.5, spawn: [foe("drone", 1200, 260), foe("drone", 800, 240)], shout: "TIDE IN" },
      // HARBOURMASTER — heavy roadblock on the far pier
      { atX: 2400, delay: 0.7, spawn: [foe("brute", 2600, 600), foe("walker", 2500, 600)], shout: "HARBOURMASTER" },
      // HIGH WATER — exit rush from the warehouse roofline
      { onExitOpen: true, delay: 0.4, spawn: [foe("jumper", 3300, 430), foe("shooter", 3500, 470)], shout: "HIGH WATER" },
    ],
    exit: { x: 3580, y: 560, w: 56, h: 96 },
  });
}

/** 08 — subway platform. Waves from both tunnels. */
export function levelMetro(): Level {
  return pack("metro", 1760, [
    ground(0, 1760),
    block(0, 200, 48, 456),
    block(1712, 200, 48, 456),
    block(0, 0, 1760, 160),
    slab(48, 420, 280),
    slab(1432, 420, 280),
    slab(560, 500, 640),
    block(420, 560, 36, 96),
    block(1304, 560, 36, 96),
    block(840, 608, 80, 48),
    block(200, 608, 48, 48),
    block(1512, 608, 48, 48),
  ], {
    props: [
      prop("lamp", 300, 560, 10, 96),
      prop("lamp", 1450, 560, 10, 96),
      prop("crate", 500, 624, 36, 32),
      prop("crate", 1220, 624, 36, 32),
      prop("vent", 860, 568, 50, 40),
      prop("rail", 48, 420, 280, 8),
      prop("rail", 1432, 420, 280, 8),
      prop("pipe", 200, 160, 180, 16),
      prop("pipe", 1380, 160, 180, 16),
    ],
    foes: [],
    pickups: [item("health", 860, 462), item("health", 80, 382)],
    exit: { x: 1600, y: 560, w: 56, h: 96 },
    spawn: { x: 860, y: 430 },
    waves: [
      { at: 0.5, foes: [foe("walker", 80, 600), foe("walker", 1600, 600)] },
      { at: 7, foes: [foe("shooter", 120, 370), foe("walker", 1600, 600)] },
      { at: 14, foes: [foe("jumper", 200, 370), foe("jumper", 1480, 370), foe("walker", 80, 600)] },
      { at: 22, foes: [foe("shooter", 120, 370), foe("shooter", 1560, 370), foe("walker", 1600, 600)] },
      { at: 30, foes: [foe("drone", 400, 280), foe("drone", 1300, 280), foe("walker", 80, 600)] },
      { at: 38, foes: [foe("brute", 1600, 560), foe("jumper", 200, 370)] },
      // The bell of the open door brings one last scramble.
    ],
    events: [{ onExitOpen: true, delay: 0.6, spawn: [foe("walker", 100, 600), foe("jumper", 1500, 560)], shout: "LAST RUSH" }],
  });
}

/** 09 — approach, wall, inner yard, throne. Hunt the brute. */
export function levelKeep(): Level {
  return pack("keep", 3180, [
    ground(0, 780),
    block(520, 560, 40, 96),
    block(720, 360, 64, 296),
    slab(560, 360, 224),
    ground(784, 860),
    slab(900, 520, 220),
    slab(1180, 400, 240),
    block(1480, 520, 40, 136),
    slab(1540, 500, 160),
    ground(1644, 1536),
    block(1880, 480, 32, 176),
    slab(2040, 400, 320),
    block(2040, 416, 24, 240),
    block(2336, 416, 24, 240),
    block(2480, 560, 48, 96),
    slab(2580, 480, 160),
    block(2900, 520, 36, 136),
  ], {
    props: [
      prop("banner", 740, 280, 20, 80),
      prop("banner", 2100, 280, 20, 90),
      prop("banner", 2260, 280, 20, 90),
      prop("lamp", 200, 560, 10, 96),
      prop("lamp", 1000, 560, 10, 96),
      prop("lamp", 1760, 560, 10, 96),
      prop("crate", 300, 624, 40, 32),
      prop("rail", 560, 360, 224, 8),
      prop("rail", 2040, 400, 320, 8),
    ],
    foes: [
      foe("walker", 360, 600),
      foe("shooter", 640, 310),
      foe("walker", 960, 600),
      foe("jumper", 1220, 350),
      foe("turret", 1500, 470),
      foe("walker", 1720, 600),
      foe("shooter", 2140, 350),
      foe("shooter", 2280, 350),
      foe("brute", 2160, 330, true),
      foe("walker", 2700, 600),
    ],
    pickups: [
      item("health", 1220, 362),
      item("health", 2580, 442),
    ],
    events: [
      // INNER COURT — inner-yard patrol cuts across the approach
      { atX: 900, delay: 0.4, spawn: [foe("walker", 1100, 600), foe("jumper", 1300, 350)], shout: "INNER COURT" },
      // SECOND MARK — a second marked brute steps out with air cover
      { atX: 1800, delay: 0.8, spawn: [foe("brute", 2000, 600, true), foe("drone", 1900, 300)], shout: "SECOND MARK" },
      // KING'S DUE — exit rush after the mark falls
      { onExitOpen: true, spawn: [foe("sniper", 2700, 500), foe("walker", 2800, 600)], shout: "KING'S DUE" },
    ],
    exit: { x: 3020, y: 560, w: 56, h: 96 },
  });
}

/** 10 — nave, lofts, bell. Four caches. */
export function levelChapel(): Level {
  return pack("chapel", 2480, [
    ground(0, 2480),
    block(0, 120, 40, 536),
    block(2440, 120, 40, 536),
    // pews
    block(280, 616, 120, 40),
    block(480, 616, 120, 40),
    block(680, 616, 120, 40),
    block(1680, 616, 120, 40),
    block(1880, 616, 120, 40),
    // left loft
    slab(40, 500, 280),
    slab(40, 360, 240),
    slab(40, 230, 220),
    block(40, 246, 20, 254),
    // right loft / bell
    slab(2160, 500, 280),
    slab(2200, 360, 240),
    slab(2220, 230, 220),
    block(2420, 246, 20, 254),
    // altar
    block(1120, 560, 240, 96),
    slab(1080, 400, 320),
    block(1180, 416, 28, 144),
    block(1372, 416, 28, 144),
    bounce(980, 640, 64),
    bounce(1440, 640, 64),
  ], {
    props: [
      prop("banner", 1160, 280, 18, 90),
      prop("banner", 1320, 280, 18, 90),
      prop("window", 80, 140, 48, 70),
      prop("window", 180, 140, 48, 70),
      prop("window", 2260, 140, 48, 70),
      prop("window", 2360, 140, 48, 70),
      prop("lamp", 400, 560, 10, 96),
      prop("lamp", 2000, 560, 10, 96),
      prop("rail", 40, 500, 280, 8),
      prop("rail", 2160, 500, 280, 8),
      prop("crate", 860, 624, 36, 32),
    ],
    foes: [
      foe("walker", 360, 560),
      foe("walker", 720, 600),
      foe("walker", 1760, 560),
      foe("shooter", 120, 450),
      foe("shooter", 2280, 450),
      foe("shooter", 120, 310),
      foe("shooter", 2280, 310),
      foe("jumper", 1100, 350),
      foe("turret", 1220, 510),
    ],
    pickups: [
      item("intel", 80, 192),
      item("intel", 2280, 192),
      item("intel", 1200, 362),
      item("intel", 80, 322),
      item("health", 1320, 362),
    ],
    exit: { x: 2320, y: 560, w: 56, h: 96 },
    // Half the haul gone and the choir answers.
    events: [
      { afterIntel: 2, delay: 1, spawn: [foe("jumper", 1900, 350), foe("shooter", 2320, 450)], shout: "CHOIR'S UP" },
      // HIGH MASS — final-cache altar guard
      { afterIntel: 4, delay: 1.0, spawn: [foe("brute", 1200, 560), foe("shooter", 200, 450)], shout: "HIGH MASS" },
      // LAST RITES — vestry rush from the loft
      { onExitOpen: true, spawn: [foe("sniper", 1200, 350), foe("jumper", 900, 350)], shout: "LAST RITES" },
    ],
  });
}

/** 11 — vertical climb. Hunt the mark at the crown. */
export function levelSpire(): Level {
  return pack("spire", 1560, [
    ground(0, 1560),
    block(0, 80, 36, 576),
    block(1524, 80, 36, 576),
    slab(36, 540, 220),
    slab(360, 430, 200),
    slab(36, 320, 220),
    slab(360, 210, 240),
    bounce(700, 600, 70),
    slab(820, 500, 160),
    mover(1040, 400, 90, 0, 80, 2.6),
    slab(1180, 300, 160),
    slab(980, 190, 180),
    slab(1240, 120, 250),
    block(1240, 136, 22, 80),
    slab(36, 120, 200),
    block(280, 608, 40, 48),
    block(620, 608, 36, 48),
  ], {
    props: [
      prop("antenna", 180, 80, 8, 40),
      prop("antenna", 1400, 40, 8, 80),
      prop("banner", 1280, 40, 16, 70),
      prop("crate", 120, 624, 36, 32),
      prop("crate", 500, 624, 32, 32),
      prop("window", 80, 360, 36, 48),
      prop("window", 80, 240, 36, 48),
      prop("rail", 36, 540, 220, 8),
      prop("rail", 1240, 120, 250, 8),
    ],
    foes: [
      foe("walker", 200, 600),
      foe("jumper", 400, 380),
      foe("shooter", 80, 270),
      foe("drone", 700, 280),
      foe("drone", 1000, 240),
      foe("shooter", 1220, 250),
      foe("jumper", 860, 450),
      foe("brute", 1320, 70, true),
    ],
    pickups: [
      item("health", 80, 282),
      item("health", 1000, 152),
    ],
    events: [
      // VERTIGO — mid-climb drop-in from the shaft
      { atX: 400, delay: 0.3, spawn: [foe("jumper", 500, 380), foe("drone", 700, 280)], shout: "VERTIGO" },
      // CROWN WATCH — crown approach covered from above
      { atX: 900, delay: 0.5, spawn: [foe("shooter", 1200, 250), foe("drone", 1000, 240)], shout: "CROWN WATCH" },
      // LAST ASCENT — pincer at the crown door
      { onExitOpen: true, spawn: [foe("jumper", 1300, 380), foe("walker", 200, 600)], shout: "LAST ASCENT" },
    ],
    exit: { x: 1400, y: 24, w: 56, h: 96 },
    spawn: { x: 80, y: 500 },
  });
}

/** 12 — long gauntlet. Street, pits, yard, towers, keep. Three intel. */
export function levelLast(): Level {
  return pack("rain", 5600, [
    ground(0, 900),
    slab(280, 540, 160),
    slab(520, 430, 140),
    block(760, 576, 36, 80),
    slab(980, 520, 120),
    slab(1140, 410, 110),
    slab(1280, 520, 120),
    ground(1440, 820),
    block(1640, 560, 28, 96),
    slab(1720, 500, 220),
    slab(1980, 390, 180),
    block(2200, 600, 40, 56),
    slab(2320, 540, 90),
    slab(2460, 430, 90),
    mover(2620, 360, 100, 0, 70, 2.6),
    ground(2840, 240),
    slab(2860, 500, 180),
    bounce(3120, 600, 70),
    slab(3280, 430, 90),
    slab(3440, 330, 100),
    slab(3600, 430, 90),
    slab(3760, 540, 110),
    ground(3920, 1680),
    slab(4080, 520, 200),
    slab(4340, 400, 240),
    slab(4640, 300, 180),
    block(4880, 560, 48, 96),
    slab(4960, 480, 160),
    block(5280, 520, 40, 136),
  ], {
    spikes: [
      spikes(900, 540),
      spikes(2260, 580),
      spikes(3080, 840),
    ],
    props: [
      prop("lamp", 160, 560, 10, 96),
      prop("lamp", 640, 560, 10, 96),
      prop("lamp", 1800, 560, 10, 96),
      prop("lamp", 2920, 560, 10, 96),
      prop("lamp", 4200, 560, 10, 96),
      prop("antenna", 2900, 420, 8, 80),
      prop("banner", 4400, 280, 18, 80),
      prop("crate", 400, 624, 36, 32),
      prop("crate", 1560, 624, 40, 32),
      prop("crate", 4100, 624, 36, 32),
    ],
    foes: [
      foe("walker", 420, 600),
      foe("walker", 700, 600),
      foe("jumper", 1160, 360),
      foe("walker", 1560, 600),
      foe("shooter", 1820, 450),
      foe("shooter", 2040, 340),
      foe("jumper", 2480, 380),
      foe("drone", 2680, 240),
      foe("shooter", 2920, 450),
      foe("jumper", 3460, 280),
      foe("shooter", 3780, 490),
      foe("walker", 4040, 600),
      foe("shooter", 4420, 350),
      foe("jumper", 4560, 600),
      foe("turret", 4900, 510),
      foe("brute", 5080, 430),
      foe("walker", 5400, 600),
    ],
    pickups: [
      item("intel", 540, 392),
      item("intel", 2880, 462),
      item("intel", 4680, 262),
      item("health", 1760, 462),
      item("health", 3460, 292),
      item("health", 4980, 442),
    ],
    exit: { x: 5460, y: 560, w: 56, h: 96 },
    // The gauntlet reacts once most of the paper is yours.
    events: [
      { afterIntel: 2, delay: 0.8, spawn: [foe("drone", 4400, 200), foe("walker", 3960, 600)], shout: "ON YOU" },
      // RAIN CHECK — final-cache escort in the rain
      { afterIntel: 3, delay: 0.8, spawn: [foe("brute", 5000, 430), foe("drone", 5200, 240)], shout: "RAIN CHECK" },
      // FINAL BELL — last-door guard on the far ledge
      { onExitOpen: true, spawn: [foe("sniper", 5300, 500), foe("walker", 5400, 600)], shout: "FINAL BELL" },
    ],
  });
}

/** 13 — epilogue. Burned district, sniper perches. Clear the remnants. */
export function levelAsh(): Level {
  return pack("ash", 3160, [
    ground(0, 780),
    slab(240, 540, 140),
    block(520, 470, 40, 186),
    slab(560, 440, 200),
    ground(780, 560),
    block(880, 560, 36, 96),
    slab(1020, 500, 180),
    slab(1300, 400, 160),
    block(1320, 416, 28, 240),
    ground(1340, 620),
    slab(1500, 520, 160),
    slab(1760, 420, 160),
    slab(2020, 320, 180),
    bounce(2260, 600, 70),
    slab(2420, 460, 120),
    slab(2620, 360, 140),
    ground(2760, 400),
    block(2980, 576, 36, 80),
  ], {
    spikes: [spikes(780, 560), spikes(2340, 420)],
    props: [
      prop("lamp", 160, 560, 10, 96),
      prop("lamp", 1560, 560, 10, 96),
      prop("lamp", 2860, 560, 10, 96),
      prop("antenna", 700, 460, 8, 110),
      prop("antenna", 2560, 260, 8, 100),
      prop("crate", 320, 624, 40, 32),
      prop("crate", 1600, 624, 36, 32),
      prop("tank", 1960, 596, 70, 60),
      prop("rail", 560, 440, 200, 8),
      prop("rail", 2020, 320, 180, 8),
      prop("vent", 2800, 616, 48, 40),
    ],
    foes: [
      foe("walker", 300, 600),
      foe("walker", 900, 600),
      foe("jumper", 1080, 450),
      foe("sniper", 620, 396),
      foe("sniper", 1360, 356),
      foe("sniper", 2080, 276),
      foe("shooter", 1800, 370),
      foe("drone", 2300, 260),
      foe("walker", 2860, 600),
    ],
    pickups: [
      item("health", 1060, 452),
      item("health", 2060, 272),
    ],
    exit: { x: 3040, y: 560, w: 56, h: 96 },
    // Killing the first sniper pulls the survivors off their perches.
    events: [
      { atX: 1500, delay: 0.6, spawn: [foe("jumper", 1700, 500), foe("walker", 1980, 600)], shout: "REMNANTS" },
      { onExitOpen: true, spawn: [foe("sniper", 2800, 500)], shout: "LAST EYE" },
    ],
  });
}
/** 14 — AFTERBURN I. Foundry deck. Teaches plate carriers and armor cans. */
export function levelSecondShift(): Level {
  return pack("foundry", 3000, [
    ground(0, 940),
    block(620, 540, 36, 116),
    slab(660, 500, 150),
    slab(820, 410, 130),
    slab(950, 535, 130),
    slab(1100, 440, 160),
    ground(1180, 1080),
    slab(1700, 520, 120),
    block(2260, 560, 40, 96),
    block(2300, 460, 40, 100),
    block(2340, 360, 40, 100),
    slab(2400, 300, 120),
    slab(2620, 420, 220),
  ], {
    spikes: [spikes(940, 240)],
    props: [
      prop("lamp", 140, 560, 10, 96),
      prop("lamp", 1320, 560, 10, 96),
      prop("lamp", 2260, 560, 10, 96),
      prop("tank", 420, 596, 70, 60),
      prop("pipe", 900, 616, 90, 26),
      prop("crate", 1520, 624, 40, 32),
      prop("crate", 2020, 624, 36, 32),
      prop("vent", 280, 616, 48, 40),
      prop("antenna", 2560, 350, 8, 70),
    ],
    foes: [
      foe("walker", 320, 600),
      foe("shield", 480, 600),
      foe("gunner", 700, 456),
      foe("walker", 1280, 600),
      foe("shield", 1500, 600),
      foe("gunner", 1740, 476),
      foe("shield", 2050, 600),
      foe("turret", 2460, 256),
    ],
    pickups: [
      item("armor", 300, 624),
      item("health", 1320, 624),
      item("overdrive", 1720, 480),
      item("armor", 2100, 624),
      item("health", 2660, 380),
    ],
    exit: { x: 2700, y: 324, w: 56, h: 96 },
    // The floor gets rowdy once you've committed past the first climb.
    events: [
      { atX: 1300, delay: 0.4, spawn: [foe("drone", 1420, 200), foe("walker", 1960, 600)], shout: "HOT FLOOR" },
      // FURNACE CREW — furnace crew holds the far gate approach
      { atX: 2200, delay: 0.5, spawn: [foe("shield", 2400, 600), foe("drone", 2600, 240)], shout: "FURNACE CREW" },
      // OVERTIME — gate rush when the shift ends
      { onExitOpen: true, spawn: [foe("brute", 2200, 600), foe("walker", 2050, 600)], shout: "OVERTIME" },
    ],
  });
}

/** 15 — AFTERBURN II. Conveyor hall. Clear the whole line. */
export function levelRustLine(): Level {
  return pack("foundry", 3400, [
    ground(0, 2400),
    slab(300, 600, 140),
    slab(480, 520, 150),
    slab(670, 440, 170),
    slab(880, 520, 150),
    slab(1070, 600, 170),
    slab(1350, 560, 150),
    slab(1560, 470, 170),
    slab(1770, 580, 140),
    bounce(1980, 640, 70),
    slab(2120, 400, 220),
    mover(2420, 560, 110, 130, 0, 2.8, 0.5),
    ground(2960, 440),
    block(3060, 560, 40, 96),
    block(3100, 460, 40, 100),
    slab(3160, 400, 200),
  ], {
    spikes: [spikes(2400, 560)],
    props: [
      prop("lamp", 120, 560, 10, 96),
      prop("lamp", 1960, 560, 10, 96),
      prop("antenna", 2140, 330, 8, 70),
      prop("tank", 1520, 596, 70, 60),
      prop("pipe", 486, 556, 86, 24),
      prop("crate", 980, 624, 36, 32),
      prop("crate", 2480, 624, 40, 32),
      prop("vent", 1840, 616, 48, 40),
    ],
    foes: [
      foe("walker", 200, 600),
      foe("shield", 420, 600),
      foe("gunner", 700, 394),
      foe("jumper", 980, 470),
      foe("walker", 1000, 600),
      foe("drone", 1100, 200),
      foe("shield", 1280, 600),
      foe("gunner", 1710, 426),
      foe("shield", 1920, 600),
      foe("turret", 2160, 356),
      foe("brute", 2240, 600),
      foe("shield", 2500, 600),
      foe("walker", 2700, 600),
      foe("drone", 2900, 240),
      foe("gunner", 3300, 356),
    ],
    pickups: [
      item("overdrive", 640, 400),
      item("armor", 1540, 624),
      item("health", 2040, 620),
      item("overdrive", 2980, 624),
      item("health", 330, 556),
    ],
    exit: { x: 3260, y: 304, w: 56, h: 96 },
    events: [
      { atX: 2050, delay: 0.5, spawn: [foe("shield", 2280, 600), foe("drone", 2560, 220)], shout: "LINE DOWN" },
      // LINE'S END — top-gate rush from the line crew
      { onExitOpen: true, delay: 0.5, spawn: [foe("gunner", 3100, 356), foe("shield", 3200, 600)], shout: "LINE'S END" },
    ],
  });
}
/** 16 — AFTERBURN III. Railyard. Hop the cars for the manifest caches. */
export function levelCoupling(): Level {
  return pack("railyard", 3400, [
    ground(0, 2860),
    block(250, 600, 60, 56),
    block(320, 520, 380, 136),
    block(760, 520, 380, 136),
    block(1120, 540, 40, 116),
    block(1140, 460, 40, 96),
    block(1160, 420, 420, 236),
    block(1640, 520, 380, 136),
    block(2080, 460, 420, 196),
    block(2560, 520, 380, 136),
    block(2980, 560, 60, 96),
    block(3060, 480, 180, 176),
    mover(2880, 560, 110, 120, 0, 2.6, 0.4),
    ground(3240, 160),
  ], {
    spikes: [spikes(700, 60), spikes(2860, 240)],
    props: [
      prop("lamp", 120, 560, 10, 96),
      prop("lamp", 1980, 560, 10, 96),
      prop("lamp", 3160, 560, 10, 96),
      prop("crate", 500, 624, 36, 32),
      prop("crate", 2000, 624, 36, 32),
      prop("crate", 2360, 624, 40, 32),
      prop("tank", 1520, 596, 70, 60),
    ],
    foes: [
      foe("shield", 260, 600),
      foe("walker", 640, 600),
      foe("gunner", 500, 476),
      foe("walker", 900, 476),
      foe("jumper", 1160, 376),
      foe("gunner", 2100, 416),
      foe("shield", 1560, 600),
      foe("drone", 1300, 200),
      foe("walker", 2700, 476),
      foe("shield", 2500, 600),
      foe("drone", 3000, 240),
      foe("turret", 3160, 436),
    ],
    pickups: [
      item("intel", 1300, 320),
      item("intel", 2220, 360),
      item("intel", 2700, 400),
      item("overdrive", 1650, 430),
      item("armor", 2820, 456),
      item("health", 700, 424),
    ],
    exit: { x: 3160, y: 384, w: 56, h: 96 },
    events: [
      { atX: 1900, delay: 0.5, spawn: [foe("shield", 2100, 600), foe("walker", 2280, 600)], shout: "MANIFEST" },
      // WAYBILL — final manifest guard on the cars
      { afterIntel: 3, delay: 0.8, spawn: [foe("drone", 3000, 240), foe("shield", 2520, 600)], shout: "WAYBILL" },
    ],
  });
}
/** 17 — AFTERBURN IV. Roundhouse. Hold the apron through the yard crew's shifts. */
export function levelDeadend(): Level {
  return pack("railyard", 2200, [
    ground(0, 2200),
    block(0, 300, 50, 356),
    block(2150, 300, 50, 356),
    slab(900, 560, 300),
    slab(600, 480, 140),
    slab(1460, 480, 140),
  ], {
    props: [
      prop("lamp", 180, 560, 10, 96),
      prop("lamp", 1980, 560, 10, 96),
      prop("crate", 700, 624, 36, 32),
      prop("crate", 1500, 624, 36, 32),
      prop("tank", 1060, 596, 70, 60),
      prop("vent", 300, 616, 48, 40),
    ],
    foes: [
      foe("walker", 400, 600),
      foe("shield", 1400, 600),
      foe("jumper", 1000, 516),
    ],
    pickups: [
      item("overdrive", 1000, 470),
      item("armor", 620, 440),
      item("armor", 1480, 440),
      item("health", 300, 624),
      item("health", 1700, 624),
    ],
    events: [
      // SHIFT CHANGE — plate-and-cannon shift takes the apron
      { atX: 1100, delay: 0.6, spawn: [foe("shield", 900, 600), foe("gunner", 1300, 600)], shout: "SHIFT CHANGE" },
      // LAST SHIFT — closeout brute when the line opens
      { onExitOpen: true, spawn: [foe("brute", 1000, 600), foe("drone", 1100, 200)], shout: "LAST SHIFT" },
    ],
    exit: { x: 2080, y: 560, w: 56, h: 96 },
    waves: [
      { at: 1, foes: [foe("walker", 500, 600), foe("walker", 1600, 600)] },
      { at: 13, foes: [foe("shield", 700, 600), foe("jumper", 1300, 600)] },
      { at: 25, foes: [foe("gunner", 900, 600), foe("drone", 1100, 200)] },
      { at: 37, foes: [foe("shield", 600, 600), foe("shield", 1500, 600), foe("walker", 200, 600)] },
      { at: 49, foes: [foe("brute", 1000, 600), foe("drone", 1200, 240), foe("walker", 300, 600)] },
    ],
  });
}
/** 18 — AFTERBURN V. Cryo lab. The amber room holds one mark. Take it out. */
export function levelCryo(): Level {
  return pack("lab", 3000, [
    ground(0, 3000),
    block(300, 580, 120, 76),
    block(480, 520, 120, 136),
    block(660, 600, 140, 56),
    block(860, 520, 140, 136),
    slab(1060, 430, 140),
    block(1240, 580, 160, 76),
    block(1460, 500, 160, 156),
    block(1700, 580, 160, 76),
    block(1920, 460, 180, 196),
    block(2160, 540, 180, 116),
    slab(2400, 420, 200),
    block(2700, 520, 60, 136),
    slab(2760, 440, 220),
  ], {
    props: [
      prop("vent", 400, 616, 48, 40),
      prop("vent", 2000, 616, 48, 40),
      prop("tank", 1240, 596, 70, 60),
      prop("crate", 850, 624, 36, 32),
      prop("crate", 1780, 624, 36, 32),
      prop("antenna", 2500, 350, 8, 70),
    ],
    foes: [
      foe("walker", 350, 600),
      foe("walker", 880, 476),
      foe("shield", 1100, 600),
      foe("gunner", 1500, 456, true),
      foe("shield", 1620, 600),
      foe("drone", 1900, 200),
      foe("walker", 2180, 496),
      foe("turret", 2420, 376),
      foe("brute", 2580, 600),
      foe("shield", 2840, 600),
    ],
    pickups: [
      item("armor", 520, 480),
      item("overdrive", 1100, 390),
      item("health", 2000, 420),
      item("health", 600, 624),
    ],
    exit: { x: 2860, y: 344, w: 56, h: 96 },
    events: [
      { atX: 1900, delay: 0.5, spawn: [foe("drone", 2020, 240), foe("walker", 2300, 600)], shout: "ALARM" },
      { onExitOpen: true, spawn: [foe("shield", 2500, 600), foe("gunner", 2340, 560)], shout: "LOCKOUT" },
      // COLD SNAP — freezer-line ambush
      { atX: 1100, delay: 0.4, spawn: [foe("jumper", 1200, 380), foe("walker", 1100, 600)], shout: "COLD SNAP" },
    ],
  });
}
/** 19 — AFTERBURN VI. The sterilizer. Clear the whole lab of the Ferro crew. */
export function levelAutoclave(): Level {
  return pack("lab", 4000, [
    ground(0, 1000),
    block(200, 560, 40, 96),
    block(240, 460, 40, 100),
    slab(300, 400, 180),
    slab(520, 520, 160),
    slab(720, 470, 170),
    slab(930, 560, 150),
    ground(1080, 700),
    mover(1800, 560, 110, 140, 0, 2.8, 0.3),
    slab(1940, 470, 170),
    ground(2320, 700),
    block(2440, 540, 40, 116),
    block(2480, 440, 40, 100),
    slab(2540, 380, 220),
    slab(2800, 500, 160),
    ground(3020, 980),
    block(3080, 540, 40, 116),
    block(3140, 480, 40, 96),
    block(3200, 410, 40, 96),
    slab(3280, 350, 200),
    slab(3600, 470, 160),
    ground(3880, 120),
  ], {
    props: [
      prop("vent", 340, 616, 48, 40),
      prop("vent", 2400, 616, 48, 40),
      prop("tank", 1260, 596, 70, 60),
      prop("tank", 3320, 596, 70, 60),
      prop("crate", 1550, 624, 36, 32),
      prop("crate", 3700, 624, 40, 32),
      prop("antenna", 3620, 400, 8, 70),
    ],
    foes: [
      foe("walker", 90, 600),
      foe("shield", 480, 600),
      foe("gunner", 560, 476),
      foe("walker", 1000, 600),
      foe("shield", 1400, 600),
      foe("gunner", 1180, 500),
      foe("drone", 1500, 200),
      foe("shield", 1720, 600),
      foe("jumper", 1980, 420),
      foe("walker", 2200, 600),
      foe("gunner", 2780, 456),
      foe("shield", 2800, 600),
      foe("brute", 2900, 600),
      foe("drone", 3100, 220),
      foe("walker", 3520, 600),
      foe("turret", 3660, 426),
      foe("gunner", 3920, 330),
    ],
    pickups: [
      item("armor", 420, 624),
      item("overdrive", 760, 432),
      item("overdrive", 2580, 340),
      item("health", 1600, 624),
      item("armor", 2980, 600),
      item("health", 3400, 310),
    ],
    exit: { x: 3720, y: 374, w: 56, h: 96 },
    events: [
      { atX: 2350, delay: 0.5, spawn: [foe("shield", 2500, 600), foe("walker", 2650, 600)], shout: "SEAL IT" },
      { onExitOpen: true, spawn: [foe("brute", 3600, 600), foe("drone", 3700, 240)], shout: "LAST WASH" },
      // STERILE FIELD — mid-floor seal team
      { atX: 1400, delay: 0.5, spawn: [foe("shield", 1600, 600), foe("drone", 1500, 200)], shout: "STERILE FIELD" },
    ],
  });
}
/** 20 — AFTERBURN coda. Redline. The gate is open — beat the clock across the yard. */
export function levelRedline(): Level {
  return pack("railyard", 3360, [
    ground(0, 3360),
    slab(600, 530, 160),
    mover(1060, 560, 100, 0, 0, 0, 0, false),
    slab(1500, 520, 160),
    mover(2310, 560, 100, 0, 0, 0, 0, false),
    slab(2800, 480, 160),
    slab(3180, 480, 180),
  ], {
    spikes: [spikes(1050, 180), spikes(2300, 200)],
    props: [
      prop("lamp", 180, 560, 10, 96),
      prop("lamp", 1160, 560, 10, 96),
      prop("lamp", 2620, 560, 10, 96),
      prop("crate", 700, 624, 36, 32),
      prop("crate", 1800, 624, 40, 32),
      prop("crate", 2960, 624, 36, 32),
      prop("tank", 800, 596, 70, 60),
    ],
    foes: [
      foe("shield", 420, 600),
      foe("shield", 880, 600),
      foe("gunner", 680, 486),
      foe("shield", 1350, 600),
      foe("gunner", 1580, 476),
      foe("shield", 1700, 600),
      foe("shield", 2150, 600),
      foe("turret", 2880, 436),
      foe("shield", 3100, 600),
    ],
    pickups: [
      item("overdrive", 340, 624),
      item("armor", 900, 624),
      item("overdrive", 1460, 480),
      item("armor", 2120, 624),
      item("overdrive", 2560, 624),
      item("health", 1760, 624),
    ],
    events: [
      // DAY SHIFT — mid-yard roadblock on the clock
      { atX: 1200, delay: 0.4, spawn: [foe("shield", 1400, 600), foe("walker", 1600, 600)], shout: "DAY SHIFT" },
      // REDLINE — emplaced turret guards the final stretch
      { atX: 2600, delay: 0.5, spawn: [foe("turret", 2900, 600), foe("shield", 3050, 600)], shout: "REDLINE" },
    ],
    exit: { x: 3220, y: 384, w: 56, h: 96 },
  });
}
/** 21 — The Vault: recover three hostages, with a co-op vault full of loot. */
export function levelVault(): Level {
  return pack("keep", 3200, [
    ground(0, 3200),
    // Vertical shaft: grip the walls and kick your way up to the armour cache.
    block(300, 416, 24, 240),
    block(444, 416, 24, 240),
    slab(324, 516, 60),
    slab(196, 400, 128),
    // Mid-level catwalks over the holding floor.
    slab(640, 520, 260),
    slab(980, 420, 220),
    block(1400, 560, 40, 96),
    slab(1500, 500, 240),
    slab(1820, 380, 200),
    slab(2180, 520, 260),
    slab(2520, 420, 200),
    // Vault room, sealed by a co-op shutter (listed under gates).
    block(1900, 496, 210, 24),
    block(2060, 520, 50, 136),
    // Far approach.
    slab(2760, 540, 180),
    block(2980, 566, 40, 90),
  ], {
    height: 720,
    spikes: [spikes(2620, 120)],
    props: [
      prop("rail", 640, 520, 260, 8),
      prop("rail", 1500, 500, 240, 8),
      prop("pipe", 400, 300, 12, 120),
      prop("crate", 2140, 624, 38, 32),
      prop("crate", 2200, 624, 38, 32),
      prop("tank", 2860, 590, 30, 66),
      prop("banner", 1600, 200, 60, 150),
    ],
    foes: [
      foe("shield", 620, 610),
      foe("walker", 840, 610),
      foe("shooter", 1040, 380),
      foe("walker", 1300, 610),
      foe("gunner", 1620, 450),
      foe("drone", 1760, 260),
      foe("shield", 2280, 610),
      foe("shooter", 2580, 380),
      foe("sniper", 2820, 500),
      foe("walker", 2900, 610),
    ],
    pickups: [
      item("health", 1000, 382),
      item("armor", 240, 360),
      item("intel", 1860, 640),
      item("overdrive", 1980, 600),
      item("health", 2560, 380),
    ],
    hostages: [
      { x: 760, y: 610 },
      { x: 1560, y: 450 },
      { x: 2440, y: 610 },
    ],
    plates: [plate(880, 648, 62, 0), plate(2700, 648, 62, 0)],
    gates: [gate(1900, 520, 16, 136, 0)],
    events: [
      { atX: 1200, delay: 0.4, spawn: [foe("jumper", 1120, 300), foe("walker", 1080, 610)], shout: "PATROL" },
      { afterIntel: 1, spawn: [foe("drone", 2000, 220)], shout: "ALARM" },
      // VAULT BREACH — vault-door rush when the cells open
      { onExitOpen: true, delay: 0.5, spawn: [foe("sniper", 2900, 500), foe("brute", 2900, 600)], shout: "VAULT BREACH" },
    ],
    exit: { x: 3100, y: 560, w: 56, h: 96 },
    spawn: { x: 90, y: 560 },
  });
}

/** 22 — Cold Core: hold the reactor while the crew throws everything at it. */
export function levelCore(): Level {
  return pack("lab", 2400, [
    ground(0, 2400),
    // Central dais.
    block(1090, 600, 190, 56),
    // Side catwalks for shooters and grenadiers.
    slab(240, 500, 260),
    slab(760, 420, 200),
    slab(1440, 420, 200),
    slab(1900, 500, 260),
    // Reactor housing.
    block(1010, 470, 26, 186),
    block(1334, 470, 26, 186),
    slab(1024, 462, 322),
    // Side vault, sealed by plates on opposite ends of the floor.
    block(300, 500, 16, 156),
    block(420, 500, 16, 156),
    slab(300, 490, 136),
    // Wall-jump shaft behind the core.
    block(1980, 420, 24, 236),
    block(2104, 420, 24, 236),
    slab(2004, 408, 100),
  ], {
    height: 780,
    spikes: [spikes(620, 120), spikes(1660, 120)],
    props: [
      prop("pipe", 1024, 470, 322, 10),
      prop("tank", 1150, 540, 26, 60),
      prop("tank", 1200, 540, 26, 60),
      prop("crate", 560, 624, 38, 32),
      prop("crate", 1850, 624, 38, 32),
      prop("vent", 2120, 300, 30, 20),
    ],
    foes: [
      foe("walker", 600, 610),
      foe("shooter", 860, 380),
      foe("walker", 1700, 610),
      foe("shooter", 1520, 380),
      // Turret guards the west approach from the open floor: clear of the
      // core rect (1150-1200 x 560-656) so simCore never drains at t=0.
      // Stands on the ground (top 656, turret h 30 -> y 626), inside its
      // 540 fire range of the west plate and the whole west lane, with
      // unobstructed line of sight down the floor. Was (1180, 600): the
      // spawn lift put it at (1180, 570), inside the core rect.
      foe("turret", 960, 626),
    ],
    pickups: [
      item("health", 800, 382),
      item("intel", 360, 590),
      item("overdrive", 2050, 640),
      item("armor", 2050, 370),
    ],
    plates: [plate(520, 648, 62, 0), plate(1860, 648, 62, 0)],
    gates: [gate(300, 520, 16, 136, 0)],
    core: { x: 1150, y: 560, w: 50, h: 96, hp: 18 },
    waves: [
      { at: 0, foes: [foe("walker", 300, 610), foe("walker", 2060, 610)] },
      { at: 10, foes: [foe("walker", 200, 610), foe("jumper", 2180, 610), foe("shooter", 860, 380)] },
      { at: 20, foes: [foe("shield", 380, 610), foe("walker", 1980, 610), foe("drone", 520, 220)] },
      { at: 30, foes: [foe("gunner", 880, 610), foe("walker", 2160, 610), foe("jumper", 1500, 610)] },
      { at: 40, foes: [foe("shield", 2020, 610), foe("shield", 360, 610), foe("drone", 1200, 240), foe("shooter", 1520, 380)] },
      { at: 50, foes: [foe("brute", 2200, 600), foe("walker", 200, 610), foe("gunner", 1500, 610)] },
    ],
    events: [
      // WEST PUSH — west flank converges on the reactor
      { atX: 700, delay: 0.5, spawn: [foe("walker", 400, 610), foe("jumper", 900, 610)], shout: "WEST PUSH" },
      // EAST PUSH — east flank converges on the reactor
      { atX: 1700, delay: 0.5, spawn: [foe("shield", 1900, 610), foe("drone", 1800, 240)], shout: "EAST PUSH" },
      // LAST SURGE — final core rush when the hold timer dies
      { onExitOpen: true, delay: 0.6, spawn: [foe("brute", 2200, 600), foe("gunner", 1500, 610)], shout: "LAST SURGE" },
    ],
    exit: { x: 2290, y: 560, w: 56, h: 96 },
    spawn: { x: 90, y: 560 },
  });
}

/** 23 — Iron Choir: the armored mech, its pylons, and a lot of air. */
export function levelMech(): Level {
  return pack("railyard", 2800, [
    { x: 0, y: 856, w: 2800, h: 84, oneWay: false },
    // Left climb.
    slab(180, 720, 150),
    slab(360, 600, 140),
    slab(140, 470, 130),
    // Wall-jump chimney up to the armour cache.
    block(620, 470, 26, 386),
    block(760, 470, 26, 386),
    slab(496, 456, 130),
    slab(560, 320, 60),
    // Mid-stage catwalks.
    slab(860, 700, 220),
    slab(1120, 590, 180),
    slab(940, 470, 160),
    // Pylon mounts.
    slab(1500, 560, 210),
    slab(2260, 560, 210),
    block(1560, 462, 26, 98),
    block(2360, 462, 26, 98),
    // Right climb.
    slab(2480, 700, 180),
    slab(2620, 580, 160),
    slab(2440, 440, 150),
    // Boss deck.
    block(1720, 740, 640, 116),
    // Vault nook, co-op shutter (listed under gates).
    block(1040, 790, 240, 22),
    block(1264, 812, 40, 44),
  ], {
    height: 940,
    spikes: [spikes(380, 120, 840), spikes(2140, 120, 840)],
    props: [
      prop("antenna", 700, 300, 8, 160),
      prop("rail", 1720, 740, 640, 10),
      prop("tank", 1780, 660, 30, 80),
      prop("tank", 2320, 660, 30, 80),
      prop("crate", 1160, 816, 38, 32),
      prop("banner", 1980, 500, 80, 200),
      prop("vent", 2500, 540, 30, 20),
    ],
    foes: [
      foe("mech", 2020, 620),
      foe("gen", 1572, 420),
      foe("gen", 2372, 420),
      foe("shield", 1180, 810),
      foe("gunner", 1480, 510),
      foe("shooter", 2330, 510),
      foe("drone", 1000, 400),
      foe("walker", 880, 810),
    ],
    pickups: [
      item("health", 560, 280),
      item("armor", 1180, 436),
      item("overdrive", 1140, 760),
      item("health", 2520, 400),
      item("intel", 2440, 640),
    ],
    plates: [plate(420, 848, 62, 0), plate(1960, 848, 62, 0)],
    gates: [gate(1040, 812, 16, 44, 0)],
    events: [
      { atX: 900, delay: 0.6, spawn: [foe("shield", 820, 810), foe("drone", 900, 300)], shout: "MK-II ONLINE" },
      { atX: 1500, delay: 0.4, spawn: [foe("jumper", 1460, 700)], shout: "PILOTS INBOUND" },
      // DECK CREW — right-climb reinforcement on the boss deck
      { atX: 2200, delay: 0.5, spawn: [foe("drone", 2400, 300), foe("gunner", 2300, 510)], shout: "DECK CREW" },
    ],
    exit: { x: 2700, y: 760, w: 56, h: 96 },
    spawn: { x: 90, y: 780 },
  });
}
