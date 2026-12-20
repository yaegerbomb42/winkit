// Accounts/auth stub — design in docs/accounts-auth.md. Disabled by default:
// no passwords stored, no network. Magic-link tokens are hashed at rest,
// single-use, expiring. Enable only with WINKIT_ACCOUNTS=on + mail provider.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const accountsEnabled = (env = process.env) => env.WINKIT_ACCOUNTS === "on";
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
export const normalizeEmail = (e) => String(e || "").trim().toLowerCase();
export const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalizeEmail(e));

export class MagicLinkStore {
  constructor({ ttlMs = 15 * 60_000, now = () => Date.now() } = {}) {
    this.ttlMs = ttlMs; this.now = now; this.byHash = new Map();
  }
  issue(email) {
    if (!validEmail(email)) throw new Error("invalid email");
    const token = randomBytes(32).toString("base64url");
    this.byHash.set(sha256(token), { email: normalizeEmail(email), exp: this.now() + this.ttlMs, used: false });
    return token; // deliver via email only; never log
  }
  consume(token) {
    const rec = this.byHash.get(sha256(String(token || "")));
    if (!rec || rec.used || this.now() > rec.exp) return null;
    rec.used = true;
    return { email: rec.email };
  }
}

export class SessionStore {
  constructor({ ttlMs = 30 * 24 * 3600_000, now = () => Date.now() } = {}) {
    this.ttlMs = ttlMs; this.now = now; this.byHash = new Map();
  }
  create(email) {
    const id = randomBytes(32).toString("base64url");
    this.byHash.set(sha256(id), { email: normalizeEmail(email), exp: this.now() + this.ttlMs });
    return id;
  }
  lookup(id) {
    const rec = this.byHash.get(sha256(String(id || "")));
    return rec && this.now() <= rec.exp ? { email: rec.email } : null;
  }
  revoke(id) { this.byHash.delete(sha256(String(id || ""))); }
}
export const sessionCookie = (id) =>
  `winkit_session=${id}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${30 * 24 * 3600}`;
export function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}
