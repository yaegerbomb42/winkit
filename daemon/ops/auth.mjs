// Accounts/auth stub — design in docs/accounts-auth.md. Disabled by default:
// no passwords stored, no network. Magic-link tokens are hashed at rest,
// single-use, expiring. Enable only with WINKIT_ACCOUNTS=on + mail provider.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const accountsEnabled = (env = process.env) => env.WINKIT_ACCOUNTS === "on";
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
export const normalizeEmail = (e) => String(e || "").trim().toLowerCase();
// 254 = RFC 5321 max path length; an unbounded "email" is stored verbatim
// in token/session records, so cap it before it reaches a store.
export const validEmail = (e) => {
  const email = normalizeEmail(e);
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
};

export class MagicLinkStore {
  // Rate limits are estimates, tunable by the caller: 5 links/hour to one
  // inbox stops mail-bombing a victim (and burning provider quota) while
  // leaving room for typos/retries; 200/hour global caps distributed spam.
  constructor({ ttlMs = 15 * 60_000, now = () => Date.now(),
    maxPerEmailPerHour = 5, maxPerHour = 200, windowMs = 3600_000 } = {}) {
    this.ttlMs = ttlMs; this.now = now; this.byHash = new Map();
    this.maxPerEmailPerHour = maxPerEmailPerHour;
    this.maxPerHour = maxPerHour; this.windowMs = windowMs;
    this.issuesByEmail = new Map(); // email -> issue timestamps in window
    this.issueTimes = []; // all issue timestamps in window
  }
  prune() {
    const t = this.now();
    for (const [hash, rec] of this.byHash) {
      if (rec.used || t > rec.exp) this.byHash.delete(hash);
    }
    const cutoff = t - this.windowMs;
    this.issueTimes = this.issueTimes.filter((at) => at > cutoff);
    for (const [email, times] of this.issuesByEmail) {
      const kept = times.filter((at) => at > cutoff);
      if (kept.length) this.issuesByEmail.set(email, kept);
      else this.issuesByEmail.delete(email);
    }
  }
  /** Returns the token, or null when rate-limited (caller must not mail). */
  issue(email) {
    if (!validEmail(email)) throw new Error("invalid email");
    this.prune();
    const normalized = normalizeEmail(email);
    const perEmail = this.issuesByEmail.get(normalized) || [];
    if (perEmail.length >= this.maxPerEmailPerHour) return null;
    if (this.issueTimes.length >= this.maxPerHour) return null;
    const token = randomBytes(32).toString("base64url");
    const t = this.now();
    this.byHash.set(sha256(token), { email: normalized, exp: t + this.ttlMs, used: false });
    perEmail.push(t); this.issuesByEmail.set(normalized, perEmail);
    this.issueTimes.push(t);
    return token; // deliver via email only; never log
  }
  /** Drop a token that was never delivered so it cannot be verified. */
  revoke(token) { this.byHash.delete(sha256(String(token || ""))); }
  consume(token) {
    const rec = this.byHash.get(sha256(String(token || "")));
    if (!rec || rec.used || this.now() > rec.exp) { this.prune(); return null; }
    rec.used = true;
    this.prune();
    return { email: rec.email };
  }
}

export class SessionStore {
  constructor({ ttlMs = 30 * 24 * 3600_000, now = () => Date.now(), maxPerEmail = 20 } = {}) {
    this.ttlMs = ttlMs; this.now = now; this.byHash = new Map();
    this.maxPerEmail = maxPerEmail; // estimate: devices/browsers per account
  }
  prune() {
    const t = this.now();
    for (const [hash, rec] of this.byHash) {
      if (t > rec.exp) this.byHash.delete(hash);
    }
  }
  create(email) {
    if (!validEmail(email)) throw new Error("invalid email");
    this.prune();
    const normalized = normalizeEmail(email);
    const mine = [...this.byHash.entries()].filter(([, r]) => r.email === normalized);
    // Map preserves insertion order: evict this account's oldest sessions.
    for (const [hash] of mine.slice(0, Math.max(0, mine.length - this.maxPerEmail + 1))) {
      this.byHash.delete(hash);
    }
    const id = randomBytes(32).toString("base64url");
    this.byHash.set(sha256(id), { email: normalized, exp: this.now() + this.ttlMs });
    return id;
  }
  lookup(id) {
    const hash = sha256(String(id || ""));
    const rec = this.byHash.get(hash);
    if (!rec) return null;
    if (this.now() > rec.exp) { this.byHash.delete(hash); return null; }
    return { email: rec.email };
  }
  revoke(id) { this.byHash.delete(sha256(String(id || ""))); }
}
export const sessionCookie = (id) =>
  `winkit_session=${id}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${30 * 24 * 3600}`;
export function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}
