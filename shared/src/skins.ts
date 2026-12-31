/*
 * The skins that come out of crates, made by rule: every palette in every pattern in every finish. All for show.
 * A skin is one number: which palette, pattern and finish by their place in the lists below. That number is saved
 * and sent, so NEVER reorder, remove or recolour an entry. New ones go to the end of their list.
 */
export interface Palette { key: string; name: string; /** The uniform, the gear and pattern, and an accent. */ a: number; b: number; c: number }
/** `rank` is how elaborate it is. Together with that of the finish it makes the rarity. */
export interface Rule { key: string; name: string; rank: 0 | 1 | 2 }
export interface Finish extends Rule { metal: number; pearl: number; glow: number }
export const RARITIES = ["Common", "Uncommon", "Rare", "Epic", "Legendary"] as const;

const p = (key: string, name: string, a: number, b: number, c: number): Palette => ({ key, name, a, b, c });
export const PALETTES: readonly Palette[] = [
  p("ember", "Ember", 0xff5a1f, 0xffd23f, 0x3a1a12), p("lagoon", "Lagoon", 0x19c3c9, 0xf4f1de, 0x0b4f6c), p("bubblegum", "Bubblegum", 0xff8ac4, 0x8ae0ff, 0xfff0f8), p("limeade", "Limeade", 0xb6f22c, 0x1f7a3d, 0xfdfff0),
  p("grape", "Grape Soda", 0x9a5cff, 0xffd84a, 0x2c1458), p("cherry", "Cherry", 0xff3b4e, 0xfff3ec, 0x5c0f1c), p("glacier", "Glacier", 0xbfe9ff, 0x4d8fe0, 0xffffff), p("mango", "Mango", 0xffb01f, 0xff4f6d, 0xfff1c9),
  p("mintchoc", "Mint Choc", 0x9df2cf, 0x5a3422, 0xfff8ec), p("peacock", "Peacock", 0x10b7a8, 0x6b3df0, 0xffd447), p("sunset", "Sunset", 0xff7a59, 0x7a3ff2, 0xffd36e), p("wasp", "Wasp", 0xfff04d, 0x2a2a2a, 0xffffff),
  p("coral", "Coral Reef", 0xff8f78, 0x1fa39a, 0xfff2e0), p("orchid", "Orchid", 0xd66bff, 0x38e0b0, 0xfff3ff), p("skyline", "Skyline", 0x5cb8ff, 0xff8b3d, 0xffffff), p("candycane", "Candy Cane", 0xfff5f5, 0xf02f46, 0x2fae66),
  p("blueprint", "Blueprint", 0x4f8aff, 0xd9ecff, 0x0a1f5c), p("toxic", "Toxic", 0xa6ff00, 0x8a2be2, 0x10240a), p("rosegold", "Rose Gold", 0xf2b5a0, 0xb5656a, 0xfff0e8), p("oceanic", "Deep Sea", 0x2f9bd6, 0x0d2f5e, 0xb7f7e8),
  p("pumpkin", "Pumpkin", 0xff8420, 0x2a1a3a, 0x9be04a), p("watermelon", "Watermelon", 0xff5f7a, 0x2fbf62, 0xfff6ee), p("royal", "Royal", 0xe9c04a, 0x4527b0, 0xfff7d8), p("ultra", "Ultra", 0xff2fd0, 0xffe93b, 0x2323ff),
  p("cloud", "Cloud Nine", 0xf2f4f8, 0xa9b8cc, 0x5f7390), p("sherbet", "Sherbet", 0xffc48a, 0xff8fd0, 0xa5f0e0), p("volt", "Volt", 0xe8ff1a, 0x00b8ff, 0x1a1a2e), p("brick", "Brickyard", 0xd9553a, 0xf0d6b0, 0x5c2c20),
  p("seafoam", "Seafoam", 0x8ff0d0, 0x2a7f9e, 0xfffbe6), p("lavender", "Lavender", 0xc9b5ff, 0x6f5bd0, 0xfff6c2), p("honey", "Honeypot", 0xffc531, 0x7a3b0e, 0xfff4d0), p("lifeboat", "Lifeboat", 0xe6fbff, 0xff5d3b, 0x2b4c7e),
  p("tropic", "Tropic", 0x00d68f, 0xff3f8e, 0xffe14d), p("plum", "Plum Jam", 0xc06ad0, 0x4a1248, 0xffc7e8), p("cobalt", "Cobalt", 0x4c8dff, 0xffcf33, 0xffffff), p("peach", "Peach", 0xffcba8, 0xff6f61, 0x8a4fff),
  p("jade", "Jade", 0x3fd08a, 0x0e5c46, 0xf0ffe0), p("signal", "Signal Red", 0xff3030, 0xffffff, 0x1c1c1c), p("denim", "Denim", 0x7da7d9, 0x2b4a7d, 0xf2d9a0), p("melonade", "Melonade", 0xffd0b5, 0x6ed48a, 0xff7f50),
  p("cyber", "Cyber", 0x00f0ff, 0xff00a0, 0x1b0b3b), p("popsicle", "Popsicle", 0xff6fa0, 0x6fd0ff, 0xfff26f), p("saffron", "Saffron", 0xff9f1c, 0x0f7173, 0xf7f3e3), p("berry", "Berry Mix", 0xe0457b, 0x3b1c6e, 0x9be7ff),
  p("marigold", "Marigold", 0xffd000, 0xe03616, 0xfff8d6), p("iceberry", "Iceberry", 0xb8d8ff, 0xe0408a, 0xffffff), p("gator", "Gator", 0x7fd63a, 0xffb000, 0x1d3b1d), p("raspberry", "Raspberry", 0xff4f8b, 0x331020, 0xffe0ea),
  p("porcelain", "Porcelain", 0xffffff, 0x2257c5, 0xc9a227), p("cocoa", "Cocoa", 0xd9a066, 0x4a2614, 0xfff1dc), p("aurora", "Aurora", 0x5effa9, 0x5a4bff, 0xff77e1), p("flamenco", "Flamenco", 0xff4a1c, 0x1a1a1a, 0xffd0b0),
  p("mauve", "Mauve", 0xd9a0c0, 0x5f7fa8, 0xfff5e6), p("harbor", "Harbour", 0x58c4dd, 0xf25f3a, 0x14304d), p("banana", "Banana Split", 0xffe97a, 0x3bb273, 0xff6b6b), p("nebula", "Nebula", 0xb58cff, 0xff5cae, 0x1a0f4a),
  p("surf", "Surf Shack", 0x3ee0d0, 0xffe0a0, 0xff6a4d), p("rust", "Rust Bucket", 0xe8833a, 0x2f4858, 0xf6e7cb), p("neonrose", "Wild Rose", 0xff5c8a, 0xc8ff3d, 0x2a0a2a), p("frostbite", "Frostbite", 0xa0f0ff, 0x7a5cff, 0x102a4a),
  p("tangerine", "Tangerine", 0xff9040, 0xffffff, 0x00a6a6), p("pistachio", "Pistachio", 0xcfe8a0, 0xe87ea1, 0x5c7a3a), p("sapphire", "Sapphire", 0x6a8aff, 0x9cffef, 0x1a1f6e), p("circus", "Circus", 0xff4040, 0xffd000, 0x2060e0),
];
const r = (key: string, name: string, rank: 0 | 1 | 2): Rule => ({ key, name, rank });
/** Drawn by the shader in client/src/render/kit.ts, in this order. */
export const PATTERNS: readonly Rule[] = [
  r("team", "Team Kit", 0), r("hoops", "Hoops", 0), r("checks", "Checks", 0), r("fade", "Fade", 0), r("sash", "Sash", 0), r("dots", "Dots", 0),
  r("blobs", "Blobs", 1), r("zigzag", "Zigzag", 1), r("tartan", "Tartan", 1), r("pixels", "Pixels", 1), r("waves", "Waves", 1), r("splatter", "Splatter", 1),
  r("tiger", "Tiger", 2), r("leopard", "Leopard", 2), r("honeycomb", "Honeycomb", 2), r("scales", "Scales", 2), r("dipped", "Dipped", 2), r("marble", "Marble", 2),
];
export const FINISHES: readonly Finish[] = [
  { ...r("cotton", "", 0), metal: 0, pearl: 0, glow: 0 }, { ...r("chrome", "Chrome", 1), metal: 1, pearl: 0, glow: 0 }, { ...r("pearl", "Pearl", 2), metal: 0.35, pearl: 1, glow: 0 }, { ...r("neon", "Neon", 2), metal: 0, pearl: 0, glow: 1 },
];

