// Server waitlist capture (James approved 2026-12-22, bounded design):
// allowlist email+tier=pro+UTM+consent, deduped on normalized email,
// per-IP 5/hour + 20/day (limiter keys in memory only, never stored),
// global daily cap, honeypot, no mail on join, deletion via per-entry
// token (sha256 hash at rest, token shown once). Enabled unless
// WINKIT_WAITLIST=off. Funnel separation: email lives only here, never
// in ST7/metric payloads, never joined to an anon id.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { normalizeEmail, validEmail } from "./auth.mjs";

export const waitlistEnabled = (env = process.env) => env.WINKIT_WAITLIST !== "off";
export const TIERS = ["pro"];
export const CONSENT_VERSION = 1;
export const WAITLIST_FIELDS = ["email", "tier", "utmSource", "utmMedium", "utmCampaign", "consent", "website"];
const UTM = /^[A-Za-z0-9._-]{0,64}$/;
const HOUR = 3_600_000, DAY = 24 * HOUR;
const hashToken = (t) => createHash("sha256").update(String(t)).digest("hex");

export class Waitlist {
  seen = new Map(); // email -> tokenHash
  hits = [];        // global join timestamps (day window)
  byIp = new Map(); // ip -> timestamps (memory only)
  constructor({ append = () => {}, remove = () => {}, maxPerDay = 2000, now = () => Date.now(), existing = [] } = {}) {
    this.append = append; this.remove = remove; this.maxPerDay = maxPerDay; this.now = now;
    for (const line of existing) {
      try {
        const rec = JSON.parse(line);
        const e = normalizeEmail(rec?.email);
        if (validEmail(e)) this.seen.set(e, typeof rec.tokenHash === "string" ? rec.tokenHash : null);
      } catch { /* skip malformed lines; never block startup on old data */ }
    }
  }
  join(body = {}, ip = "unknown") {
    if (body.website) return { ok: true, duplicate: false, honeypot: true }; // silent drop
    const e = normalizeEmail(body.email);
    if (!validEmail(e) || e.length > 254) return { ok: false, error: "invalid email" };
    if (body.tier !== "pro") return { ok: false, error: "invalid tier" };
    if (body.consent !== true) return { ok: false, error: "consent required" };
    for (const k of ["utmSource", "utmMedium", "utmCampaign"]) {
      if (body[k] !== undefined && (typeof body[k] !== "string" || !UTM.test(body[k])))
        return { ok: false, error: "invalid utm" };
    }
    if (this.seen.has(e)) return { ok: true, duplicate: true };
    const t = this.now();
    const ipHits = (this.byIp.get(ip) || []).filter((h) => t - h < DAY);
    if (ipHits.filter((h) => t - h < HOUR).length >= 5 || ipHits.length >= 20)
      return { ok: false, error: "rate limited" };
    this.hits = this.hits.filter((h) => t - h < DAY);
    if (this.hits.length >= this.maxPerDay) return { ok: false, error: "rate limited" };
    const deletionToken = randomBytes(32).toString("hex");
    const rec = { email: e, tier: "pro", utmSource: body.utmSource || "", utmMedium: body.utmMedium || "",
      utmCampaign: body.utmCampaign || "", consentVersion: CONSENT_VERSION,
      tokenHash: hashToken(deletionToken), at: new Date(t).toISOString() };
    try { this.append(JSON.stringify(rec) + "\n"); }
    catch { return { ok: false, error: "storage unavailable" }; } // not seen, no budget spent
    this.seen.set(e, rec.tokenHash);
    this.hits.push(t);
    ipHits.push(t);
    if (this.byIp.size > 10000) this.byIp.clear(); // bound memory; limits reset, global cap still holds
    this.byIp.set(ip, ipHits);
    return { ok: true, duplicate: false, deletionToken };
  }
  deleteEntry({ email, token } = {}) {
    const e = normalizeEmail(email);
    const stored = this.seen.get(e);
    if (this.seen.has(e) && !stored) return { ok: false, error: "no deletion token on file" };
    if (!stored || typeof token !== "string") return { ok: false, error: "invalid deletion token" };
    const a = Buffer.from(hashToken(token)), b = Buffer.from(stored);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, error: "invalid deletion token" };
    try { this.remove(e); } catch { return { ok: false, error: "storage unavailable" }; }
    this.seen.delete(e);
    return { ok: true };
  }
}

// File-backed store: JSONL under WINKIT_HOME, mode 0600, atomic rewrite
// on deletion so the email is physically gone, not tombstoned.
export function createFileWaitlist(file, opts = {}) {
  mkdirSync(dirname(file), { recursive: true });
  const existing = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
  return new Waitlist({
    ...opts, existing,
    append: (line) => appendFileSync(file, line, { mode: 0o600 }),
    remove: (email) => {
      const kept = (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [])
        .filter((line) => { try { return normalizeEmail(JSON.parse(line)?.email) !== email; } catch { return false; } });
      const tmp = file + ".tmp-" + process.pid;
      writeFileSync(tmp, kept.length ? kept.join("\n") + "\n" : "", { mode: 0o600 });
      renameSync(tmp, file);
    },
  });
}
