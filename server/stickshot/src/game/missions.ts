import {
  levelAlley,
  levelArchive,
  levelAsh,
  levelAutoclave,
  levelChapel,
  levelCoupling,
  levelCourtyard,
  levelCryo,
  levelDeadend,
  levelDocks,
  levelGaps,
  levelKeep,
  levelLast,
  levelMetro,
  levelPipes,
  levelRedline,
  levelRustLine,
  levelSecondShift,
  levelSpire,
  levelVault,
  levelWatch,
  levelCore,
  levelMech,
} from "./levels.ts";
import type { BonusKind, MissionDef, MissionKind } from "./types";
import { EXPANDED_MISSIONS } from "./missions/ExpandedCampaign.ts";
import { applyCampaignRamp } from "./modes/Campaign.ts";

export function bonusLabel(kind?: BonusKind, n = 0): string {
  if (kind === "headhunter") return `Headhunter · land ${n} headshots`;
  if (kind === "sharpshooter") return "Sharpshooter · finish at 65%+ accuracy";
  if (kind === "clean") return "Flawless · take no damage";
  return "";
}

export const BASE_MISSIONS: MissionDef[] = [
  {
    id: "alley",
    no: 1,
    name: "First Ink",
    codename: "Alley",
    brief: "A quiet street that is not quiet. Cross it. Use the door at the far end.",
    situation:
      "K crew claims this block after dark. One walker on the pavement, a shooter parked on the loading ledge, more in the stairwell shadow.",
    goal: "Cross the alley to the far service door before the patrol swaps shifts.",
    threat: "Light. Walkers on the floor, one shooter with an elevated sightline over the mid-lane.",
    intel: ["The spike bed under the middle gap eats anything that falls short.", "The upper ledges skip the whole lane fight if you can make the first slab."],
    bonus: "clean",
    kind: "extract",
    parTime: 45,
    build: levelAlley,
  },
  {
    id: "courtyard",
    no: 2,
    name: "Red Roster",
    codename: "Yard",
    brief: "Hostiles on the floor and the balconies. The door stays shut until the roster is empty.",
    situation:
      "A walled yard running crew business out of a balcony office. Every one of them knows the yard is theirs, which is exactly why they do not expect you in it.",
    goal: "Empty the roster — every hostile down — then take the door.",
    threat: "Mixed. Ground walkers plus two shooters holding high balconies with clean angles on the center court.",
    intel: ["The center walkway is a shooting gallery from both balconies. Take the side slabs in.", "Bait a rusher onto your muzzle, then swing up while his friends reform."],
    bonus: "sharpshooter",
    kind: "exterminate",
    parTime: 55,
    build: levelCourtyard,
  },
  {
    id: "gaps",
    no: 3,
    name: "Don't Look Down",
    codename: "Drop",
    brief: "Pits, moving plates, a bounce pad. The ink at the bottom is not a suggestion.",
    situation: "An unfinished drop between rooftops. Crew engineers rigged moving plates over the pit to move contraband. Nobody maintained them.",
    goal: "Cross the pit run and reach the exit door on the far side.",
    threat: "Gravity first. A few walkers work the near ledges, but the plates and spikes do most of their recruiting.",
    intel: ["Moving plates carry you — ride them instead of racing them.", "The bounce pad flings you above spike range. Commit to it, don't halfway jump it."],
    bonus: "clean",
    kind: "extract",
    parTime: 70,
    build: levelGaps,
  },
  {
    id: "archive",
    no: 4,
    name: "Paper Trail",
    codename: "Stacks",
    brief: "Five caches on the shelves. Take every one, then walk out.",
    situation:
      "Crew bookkeeping lives in a decommissioned records hall: five paper caches shelved from floor to rafters. Burning it would start a war. Quietly taking it ends one.",
    goal: "Recover all five caches from the stacks, then use the staff door.",
    threat: "Clerks don't carry guns — the shooters covering the aisles do. Drones sweep the top rows.",
    intel: ["Work the shelves back-to-front so you're never crossing an open aisle twice.", "Each grab makes noise. Expect callers once the count starts moving."],
    bonus: "headhunter",
    bonusN: 4,
    kind: "collect",
    parTime: 80,
    collectNeed: 5,
    build: levelArchive,
  },
  {
    id: "watch",
    no: 5,
    name: "Hold the Line",
    codename: "Roof",
    brief: "They come in waves. Last fifty seconds. The hatch opens when the clock dies.",
    situation:
      "You took something they want back. They know the roof access is the only way out, so that is where they are going — all of them.",
    goal: "Hold the rooftop until the clock runs out, then take the hatch.",
    threat: "Waves from both ladder lines. Shooters screen while walkers close. It does not stop coming until time is up.",
    intel: ["Center yourself between the two spawn lines — never let both flank you.", "Health drops matter more than kills here. Spend ink, not skin."],
    bonus: "sharpshooter",
    kind: "survive",
    parTime: 50,
    surviveTime: 50,
    build: levelWatch,
  },
  {
    id: "pipes",
    no: 6,
    name: "Below Grade",
    codename: "Sewer",
    brief: "Low pipes, acid, drones in the dark. Bounce the gaps. Find the grate.",
    situation: "Crew moves product through the storm drains. Tonight the schedule says a shipment passes under third avenue. You are the delay.",
    goal: "Traverse the drain line to the outlet grate before the shipment clears it.",
    threat: "Drones hunt the open channels. Acid pools line the low runs. Ceiling clearance kills careless jumps.",
    intel: ["Pipes sweat. Slabs are slicker than they look — land flat, land early.", "Kill drones fast: their overhead angle ruins every crouch cover in the tunnel."],
    bonus: "headhunter",
    bonusN: 3,
    kind: "extract",
    parTime: 75,
    build: levelPipes,
  },
  {
    id: "docks",
    no: 7,
    name: "Low Tide",
    codename: "Piers",
    brief: "Black water under the boards. Bounce the gaps, watch the drones, make the far warehouse.",
    situation: "Containers roll off tonight's barge straight into crew hands. The pier between you and them has rotted through in three places.",
    goal: "Make the far warehouse door across the broken piers.",
    threat: "Drones over open water and walkers among the containers. The water takes care of anyone who miscalculates.",
    intel: ["Count planks before you leap — the dry gaps lie about being jumpable.", "Container tops are safer than the boardwalk. Everything on the ground fights fair-tilted."],
    bonus: "clean",
    kind: "extract",
    parTime: 80,
    build: levelDocks,
  },
  {
    id: "metro",
    no: 8,
    name: "Night Shift",
    codename: "Station",
    brief: "Both tunnels feed the platform. Hold forty-five seconds. The service door opens after.",
    situation: "The last train never came. Instead the crew sent everyone they could pull off night shift, from both tunnel mouths at once.",
    goal: "Hold the platform for forty-five seconds, then use the service door.",
    threat: "Two-axis pressure: walkers down the ramps, shooters and drones along the platform edge. No rear exit until the clock dies.",
    intel: ["Fight from the benches — the platform rail blocks low shots without blocking yours.", "When the horn sounds the end, expect one last rush for the door. Don't stand in front of it."],
    bonus: "sharpshooter",
    kind: "survive",
    parTime: 45,
    surviveTime: 45,
    build: levelMetro,
  },
  {
    id: "keep",
    no: 9,
    name: "The Mark",
    codename: "Keep",
    brief: "A brute on the throne. Put him down. The door behind him is yours after that.",
    situation: "The name at the top of every ledger sits behind stone walls and two squads of staff who will die enthusiastic about their job.",
    goal: "Put down the mark, then walk out through his own door.",
    threat: "One brute with armor and reach, screened by turrets on the approach. He shoots back harder than anything you have met.",
    intel: ["Turrets telegraph half a second before firing. That half-second is your whole plan.", "The brute shrugs body shots. His chin does not."],
    bonus: "headhunter",
    bonusN: 4,
    kind: "hunt",
    parTime: 80,
    build: levelKeep,
  },
  {
    id: "chapel",
    no: 10,
    name: "Silent Bell",
    codename: "Nave",
    brief: "Four caches: lofts, altar, rafters. Shooters in the choir. Take the paper and leave.",
    situation: "The crew launders everything through a deconsecrated chapel. Four caches sit in the loft, at the altar, and up in the bell rafters.",
    goal: "Recover all four caches spread across the nave's heights, then leave by the vestry.",
    threat: "Shooters stationed in the choir gallery hold every long angle in the building. The columns are the only honest cover.",
    intel: ["Column to column. Never cross the nave open-air when a gallery shooter is facing you.", "The highest cache covers the altar like a sniper nest in reverse — clear the loft first."],
    bonus: "headhunter",
    bonusN: 5,
    kind: "collect",
    parTime: 90,
    collectNeed: 4,
    build: levelChapel,
  },
  {
    id: "spire",
    no: 11,
    name: "High Mark",
    codename: "Crown",
    brief: "Climb the tower. The mark waits at the crown. The door is up there with him.",
    situation: "Second name on the list learned about the first one, so he moved up. Literally: the penthouse crown of the tower, one staircase, zero elevators he trusts.",
    goal: "Scale the tower, put down the mark at the crown, take the roof door.",
    threat: "He pays better as altitude increases — turrets below, guards mid-tower, him and his best at the top.",
    intel: ["Dash cancels fall distance. Spent dashes on the descent kill slower than patience.", "Every landing is a checkpoint of enemies cleared. Clear it or climb around it."],
    bonus: "clean",
    kind: "hunt",
    parTime: 85,
    build: levelSpire,
  },
  {
    id: "last",
    no: 12,
    name: "Last Door",
    codename: "Gauntlet",
    brief: "The whole run in the rain. Three caches, a brute, one door. Don't waste the ink.",
    situation: "Everything ends in the same wet street where it started. Three caches confirm what the ledgers say, then the biggest remaining name meets you between here and the last door.",
    goal: "Take three caches across the gauntlet, put down the final mark, and use the last door.",
    threat: "All of it. Rain, spans, drones, caches, and a brute blocking the endgame. Everything you have practiced, at once.",
    intel: ["Rain shortens sightlines on both sides. Close distance carefully, leave it fast.", "Cache counts get people killed. Grab, check corners, move. The door will be there."],
    bonus: "headhunter",
    bonusN: 6,
    kind: "collect",
    parTime: 140,
    collectNeed: 3,
    build: levelLast,
  },
  {
    id: "ash",
    no: 13,
    name: "Ashfall",
    codename: "Embers",
    brief: "The crew is done, but not gone. Three snipers hold the burned district. Sweep it.",
    situation:
      "The ledgers named everyone who was anyone. What is left of the crew are nobodies with long rifles, squatting in the block that burned last winter. They are not protecting anything anymore — they are waiting for you.",
    goal: "Sweep the burned district and put down every remnant, then use the far gate.",
    threat: "Three snipers with laser sights own every long street. Walkers and a drone screen the gaps between perches. Break the sightlines or die in them.",
    intel: [
      "The red beam tracks you while it is faint — it only means death once it goes solid. Move the moment it locks.",
      "Kill order matters: take the low screens first so you can reach the perches without a beam on your back.",
    ],
    bonus: "clean",
    kind: "exterminate",
    parTime: 95,
    build: levelAsh,
  },
  {
    id: "secondshift",
    no: 14,
    name: "Second Shift",
    codename: "Ingot",
    brief: "A new outfit hung their plates on the foundry doors overnight. Cross the floor, read the numbers, take the far gate.",
    situation:
      "The Ferro Trust doesn't want the district — it wants what the crew never finished moving: scrap manifests, melting ledgers, one name that kept shipping. Their plate carriers hold the lanes while the cannon teams watch from the catwalks.",
    goal: "Cross the foundry floor to the far exit before the second shift relieves the first.",
    threat: "Plate carriers shrug off frontal fire and cannon teams throw spreads. Flank the shields or go over the top.",
    intel: [
      "Front shots ring off their plates — jump their heads or take the plate side from behind.",
      "Canned charge on the catwalk turns every weapon into a twin. Grab it before the patrol line.",
    ],
    bonus: "clean",
    kind: "extract",
    parTime: 55,
    build: levelSecondShift,
  },
  {
    id: "rustline",
    no: 15,
    name: "Rust Line",
    codename: "Conveyor",
    brief: "The foundry line is still hot and the whole floor is theirs. Empty the roster before the ingots cool.",
    situation:
      "Three shifts of Ferro muscle stacked along the conveyors — rifle crews on the catwalks, plates down on the deck, and the dollies still moving between them. Nobody has shut the line off since the takeover, which is exactly why they missed the door.",
    goal: "Clear every hostile on the foundry floor, then use the top gate.",
    threat: "Everything runs in pairs: a plate team on the deck and a cannon over your head. Split them first.",
    intel: [
      "The bounce pad flings you onto the catwalk behind the top cannon crews. Use the height to backshot the plates.",
      "Overdrive shines here — twin muzzles chew a plate wall in half the time.",
    ],
    bonus: "headhunter",
    bonusN: 5,
    kind: "exterminate",
    parTime: 65,
    build: levelRustLine,
  },
  {
    id: "coupling",
    no: 16,
    name: "Coupling",
    codename: "Siding",
    brief: "The manifests moved off the foundry and onto the cars. Three caches, one train yard, no brakes.",
    situation:
      "Ferro keeps its books in a staging yard where the cars wait for the morning freights. Coupling schedules are the only security — the crew clocks in by sunrise and out by sunset, and the siding is dead quiet in between.",
    goal: "Recover the three manifest caches from the cars, then take the far gate.",
    threat: "Rooftop gunners own the long walks. Plate carriers guard the couplings between cars. The dark between cars bites.",
    intel: [
      "Car roofs are high ground with no cover. Take the rooftop gunners first, then walk the line openly.",
      "The mover gantry crosses the last ground gap — ride it instead of racing it.",
    ],
    bonus: "sharpshooter",
    kind: "collect",
    parTime: 75,
    collectNeed: 3,
    build: levelCoupling,
  },
  {
    id: "deadend",
    no: 17,
    name: "Dead End",
    codename: "Roundhouse",
    brief: "You're cut off in the roundhouse with sixty seconds of crew rotations incoming. Hold the apron.",
    situation:
      "The yard's day crew spotted you before you found the caches, and the roundhouse is the only door that doesn't slam onto a platform edge. So you hold it. Sixty seconds, five shifts, no way but through.",
    goal: "Hold the roundhouse apron until the next train closes the line, then take the gate.",
    threat: "Shifts arrive in escalating packages — plate pairs, cannon teams, and one brute at the closeout. Keep moving.",
    intel: [
      "The center slab is the high ground but it's also the target. Drop off the far side when the cannon teams plant.",
      "Armor plates are stocked on both perches. Top up between shifts, not during.",
    ],
    bonus: "clean",
    kind: "survive",
    parTime: 110,
    surviveTime: 60,
    build: levelDeadend,
  },
  {
    id: "cryo",
    no: 18,
    name: "Cryo",
    codename: "Amber Room",
    brief: "The one name that kept shipping works nights in the cryo plant. The amber room has one occupant now.",
    situation:
      "The Ferro Trust's fixer — the one who moves everything and answers to no one — parked herself in the cryo lab the company never finished decommissioning. Block freezers, one long room, and her personal plate detail on both sides.",
    goal: "Put down the mark in the amber room, then take the gate at the far end.",
    threat: "The mark is a cannon specialist with her own detail — plates up front, drones overhead, a brute on the gate.",
    intel: [
      "The mark doesn't move off her freezer line. Come in along the blocks, not down the middle.",
      "Freezer tops are clean headshot lanes — the plate detail can't cover them.",
    ],
    bonus: "headhunter",
    bonusN: 3,
    kind: "hunt",
    parTime: 80,
    build: levelCryo,
  },
  {
    id: "autoclave",
    no: 19,
    name: "Autoclave",
    codename: "Sterilization",
    brief: "The Trust's last floor runs under the hospital wing. Burn the roster. This is the clean sweep.",
    situation:
      "Every survivor of the Ferro outfit pulled back to one sterilized floor under the old hospital — the only place their ledgers say is 'clean.' They are not. You are.",
    goal: "Clear the autoclave floor of every hostile, then take the far locks.",
    threat: "The whole kit, one last time: plate walls, cannon spreads, drones on the ceilings, turrets on the balconies, and a brute behind the last airlock.",
    intel: [
      "Split every pack before you commit: plates low, cannons high. Overdrive is staged where the walls thicken.",
      "The final airlock vents a brute and a drone when it opens. Back up and let them come to you.",
    ],
    bonus: "clean",
    kind: "exterminate",
    parTime: 130,
    build: levelAutoclave,
  },
  {
    id: "redline",
    no: 20,
    name: "Redline",
    codename: "Day Shift",
    brief: "The stencil went up on the yard clock at sunrise. The door is open. The clock is not. Run the tracks.",
    situation:
      "One last courtesy from the Ferro Trust: they left the switchyard gate open and the redline clock counting down. What's mine is in the last car. What's theirs is every yard between you and it.",
    goal: "Cross the yard and reach the far gate before the redline clock hits zero.",
    threat: "No door to clear, no caches to find — just plates, cannon crossfire, and a clock that doesn't care.",
    intel: [
      "Speed beats subtlety: overdrive cans are staged on the line. Grab them, don't stop for bodies.",
      "The mover gantry bridges the spike cuts. Ride it or burn a dash over the gap.",
    ],
    bonus: "clean",
    kind: "race",
    parTime: 50,
    timeLimit: 55,
    build: levelRedline,
  },
  {
    id: "vault",
    no: 21,
    name: "The Vault",
    codename: "Cells",
    brief: "Three of ours are held in a stone vault. Reach every one, then walk them out.",
    situation:
      "The Ferro Trust keeps what it cannot buy in a converted strongroom: ledgers, hardware, and three people who know too much. The cells are open. The guards are not.",
    goal: "Reach all three hostages, then take the far door with them.",
    threat: "Plates and cannon teams hold the floor while snipers watch the catwalks. The east wing is a shooting gallery.",
    intel: [
      "Hostages follow the closest stick once freed. Clear a lane before you touch them.",
      "Two plates at opposite ends of the floor hold the vault shutter. You need a partner on both at once.",
      "The west chimney is a wall-jump climb. Armour sits at the top.",
    ],
    bonus: "clean",
    kind: "rescue",
    parTime: 130,
    build: levelVault,
  },
  {
    id: "core",
    no: 22,
    name: "Cold Core",
    codename: "Reactor",
    brief: "The reactor is the whole block's power. Hold it for a minute while they try to take it back.",
    situation:
      "You cut the Trust's ledger out of their own reactor housing. Now every crew left in the district is converging on the one room that cannot be abandoned.",
    goal: "Hold the reactor for sixty seconds, then take the service door.",
    threat: "Six escalating waves from both flanks, plus cannon crews on the catwalks. If the core hits zero, the run is over.",
    intel: [
      "Fight on the flanks, not the dais: anything that touches the core takes a bite out of it.",
      "The east vault needs both plates held at once — a co-op cache of armour and overdrive.",
      "Wall-jump the back chimney for a clean angle on anything stacking the dais.",
    ],
    bonus: "sharpshooter",
    kind: "defend",
    parTime: 90,
    surviveTime: 60,
    build: levelCore,
  },
  {
    id: "mech",
    no: 23,
    name: "Iron Choir",
    codename: "MK-II",
    brief: "They kept one machine for the day this happened. It is awake, and it has pylons.",
    situation:
      "The Trust's last asset is a siegedeck mech parked in the rail yard, wired to two shield pylons that make it untouchable while they breathe. Everything after this is paperwork.",
    goal: "Destroy the pylons, break the mech through three phases, then take the yard door.",
    threat: "Barrier until both pylons fall, missile barrages at range, a stomp that clears the deck, and a charge once it is hurt.",
    intel: [
      "Shots ring off the barrier. Kill the two pylons on the upper catwalks first.",
      "The cockpit is the weak spot: hit high on the chassis for double damage.",
      "Phase three lunges. Wall-jump the chimneys to break its line, then punish the turn.",
      "Both floor plates at once opens the overdrive vault. Bring a partner.",
    ],
    bonus: "headhunter",
    bonusN: 6,
    kind: "boss",
    parTime: 165,
    build: levelMech,
  },
];

