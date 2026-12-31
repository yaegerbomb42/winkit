import { PLAIN, SEASONS, isPass, unpackLook, type Look, type Profile } from "@winkit/shared";

/* This browser's season progress. The server keeps it; here is only the secret that belongs to it, and the last answer. */
const KEY = "winkit.pass";
let kept = "";
/** Where the secret is kept: this browser, or somebody's account with a portal. */
export type Keeper = Pick<Storage, "getItem" | "setItem" | "removeItem">;
let keeper: Keeper | null = null;
export function keepPassIn(k: Keeper | null): void { keeper = k; kept = ""; }
/** Thirty-two random digits, made up once. Whoever has them has the progress, so they go nowhere but to our server. */
export function myPass(): string {
  try { const saved = (keeper ?? localStorage).getItem(KEY); if (isPass(saved)) return (kept = saved); } catch { /* Private browsing: the secret lasts for this visit */ }
  if (!isPass(kept)) kept = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
  try { (keeper ?? localStorage).setItem(KEY, kept); } catch { /* As above */ }
  return kept;
}
/** Goes on with what belongs to another secret, written down somewhere else. */
export function usePass(p: string): void { if (!isPass(p)) return; kept = p; try { (keeper ?? localStorage).setItem(KEY, p); } catch { /* Lasts for this visit */ } }
export function dropPass(): void { kept = ""; try { (keeper ?? localStorage).removeItem(KEY); } catch { /* Nothing was stored */ } }
export const lookOf = (row: { look?: number } | null | undefined): Look => (row?.look ? unpackLook(row.look) : PLAIN);

export interface TrackRow { id: string; stars: number; owned: boolean; /** Stars still to go; 0 when it is there. */ missing: number }
export const trackRows = (p: Profile): TrackRow[] => (SEASONS[p.season]?.track ?? []).map((t) => ({ ...t, owned: p.owned.includes(t.id), missing: Math.max(0, t.stars - p.stars) }));
export const daysLeft = (p: Profile, now: number): number => Math.max(0, Math.ceil(((SEASONS[p.season]?.to ?? now) - now) / 86400000));
