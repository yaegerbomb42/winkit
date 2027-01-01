import type { Mode } from "../teams";
import type { GameMap } from "./builder";
import { FARWAKE, farwake } from "./farwake/farwake";
import { meridian } from "./meridian";

/* Which map a match is on. Only the kind of match decides; a browser is told the map's id. */
const MAPS = { meridian, [FARWAKE.id]: farwake } as const;
export type MapId = keyof typeof MAPS;
export const MAP_IDS = Object.keys(MAPS) as MapId[];
export const mapIdOf = (mode: Mode): MapId => (mode === "farwake" ? FARWAKE.id : "meridian");
/** What a server said, checked: one that says nothing has only the first map. */
export const cleanMapId = (v: unknown): MapId => MAP_IDS.find((id) => id === v) ?? "meridian";
/** Built on first use and kept. */
export const mapById = (id: MapId): GameMap => MAPS[id]();
