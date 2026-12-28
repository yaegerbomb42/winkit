import { describe, expect, it } from "vitest";
import { AdaptiveScale } from "../../client/src/render/adaptive";

/** Plays frames against a clock and keeps every change of scale. */
function screen() {
  const a = new AdaptiveScale(), changes: { at: number; scale: number }[] = []; let now = 0;
  const frame = (ms: number, on = true) => { now += ms; const was = a.scale; a.frame(ms, now, on); if (a.scale !== was) changes.push({ at: now, scale: a.scale }); };
  /** Frame times may depend on the scale, as on a real GPU. */
  const play = (secs: number, ms: number | ((scale: number, i: number) => number)) => { const end = now + secs * 1000; for (let i = 0; now < end; i++) frame(typeof ms === "number" ? ms : ms(a.scale, i)); };
  return { a, changes, frame, play, get now() { return now; } };
}
const HZ60 = 1000 / 60;

describe("adaptive resolution", () => {
  it("60 Hz: comes all the way back after a slow spell, in small steps with time between them", () => {
    const s = screen(); s.play(10, HZ60); expect(s.changes).toEqual([]);
    s.play(3, 30); const low = s.a.scale, n = s.changes.length; expect(low).toBeLessThan(0.8);
    s.play(120, HZ60); expect(s.a.scale).toBe(1);
    const from = s.changes.findIndex((c, i) => i >= n && c.scale > s.changes[i - 1]!.scale), up = s.changes.slice(from); up.forEach((c, i) => { const before = i ? up[i - 1]! : s.changes[from - 1]!; expect(c.scale / before.scale).toBeLessThanOrEqual(1.081); expect(c.at - before.at).toBeGreaterThan(6000); });
  });
  it("tolerates the usual wobble of a 60 Hz screen, even a moment of very short frames", () => {
    const s = screen(); s.play(1, 7); s.play(3, 30); expect(s.a.scale).toBeLessThan(1); s.play(120, (_, i) => HZ60 + (i % 2 ? 0.6 : -0.6)); expect(s.a.scale).toBe(1);
  });
  it("sustained overload lowers it quickly, but never below half", () => {
    const s = screen(); s.play(3, 30); expect(s.a.scale).toBeLessThan(0.8); s.play(60, 30); expect(s.a.scale).toBe(0.5);
  });
  it("needs steady frames, not one good moment", () => {
    const s = screen(); s.play(3, 30); const n = s.changes.length; for (let i = 0; i < 20; i++) { s.play(0.8, HZ60); s.play(0.8, 18.4); } expect(s.changes).toHaveLength(n);
  });
  it.each([120, 144])("%i Hz: stays sharp when it keeps up, and is not settled at 60", (hz) => {
    const s = screen(); s.play(20, 1000 / hz); expect(s.changes).toEqual([]);
    s.play(10, HZ60); const low = s.a.scale; expect(low).toBeLessThanOrEqual(0.75); s.play(30, HZ60); expect(s.a.scale).toBe(low); s.play(120, 1000 / hz); expect(s.a.scale).toBe(1);
  });
  it("backs off when a higher resolution turns out to be too much", () => {
    const s = screen(); s.play(300, (scale) => (scale > 0.8 ? 25 : HZ60)); expect(s.a.scale).toBeLessThanOrEqual(0.87);
    const ups = s.changes.filter((c, i) => i > 0 && c.scale > s.changes[i - 1]!.scale && c.scale > 0.8).map((c) => c.at), gaps = ups.slice(1).map((t, i) => t - ups[i]!);
    expect(ups.length).toBeGreaterThan(1); expect(ups.length).toBeLessThan(10); expect(gaps.at(-1)!).toBeGreaterThan(gaps[0]!);
  });
  it("switching it off restores full resolution at once, one change only, and forgets old timings", () => {
    const s = screen(); while (s.a.scale > 0.65) s.frame(30); const n = s.changes.length; for (let i = 0; i < 44; i++) s.frame(30);
    s.frame(30, false); expect(s.a.scale).toBe(1); for (let i = 0; i < 100; i++) s.frame(30, false); expect(s.changes).toHaveLength(n + 1);
    for (let i = 0; i < 44; i++) s.frame(30); expect(s.a.scale).toBe(1); s.frame(30); expect(s.a.scale).toBeLessThan(1);
  });
});
