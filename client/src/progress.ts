import { cosmetic, type Profile, type Progress, type Slot } from "@winkit/shared";
import { SERVER_URL } from "./net";
import { SITE } from "./portal";
import { dropPass, myPass } from "./season";

const TIMEOUT = 5000, TRIES = 2;
async function ask(path: string, more: Record<string, unknown> = {}): Promise<Profile | null> {
  const r = await fetch(`${SERVER_URL}${path}`, { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ pass: myPass(), site: SITE, ...more }), signal: AbortSignal.timeout(TIMEOUT) });
  const a = (await r.json()) as { success?: boolean; data?: Profile | null; error?: string | null }; if (!r.ok || !a.success) throw new Error(a.error ?? "Season progress is not available right now"); return a.data ?? null;
}
/** The profile as last heard of, and what the match just played brought. */
export class SeasonState {
  profile: Profile | null = null; latest: Progress | null = null;
  /** Twice if need be: a slow computer can be so busy with its first picture that the answer is there and the time is up all the same. */
  async load(): Promise<Profile | null> { for (let i = 0; i < TRIES; i++) try { this.profile = await ask("/profile"); break; } catch { /* The menu works without it */ } return this.profile; }
  async wear(slot: Slot, index: number): Promise<void> { this.profile = await ask("/profile/wear", { look: { [slot]: index } }); }
  async forget(): Promise<void> { await ask("/profile/forget"); dropPass(); this.profile = this.latest = null; }
  got(p: Progress): string[] { this.latest = p; this.profile = p.profile; return p.unlocked.map((id) => cosmetic(id)?.name ?? "").filter(Boolean); }
}
