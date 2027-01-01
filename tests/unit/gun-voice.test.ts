import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { WP } from "@winkit/shared";
import { GUNSHOTS, detailAt, gunRecipes, layersOf, voiceOf } from "../../client/src/gun-voice";

const SR = 44100;
const bake = (id: keyof ReturnType<typeof gunRecipes>): number[] => { const [len, make] = gunRecipes(SR)[id], g = make(); return Array.from({ length: Math.floor(len * SR) }, (_, i) => g(i / SR, i)); };
const FIREARMS = [WP.rifle, WP.pistol, WP.shotgun, WP.smg, WP.lmg, WP.sniper, WP.revolver, WP.double, WP.marksman, WP.minigun, WP.burst, WP.carbine, WP.lever, WP.machine, WP.desert, WP.slug, WP.sixfoot];

it("no two guns sound the same", () => {
  const voices = FIREARMS.map((w) => JSON.stringify([voiceOf(w), layersOf(w)]));
  expect(new Set(voices).size).toBe(FIREARMS.length); expect(FIREARMS.every((w) => layersOf(w).length > 0)).toBe(true);
});
it("every layer is loud at once, never broken, and has died away by its end", () => {
  for (const id of Object.keys(gunRecipes(SR)) as (keyof ReturnType<typeof gunRecipes>)[]) {
    const s = bake(id), peak = (a: number[]): number => a.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
    expect(s.every(Number.isFinite), id).toBe(true); expect(peak(s), id).toBeLessThanOrEqual(1);
    expect(peak(s.slice(0, SR * 0.02)), id).toBeGreaterThan(0.2); expect(peak(s.slice(-Math.floor(s.length * 0.05))), id).toBeLessThan(0.15);
  }
});
it("detail is for guns close by", () => { expect(detailAt(0)).toBe(1); expect(detailAt(20)).toBe(0.5); expect(detailAt(80)).toBe(0); });

const pack = (): [string, number, number][] => { const b = readFileSync(new URL("../../client/public/sounds.bin", import.meta.url)), n = b.readUInt32LE(0), list = JSON.parse(b.toString("utf8", 4, 4 + n)) as [string, number, number][]; expect(b.length).toBe(4 + n + list.reduce((s, [, , k]) => s + k * 2, 0)); return list; };
it("every gun has its recordings in the pack, near and far", () => {
  const names = new Set(pack().map(([n]) => n)); expect(GUNSHOTS.filter((n) => !names.has(n))).toEqual([]);
  for (const w of FIREARMS) { expect(names.has(voiceOf(w).id)).toBe(true); expect(names.has(voiceOf(w).far)).toBe(true); }
});
it("a pistol, a shotgun, a submachine gun and a long rifle are four different recordings", () => {
  expect(new Set([WP.rifle, WP.pistol, WP.shotgun, WP.smg, WP.lmg, WP.sniper, WP.revolver, WP.double, WP.marksman, WP.minigun, WP.lever, WP.machine, WP.desert, WP.slug, WP.sixfoot].map((w) => voiceOf(w).id)).size).toBe(15);
});