/**
 * The campaign: all 64 ops in `no` order, each level built through the
 * difficulty ramp for its position (op 1 = baseline, op 64 = HP x2.89,
 * foes +75%, elites 25% — see modes/Campaign.ts). The wrap is per-mission
 * and deterministic; build() still returns a fresh Level every call.
 */
export const MISSIONS: MissionDef[] = [...BASE_MISSIONS, ...EXPANDED_MISSIONS].map((m) => ({
  ...m,
  build: () => applyCampaignRamp(m.build(), m.no - 1),
}));

/**
 * First mission in the campaign (op 1). The list is non-empty by
 * construction; throw rather than silently indexing into an empty list.
 */
export function firstMission(): MissionDef {
  const m = MISSIONS[0];
  if (!m) throw new Error("[missions] MISSIONS is empty");
  return m;
}

/**
 * Look a mission up by id. Throws on an unknown id: the old
 * `?? MISSIONS[0]` fallback silently loaded op 1 for a typo'd id.
 */
export function missionById(id: string): MissionDef {
  const m = MISSIONS.find((m) => m.id === id);
  if (!m) throw new Error(`[missions] unknown mission id: ${JSON.stringify(id)}`);
  return m;
}

export function missionByIndex(i: number): MissionDef {
  return MISSIONS[Math.max(0, Math.min(MISSIONS.length - 1, i))];
}

export function kindLabel(kind: MissionKind): string {
  if (kind === "exterminate") return "Clear";
  if (kind === "collect") return "Recover";
  if (kind === "survive") return "Hold";
  if (kind === "hunt") return "Hunt";
  if (kind === "race") return "Rush";
  if (kind === "boss") return "Break";
  if (kind === "defend") return "Defend";
  if (kind === "rescue") return "Rescue";
  return "Extract";
}
