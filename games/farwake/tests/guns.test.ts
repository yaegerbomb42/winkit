import { describe, expect, it } from "vitest";
import { bySlot, clash, countBuilds, falloff, type Fit, paceOf, type Part, SLOTS, type Stats, statsOf, validFit } from "../shared/src/gun.ts";

/** 1 when more is better, -1 when less is. */
const BETTER: Partial<Record<keyof Stats, 1 | -1>> = { damage: 1, velocity: 1, rpm: 1, auto: 1, kick: -1, sway: -1, settle: 1, hip: -1, zoom: 1, ads: -1, weight: -1, loud: -1, mag: 1, reload: -1, reach: 1, thrift: -1, bond: 1, lock: -1 };
const every = (see: (f: Fit, s: Stats) => void): number => { let n = 0; const go = (i: number, f: Record<string, string>): void => { if (i === SLOTS.length) { if (!clash(f as Fit)) { n++; see(f as Fit, statsOf(f as Fit)); } return; } for (const p of bySlot(SLOTS[i]!)) go(i + 1, { ...f, [SLOTS[i]!]: p.id }); }; go(0, {}); return n; };
/** Seconds to bring down an unhurt person at a distance, every shot landing. */
const kills = (s: Stats, d: number): number => (Math.ceil(100 / (s.damage * falloff(s, d))) - 1) * (60 / s.rpm);

describe("every rifle that can be built", () => {
  it("has numbers a hand can hold and a fight can bear", () => {
    const span: Record<string, [number, number]> = {}, near: number[] = [], far: number[] = []; const n = every((f, s) => {
      expect(validFit(f)).toBe(true); for (const k of Object.keys(BETTER) as (keyof Stats)[]) { const v = Number(s[k]); if (!Number.isFinite(v) || v < 0) throw new Error(`${k} is ${v} in ${JSON.stringify(f)}`); const e = (span[k] ??= [Infinity, -Infinity]); e[0] = Math.min(e[0], v); e[1] = Math.max(e[1], v); } near.push(kills(s, 15)); far.push(kills(s, 220)); const pace = paceOf(s); if (pace < 0.82 || pace > 1.04) throw new Error(`pace ${pace}`);
    });
    expect(n).toBe(countBuilds().legal); expect(n).toBeGreaterThan(20000); if (process.env.SHOW) console.log(JSON.stringify(span), "15 m", Math.min(...near), Math.max(...near), "220 m", Math.min(...far), Math.max(...far));
    expect(span.mag![0]).toBeGreaterThanOrEqual(5); expect(span.ads![1]).toBeLessThan(0.9); expect(span.reload![1]).toBeLessThan(5); expect(span.damage![1]).toBeLessThan(100); // Nobody falls to one shot in the body
    expect(Math.min(...near)).toBeGreaterThan(0.1); expect(Math.max(...near)).toBeLessThan(1.6);
  });
  it("no part is simply better than another in its place", () => {
    const beats = (a: Part, b: Part): boolean => { const x = statsOf({ ...base, [a.slot]: a.id }), y = statsOf({ ...base, [b.slot]: b.id }); let ahead = false; for (const [k, d] of Object.entries(BETTER) as [keyof Stats, number][]) { const v = (Number(x[k]) - Number(y[k])) * d; if (v < -1e-9) return false; if (v > 1e-9) ahead = true; } return ahead && !a.not?.length; }, base = Object.fromEntries(SLOTS.map((s) => [s, bySlot(s)[0]!.id])) as Fit, bad: string[] = [];
    for (const s of SLOTS) for (const a of bySlot(s)) for (const b of bySlot(s)) if (a !== b && beats(a, b)) bad.push(`${a.name} over ${b.name}`); expect(bad).toEqual([]);
  });
});
