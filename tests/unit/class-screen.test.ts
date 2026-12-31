import { describe, expect, it, vi } from "vitest";
import { MAX_CLASSES, STARTING_CLASSES, WEAPONS, WP, unpackFit, type FitSlot, type Part } from "@winkit/shared";
import { bodyHtml, cardLine, type ClassView, type Workshop } from "../../client/src/class-html";
import { press } from "../../client/src/class-screen";
import { callLine } from "../../client/src/class-call";
import { NEW_SET, activeClass, addClass, copyClass, deleteClass, moveClass, readClasses, renameClass, writeClasses, type ClassSet } from "../../client/src/classes";
import { changesBetween, statsOf } from "../../client/src/gun-stats";

vi.hoisted(() => vi.stubGlobal("matchMedia", () => ({ matches: false })));

/** A shop with so many parts in every place; each makes reloading 5% slower and aiming 2% quicker for every step of its number. */
const shop = (n: number): Workshop => ({
  parts: (_w: number, slot: FitSlot): Part[] => Array.from({ length: n }, (_, i) => ({ id: i + 1, name: `${slot} ${i + 1}`, summary: "A <part>" })),
  gun: (w, fit) => { const k = unpackFit(fit).reduce((a, b) => a + b, 0); return { ...WEAPONS[w]!, reload: WEAPONS[w]!.reload * (1 + k * 0.05), adsTime: WEAPONS[w]!.adsTime * (1 - k * 0.02) }; },
});
const view = (o: Partial<ClassView> = {}): ClassView => ({ set: NEW_SET, page: "primary", slot: 0, pictures: [], sure: false, shop: shop(0), ...o });
const run = (v: ClassView, ...acts: string[]): ClassView => acts.reduce(press, v);
const names = (s: ClassSet): string[] => s.list.map((c) => c.name);

