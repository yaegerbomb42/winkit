import { CAUSE, WP, type ServerMessages } from "@winkit/shared";
import type { MatchState } from "./net";

/*
 * What a kill earned you. Everything is derived from facts the server announced, and none of it affects
 * play: levels live in this browser and unlock nothing.
 */
export interface Medal { name: string; xp: number; /** 0 to 3: how big a moment this is. */ tier: number }
export interface Career { xp: number; kills: number; headshots: number; matches: number; wins: number; bestStreak: number }
const KEY = "winkit.career";
const EMPTY: Career = { xp: 0, kills: 0, headshots: 0, matches: 0, wins: 0, bestStreak: 0 };
const read = (): Career => { try { const c = { ...EMPTY, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Career>) }; for (const k of Object.keys(EMPTY) as (keyof Career)[]) if (!Number.isFinite(c[k]) || c[k] < 0) c[k] = 0; return c; } catch { return { ...EMPTY }; } };

/** Level n starts at this much XP: quick at first, steady later. */
export const levelStart = (n: number) => 250 * (n - 1) + 125 * (n - 1) * (n - 2);
export function levelOf(xp: number) { let n = 1; while (xp >= levelStart(n + 1)) n++; return { level: n, into: xp - levelStart(n), need: levelStart(n + 1) - levelStart(n) }; }

const MULTI = ["", "", "Double kill", "Triple kill", "Quad kill", "Rampage"], MULTI_WINDOW = 4;
const STREAKS: Record<number, [string, number]> = { 3: ["On a run", 50], 5: ["Dominating", 100], 8: ["Untouchable", 200], 12: ["Legendary", 400] };
export const KILL_XP = 100, VICTORY_XP = 500, FINAL_KILL_XP = 200; const TOP_THREE_XP = 150, TOP_TEN_XP = 75;

export class Rewards {
  career = read();
  xp = 0; private dares = 0; private dareXp = 0; kills = 0; headshots = 0; streak = 0; best = 0; private medals = new Map<string, number>(); private lines: [string, number][] = [];
  /** Seconds left to stretch the chain, for the HUD. */
  chainLeft(now: number) { return Math.max(0, MULTI_WINDOW - (now - this.last) / 1000); } get chained() { return this.chain; } static readonly window = MULTI_WINDOW;
  private last = -1e9; private chain = 0; private nemesis = 0; private streaks = new Map<number, number>(); private anyKill = false; private banked = false; private before = 0;

  /** A match is starting. */
  reset() { this.xp = this.dares = this.dareXp = this.kills = this.headshots = this.streak = this.best = this.chain = this.nemesis = 0; this.last = -1e9; this.medals.clear(); this.lines = []; this.streaks.clear(); this.anyKill = this.banked = false; this.before = this.career.xp; }

