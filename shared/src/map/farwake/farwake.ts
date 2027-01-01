import type { ItemKind } from "../../constants";
import { mulberry } from "../../math";
import { dealt } from "../armament";
import { MapBuilder, type GameMap } from "../builder";
import { truck } from "../props";
import { Kit, type Frame } from "./kit";
import { camp, hamlet, lookout, mill, quarry, relay, yard } from "./places";
import { station } from "./station";
import { dress, type Plot } from "./wild";

/*
 * Farwake: the cold valley of the survival game next door, as a map for everybody against everybody. A dam closes it in
 * the north with a frozen lake behind; below lie the station, a hamlet, a saw mill and a quarry between spruces.
 */
export const FARWAKE = { id: "farwake", x: 150, z: 120, /** Height of the ice behind the dam. */ ice: 5.5 } as const;
const { x: X, z: Z } = FARWAKE, SKY = 230, DEEP = -14;
const STATION: Frame = { x: -10, z: -34 }, LAKE = { x0: -72, x1: 52, z1: -81.9 } as const;
/** The stream below the spillway: shallow enough to step in and out anywhere. */
const STREAM = { x0: -14, x1: -6, z0: -69.5, depth: 0.3 } as const, ROAD = { z0: 32.5, z1: 38.5 } as const;
const ROCK = 0xb9bcc0, ICE = 0xd3e3ec, TURF = 0xd2d8c0;

/** Every place with the middle it stands around and half its size, where nothing grows. */
const PLACES: readonly (readonly [build: (k: Kit) => void, at: Frame, hx: number, hz: number])[] = [
  [(k) => hamlet(k, 11), { x: -92, z: 10 }, 23, 16], [(k) => mill(k, 5), { x: -78, z: 76 }, 23, 13], [quarry, { x: 98, z: 64 }, 19, 20], [yard, { x: 100, z: -30 }, 20, 14],
  [(k) => camp(k, 0), { x: 24, z: 88 }, 11, 11], [(k) => camp(k, 1), { x: -118, z: -62, turn: 1 }, 11, 11], [(k) => camp(k, 2), { x: 128, z: 8, turn: 3 }, 11, 11], [(k) => camp(k, 3), { x: -128, z: 62, turn: 1 }, 11, 11],
  [lookout, { x: -36, z: 52 }, 4, 4], [lookout, { x: 58, z: 100, turn: 2 }, 4, 4], [lookout, { x: 66, z: -58, turn: 1 }, 4, 4], [lookout, { x: -62, z: -44, turn: 3 }, 4, 4],
];
/** Flat-topped hills with a way up on two sides. */
const KNOLLS = [{ x: 112, z: -88, hx: 14, hz: 11, h: 3 }, { x: -120, z: 98, hx: 11, hz: 8, h: 2.4 }, { x: 62, z: 8, hx: 9, hz: 9, h: 2.6 }, { x: -46, z: -14, hx: 8, hz: 9, h: 2 }] as const;

