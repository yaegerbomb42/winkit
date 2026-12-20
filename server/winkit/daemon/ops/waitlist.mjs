// Server waitlist capture design+stub: validated, deduped, rate-limited,
// append-only JSONL. Disabled unless WINKIT_WAITLIST=on. Stores email+tier+
// timestamp+UTM source only — no task text, keys, or IPs.
import { normalizeEmail, validEmail } from "./auth.mjs";
export const waitlistEnabled = (env = process.env) => env.WINKIT_WAITLIST === "on";
export const TIERS = ["always-on", "pro", "team", "free"];
export class Waitlist {
  constructor({ append = () => {}, maxPerHour = 5, now = () => Date.now() } = {}) {
    this.append = append; this.maxPerHour = maxPerHour; this.now = now;
    this.seen = new Set(); this.hits = [];
  }
  join({ email, tier = "always-on", utmSource = "" } = {}) {
    const e = normalizeEmail(email);
    if (!validEmail(e)) return { ok: false, error: "invalid email" };
    if (!TIERS.includes(tier)) return { ok: false, error: "invalid tier" };
    const t = this.now();
    this.hits = this.hits.filter((h) => t - h < 3600_000);
    if (this.hits.length >= this.maxPerHour) return { ok: false, error: "rate limited" };
    this.hits.push(t);
    if (this.seen.has(e)) return { ok: true, duplicate: true };
    this.seen.add(e);
    const rec = { email: e, tier, utmSource: String(utmSource).slice(0, 64), at: new Date(t).toISOString() };
    this.append(JSON.stringify(rec) + "\n");
    return { ok: true, duplicate: false };
  }
}
