import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CRATE_SKINS, CRATE_SKIN_COUNT, RARITIES, SKIN_CRATE, crateSkin, type ShopInfo } from "@winkit/shared";
import { cleanBuild, shopTraces, withoutShop } from "../../client/no-shop";
import { EVERYTHING, PAGE, codeOf, passFrom, shelf } from "../../client/src/shop/filter";
import { KEEP, PRICE, buyHtml, countries, cratesHtml, filtersHtml, gotHtml, oddsHtml, shelfHtml } from "../../client/src/shop/html";

const NOBODY: ReadonlySet<number> = new Set(), ALL = { ...EVERYTHING, mine: false }, some = CRATE_SKINS.map((l) => l[0]!), INFO: ShopInfo = { open: true, test: true, off: ["BE", "NL"], contact: "help@winkit.live" };
describe("the collection", () => {
  it("shows all skins page by page, none twice", () => { const first = shelf(ALL, NOBODY), seen = new Set<number>(); expect(first.total).toBe(CRATE_SKIN_COUNT); for (let page = 0; page < first.pages; page++) for (const s of shelf({ ...ALL, page }, NOBODY).skins) seen.add(s.n); expect(seen.size).toBe(CRATE_SKIN_COUNT); expect(first.skins).toHaveLength(PAGE); });
  it("shows what is owned, rarest first", () => { expect(shelf(EVERYTHING, new Set(some)).skins.map((s) => s.rarity)).toEqual([4, 3, 2, 1, 0]); });
  it("filters by words, rarity, pattern and finish together", () => {
    expect(shelf({ ...ALL, text: "  tiger NEON ember" }, NOBODY).skins.map((s) => s.name)).toEqual(["Neon Ember Tiger"]); const s = shelf({ ...ALL, rarity: 4, finish: "neon" }, NOBODY); expect(s.total).toBeGreaterThan(0); expect(s.skins.every((k) => k.rarity === 4 && k.finish.key === "neon")).toBe(true);
    expect(shelf({ ...ALL, pattern: 12 }, NOBODY).skins.every((k) => k.name.endsWith("Tiger"))).toBe(true); expect(shelf({ ...ALL, text: "nothing like it" }, NOBODY)).toMatchObject({ total: 0, pages: 1, page: 0 });
  });
  it("stays within its pages", () => { expect(shelf({ ...ALL, page: 1e6 }, NOBODY).page).toBe(shelf(ALL, NOBODY).pages - 1); expect(shelf({ ...ALL, page: -3 }, NOBODY).page).toBe(0); });
});
describe("a recovery code", () => { it("reads back however it was typed", () => { const p = "0123456789abcdef".repeat(2); expect(codeOf(p)).toBe("0123-4567-89AB-CDEF-0123-4567-89AB-CDEF"); expect(passFrom(` ${codeOf(p).toLowerCase().replaceAll("-", " ")} `)).toBe(p); for (const bad of ["", "xyz", codeOf(p).slice(1), `${p}0`]) expect(passFrom(bad)).toBeNull(); }); });
describe("the shop page", () => {
  it("shows price, odds, the tick and the terms before anything can be bought", () => { const h = buyHtml(INFO); for (const t of ["$1.00", "60%", "25%", "10%", "4%", "1%", "terms.html", "parent or guardian", "right to a refund", "Belgium or the Netherlands", "help@winkit.live", "Test mode"]) expect(h, t).toContain(t); expect(h).toMatch(/class="btn go pay" disabled/); expect(h).not.toMatch(/checkbox"[^>]*checked/); });
  it("says the same in its terms", () => { const h = readFileSync(new URL("../../client/public/terms.html", import.meta.url), "utf8"); RARITIES.forEach((r, i) => { expect(h).toContain(`${r} ${SKIN_CRATE.odds[i]! / 100}%`); }); expect(h).toContain(`${PRICE} (US dollars)`); expect(h).toContain(`holds ${SKIN_CRATE.skins} random skins`); });
  it("leaves out what does not apply", () => { const h = buyHtml({ open: true, test: false, off: [], contact: "" }); expect(h).not.toContain("Test mode"); expect(h).not.toContain("not sold"); expect(countries(["FR"])).toBe("France"); });
  it("tells how many skins each rarity has", () => { expect(oddsHtml().match(/<tr/g)).toHaveLength(5); expect(oddsHtml()).toContain("1,536 skins"); });
  it("offers crates to open, and explains money sent back", () => { expect(cratesHtml({ owned: [], crates: [], refused: false })).toBe(""); expect(cratesHtml({ owned: [], crates: ["a", "b"], refused: true })).toMatch(/not accepted[\s\S]*2 crates/); });
  it("lets only owned skins be worn", () => { const owned = new Set(some.slice(0, 2)), h = shelfHtml(shelf(ALL, owned), owned, some[0]!, ALL); expect(h).toContain("Not yours"); expect(gotHtml(some.slice(0, 3), some[0]!).match(/aria-pressed="true"/g)).toHaveLength(1); expect(gotHtml([some[4]!], 0)).toContain(crateSkin(some[4]!)!.name); expect(shelfHtml(shelf(EVERYTHING, NOBODY), NOBODY, 0, EVERYTHING)).toContain("No skins yet"); expect(shelfHtml(shelf({ ...ALL, text: "zzz" }, NOBODY), NOBODY, 0, ALL)).toContain("fewer filters"); });
  it("does not run what somebody searches for", () => { expect(filtersHtml({ ...ALL, text: `"><script>` }, 3)).not.toContain("<script>"); });
  it("says plainly that clearing the browser loses what was bought", () => { expect(KEEP).toContain("clearing its data loses them, also if you paid"); });
});
describe("builds for games portals", () => {
  const page = (name: string): string => readFileSync(new URL(`../../client/public/${name}`, import.meta.url), "utf8");
  it("have pages without the shop", () => { expect(shopTraces(page("privacy.html"))).not.toEqual([]); expect(shopTraces(withoutShop(page("privacy.html")))).toEqual([]); expect(withoutShop(page("privacy.html"))).toContain("Season progress"); });
  it("lose the terms, and fail when anything is left", () => {
    const dir = mkdtempSync(join(tmpdir(), "winkit-portal-")); try { for (const f of ["privacy.html", "terms.html"]) writeFileSync(join(dir, f), page(f)); cleanBuild(dir); expect(readdirSync(dir)).toEqual(["privacy.html"]); writeFileSync(join(dir, "a.js"), `fetch("/shop/buy")`); expect(() => { cleanBuild(dir); }).toThrow("a.js"); } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