function ground(b: MapBuilder): void {
  const grass = (x0: number, x1: number, z0: number, z1: number): void => b.span(x0, x1, -1, 0, z0, z1, "grass", { tint: TURF });
  grass(-X - 4, STREAM.x0, -Z - 4, Z + 4); grass(STREAM.x1, X + 4, -Z - 4, Z + 4); grass(STREAM.x0, STREAM.x1, -Z - 4, STREAM.z0); b.span(STREAM.x0, STREAM.x1, -1, -STREAM.depth, STREAM.z0, Z + 4, "dirt", { tint: 0x8f9496 });
  b.span(LAKE.x0, LAKE.x1, 0, FARWAKE.ice, -Z - 4, LAKE.z1, "marble", { tint: ICE });
  b.span(STREAM.x0 - 0.5, STREAM.x1 + 0.5, -STREAM.depth, 0, ROAD.z0 - 0.4, ROAD.z1 + 0.4, "concrete");
  const way = (x0: number, x1: number, z0: number, z1: number, mat: "asphalt" | "dirt"): void => b.span(x0, x1, 0, 0.03, z0, z1, mat, { move: false, shot: false });
  way(-X, X, ROAD.z0, ROAD.z1, "asphalt"); way(1.5, 34, 24, ROAD.z0, "asphalt"); way(-70, -65, 7.6, ROAD.z0, "asphalt"); way(-64, -60, ROAD.z1, 62, "dirt"); way(96, 100, ROAD.z1, 46, "dirt"); way(88, 92, -17, ROAD.z0, "dirt"); way(22, 26, ROAD.z1, 78, "dirt");
}
function cliffs(b: MapBuilder, r: () => number): void {
  const put = (x: number, z: number, sx: number, sz: number, h: number): void => b.box(x, -1, z, sx, h + 1, sz, "rock", { yaw: (r() - 0.5) * 0.12, tint: ROCK });
  for (const s of [-1, 1]) { for (let x = -X; x < X; x += 9) put(x + 4.5, s * (Z + 1.6 + r() * 0.8), 9.6, 4.4, 11 + r() * 8); for (let z = -Z; z < Z; z += 9) put(s * (X + 1.6 + r() * 0.8), z + 4.5, 4.4, 9.6, 11 + r() * 8); }
  for (const x of [LAKE.x0 - 2.1, LAKE.x1 + 2.1]) for (let z = -Z; z < LAKE.z1 + 6; z += 8) put(x, z + 3, 4.6, 8.6, 9.5 + r() * 4); // The shoulders of the valley, either side of the lake
}
function knoll(b: MapBuilder, { x, z, hx, hz, h }: (typeof KNOLLS)[number]): void {
  b.span(x - hx, x + hx, 0, h - 0.3, z - hz, z + hz, "rock", { tint: ROCK }); b.span(x - hx - 0.05, x + hx + 0.05, h - 0.3, h, z - hz - 0.05, z + hz + 0.05, "grass", { tint: TURF });
  const run = h * 2.3, a = Math.atan2(h, run), len = Math.hypot(run, h); for (const s of [-1, 1]) { const px = s * Math.min(4, hx - 3); b.box(x + px, h / 2 - (h / 2) * Math.cos(a) - h / 2, z + s * (hz + run / 2 - (h / 2) * Math.sin(a)), 4.4, h, len, "grass", { yaw: s > 0 ? 0 : Math.PI, pitch: a, tint: TURF }); }
}
const SPARE: readonly (readonly [ItemKind, number, number])[] = [["armor", 62, 8], ["shotgun", -46, -14], ["launcher", -120, 98]];

function buildFarwake(): GameMap {
  const b = new MapBuilder("Farwake", FARWAKE.id, X, Z), r = mulberry(2024); ground(b); cliffs(b, r); KNOLLS.forEach((k) => knoll(b, k));
  station(new Kit(b, STATION)); for (const [build, at] of PLACES) build(new Kit(b, at)); relay(new Kit(b, { x: 112, z: -88, y: 3 })); for (const [kind, x, z] of SPARE) b.item(kind, x, z, KNOLLS.find((k) => k.x === x && k.z === z)!.h);
  truck(b, -40, 35.4, Math.PI / 2 + 0.15); truck(b, 66, 36, -1.4); truck(b, 12, 20, 0.3);
  b.map.stage = { x: -34, z: 22, yaw: Math.PI }; b.enclose(DEEP, SKY, DEEP);
  const plots: Plot[] = [...PLACES.map(([, at, hx, hz]) => ({ x: at.x, z: at.z, hx, hz })), ...KNOLLS.map((k) => ({ x: k.x, z: k.z, hx: k.hx + 1, hz: k.hz + k.h * 2.3 + 2 })), { x: 15, z: -12, hx: 22, hz: 38 }, { x: -10, z: -101, hx: 64, hz: 36 }, { x: -10, z: 26, hx: 5.5, hz: 96 }, { x: -34, z: 22, hx: 11, hz: 9 }];
  dress(b, plots, r); return { ...b.map, items: dealt(b.map.items) };
}
let built: GameMap | null = null;
/** Built on first use, like the other map. */
export const farwake = (): GameMap => (built ??= buildFarwake());
