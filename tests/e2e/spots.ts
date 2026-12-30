/*
 * Where the browser tests put people. `tests/unit/spots.test.ts` checks every one of them against the map, so a change
 * to the map that spoils one is known at once, not when a browser test fails for no apparent reason.
 */
type Spot = readonly [x: number, z: number];

/** The straight road north of town: six metres apart, a long way off, a start for runs and drives, and a point to walk towards. */
export const A: Spot = [100, -90], B: Spot = [100, -96], FAR: Spot = [100, -123], START: Spot = [100, -72], NORTH = -140;
/** Open grass for 65 metres north of it. */
export const FIELD: Spot = [-30, 75];
/** Six metres apart along a flat wall to the north of them. */
export const WALL: readonly [Spot, Spot] = [[54, 125], [60, 125]];
/** The middle of a waist-high row, to be crossed from north to south. */
export const SANDBAGS: Spot = [38, 72];
/** Twenty metres apart with a house between, which hides them from each other also after a step to the side. */
export const HIDDEN: readonly [Spot, Spot] = [[-73, -22], [-73, -2]];
/** Out of everybody's way. */
export const ASIDE: Spot = [-160, -78], ASIDE_TOO: Spot = [-160, -60];
