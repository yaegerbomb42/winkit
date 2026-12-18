// BossRoster.ts — 11 Major Bosses and 15 Miniboss Encounters for StickShot: Fracture Protocol
// Multi-phase state machine definitions with attack modules, telegraphs, and hazard interactions.

import { BossController, type BossPhaseDef, type BossAttackPattern } from "./BossFramework.ts";

// Wave 1 shared helpers — arena-zone bookkeeping for pattern execute() bodies.
// The engine's spawn hook passes a live arena object; these helpers tolerate
// plain-object arenas (tests, headless sims) by creating the zone list on first use.
function numOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function pushArenaZone(arena: Record<string, unknown>, key: string, zone: Record<string, unknown>): void {
  if (!arena || typeof arena !== "object") return;
  const list = arena[key];
  if (Array.isArray(list)) {
    list.push(zone);
    return;
  }
  arena[key] = [zone];
}

export const BOSS_ROSTER: Record<string, () => BossController> = {
  siege_mech: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Armored Suppression",
        attackPatterns: [
          {
            id: "siege_mech_pat_1",
            name: "Armored Suppression Attack",
            cooldown: 4.0,
            telegraphTime: 0.8,
            duration: 2.0,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 0.8,
        defenseBuff: 20,
        environmentalHazardsActive: false,
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.65,
        name: "Missile Swarm & Pylons",
        attackPatterns: [
          {
            id: "siege_mech_pat_2",
            name: "Missile Swarm & Pylons Attack",
            cooldown: 4.0,
            telegraphTime: 0.8,
            duration: 2.0,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.0,
        defenseBuff: 40,
        environmentalHazardsActive: true,
      },
      {
        phaseNumber: 3,
        hpThresholdPercent: 0.3,
        name: "Core Overheat & Stomp",
        attackPatterns: [
          {
            id: "siege_mech_pat_3",
            name: "Core Overheat & Stomp Attack",
            cooldown: 4.0,
            telegraphTime: 0.8,
            duration: 2.0,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.35,
        defenseBuff: 0,
        environmentalHazardsActive: true,
      },
    ];
    return new BossController("siege_mech", "The Siege Mech MK-IV", 1200, phases);
  },
  reactor_guardian: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Plasma Arc Grid",
        attackPatterns: [
          {
            id: "reactor_guardian_pat_1",
            name: "Plasma Arc Grid Attack",
            cooldown: 4.0,
            telegraphTime: 0.8,
            duration: 2.0,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 0.9,
        defenseBuff: 15,
        environmentalHazardsActive: false,
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.5,
        name: "Meltdown Pulse & Radiation",
        attackPatterns: [
          {
            id: "reactor_guardian_pat_2",
            name: "Meltdown Pulse & Radiation Attack",
            cooldown: 4.0,
            telegraphTime: 0.8,
            duration: 2.0,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.2,
        defenseBuff: 10,
        environmentalHazardsActive: true,
      },
    ];
    return new BossController("reactor_guardian", "Reactor Core Guardian", 1500, phases);
  },
  warden: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Lockdown Protocols & Turrets",
        attackPatterns: [
          {
            id: "warden_pat_1",
            name: "Lockdown Protocols & Turrets Attack",
            cooldown: 4.0,
            telegraphTime: 0.8,
            duration: 2.0,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.0,
        defenseBuff: 25,
        environmentalHazardsActive: false,
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.6,
        name: "Riot Suppression Gas",
        attackPatterns: [
          {
            id: "warden_pat_2",
            name: "Riot Suppression Gas Attack",
            cooldown: 4.0,
            telegraphTime: 0.8,
            duration: 2.0,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.25,
        defenseBuff: 20,
        environmentalHazardsActive: true,
      },
      {
        phaseNumber: 3,
        hpThresholdPercent: 0.25,
        name: "Executioner Stalker Stance",
        attackPatterns: [
          {
            id: "warden_pat_3",
            name: "Executioner Stalker Stance Attack",
            cooldown: 4.0,
            telegraphTime: 0.8,
            duration: 2.0,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.5,
        defenseBuff: 0,
        environmentalHazardsActive: true,
      },
    ];
    return new BossController("warden", "Blacksite Warden", 1600, phases);
  },
  cryo_titan: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Glacial Frost Spikes",
        attackPatterns: [
          {
            id: "cryo_titan_pat_1",
            name: "Glacial Frost Spikes Attack",
            cooldown: 4.0,
            telegraphTime: 0.8,
            duration: 2.0,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 0.75,
        defenseBuff: 35,
        environmentalHazardsActive: false,
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.45,
        name: "Blizzard Whiteout & Shatter",
        attackPatterns: [
          {
            id: "cryo_titan_pat_2",
            name: "Blizzard Whiteout & Shatter Attack",
            cooldown: 4.0,
            telegraphTime: 0.8,
            duration: 2.0,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.1,
        defenseBuff: 20,
        environmentalHazardsActive: true,
      },
    ];
    return new BossController("cryo_titan", "Ymir Cryo-Titan", 1800, phases);
  },
  autonomous_commander: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Tactical Network Uplink",
        attackPatterns: [
          {
            id: "autonomous_commander_pat_1",
            name: "Tactical Network Uplink Attack",
            cooldown: 4.0,
            telegraphTime: 0.8,
            duration: 2.0,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.0,
        defenseBuff: 30,
        environmentalHazardsActive: false,
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.6,
        name: "Drone Swarm Fabrication",
        attackPatterns: [
          {
            id: "autonomous_commander_pat_2",
            name: "Drone Swarm Fabrication Attack",
            cooldown: 4.0,
            telegraphTime: 0.8,
            duration: 2.0,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.2,
        defenseBuff: 25,
        environmentalHazardsActive: true,
      },
      {
        phaseNumber: 3,
        hpThresholdPercent: 0.25,
        name: "Overclocked Rail Barrage",
        attackPatterns: [
          {
            id: "autonomous_commander_pat_3",
            name: "Overclocked Rail Barrage Attack",
            cooldown: 4.0,
            telegraphTime: 0.8,
            duration: 2.0,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.4,
        defenseBuff: 10,
        environmentalHazardsActive: true,
      },
    ];
    return new BossController("autonomous_commander", "Autonomous Sentry Commander", 2000, phases);
  },
  orbital_sentinel: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Zero-G Laser Calibration",
        attackPatterns: [
          {
            id: "orbital_sentinel_pat_1",
            name: "Zero-G Laser Calibration Attack",
            cooldown: 4.0,
            telegraphTime: 0.8,
            duration: 2.0,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.1,
        defenseBuff: 20,
        environmentalHazardsActive: false,
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.55,
        name: "Orbital Kinetic Rod Drop",
        attackPatterns: [
          {
            id: "orbital_sentinel_pat_2",
            name: "Orbital Kinetic Rod Drop Attack",
            cooldown: 4.0,
            telegraphTime: 0.8,
            duration: 2.0,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.3,
        defenseBuff: 15,
        environmentalHazardsActive: true,
      },
      {
        phaseNumber: 3,
        hpThresholdPercent: 0.2,
        name: "Solar Array Discharge",
        attackPatterns: [
          {
            id: "orbital_sentinel_pat_3",
            name: "Solar Array Discharge Attack",
            cooldown: 4.0,
            telegraphTime: 0.8,
            duration: 2.0,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.6,
        defenseBuff: 0,
        environmentalHazardsActive: true,
      },
    ];
    return new BossController("orbital_sentinel", "Orbital Defense Sentinel", 2200, phases);
  },
  rift_abomination: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Dimensional Distortion",
        attackPatterns: [
          {
            id: "rift_abomination_pat_1",
            name: "Dimensional Distortion Attack",
            cooldown: 4.0,
            telegraphTime: 0.8,
            duration: 2.0,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.2,
        defenseBuff: 15,
        environmentalHazardsActive: false,
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.6,
        name: "Spatial Tear Echoes",
        attackPatterns: [
          {
            id: "rift_abomination_pat_2",
            name: "Spatial Tear Echoes Attack",
            cooldown: 4.0,
            telegraphTime: 0.8,
            duration: 2.0,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.4,
        defenseBuff: 10,
        environmentalHazardsActive: true,
      },
      {
        phaseNumber: 3,
        hpThresholdPercent: 0.3,
        name: "Singularity Well Maw",
        attackPatterns: [
          {
            id: "rift_abomination_pat_3",
            name: "Singularity Well Maw Attack",
            cooldown: 4.0,
            telegraphTime: 0.8,
            duration: 2.0,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.7,
        defenseBuff: 0,
        environmentalHazardsActive: true,
      },
    ];
    return new BossController("rift_abomination", "The Rift Abomination", 2400, phases);
  },
  helix_prime: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Tactical Supremacy & Lasers",
        attackPatterns: [
          {
            id: "helix_prime_pat_1",
            name: "Tactical Supremacy & Lasers Attack",
            cooldown: 4.0,
            telegraphTime: 0.8,
            duration: 2.0,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.2,
        defenseBuff: 25,
        environmentalHazardsActive: false,
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.7,
        name: "Quantum Phase Ambush",
        attackPatterns: [
          {
            id: "helix_prime_pat_2",
            name: "Quantum Phase Ambush Attack",
            cooldown: 4.0,
            telegraphTime: 0.8,
            duration: 2.0,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.45,
        defenseBuff: 15,
        environmentalHazardsActive: true,
      },
      {
        phaseNumber: 3,
        hpThresholdPercent: 0.35,
        name: "Fracture Core Cataclysm",
        attackPatterns: [
          {
            id: "helix_prime_pat_3",
            name: "Fracture Core Cataclysm Attack",
            cooldown: 4.0,
            telegraphTime: 0.8,
            duration: 2.0,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.6,
        defenseBuff: 0,
        environmentalHazardsActive: true,
      },
    ];
    return new BossController("helix_prime", "General Vane · HELIX Prime", 2800, phases);
  },
  // ---- Wave 1 majors (8 -> 11) -------------------------------------------
  // Each boss is mechanically distinct from the existing eight and from each
  // other: the Colossus reshapes the floor with persistent molten pools, the
  // Harrier never lands and displaces the player with wind, and the Chronarch
  // fights with time-stop zones and a once-per-fight self-rewind.
  slag_colossus: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Molten Wake",
        attackPatterns: [
          {
            id: "slag_colossus_pat_1",
            name: "Molten Wake",
            cooldown: 5.0,
            telegraphTime: 1.1,
            duration: 2.6,
            targeting: "ground",
            telegraphKind: "zone",
            damage: 18,
            execute: (boss, player, arena) => {
              boss.recordAttack?.("slag_colossus_pat_1");
              boss.triggerTelegraph?.("Molten Wake", 1.1);
              // The Colossus drags its molten hull along the floor: three pools
              // trail behind it and stay dangerous until the room is cleared,
              // so the safe floor shrinks the longer the fight runs.
              const bx = numOr(boss?.x, numOr(player?.x, 640));
              const by = numOr(boss?.y, numOr(player?.y, 600));
              const dir = boss?.facing === -1 ? -1 : 1;
              for (let i = 1; i <= 3; i += 1) {
                pushArenaZone(arena, "moltenPools", {
                  kind: "molten_pool",
                  x: bx - dir * i * 90,
                  y: by,
                  radius: 46,
                  damage: 18,
                  durationMs: 12000,
                });
              }
              if (boss?.isEnraged) {
                pushArenaZone(arena, "moltenPools", {
                  kind: "molten_pool",
                  x: bx,
                  y: by,
                  radius: 46,
                  damage: 18,
                  durationMs: 12000,
                });
              }
            },
          },
        ],
        speedMultiplier: 0.7,
        defenseBuff: 30,
        environmentalHazardsActive: false,
        movementStyle: "ground",
        arenaDemand: "The floor behind it stays molten — keep rotating around the arena, never backtrack.",
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.6,
        name: "Eruption Pillars",
        attackPatterns: [
          {
            id: "slag_colossus_pat_2",
            name: "Eruption Pillars",
            cooldown: 4.5,
            telegraphTime: 0.9,
            duration: 2.2,
            targeting: "ground",
            telegraphKind: "circle",
            damage: 26,
            execute: (boss, player, arena) => {
              boss.recordAttack?.("slag_colossus_pat_2");
              boss.triggerTelegraph?.("Eruption Pillars", 0.9);
              // Three pillars burst from the floor in a line centred on the
              // player: the middle one punishes standing still, the outer
              // ones punish the obvious dodge. A fresh molten pool opens
              // under the Colossus itself each time it erupts.
              const px = numOr(player?.x, 640);
              const py = numOr(player?.y, 600);
              for (const dx of [-140, 0, 140]) {
                pushArenaZone(arena, "eruptionPillars", {
                  kind: "eruption_pillar",
                  x: px + dx,
                  y: py,
                  radius: 52,
                  damage: 26,
                  telegraphMs: 900,
                });
              }
              pushArenaZone(arena, "moltenPools", {
                kind: "molten_pool",
                x: numOr(boss?.x, px),
                y: numOr(boss?.y, py),
                radius: 46,
                damage: 18,
                durationMs: 8000,
              });
            },
          },
        ],
        speedMultiplier: 1.0,
        defenseBuff: 20,
        environmentalHazardsActive: true,
        movementStyle: "ground",
        arenaDemand: "Pillars bracket your position — dodge through the gaps, not away from them.",
      },
      {
        phaseNumber: 3,
        hpThresholdPercent: 0.3,
        name: "Foundry Collapse",
        attackPatterns: [
          {
            id: "slag_colossus_pat_3",
            name: "Foundry Collapse",
            cooldown: 6.0,
            telegraphTime: 1.4,
            duration: 3.0,
            targeting: "arena",
            telegraphKind: "screen",
            damage: 34,
            execute: (boss, player, arena) => {
              boss.recordAttack?.("slag_colossus_pat_3");
              boss.triggerTelegraph?.("Foundry Collapse", 1.4);
              // The ceiling gives way: slag rain falls across the whole arena
              // width in evenly spaced lanes. Enraged, the collapse adds two
              // more lanes and there is nowhere left to hide on the floor.
              const width = numOr(arena?.width, 1280);
              const count = boss?.isEnraged ? 7 : 5;
              for (let i = 0; i < count; i += 1) {
                pushArenaZone(arena, "slagRain", {
                  kind: "slag_rain",
                  x: Math.round((width / (count + 1)) * (i + 1)),
                  y: 0,
                  radius: 60,
                  damage: 34,
                  telegraphMs: 1400,
                });
              }
              if (arena && typeof arena === "object") arena.slagRainActive = true;
            },
          },
        ],
        speedMultiplier: 1.3,
        defenseBuff: 0,
        environmentalHazardsActive: true,
        movementStyle: "ground",
        arenaDemand: "Slag rain covers the arena — stay under cover and move between lanes.",
      },
    ];
    return new BossController("slag_colossus", "The Slag-Forged Colossus", 2600, phases);
  },
  storm_harrier: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Gale Shear",
        attackPatterns: [
          {
            id: "storm_harrier_pat_1",
            name: "Gale Shear",
            cooldown: 3.5,
            telegraphTime: 0.7,
            duration: 1.8,
            targeting: "player",
            telegraphKind: "line",
            damage: 14,
            execute: (boss, player, arena) => {
              boss.recordAttack?.("storm_harrier_pat_1");
              boss.triggerTelegraph?.("Gale Shear", 0.7);
              // A shearing gust shoves the player away from the Harrier — toward
              // walls, spikes, or off the platform they were standing on. The
              // wind is the weapon: the Harrier itself never touches the ground.
              const bx = numOr(boss?.x, 640);
              const px = numOr(player?.x, 320);
              const py = numOr(player?.y, 400);
              const dir = Math.sign(px - bx) || 1;
              if (player && typeof player.vx === "number") player.vx += dir * 260;
              pushArenaZone(arena, "galeGusts", {
                kind: "gale_gust",
                x: px,
                y: py,
                vx: dir * 260,
                width: 320,
                height: 120,
                durationMs: 900,
              });
            },
          },
        ],
        speedMultiplier: 1.0,
        defenseBuff: 20,
        environmentalHazardsActive: false,
        movementStyle: "airborne",
        arenaDemand: "It never lands — brace against the gusts and use platforms for cover.",
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.55,
        name: "Dive-Bomb Cyclone",
        attackPatterns: [
          {
            id: "storm_harrier_pat_2",
            name: "Dive-Bomb Cyclone",
            cooldown: 4.0,
            telegraphTime: 1.0,
            duration: 2.0,
            targeting: "player",
            telegraphKind: "circle",
            damage: 30,
            execute: (boss, player, arena) => {
              boss.recordAttack?.("storm_harrier_pat_2");
              boss.triggerTelegraph?.("Dive-Bomb Cyclone", 1.0);
              // The Harrier folds its wings and dives at the player's position.
              // The impact crater is the kill zone; the cyclone shockwave
              // ringing out from it is the second hit for anyone who dodged
              // late. Enraged, it immediately chains a second dive nearby.
              const px = numOr(player?.x, 640);
              const py = numOr(player?.y, 500);
              pushArenaZone(arena, "diveMarkers", {
                kind: "dive_impact",
                x: px,
                y: py,
                radius: 90,
                damage: 30,
                telegraphMs: 1000,
              });
              pushArenaZone(arena, "shockwaves", {
                kind: "cyclone_shockwave",
                x: px,
                y: py,
                radius: 180,
                damage: 12,
                durationMs: 600,
              });
              if (boss?.isEnraged) {
                pushArenaZone(arena, "diveMarkers", {
                  kind: "dive_impact",
                  x: px + 220,
                  y: py,
                  radius: 90,
                  damage: 30,
                  telegraphMs: 1000,
                });
              }
            },
          },
        ],
        speedMultiplier: 1.25,
        defenseBuff: 10,
        environmentalHazardsActive: true,
        movementStyle: "airborne",
        arenaDemand: "The dive marker is the kill zone and the shockwave is the second hit — clear both rings.",
      },
      {
        phaseNumber: 3,
        hpThresholdPercent: 0.25,
        name: "Storm Surge",
        attackPatterns: [
          {
            id: "storm_harrier_pat_3",
            name: "Storm Surge",
            cooldown: 5.0,
            telegraphTime: 1.2,
            duration: 2.8,
            targeting: "arena",
            telegraphKind: "screen",
            damage: 22,
            execute: (boss, player, arena) => {
              boss.recordAttack?.("storm_harrier_pat_3");
              boss.triggerTelegraph?.("Storm Surge", 1.2);
              // The whole sky discharges at once: three lightning tethers span
              // the arena width while a final gale shoves the player across
              // the floor. Vertical space is the only safe space.
              const width = numOr(arena?.width, 1280);
              for (let i = 0; i < 3; i += 1) {
                pushArenaZone(arena, "lightningTethers", {
                  kind: "lightning_tether",
                  x: Math.round((width / 4) * (i + 1)),
                  y: 0,
                  radius: 70,
                  damage: 22,
                  telegraphMs: 1200,
                });
              }
              const px = numOr(player?.x, 640);
              const py = numOr(player?.y, 400);
              pushArenaZone(arena, "galeGusts", {
                kind: "gale_gust",
                x: px,
                y: py,
                vx: 300,
                width: 320,
                height: 120,
                durationMs: 1200,
              });
              if (arena && typeof arena === "object") arena.stormSurgeActive = true;
            },
          },
        ],
        speedMultiplier: 1.5,
        defenseBuff: 0,
        environmentalHazardsActive: true,
        movementStyle: "airborne",
        arenaDemand: "Lightning spans the arena — get vertical and ride the gust, don't fight it.",
      },
    ];
    return new BossController("storm_harrier", "Tempest Sky-Harrier", 2100, phases);
  },
  chronarch: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Stasis Snare",
        attackPatterns: [
          {
            id: "chronarch_pat_1",
            name: "Stasis Snare",
            cooldown: 4.5,
            telegraphTime: 1.0,
            duration: 2.4,
            targeting: "ground",
            telegraphKind: "circle",
            damage: 12,
            execute: (boss, player, arena) => {
              boss.recordAttack?.("chronarch_pat_1");
              boss.triggerTelegraph?.("Stasis Snare", 1.0);
              // A ticking ring opens under the player: stand inside it when it
              // closes and you freeze in place for the full snare while the
              // backlash hits. The ring itself is the telegraph — there is no
              // separate warning, so the read is the circle on the floor.
              const px = numOr(player?.x, 640);
              const py = numOr(player?.y, 500);
              pushArenaZone(arena, "stasisSnares", {
                kind: "stasis_circle",
                x: px,
                y: py,
                radius: 90,
                damage: 12,
                telegraphMs: 1000,
                freezeMs: 1500,
              });
              if (boss?.isEnraged) {
                pushArenaZone(arena, "stasisSnares", {
                  kind: "stasis_circle",
                  x: px + 180,
                  y: py,
                  radius: 90,
                  damage: 12,
                  telegraphMs: 1000,
                  freezeMs: 1500,
                });
              }
            },
          },
        ],
        speedMultiplier: 0.9,
        defenseBuff: 25,
        environmentalHazardsActive: false,
        movementStyle: "teleporting",
        arenaDemand: "Stasis circles freeze you in place — never stand inside a ticking ring.",
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.65,
        name: "Echo Rewind",
        attackPatterns: [
          {
            id: "chronarch_pat_2",
            name: "Echo Rewind",
            cooldown: 7.0,
            telegraphTime: 1.3,
            duration: 2.0,
            targeting: "self",
            telegraphKind: "self",
            damage: 16,
            execute: (boss, player, arena) => {
              boss.recordAttack?.("chronarch_pat_2");
              boss.triggerTelegraph?.("Echo Rewind", 1.3);
              // Once per fight the Chronarch rewinds its own damage, restoring
              // 400 HP, and leaves two afterimages that repeat its last attack
              // at the positions it just occupied. The rewind flag lives on
              // the controller so reset() clears it for the next attempt.
              if (!boss?.flags?.rewindUsed) {
                if (boss && typeof boss === "object") {
                  if (!boss.flags) boss.flags = {};
                  boss.flags.rewindUsed = true;
                  boss.flags.rewindAmount = 400;
                  if (typeof boss.currentHp === "number" && typeof boss.maxHp === "number") {
                    boss.currentHp = Math.min(boss.maxHp, boss.currentHp + 400);
                  }
                }
              }
              const bx = numOr(boss?.x, numOr(player?.x, 640));
              const by = numOr(boss?.y, numOr(player?.y, 500));
              for (const dx of [-80, 80]) {
                pushArenaZone(arena, "echoAfterimages", {
                  kind: "echo_afterimage",
                  x: bx + dx,
                  y: by,
                  radius: 40,
                  damage: 16,
                  durationMs: 2000,
                });
              }
            },
          },
        ],
        speedMultiplier: 1.2,
        defenseBuff: 15,
        environmentalHazardsActive: true,
        movementStyle: "teleporting",
        arenaDemand: "It rewinds its own wounds once — save your burst for after the rewind.",
      },
      {
        phaseNumber: 3,
        hpThresholdPercent: 0.3,
        name: "Temporal Collapse",
        attackPatterns: [
          {
            id: "chronarch_pat_3",
            name: "Temporal Collapse",
            cooldown: 5.5,
            telegraphTime: 1.2,
            duration: 3.2,
            targeting: "arena",
            telegraphKind: "screen",
            damage: 28,
            execute: (boss, player, arena) => {
              boss.recordAttack?.("chronarch_pat_3");
              boss.triggerTelegraph?.("Temporal Collapse", 1.2);
              // Time itself collapses: a slow field halves movement across the
              // whole arena while the Chronarch blinks between three strike
              // points bracketed on the player. Slow is the real boss here —
              // the strikes only land if you are still crawling.
              const width = numOr(arena?.width, 1280);
              const px = numOr(player?.x, 640);
              const py = numOr(player?.y, 500);
              pushArenaZone(arena, "slowFields", {
                kind: "temporal_slow_field",
                x: width / 2,
                y: 360,
                width,
                height: 720,
                slowFactor: 0.5,
                durationMs: 3200,
              });
              for (const dx of [-160, 0, 160]) {
                pushArenaZone(arena, "blinkStrikes", {
                  kind: "blink_strike",
                  x: px + dx,
                  y: py,
                  radius: 55,
                  damage: 28,
                  telegraphMs: 1200,
                });
              }
              if (arena && typeof arena === "object") arena.timeDilationActive = true;
            },
          },
        ],
        speedMultiplier: 1.5,
        defenseBuff: 0,
        environmentalHazardsActive: true,
        movementStyle: "teleporting",
        arenaDemand: "The slow field is the real boss — keep moving before the blink strikes land.",
      },
    ];
    return new BossController("chronarch", "The Chronarch, Warden of Broken Time", 2500, phases);
  },
  miniboss_dread_walker: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Phase 1: Heavy Minigun & Stampede",
        attackPatterns: [
          {
            id: "miniboss_dread_walker_attack",
            name: "Heavy Minigun & Stampede",
            cooldown: 3.5,
            telegraphTime: 0.6,
            duration: 1.5,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.1,
        defenseBuff: 15,
        environmentalHazardsActive: false,
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.4,
        name: "Phase 2: Enraged Overdrive",
        attackPatterns: [
          {
            id: "miniboss_dread_walker_enrage",
            name: "Enraged Heavy Minigun & Stampede",
            cooldown: 2.5,
            telegraphTime: 0.4,
            duration: 1.2,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.35,
        defenseBuff: 5,
        environmentalHazardsActive: true,
      },
    ];
    return new BossController("miniboss_dread_walker", "Dreadnought Walker Beta", 650, phases);
  },
  miniboss_sniper_alpha: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Phase 1: Cloaked Overwatch & High-AP Rounds",
        attackPatterns: [
          {
            id: "miniboss_sniper_alpha_attack",
            name: "Cloaked Overwatch & High-AP Rounds",
            cooldown: 3.5,
            telegraphTime: 0.6,
            duration: 1.5,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.1,
        defenseBuff: 15,
        environmentalHazardsActive: false,
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.4,
        name: "Phase 2: Enraged Overdrive",
        attackPatterns: [
          {
            id: "miniboss_sniper_alpha_enrage",
            name: "Enraged Cloaked Overwatch & High-AP Rounds",
            cooldown: 2.5,
            telegraphTime: 0.4,
            duration: 1.2,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.35,
        defenseBuff: 5,
        environmentalHazardsActive: true,
      },
    ];
    return new BossController("miniboss_sniper_alpha", "Sniper Elite Ghost-Zero", 450, phases);
  },
  miniboss_flame_brute: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Phase 1: Napalm Mortar & Scorched Ground",
        attackPatterns: [
          {
            id: "miniboss_flame_brute_attack",
            name: "Napalm Mortar & Scorched Ground",
            cooldown: 3.5,
            telegraphTime: 0.6,
            duration: 1.5,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.1,
        defenseBuff: 15,
        environmentalHazardsActive: false,
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.4,
        name: "Phase 2: Enraged Overdrive",
        attackPatterns: [
          {
            id: "miniboss_flame_brute_enrage",
            name: "Enraged Napalm Mortar & Scorched Ground",
            cooldown: 2.5,
            telegraphTime: 0.4,
            duration: 1.2,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.35,
        defenseBuff: 5,
        environmentalHazardsActive: true,
      },
    ];
    return new BossController("miniboss_flame_brute", "Pyro-Behemoth Vulcan", 750, phases);
  },
  miniboss_shield_bastion: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Phase 1: Reflective Energy Dome & Stun Charge",
        attackPatterns: [
          {
            id: "miniboss_shield_bastion_attack",
            name: "Reflective Energy Dome & Stun Charge",
            cooldown: 3.5,
            telegraphTime: 0.6,
            duration: 1.5,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.1,
        defenseBuff: 15,
        environmentalHazardsActive: false,
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.4,
        name: "Phase 2: Enraged Overdrive",
        attackPatterns: [
          {
            id: "miniboss_shield_bastion_enrage",
            name: "Enraged Reflective Energy Dome & Stun Charge",
            cooldown: 2.5,
            telegraphTime: 0.4,
            duration: 1.2,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.35,
        defenseBuff: 5,
        environmentalHazardsActive: true,
      },
    ];
    return new BossController("miniboss_shield_bastion", "Aegis Bastion Commander", 800, phases);
  },
  miniboss_drone_carrier: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Phase 1: Continuous Micro-Drone Spawning",
        attackPatterns: [
          {
            id: "miniboss_drone_carrier_attack",
            name: "Continuous Micro-Drone Spawning",
            cooldown: 3.5,
            telegraphTime: 0.6,
            duration: 1.5,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.1,
        defenseBuff: 15,
        environmentalHazardsActive: false,
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.4,
        name: "Phase 2: Enraged Overdrive",
        attackPatterns: [
          {
            id: "miniboss_drone_carrier_enrage",
            name: "Enraged Continuous Micro-Drone Spawning",
            cooldown: 2.5,
            telegraphTime: 0.4,
            duration: 1.2,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.35,
        defenseBuff: 5,
        environmentalHazardsActive: true,
      },
    ];
    return new BossController("miniboss_drone_carrier", "Hive Carrier Drone Mk-II", 550, phases);
  },
  miniboss_shock_templar: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Phase 1: Chain Lightning Discharge",
        attackPatterns: [
          {
            id: "miniboss_shock_templar_attack",
            name: "Chain Lightning Discharge",
            cooldown: 3.5,
            telegraphTime: 0.6,
            duration: 1.5,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.1,
        defenseBuff: 15,
        environmentalHazardsActive: false,
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.4,
        name: "Phase 2: Enraged Overdrive",
        attackPatterns: [
          {
            id: "miniboss_shock_templar_enrage",
            name: "Enraged Chain Lightning Discharge",
            cooldown: 2.5,
            telegraphTime: 0.4,
            duration: 1.2,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.35,
        defenseBuff: 5,
        environmentalHazardsActive: true,
      },
    ];
    return new BossController("miniboss_shock_templar", "Tesla Arc Preceptor", 600, phases);
  },
  miniboss_cryo_stalker: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Phase 1: Freezing Blinks & Ice Caltrops",
        attackPatterns: [
          {
            id: "miniboss_cryo_stalker_attack",
            name: "Freezing Blinks & Ice Caltrops",
            cooldown: 3.5,
            telegraphTime: 0.6,
            duration: 1.5,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.1,
        defenseBuff: 15,
        environmentalHazardsActive: false,
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.4,
        name: "Phase 2: Enraged Overdrive",
        attackPatterns: [
          {
            id: "miniboss_cryo_stalker_enrage",
            name: "Enraged Freezing Blinks & Ice Caltrops",
            cooldown: 2.5,
            telegraphTime: 0.4,
            duration: 1.2,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.35,
        defenseBuff: 5,
        environmentalHazardsActive: true,
      },
    ];
    return new BossController("miniboss_cryo_stalker", "Frostbite Assassin", 500, phases);
  },
  miniboss_sapper_baron: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Phase 1: Sticky Cluster Mine Saturation",
        attackPatterns: [
          {
            id: "miniboss_sapper_baron_attack",
            name: "Sticky Cluster Mine Saturation",
            cooldown: 3.5,
            telegraphTime: 0.6,
            duration: 1.5,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.1,
        defenseBuff: 15,
        environmentalHazardsActive: false,
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.4,
        name: "Phase 2: Enraged Overdrive",
        attackPatterns: [
          {
            id: "miniboss_sapper_baron_enrage",
            name: "Enraged Sticky Cluster Mine Saturation",
            cooldown: 2.5,
            telegraphTime: 0.4,
            duration: 1.2,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.35,
        defenseBuff: 5,
        environmentalHazardsActive: true,
      },
    ];
    return new BossController("miniboss_sapper_baron", "Demolitionist Warlord", 700, phases);
  },
  miniboss_phase_assassin: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Phase 1: Phase-Through-Wall Ambush",
        attackPatterns: [
          {
            id: "miniboss_phase_assassin_attack",
            name: "Phase-Through-Wall Ambush",
            cooldown: 3.5,
            telegraphTime: 0.6,
            duration: 1.5,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.1,
        defenseBuff: 15,
        environmentalHazardsActive: false,
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.4,
        name: "Phase 2: Enraged Overdrive",
        attackPatterns: [
          {
            id: "miniboss_phase_assassin_enrage",
            name: "Enraged Phase-Through-Wall Ambush",
            cooldown: 2.5,
            telegraphTime: 0.4,
            duration: 1.2,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.35,
        defenseBuff: 5,
        environmentalHazardsActive: true,
      },
    ];
    return new BossController("miniboss_phase_assassin", "Quantum Shadow Operative", 520, phases);
  },
  miniboss_cyber_hound: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Phase 1: Pounce Frenzy & Laser Bark",
        attackPatterns: [
          {
            id: "miniboss_cyber_hound_attack",
            name: "Pounce Frenzy & Laser Bark",
            cooldown: 3.5,
            telegraphTime: 0.6,
            duration: 1.5,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.1,
        defenseBuff: 15,
        environmentalHazardsActive: false,
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.4,
        name: "Phase 2: Enraged Overdrive",
        attackPatterns: [
          {
            id: "miniboss_cyber_hound_enrage",
            name: "Enraged Pounce Frenzy & Laser Bark",
            cooldown: 2.5,
            telegraphTime: 0.4,
            duration: 1.2,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.35,
        defenseBuff: 5,
        environmentalHazardsActive: true,
      },
    ];
    return new BossController("miniboss_cyber_hound", "Cerberus Cyber-Hound Alpha", 580, phases);
  },
  miniboss_laser_platform: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Phase 1: Rotating Triple Laser Sweep",
        attackPatterns: [
          {
            id: "miniboss_laser_platform_attack",
            name: "Rotating Triple Laser Sweep",
            cooldown: 3.5,
            telegraphTime: 0.6,
            duration: 1.5,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.1,
        defenseBuff: 15,
        environmentalHazardsActive: false,
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.4,
        name: "Phase 2: Enraged Overdrive",
        attackPatterns: [
          {
            id: "miniboss_laser_platform_enrage",
            name: "Enraged Rotating Triple Laser Sweep",
            cooldown: 2.5,
            telegraphTime: 0.4,
            duration: 1.2,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.35,
        defenseBuff: 5,
        environmentalHazardsActive: true,
      },
    ];
    return new BossController("miniboss_laser_platform", "Crawler Beam Platform", 720, phases);
  },
  miniboss_void_parasite: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Phase 1: Ammo Siphon & Graviton Slow",
        attackPatterns: [
          {
            id: "miniboss_void_parasite_attack",
            name: "Ammo Siphon & Graviton Slow",
            cooldown: 3.5,
            telegraphTime: 0.6,
            duration: 1.5,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.1,
        defenseBuff: 15,
        environmentalHazardsActive: false,
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.4,
        name: "Phase 2: Enraged Overdrive",
        attackPatterns: [
          {
            id: "miniboss_void_parasite_enrage",
            name: "Enraged Ammo Siphon & Graviton Slow",
            cooldown: 2.5,
            telegraphTime: 0.4,
            duration: 1.2,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.35,
        defenseBuff: 5,
        environmentalHazardsActive: true,
      },
    ];
    return new BossController("miniboss_void_parasite", "Dimensional Void Leech", 480, phases);
  },
  miniboss_heavy_breacher: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Phase 1: Double-Slug Breacher & Knockback Immunity",
        attackPatterns: [
          {
            id: "miniboss_heavy_breacher_attack",
            name: "Double-Slug Breacher & Knockback Immunity",
            cooldown: 3.5,
            telegraphTime: 0.6,
            duration: 1.5,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.1,
        defenseBuff: 15,
        environmentalHazardsActive: false,
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.4,
        name: "Phase 2: Enraged Overdrive",
        attackPatterns: [
          {
            id: "miniboss_heavy_breacher_enrage",
            name: "Enraged Double-Slug Breacher & Knockback Immunity",
            cooldown: 2.5,
            telegraphTime: 0.4,
            duration: 1.2,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.35,
        defenseBuff: 5,
        environmentalHazardsActive: true,
      },
    ];
    return new BossController("miniboss_heavy_breacher", "Point-Man Juggernaut", 850, phases);
  },
  miniboss_toxic_infiltrator: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Phase 1: Acid Pool Throw & Gas Shroud",
        attackPatterns: [
          {
            id: "miniboss_toxic_infiltrator_attack",
            name: "Acid Pool Throw & Gas Shroud",
            cooldown: 3.5,
            telegraphTime: 0.6,
            duration: 1.5,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.1,
        defenseBuff: 15,
        environmentalHazardsActive: false,
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.4,
        name: "Phase 2: Enraged Overdrive",
        attackPatterns: [
          {
            id: "miniboss_toxic_infiltrator_enrage",
            name: "Enraged Acid Pool Throw & Gas Shroud",
            cooldown: 2.5,
            telegraphTime: 0.4,
            duration: 1.2,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.35,
        defenseBuff: 5,
        environmentalHazardsActive: true,
      },
    ];
    return new BossController("miniboss_toxic_infiltrator", "Corrosive Bio-Agent", 510, phases);
  },
  miniboss_tachyon_echo: () => {
    const phases: BossPhaseDef[] = [
      {
        phaseNumber: 1,
        hpThresholdPercent: 1.0,
        name: "Phase 1: Replays Player Attacks with 1s Delay",
        attackPatterns: [
          {
            id: "miniboss_tachyon_echo_attack",
            name: "Replays Player Attacks with 1s Delay",
            cooldown: 3.5,
            telegraphTime: 0.6,
            duration: 1.5,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.1,
        defenseBuff: 15,
        environmentalHazardsActive: false,
      },
      {
        phaseNumber: 2,
        hpThresholdPercent: 0.4,
        name: "Phase 2: Enraged Overdrive",
        attackPatterns: [
          {
            id: "miniboss_tachyon_echo_enrage",
            name: "Enraged Replays Player Attacks with 1s Delay",
            cooldown: 2.5,
            telegraphTime: 0.4,
            duration: 1.2,
            execute: (boss, player, arena) => {},
          },
        ],
        speedMultiplier: 1.35,
        defenseBuff: 5,
        environmentalHazardsActive: true,
      },
    ];
    return new BossController("miniboss_tachyon_echo", "Tachyon Mirror Echo", 620, phases);
  },
};

/** Major bosses added in Wave 1 (8 -> 11). The engine spawn hook resolves by id. */
export const WAVE1_MAJOR_BOSS_IDS = ["slag_colossus", "storm_harrier", "chronarch"] as const;

/** Intro / defeat lines and home biome for the Wave 1 majors (shown by the spawn hook / boss UI). */
export const BOSS_INTROS: Record<string, { intro: string; defeat: string; arena: string }> = {
  slag_colossus: {
    intro: "The foundry floor cracks open — the Colossus rises, dripping slag.",
    defeat: "The Colossus cools to black iron. The foundry goes quiet.",
    arena: "foundry",
  },
  storm_harrier: {
    intro: "Thunder without clouds. The Sky-Harrier folds its wings and dives.",
    defeat: "The storm breaks apart. The Harrier spirals down, silent at last.",
    arena: "spire",
  },
  chronarch: {
    intro: "The clock on the wall runs backwards. The Chronarch steps out of the second it just left.",
    defeat: "Time snaps forward. The Chronarch ages a thousand years in a breath.",
    arena: "archive",
  },
};
