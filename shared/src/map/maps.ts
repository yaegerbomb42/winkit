import type { ModeId } from "../constants";
import type { GameMap } from "./builder";
import { meridian } from "./meridian";
import { OUTPOST } from "./outpost";

export const MAP = { outpost: 0, meridian: 1 } as const;
export const mapIndex = (mode: ModeId) => (mode === "br" ? MAP.meridian : MAP.outpost);
export const mapAt = (i: number): GameMap => (i === MAP.meridian ? meridian() : OUTPOST);