/** Numbers below this are the skins of the seasons (COSMETICS.skin). */
export const FIRST_CRATE_SKIN = 256;
const PALETTE_ROOM = 256, PATTERN_ROOM = 64;
export interface CrateSkin { /** What is worn, saved and sent. */ n: number; id: string; name: string; rarity: number; palette: Palette; pattern: number; finish: Finish }
const numberOf = (palette: number, pattern: number, finish: number): number => FIRST_CRATE_SKIN + palette + PALETTE_ROOM * (pattern + PATTERN_ROOM * finish);

/** The skin with this number, or null when there is none. */
export function crateSkin(n: number): CrateSkin | null {
  const k = n - FIRST_CRATE_SKIN; if (!Number.isInteger(n) || k < 0) return null;
  const pattern = Math.floor(k / PALETTE_ROOM) % PATTERN_ROOM, palette = PALETTES[k % PALETTE_ROOM], rule = PATTERNS[pattern], finish = FINISHES[Math.floor(k / (PALETTE_ROOM * PATTERN_ROOM))];
  if (!palette || !rule || !finish) return null;
  return { n, id: `${palette.key}-${rule.key}-${finish.key}`, name: [finish.name, palette.name, rule.name].filter(Boolean).join(" "), rarity: rule.rank + finish.rank, palette, pattern, finish };
}
/** The number of every skin there is, by rarity. */
export const CRATE_SKINS: readonly (readonly number[])[] = RARITIES.map((_, rarity) =>
  FINISHES.flatMap((f, k) => PATTERNS.flatMap((q, j) => (q.rank + f.rank === rarity ? PALETTES.map((_p, i) => numberOf(i, j, k)) : []))));
export const CRATE_SKIN_COUNT = CRATE_SKINS.reduce((n, l) => n + l.length, 0);

/** What a crate is. The same numbers are used to draw and to tell people beforehand. */
export const SKIN_CRATE = { cents: 100, currency: "usd", skins: 3, /** Chance of each rarity for each skin, in hundredths of a percent. */ odds: [6000, 2500, 1000, 400, 100] } as const;
export const ODDS_TOTAL = 10000;

/** What the page is told about the shop. `off` holds countries it does not sell to. */
export interface ShopInfo { open: boolean; /** No real money. */ test: boolean; off: readonly string[]; contact: string }
/** What somebody bought: skins, crates that are still shut, and whether a payment was sent back lately. */
export interface Holding { owned: number[]; crates: string[]; refused: boolean }
