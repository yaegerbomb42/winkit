import { CRATE_SKINS, crateSkin, type CrateSkin } from "@winkit/shared";

/* The collection: which of the thousands to show. */
export interface Wish { text: string; /** Numbers in their lists; -1 for all. */ rarity: number; pattern: number; finish: string; /** Only what is owned. */ mine: boolean; page: number }
export const EVERYTHING: Wish = { text: "", rarity: -1, pattern: -1, finish: "", mine: true, page: 0 };
export const PAGE = 24;
export interface Shelf { skins: CrateSkin[]; total: number; page: number; pages: number }
const words = (s: string): string[] => s.toLowerCase().split(/\s+/).filter(Boolean);
/** Rarest first, then by name. */
const order = (a: CrateSkin, b: CrateSkin): number => b.rarity - a.rarity || a.name.localeCompare(b.name);
let all: CrateSkin[] | null = null;
const every = (): CrateSkin[] => (all ??= CRATE_SKINS.flat().map((n) => crateSkin(n)!).sort(order));

export function shelf(w: Wish, owned: ReadonlySet<number>): Shelf {
  const asked = words(w.text), hits = every().filter((s) => (!w.mine || owned.has(s.n)) && (w.rarity < 0 || s.rarity === w.rarity) && (w.pattern < 0 || s.pattern === w.pattern) && (!w.finish || s.finish.key === w.finish) && asked.every((t) => s.name.toLowerCase().includes(t)));
  const pages = Math.max(1, Math.ceil(hits.length / PAGE)), page = Math.min(Math.max(0, w.page), pages - 1); return { skins: hits.slice(page * PAGE, (page + 1) * PAGE), total: hits.length, page, pages };
}

/** The browser's secret as a code to write down, and back again; null when it is none. */
export const codeOf = (pass: string): string => pass.toUpperCase().match(/.{1,4}/g)?.join("-") ?? "";
export function passFrom(code: string): string | null { const p = code.replace(/[\s-]/g, "").toLowerCase(); return /^[0-9a-f]{32}$/.test(p) ? p : null; }
