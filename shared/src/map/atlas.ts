import type { GameMap } from "./builder";
import { meridian } from "./meridian";

/* The maps there are. A browser is told the id of the one a match is on. */
const MAPS = { meridian } as const;
export type MapId = keyof typeof MAPS;
export const MAP_IDS = Object.keys(MAPS) as MapId[];
/** Where every match is played. */
export const MATCH_MAP: MapId = "meridian";
/** What a server said, checked: one that says nothing has only the first map. */
export const cleanMapId = (v: unknown): MapId => MAP_IDS.find((id) => id === v) ?? MATCH_MAP;
/** Built on first use and kept. */
export const mapById = (id: MapId): GameMap => MAPS[id]();
