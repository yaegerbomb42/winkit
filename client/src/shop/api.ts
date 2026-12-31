import type { Holding, ShopInfo } from "@winkit/shared";
import { SERVER_URL } from "../net";
import { myPass } from "../season";

/* What the page asks the shop. Who asks is said by the browser's secret, in the body and never in an address. */
const TIMEOUT = 15000, OWNS = "winkit.skins", AWAY = "The shop cannot be reached right now. Check your connection and try again";
async function ask<T>(path: string, more?: Record<string, unknown>): Promise<T> {
  let r: Response, a: { success?: boolean; data?: T; error?: string | null };
  try { r = await fetch(`${SERVER_URL}${path}`, { signal: AbortSignal.timeout(TIMEOUT), ...(more && { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ pass: myPass(), ...more }) }) }); a = (await r.json()) as typeof a; }
  catch { throw new Error(AWAY); }
  if (!r.ok || !a.success || a.data === undefined) throw new Error(a.error ?? AWAY); return a.data;
}
export const info = (): Promise<ShopInfo> => ask("/shop");
export async function mine(): Promise<Holding> { const h = await ask<Holding>("/shop/mine", {}); if (h.owned.length || h.crates.length) try { localStorage.setItem(OWNS, "1"); } catch { /* Private browsing: the button is there while the shop is open */ } return h; }
/** The address of the page to pay on. */
export const buy = async (): Promise<string> => (await ask<{ url: string }>("/shop/buy", { agreed: true })).url;
export const open = async (crate: string): Promise<number[]> => (await ask<{ skins: number[] }>("/shop/open", { crate })).skins;
/** Whether this browser has seen skins of its own, so that they can be reached with the shop closed. */
export const hasSkins = (): boolean => { try { return localStorage.getItem(OWNS) !== null; } catch { return false; } };
