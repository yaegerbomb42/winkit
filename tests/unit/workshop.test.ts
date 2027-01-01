import { expect, it, vi } from "vitest";
import { FIT_SLOTS, WEAPONS, WP, cleanFit, gunOf, packFit, partsFor, type Fit } from "@winkit/shared";
import { WORKSHOP, bodyHtml, type ClassView } from "../../client/src/class-html";
import { NEW_SET, activeClass, readClasses, writeClasses } from "../../client/src/classes";
import { press } from "../../client/src/class-screen";
import { rangeEstimate } from "../../client/src/range-card";

vi.hoisted(() => vi.stubGlobal("matchMedia", () => ({ matches: false })));
const start: ClassView = { set: NEW_SET, page: "primary", slot: 0, pictures: [], sure: false, shop: WORKSHOP };
const run = (...actions: string[]) => actions.reduce(press, start);
it("keeps a shared part but never turns a suppressor into unrelated equipment", () => {
  const rifle = run("gun:" + WP.rifle, "part:1:1");
  expect(activeClass(press(rifle, "gun:" + WP.smg).set).primary.fit[1]).toBe(1);
  const bow = press(rifle, "gun:" + WP.bow);
  expect(activeClass(bow.set).primary.fit[1]).toBe(0);
  expect(bodyHtml(bow)).toContain("Limbs");
  expect(press(bow, "part:1:15")).toBe(bow);
  expect(press(bow, "gun:" + WP.knife)).toBe(bow);
});
it("removes attachments on the chosen hand only and restores a saved build", () => {
  const fitted = run("gun:" + WP.rifle, "part:1:1", "part:2:1");
  expect(readClasses(writeClasses(fitted.set))).toEqual(fitted.set);
  const stock = activeClass(press(fitted, "stock").set);
  expect(stock.primary.fit).toEqual([0, 0, 0, 0]);
  expect(stock.secondary).toEqual(activeClass(fitted.set).secondary);
});
it("keeps invalid packed values from aliasing a cached weapon", () => {
  const fit = packFit([1,0,0,0]);
  gunOf(WP.sniper, fit);
  expect(gunOf(WP.rifle, 65536 + fit)).toBe(WEAPONS[WP.rifle]);
  expect(cleanFit(99, [2,1,1,1])).toEqual([0,0,0,0]);
});
it("reports stock and fitted damage using actual range limits", () => {
  expect(rangeEstimate(WP.rifle, 0, 5)).toEqual({ shots: 5, ms: 375, damage: 24 });
  expect(rangeEstimate(WP.knife, 0, 3)).toBeNull();
  expect(rangeEstimate(WP.smoker, 0, 5)).toBeNull();
  expect(rangeEstimate(WP.launcher, 0, 5)?.ms).toBe(125);
});
it("keeps the double barrel lethal indoors without outranging the long pump", () => {
  const fit: Fit = [0,3,2,0];
  expect(rangeEstimate(WP.double, packFit(fit), 10)?.shots).toBe(1);
  expect(rangeEstimate(WP.double, packFit(fit), 11)?.shots).toBe(2);
  expect(rangeEstimate(WP.shotgun, packFit([0,3,0,0]), 12)?.shots).toBe(1);
});
it("shows every legal part in the relevant slot across all weapons", () => {
  for (const page of ["primary","secondary"] as const) for (const [w] of WEAPONS.entries()) {
    const v = run("page:" + page, "gun:" + w);
    if (activeClass(v.set)[page].weapon !== w) continue;
    FIT_SLOTS.forEach((slot, i) => {
      const html = bodyHtml(press(v, "slot:" + i));
      for (const part of partsFor(w, slot)) expect(html).toContain('data-do="part:' + i + ':' + part.id + '"');
    });
  }
});