describe("classes in the browser", () => {
  it("come back as they were saved", () => { const s = moveClass(renameClass(copyClass(NEW_SET), "Mine"), 1); expect(readClasses(writeClasses(s))).toEqual(s); });
  it.each([[null], ["{"], ["7"], ['{"v":99,"list":[{}],"active":0}'], ['{"v":1,"list":[],"active":0}'], ['{"v":1}']])("start over from %j", (t) => { expect(readClasses(t)).toBe(NEW_SET); });
  it("are cleaned when somebody wrote into the storage", () => { const s = readClasses(JSON.stringify({ v: 1, active: 40, list: Array(30).fill({ name: "<img>", primary: { weapon: 1e9 } }) })); expect(s.list).toHaveLength(MAX_CLASSES); expect(s.active).toBe(0); expect(s.list[0]).toMatchObject({ name: "img", primary: { weapon: WP.rifle } }); });
  it("can be added and copied up to ten, each with a name of its own", () => { let s = NEW_SET; for (let i = 0; i < 20; i++) s = i % 2 ? addClass(s) : copyClass(s); expect(s.list).toHaveLength(MAX_CLASSES); expect(new Set(names(s)).size).toBe(MAX_CLASSES); expect(names(copyClass(renameClass(NEW_SET, "Abcdefghijklmnop")))[1]).toBe("Abcdefghijklmn 2"); });
  it("can be deleted down to the last", () => { let s: ClassSet = { ...NEW_SET, active: 4 }; for (let i = 0; i < 20; i++) s = deleteClass(s); expect(s.list).toHaveLength(1); expect(activeClass(s)).toBe(STARTING_CLASSES[0]); });
  it("move in the list, and the one played stays the one played", () => { const s = moveClass(NEW_SET, 1); expect(names(s).slice(0, 2)).toEqual(["Rusher", "Assault"]); expect(activeClass(s).name).toBe("Assault"); expect(moveClass(NEW_SET, -1)).toBe(NEW_SET); });
  it("never change the set they are made from", () => { const before = JSON.stringify(NEW_SET); run(view(), "copy", "down", "gun:1", "perk:0:4", "delete", "delete"); expect(JSON.stringify(NEW_SET)).toBe(before); });
});
describe("the class screen", () => {
  it("changes guns, attachments and perks of the chosen class only", () => {
    const v = run(view({ shop: shop(3) }), "choose:1", `gun:${WP.rifle}`, "part:1:3", "page:secondary", "part:0:2", "page:perks", "perk:2:4"), c = v.set.list[1]!;
    expect(c).toMatchObject({ primary: { weapon: WP.rifle, fit: [0, 3, 0, 0] }, secondary: { fit: [2, 0, 0, 0] }, perks: [3, 3, 4] }); expect(v.set.list[0]).toBe(NEW_SET.list[0]); expect(press(v, "perk:2:4").set.list[1]!.perks[2]).toBe(0);
  });
  it("keeps attachments that fit the next gun too, and takes off the others", () => { const v = run(view({ shop: { ...shop(3), parts: (w, s) => (w === WP.sniper && s === "grip" ? [] : shop(3).parts(w, s)) } }), "part:0:2", "part:3:1", `gun:${WP.sniper}`); expect(activeClass(v.set).primary.fit).toEqual([2, 0, 0, 0]); });
  it("puts a camera in the third pocket, or nothing, and touches no gun there", () => { const v = run(view({ page: "lethal" }), "lethal:0", `gun:${WP.sniper}`, "part:0:1"); expect(activeClass(v.set).lethal).toBe(0); expect(activeClass(v.set).primary).toEqual(activeClass(NEW_SET).primary); expect(activeClass(press(v, "lethal:1").set).lethal).toBe(1); expect(bodyHtml(v)).toContain("Sticky Camera"); });
  it("asks before it deletes, and any other press takes that back", () => { const v = press(view(), "delete"); expect(bodyHtml(v)).toContain("Really delete?"); expect(run(v, "delete").set.list).toHaveLength(NEW_SET.list.length - 1); expect(run(v, "page:perks", "delete").set.list).toHaveLength(NEW_SET.list.length); });
  it.each([0, 1, 15])("looks right with %i parts in each place", (n) => { const h = bodyHtml(view({ shop: shop(n) })); expect((h.match(/data-do="part:/g) ?? []).length).toBe(n ? n + 1 : 0); expect(h.includes("No attachments fit")).toBe(n === 0); expect(h).not.toContain("<part>"); });
  it("opens the first place that has something, and says of the others that nothing fits", () => { const h = bodyHtml(view({ shop: { ...shop(2), parts: (w, s) => (s === "magazine" ? shop(2).parts(w, s) : []) } })); expect(h).toContain('data-do="part:2:1"'); expect(h.match(/Nothing fits/g)).toHaveLength(3); });
  it("shows what an attachment changes, in signs and words and not only in colour", () => { const h = bodyHtml(press(view({ shop: shop(4) }), "part:0:4")); expect(h).toContain("Reload +20%"); expect(h).toMatch(/Aim −8%<span class="sr"> better/); expect(h).toMatch(/Reload \+20%<span class="sr"> worse/); });
  it("marks one button in every group of choices", () => { for (const page of ["primary", "secondary", "lethal", "perks"] as const) { const h = bodyHtml(view({ page, shop: shop(2) })), groups = h.split('role="group"').slice(1); for (const g of groups.filter((q) => !q.includes('data-do="up"') || q.includes("choose:"))) expect(g.match(/aria-pressed="true"/g)?.length, g.slice(0, 60)).toBe(1); } });
  it("stops at ten and at one", () => { let v = view(); for (let i = 0; i < 9; i++) v = press(v, "add"); expect(bodyHtml(v)).toMatch(/data-do="add"[^>]*disabled/); while (v.set.list.length > 1) v = run(v, "delete", "delete"); expect(bodyHtml(v)).toMatch(/data-do="delete"[^>]*disabled/); });
  it("ignores presses that mean nothing", () => { const v = view(); expect(press(v, "fly:7")).toBe(v); expect(press(v, "choose:99").set).toBe(v.set); });
  it("tells on the menu what is played", () => { expect(cardLine(NEW_SET)).toContain("Long Wind"); });
});
describe("numbers of a gun", () => {
  it("has a value for every gun", () => { for (const g of WEAPONS) for (const s of statsOf(g)) expect(Number.isFinite(s.value), `${g.name}: ${s.name}`).toBe(true); });
  it("says nothing where nothing changed", () => { expect(changesBetween(WEAPONS[0]!, { ...WEAPONS[0]! })).toEqual([]); expect(changesBetween(WEAPONS[0]!, { ...WEAPONS[0]!, magazine: WEAPONS[0]!.magazine * 2 })).toEqual([{ name: "Magazine", text: "+100%", better: true }]); });
});
describe("the line in the corner", () => {
  it("counts down, offers, and says when it is coming", () => {
    const k = { ready: 6000, sent: false, worn: false }; expect(callLine(k, 0)).toEqual({ text: "Class in 1:40", ready: false }); expect(callLine(k, 6000).ready).toBe(true); expect(callLine({ ...k, ready: 0, sent: true }, 0).text).toContain("on its way"); expect(callLine({ ready: 0, sent: false, worn: true }, 9).text).toBe("");
  });
});
