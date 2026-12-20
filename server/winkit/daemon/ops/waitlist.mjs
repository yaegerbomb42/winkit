// Server waitlist capture design+stub: validated, deduped, rate-limited,
// append-only JSONL. Disabled unless WINKIT_WAITLIST=on. Stores email+tier+
// timestamp+UTM source only — no task text, keys, or IPs.
import { normalizeEmail, validEmail } from "./auth.mjs";
export const waitlistEnabled = (env = process.env) => env.WINKIT_WAITLIST === "on";
export const TIERS = ["always-on", "pro", "team", "free"];
export class Waitlist {
  // maxPerHour is a global flood guard on real signups (no IPs stored, so no
  // per-source limit is possible); duplicates never consume it. Default 60/hr
  // (~1/min sustained) — tune at deploy. `existing` seeds dedupe from prior
  // JSONL lines so a restart does not re-append known emails.
  constructor({ append = () => {}, maxPerHour = 60, now = () => Date.now(), existing = [] } = {}) {
    this.append = append; this.maxPerHour = maxPerHour; this.now = now;
    this.seen = new Set(); this.hits = [];
    for (const line of existing) {
      try {
        const e = normalizeEmail(JSON.parse(line)?.email);
        if (validEmail(e)) this.seen.add(e);
      } catch { /* skip malformed lines; never block startup on old data */ }
    }
  }
  join({ email, tier = "always-on", utmSource = "" } = {}) {
    const e = normalizeEmail(email);
    if (!validEmail(e)) return { ok: false, error: "invalid email" };
    if (!TIERS.includes(tier)) return { ok: false, error: "invalid tier" };
    if (this.seen.has(e)) return { ok: true, duplicate: true };
    const t = this.now();
    this.hits = this.hits.filter((h) => t - h < 3600_000);
    if (this.hits.length >= this.maxPerHour) return { ok: false, error: "rate limited" };
    const rec = { email: e, tier, utmSource: String(utmSource).slice(0, 64), at: new Date(t).toISOString() };
    try {
      this.append(JSON.stringify(rec) + "\n");
    } catch {
      // Not seen, no budget spent: the caller can retry and the signup is
      // not silently lost behind a later "duplicate" answer.
      return { ok: false, error: "storage unavailable" };
    }
    this.seen.add(e);
    this.hits.push(t);
    return { ok: true, duplicate: false };
  }
}