  /** Feeds every kill in the match. Returns the medals when it was yours, with the length of the current chain. */
  kill(m: ServerMessages["kill"], me: number, now: number, live: boolean, s: MatchState | null): { medals: Medal[]; chain: number; xp: number; /** What the announcer says. */ line: string } | null {
    const ended = this.streaks.get(m.victim) ?? 0, first = !this.anyKill; this.anyKill = true;
    this.streaks.set(m.victim, 0); this.streaks.set(m.killer, (this.streaks.get(m.killer) ?? 0) + 1);
    if (m.victim === me) { this.streak = 0; this.chain = 0; this.nemesis = m.killer; return null; }
    if (m.killer !== me) return null;
    this.chain = now - this.last <= MULTI_WINDOW * 1000 ? this.chain + 1 : 1; this.last = now; this.streak++; this.best = Math.max(this.best, this.streak);
    const out: Medal[] = [], add = (name: string, xp: number, tier: number) => out.push({ name, xp, tier });
    if (this.chain > 1) add(MULTI[Math.min(this.chain, 5)]!, 50 * (Math.min(this.chain, 5) - 1), Math.min(3, this.chain - 1));
    const st = STREAKS[this.streak]; if (st) add(st[0], st[1], this.streak >= 8 ? 3 : 2);
    if (m.weapon === CAUSE.bolt) add("Thunderstruck", 50, 2); else if (m.weapon === CAUSE.dog) add("Good dog", 50, 1); else if (m.weapon === CAUSE.roadkill) add("Roadkill", 50, 2); else if (m.weapon === CAUSE.fuel) add("Barrel of laughs", 50, 2); else if (m.weapon === CAUSE.sentry) add("On guard", 50, 1); else if (m.weapon === CAUSE.drone) add("Air mail", 75, 2); else if (m.weapon === CAUSE.gunship) add("Death from above", 50, 2); else if (m.region === 0) add("Headshot", 25, 1);
    if (m.weapon === WP.tomahawk && m.distance >= 15) add("Lumberjack", 75, 2); if (m.weapon === WP.stars && m.distance >= 18) add("Shadow warrior", 75, 2); if (m.weapon === WP.bow && m.distance >= 40) add("Robin Hood", 75, 2);
    if (m.weapon === WP.shotgun && m.distance <= 4) add("Point blank", 25, 1); if (m.weapon === WP.revolver && m.region === 0) add("High noon", 75, 2); if (m.weapon === WP.launcher && m.distance >= 25) add("Special delivery", 75, 2);
    if (m.distance >= 35) add("Long shot", 50, 1);
    if (first && live) add("First blood", 50, 2);
    if (s?.champion && s.champion === m.victim) add("Off with the crown", 100, 2);
    if (this.nemesis === m.victim) { add("Payback", 25, 1); this.nemesis = 0; }
    if (ended >= 3) add("Streak ended", 50, 1);
    if (live && s && m.sides === 1) add("Last one standing", 300, 3);
    const revenge = out.some((q) => q.name === "Payback"), line = this.chain > 1 ? ["", "", "double", "triple", "quad", "rampage"][Math.min(this.chain, 5)]! : revenge ? "revenge" : m.region === 0 ? "headshot" : "";
    const xp = KILL_XP + out.reduce((n, q) => n + q.xp, 0);
    if (live) { this.kills++; this.xp += xp; if (m.region === 0) this.headshots++; for (const q of out) this.medals.set(q.name, (this.medals.get(q.name) ?? 0) + 1); }
    return { medals: out, chain: this.chain, xp, line };
  }

  /** A dare was met. */
  dare(xp: number): void { if (this.banked) return; this.xp += xp; this.dareXp += xp; this.dares++; }

  /** The match is over: adds it to the career, once. */
  bank(won: boolean, how: { place?: number; final?: boolean } = {}) {
    if (this.banked) return; this.banked = true; this.before = this.career.xp;
    const killXp = this.xp - this.dareXp; this.lines = [[`${this.kills} ${this.kills === 1 ? "kill" : "kills"} and medals`, killXp]];
    if (this.dares) this.lines.push([`${this.dares} ${this.dares === 1 ? "dare" : "dares"}`, this.dareXp]);
    this.lines.push(["Match finished", 150]); this.xp += 150;
    const add = (name: string, xp: number): void => { this.lines.push([name, xp]); this.xp += xp; };
    if (won) add("Victory", VICTORY_XP); else if (how.place && how.place <= 10) add(how.place <= 3 ? "Top three" : "Top ten", how.place <= 3 ? TOP_THREE_XP : TOP_TEN_XP);
    if (how.final) add("Final kill", FINAL_KILL_XP);
    const c = this.career; c.xp += this.xp; c.kills += this.kills; c.headshots += this.headshots; c.matches++; if (won) c.wins++; c.bestStreak = Math.max(c.bestStreak, this.best);
    if (typeof window !== "undefined") window.dispatchEvent(new Event("winkit-bank"));
    try { localStorage.setItem(KEY, JSON.stringify(c)); } catch { /* Private browsing: counts for this visit only. */ }
  }
  get summary() { return { from: this.before, to: this.career.xp, lines: this.lines, medals: [...this.medals], best: this.best }; }
}
