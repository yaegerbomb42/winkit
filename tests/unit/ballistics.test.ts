import { beforeAll, describe, expect, it } from "vitest";
import { BTN, REGION, STRETCH, WEAPONS, WP, bend, loose, sag, stretch } from "@winkit/shared";
import { holdover } from "../../client/src/holdover";
import { duel, loadWorlds } from "./harness";

beforeAll(loadWorlds);
const SNIPERS = [WP.sniper, WP.skyglass, WP.sixfoot, WP.desert, WP.slug, WP.whisper, WP.saddle, WP.stitch, WP.needle];

describe("rounds that fall", () => {
  it("are those of every sniper that fires bullets; beams and ordinary guns go straight", () => { expect(WEAPONS.flatMap((g, i) => (g.bullet ? [i] : []))).toEqual([...SNIPERS].sort((a, b) => a - b)); for (const g of WEAPONS) expect(!g.bullet || !g.flight, g.id).toBe(true); });
  it("follow the curve of a falling bullet, stretch by stretch", () => {
    for (const w of SNIPERS) { const g = WEAPONS[w]!, d = { dx: 1, dy: 0, dz: 0 }; let x = 0, y = 0; loose(g, d); while (x < 240) { const s = stretch(g, 240 - x); x += d.dx * s; y += d.dy * s; expect(-y, `${g.id} at ${Math.round(x)} m`).toBeCloseTo(sag(g, x), 1); bend(g, d, STRETCH); } }
  });
  it("matter at range and not across a room", () => { for (const w of SNIPERS) { expect(sag(WEAPONS[w]!, 20)).toBeLessThan(0.08); expect(sag(WEAPONS[w]!, 150)).toBeGreaterThan(0.4); } expect(sag(WEAPONS[WP.sixfoot]!, 150)).toBeLessThan(sag(WEAPONS[WP.sniper]!, 150)); });
  it("strike low on the server unless one aims above the mark", () => {
    const shoot = (over: number) => { const g = duel(WP.slug), far = 62; g.b.health = 1000; g.place(g.a, -36, -30.5, -Math.PI / 2); g.place(g.b, -36 + far, -30.5, Math.PI / 2); g.a.sim.ads = 1; const at = g.aim(g.a, g.b, 1); g.input(g.a, { yaw: at.yaw, pitch: at.pitch + over / far, buttons: BTN.ads }); g.ticks(40, () => g.input(g.a, { yaw: at.yaw, pitch: at.pitch + over / far, buttons: BTN.ads })); g.input(g.a, { yaw: at.yaw, pitch: at.pitch + over / far, buttons: BTN.ads | BTN.fire }); g.ticks(1); return g.of("hit")[0]?.region; };
    expect(shoot(0)).not.toBe(REGION.head); expect(shoot(sag(WEAPONS[WP.slug]!, 62))).toBe(REGION.head);
  });
  it("have marks in the scope that say where they will be", () => {
    const marks = holdover(WEAPONS[WP.sniper]!, 13, 1080); expect(marks.length).toBeGreaterThan(1); marks.forEach((m, i) => { expect(Math.tan(Math.atan((m.down / 540) * Math.tan((6.5 * Math.PI) / 180))) * m.metres).toBeCloseTo(sag(WEAPONS[WP.sniper]!, m.metres), 5); if (i) expect(m.down - marks[i - 1]!.down).toBeGreaterThanOrEqual(13); });
    expect(holdover(WEAPONS[WP.coil]!, 13, 1080)).toEqual([]);
  });
});
