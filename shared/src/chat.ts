import { isRude } from "./names";

/* Text chat of one match. Whatever a page sends goes through `cleanChat` on the server, and every page escapes it again before showing it. */

export interface ChatLine { /** Who said it; 0 is the game itself. */ id: number; name: string; text: string; /** Said to their own team only. */ team?: true }
/** `burst` lines at once, then one every `every` seconds. `keep` lines wait for whoever joins later. */
export const CHAT = { length: 140, burst: 4, every: 1.5, keep: 30 } as const;
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cs}]/gu; // Control characters and marks that turn text around; joined emoji fall apart, which is fine
/** One line fit to be shown to everybody, or "" when there is nothing left of it. Rude words become stars. */
export function cleanChat(v: unknown): string {
  if (typeof v !== "string") return "";
  const line = [...v.slice(0, CHAT.length * 4).replace(HIDDEN, " ").replace(/\p{M}{3,}/gu, "").replace(/\s+/g, " ").trim()].slice(0, CHAT.length).join("").trim();
  const words = line.split(" "), starred = words.map((w) => (isRude(w) ? "*".repeat(Math.min(8, [...w].length)) : w)).join(" ");
  return starred === line && words.length > 2 && words.every((w) => [...w].length === 1) && isRude(line) ? "***" : starred; // Spelled out letter by letter
}
export interface Pace { left: number; at: number }
/** Lets a few lines through and then slows down. `now` in seconds; returns the new state, or null when it is too much. */
export function paced(p: Pace | undefined, now: number): Pace | null {
  const left = Math.min(CHAT.burst, (p?.left ?? CHAT.burst) + (p ? (now - p.at) / CHAT.every : 0)); return left < 1 ? null : { left: left - 1, at: now };
}
