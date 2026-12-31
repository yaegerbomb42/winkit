import { beforeAll, describe, expect, it } from "vitest";
import { BTN, EV, TICK_RATE, WEAPONS, WP, createSim, createStepOut, stepPlayer, type WorldPhysics } from "@winkit/shared";
import { duel, loadWorlds } from "./harness";
import { cmd } from "./helpers";

let phys: WorldPhysics;
beforeAll(async () => { await loadWorlds(); phys = duel().m.phys; });

/** Somebody standing still with a loaded gun in hand and `other` at their side. */
function gunner(weapon: number, other: number = WP.knife) {
  const s = Object.assign(createSim(weapon), { x: -30, z: -30.5, grounded: 1, holster: other, holsterAmmo: WEAPONS[other]!.magazine }), out = createStepOut();
  const step = (buttons: number): number => { stepPlayer(s, cmd({ buttons }), phys, { frozen: false }, out); return out.ev; };
  return { s, step };
}
/** Ticks from the first shot of `weapon` to the next, swapping away and back in between as fast as buttons allow. */
function ticksBetweenShots(weapon: number): number {
  const g = gunner(weapon), keys = [BTN.swap, 0, BTN.swap, 0, BTN.fire]; expect(g.step(BTN.fire) & EV.fire).toBeTruthy();
  for (let i = 0; i < 600; i++) if (g.step(keys[i % keys.length]!) & EV.fire && g.s.weapon === weapon) return i + 1;
  return Infinity;
}

describe("swapping weapons", () => {
  it.each([WP.sniper, WP.launcher, WP.shotgun, WP.revolver])("away and back does not make gun %i fire sooner", (w) => {
    const ticks = ticksBetweenShots(w); expect(ticks).toBeGreaterThanOrEqual(Math.floor(WEAPONS[w]!.interval * TICK_RATE)); expect(ticks).toBeLessThan(WEAPONS[w]!.interval * TICK_RATE + 10);
  });
  it("lets the other weapon strike at once", () => {
    const g = gunner(WP.sniper); g.step(BTN.fire); g.step(BTN.swap); expect(g.s.weapon).toBe(WP.knife); expect(g.step(BTN.fire) & EV.fire).toBeTruthy();
  });
  it("a gun at one's side gets ready again while it waits", () => {
    const g = gunner(WP.sniper); g.step(BTN.fire); g.step(BTN.swap); for (let i = 0; i < WEAPONS[WP.sniper]!.interval * TICK_RATE; i++) g.step(0);
    g.step(BTN.swap); expect(g.step(BTN.fire) & EV.fire).toBeTruthy();
  });
  it("neither does trading guns on the ground", () => {
    const g = duel(WP.sniper), { a } = g; g.m.drops.push({ id: 50, weapon: WP.rifle, fit: 0, ammo: 30, x: a.sim.x, y: a.sim.y, z: a.sim.z, fallen: false });
    const press = (buttons: number): void => { g.input(a, { buttons }); g.ticks(1); }; press(BTN.fire); expect(a.sim.ammo).toBe(4);
    press(BTN.use); expect(a.sim.weapon).toBe(WP.rifle); press(0); press(BTN.use); expect(a.sim.weapon).toBe(WP.sniper); press(0); press(BTN.fire); expect(a.sim.ammo).toBe(4);
  });
});
