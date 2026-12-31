import type { WeaponDef } from "@winkit/shared";

/** What a gun does, in numbers people compare. `more` tells whether more of it is better. */
export interface Stat { name: string; value: number; text: string; more: boolean }
const DEGREES = 180 / Math.PI, SHOTS = 8;
const fixed = (n: number, digits: number, unit: string): string => `${n.toFixed(digits).replace(/\.0+$/, "")}${unit}`;

export function statsOf(g: WeaponDef): Stat[] {
  const first = g.recoil.slice(0, SHOTS), kick = (first.reduce((n, [up, side]) => n + Math.hypot(up, side), 0) / Math.max(1, first.length)) * DEGREES, all: Stat[] = [
    { name: "Damage", value: g.damage.chest * (g.pellets?.count ?? 1), text: fixed(g.damage.chest, 0, g.pellets ? ` × ${g.pellets.count}` : ""), more: true },
    { name: "Shots a minute", value: 60 / g.interval, text: fixed(60 / g.interval, 0, ""), more: true },
    { name: "Full damage to", value: g.falloffStart, text: fixed(Math.min(g.falloffStart, g.range), 0, " m"), more: true },
    { name: "Magazine", value: g.magazine, text: String(g.magazine), more: true },
    { name: "Reload", value: g.reload, text: fixed(g.reload, 2, " s"), more: false },
    { name: "Aim", value: g.adsTime, text: fixed(g.adsTime, 2, " s"), more: false },
    { name: "Ready after sprint", value: g.sprintOut, text: fixed(g.sprintOut, 2, " s"), more: false },
    { name: "Hip spread", value: g.hipSpreadFirst, text: fixed(g.hipSpreadFirst * DEGREES, 1, "°"), more: false },
    { name: "Kick", value: kick, text: fixed(kick, 2, "°"), more: false },
    { name: "Movement", value: g.speed, text: fixed(g.speed * 100, 0, "%"), more: true },
    { name: "Heard from", value: g.sound, text: fixed(g.sound, 0, " m"), more: false },
  ]; return all;
}
export interface Change { name: string; /** With its sign, like "+12%". */ text: string; better: boolean }
/** Smaller changes than this are rounding, not a difference anybody could notice. */
const NOTICED = 0.004;
/** Only what differs between two guns. */
export function changesBetween(from: WeaponDef, to: WeaponDef): Change[] {
  const a = statsOf(from), b = statsOf(to);
  return a.flatMap((s, i) => { const t = b[i]!, by = s.value ? t.value / s.value - 1 : 0; return Math.abs(by) < NOTICED ? [] : [{ name: s.name, text: `${by > 0 ? "+" : "−"}${Math.max(1, Math.round(Math.abs(by) * 100))}%`, better: by > 0 === s.more }]; });
}
