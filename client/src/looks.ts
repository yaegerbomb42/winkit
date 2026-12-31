import { FIRST_CRATE_SKIN, crateSkin } from "@winkit/shared";
/*
 * What the rewards of a season look like, in the order of COSMETICS. Bright on purpose: whoever wears one is
 * easier to see, never harder.
 */
export interface Skin { name: string; /** The uniform, and the gear worn over it. */ a: number; b: number; /** 0 one colour, 1 stripes, 2 checks, 3 every colour at once. */ pattern: 0 | 1 | 2 | 3; metal: number }
export const SKINS: readonly Skin[] = [
  { name: "recruit", a: 0xffffff, b: 0xffffff, pattern: 0, metal: 0 }, { name: "founder", a: 0x7a5cff, b: 0xf0c987, pattern: 0, metal: 0 }, { name: "golden", a: 0xffc23a, b: 0xffdc82, pattern: 0, metal: 1 },
  { name: "cone", a: 0xff6a13, b: 0xf6f3ea, pattern: 0, metal: 0 }, { name: "flamingo", a: 0xff7fb0, b: 0xffc4d8, pattern: 0, metal: 0 }, { name: "bee", a: 0xffd21f, b: 0x2a2622, pattern: 1, metal: 0 },
  { name: "picnic", a: 0xf4efe4, b: 0xd8352c, pattern: 2, metal: 0 }, { name: "disco", a: 0xff5fd2, b: 0x5fe0ff, pattern: 3, metal: 0.5 },
];
/** What the shader is told about a skin. Patterns from this one on belong to skins from crates. */
const CRATE_PATTERNS = 4;
export interface Dye { a: number; b: number; c: number; pattern: number; metal: number; pearl: number; glow: number }
/** The colours and finish of any skin, a season's or one from a crate. */
export function dyeOf(i: number): Dye {
  const c = i >= FIRST_CRATE_SKIN ? crateSkin(i) : null; if (c) { const { metal, pearl, glow } = c.finish; return { a: c.palette.a, b: c.palette.b, c: c.palette.c, pattern: CRATE_PATTERNS + c.pattern, metal, pearl, glow }; }
  const s = SKINS[i] ?? SKINS[0]!; return { a: s.a, b: s.b, c: s.b, pattern: s.pattern, metal: s.metal, pearl: 0, glow: 0 };
}
type Rgb = readonly [number, number, number];
/** Multiplied into the brown of the churned-up earth. */
export const CRATER_TINTS: readonly Rgb[] = [[1, 1, 1], [9, 1.6, 7], [8, 8.5, 1], [2, 9, 1.6]];
/** Colours of what somebody leaves behind them in the air; each puff takes the next one. */
export const TRAILS: readonly (readonly Rgb[])[] = [[[0.9, 0.92, 0.95]], [[0.95, 0.12, 0.06]], [[0.35, 1, 0.72]], [[1, 0.2, 0.2], [1, 0.62, 0.1], [1, 0.95, 0.2], [0.25, 0.95, 0.35], [0.25, 0.55, 1], [0.75, 0.35, 1]]];

export interface Pose { /** Metres off the ground, turn about the middle and tip forward in radians. */ lift: number; turn: number; tip: number }
const STILL: Pose = { lift: 0, turn: 0, tip: 0 };
const FLOP = { every: 3.2, down: 0.35, stay: 1.8, up: 0.6 };
function flop(t: number): Pose {
  const s = t % FLOP.every, k = s < FLOP.down ? (s / FLOP.down) ** 2 : s < FLOP.down + FLOP.stay ? 1 : Math.max(0, 1 - (s - FLOP.down - FLOP.stay) / FLOP.up); return { lift: 0.16 * k, turn: 0, tip: -k * Math.PI / 2 };
}
/** Moves the whole body, `t` seconds in. */
export const POSES: readonly ((t: number) => Pose)[] = [() => STILL, (t) => ({ lift: Math.abs(Math.sin(t * 6)) * 0.42, turn: Math.sin(t * 3) * 0.25, tip: 0 }), (t) => ({ lift: 0, turn: t * 5, tip: 0 }), flop];

const MOST_WINS = 20, PER_WIN = 0.08;
export const crownSize = (wins: number): number => 1 + Math.min(wins, MOST_WINS) * PER_WIN;
/** How bright a colour is to the eye, 0 to 1. */
export function luminance(hex: number): number { const f = (n: number): number => (((hex >> n) & 255) / 255) ** 2.2; return 0.2126 * f(16) + 0.7152 * f(8) + 0.0722 * f(0); }
