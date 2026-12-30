import { CELL_SIDE, KIND, boxesOf, middleOf, onEdge, type Place, type Refusal } from "./building";
import type { MapBox } from "./map/builder";
import type { WorldPhysics } from "./physics";
import type { Structure } from "./structure";

/** Metres above and below the height asked for in which the ground is looked for, and how uneven it may be. */
const ABOVE = 1, BELOW = 1.5, UNEVEN = 1;
/** A piece this near the ground, in metres, stands on it. */
const RESTS = 0.3;
/** Bodies go through walls of the map no higher than this, so a wall may reach through a low ceiling. */
const CEILING = 2.4;
/** What is left free at the sides and at the bottom when asking whether the map is in the way, so that pieces can stand right beside it. */
const BESIDE = 0.25, SKIN = 0.1;

/** Heights of the map under a piece: at three points along an edge, or in the corners and the middle of a cell. */
function groundUnder(w: WorldPhysics, p: Place): number[] {
  const { x, z } = middleOf(p), from = p.h / 100 + ABOVE, d = CELL_SIDE * 0.38;
  const spots: [number, number][] = onEdge(p.kind) ? [-d, 0, d].map((a) => (p.turn === 0 ? [a, 0] : [0, a])) : [[0, 0], [-d, -d], [d, -d], [-d, d], [d, d]];
  return spots.map(([a, b]) => w.groundBelow(x + a, from, z + b, ABOVE + BELOW)).filter((v) => v >= 0).map((v) => from - v);
}
/** The room a piece needs, a little smaller than itself. `lift` metres at the bottom may be in the ground. */
function roomOf(p: Place, lift: number): MapBox[] {
  const { x, z } = middleOf(p), foot = p.h / 100, whole = boxesOf({ ...p, kind: onEdge(p.kind) ? KIND.wall : p.kind });
  if (p.kind === KIND.ramp || p.kind === KIND.roof) return whole.map((b) => ({ ...b, y: b.y + lift, sx: b.sx - 2 * BESIDE, sy: SKIN, sz: b.sz - 4 * BESIDE }));
  const top = p.kind === KIND.floor ? lift + SKIN : p.kind === KIND.half ? 1.1 : CEILING, wide = CELL_SIDE - 2 * BESIDE;
  return whole.map((b) => ({ ...b, x, z, y: foot + (lift + Math.max(top, lift + SKIN)) / 2, sy: Math.max(top - lift, SKIN), sx: onEdge(p.kind) && p.turn === 1 ? SKIN : wide, sz: onEdge(p.kind) && p.turn === 0 ? SKIN : wide }));
}

/**
 * Where a piece ends up when somebody asks for it here, as far as the map and the other pieces go. The page asks
 * the same to show it before it is there. It takes its height from what it touches, or else from the ground:
 * the lowest point under a wall, so that there is no gap, and the highest under everything else.
 */
export function siteOf(w: WorldPhysics, s: Structure, asked: Place): { place: Place; grounded: boolean } | Refusal {
  const { x, z } = middleOf(asked), edge = w.map.bounds; if (Math.abs(x) > edge.x || Math.abs(z) > edge.z) return "map";
  const ground = groundUnder(w, asked), low = Math.min(...ground), high = Math.max(...ground), touching = s.touching(asked);
  if (touching === null && (!ground.length || high - low > UNEVEN)) return "support";
  const place = { ...asked, h: touching ?? Math.round((onEdge(asked.kind) ? low : high) * 100) }, foot = place.h / 100;
  if (s.taken(place)) return "taken";
  const lift = SKIN + (ground.length && high - foot < UNEVEN ? Math.max(0, high - foot) : 0);
  if (roomOf(place, lift).some((b) => w.mapIn(b))) return "map";
  return { place, grounded: ground.some((g) => Math.abs(g - foot) < RESTS) };
}
