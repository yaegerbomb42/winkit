// Step 74 — accounts & identity core (daemon plane, library; HTTP wiring is
// a follow-up slice, same pattern as steps 71-73 cores).
//
// Gap on main before this lane: email+password auth (apps auth.ts) and a
// magic-link stub (daemon/ops/auth.mjs) existed, but no MFA, no recovery
// codes, no signup velocity throttle beyond login limiting, and no
// account export/deletion path at all.
//
// What this provides:
// - TOTP MFA (RFC 4226/6238, SHA-1 for authenticator compatibility,
//   6 digits / 30s, +-1 step window) with replay refusal: a counter at or
//   below the last accepted one never verifies twice, so a phished or
//   shoulder-surfed code is dead the moment it is used once.
// - Enrollment is pending until confirmed with a live code; re-enrolling
//   never disables the active factor until the new one confirms, and a
//   pending enrollment expires (10 min).
// - Recovery codes: shown once, stored only as SHA-256 hashes, single-use,
//   regenerating invalidates the whole old set.
// - Failure lockout per account (5 failures -> 15 min), checked before the
//   factor so even a correct code is refused while locked.
// - Signup abuse throttle: velocity per IP / per email / per domain over a
//   sliding hour, generic reasons + retryAfter (no account enumeration:
//   the decision never depends on whether the account exists).
// - Account export/deletion across registered data stores: every store is
//   attempted, failures are named in the report (complete:false) instead
//   of hidden, export drops secret-named keys and redacts secret-shaped
//   strings via the shared Step 61 redactor, deletion requires the caller
//   to echo the account id and wipes MFA state for the account.
// - Hash-chained audit ledger with hashed account ids; secrets, codes and
//   raw emails never enter it.
//
// CALLER CONTRACT (wiring slice must enforce): begin/confirm/disable/
// regenerate/export/delete act on an account id with no actor check in
// this core — the HTTP layer must authenticate that the caller IS that
// account (or an operator for snapshot/restore, which carry TOTP
// secrets). Wiring any of these unauthenticated is account takeover.
// Honest limits: in-memory state (snapshot/restore for the caller's
// persistence; the snapshot contains TOTP secrets, so the caller must
// store it encrypted/private like the vault — recovery codes are hashes
// only). Not yet wired into auth routes; enrollment UI + mail delivery
// for recovery are follow-ups. TOTP is phishable in real time (unlike
// WebAuthn); replay refusal + lockout bound, not eliminate, that risk.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { redactValue, isSecretKey } from "../../shared/redact.mjs";

export const IDENTITY_LIMITS = Object.freeze({
  enrollmentTtlMs: 10 * 60_000,
  totpDigits: 6,
  totpPeriodSec: 30,
  totpWindow: 1,
  recoveryCodes: 10,
  maxFailures: 5,
  lockoutMs: 15 * 60_000,
  signupWindowMs: 3600_000,
  signupPerIpPerHour: 10,
  signupPerEmailPerHour: 5,
  signupPerDomainPerHour: 100,
  maxAccounts: 100_000,
  maxStores: 64,
  auditMax: 10_000,
  signupMaxKeys: 20_000, // per bucket; spray beyond this fails closed
  exportMaxBytes: 10 * 1024 * 1024,
});

export class IdentityError extends Error {
  constructor(code, message, extra = {}) {
    super(message || code);
    this.name = "IdentityError";
    this.code = code;
    Object.assign(this, extra);
  }
}

const sha256 = (s) => createHash("sha256").update(String(s)).digest("hex");
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf) {
  let bits = 0, value = 0, out = "";
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  const clean = String(str || "").toUpperCase().replace(/[\s=-]+/g, "");
  let bits = 0, value = 0; const out = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new IdentityError("invalid_secret", "not base32");
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

function hotp(secretBuf, counter, digits) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac("sha1", secretBuf).update(msg).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const binary = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(binary % 10 ** digits).padStart(digits, "0");
}

export function totpCode(secretBase32, { at = Date.now(), digits = IDENTITY_LIMITS.totpDigits, periodSec = IDENTITY_LIMITS.totpPeriodSec } = {}) {
  return hotp(base32Decode(secretBase32), Math.floor(at / 1000 / periodSec), digits);
}

const RECOVERY_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O/1/I/L
function recoveryCode() {
  const bytes = randomBytes(12);
  const chars = [...bytes].map((b) => RECOVERY_ALPHABET[b % RECOVERY_ALPHABET.length]);
  return [chars.slice(0, 4), chars.slice(4, 8), chars.slice(8, 12)].map((g) => g.join("")).join("-");
}
const normalizeRecovery = (c) => String(c || "").toUpperCase().replace(/[\s-]+/g, "");
const normalizeEmail = (e) => String(e || "").trim().toLowerCase();
const validEmail = (e) => e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);

function checkAccountId(accountId) {
  if (typeof accountId !== "string" || accountId.length < 1 || accountId.length > 128 ||
      accountId === "__proto__" || accountId === "constructor" || accountId === "prototype" ||
      /[\u0000-\u001f\u007f]/.test(accountId)) {
    throw new IdentityError("invalid_account", "invalid account id");
  }
  return accountId;
}

function dropSecretKeys(value, depth = 0) {
  if (!value || typeof value !== "object" || depth > 12) return value;
  if (Array.isArray(value)) return value.map((v) => dropSecretKeys(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (isSecretKey(k)) continue;
    out[k] = dropSecretKeys(v, depth + 1);
  }
  return out;
}

export class IdentityService {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.accounts = new Map(); // id -> {secret, pending:{secret,exp}|null, recoveryHashes:Set, lastCounter, failures, lockedUntil}
    this.stores = new Map();   // name -> {export, delete}
    this.signup = { ip: new Map(), email: new Map(), domain: new Map() };
    this.auditLog = [];
    this.auditSeq = 0;
  }

  #audit(event, accountId) {
    const prev = this.auditLog.length ? this.auditLog[this.auditLog.length - 1].hash : "0".repeat(64);
    const entry = { seq: this.auditSeq++, at: this.now(), event, account: accountId ? sha256(accountId) : null, prev };
    entry.hash = sha256(JSON.stringify(entry));
    this.auditLog.push(entry);
    if (this.auditLog.length > IDENTITY_LIMITS.auditMax) this.auditLog.splice(0, this.auditLog.length - IDENTITY_LIMITS.auditMax);
  }
  audit() { return this.auditLog.map((e) => ({ ...e })); }

  #account(accountId, create = false) {
    checkAccountId(accountId);
    let a = this.accounts.get(accountId);
    if (!a && create) {
      if (this.accounts.size >= IDENTITY_LIMITS.maxAccounts) throw new IdentityError("capacity", "account capacity");
      a = { secret: null, pending: null, recoveryHashes: new Set(), lastCounter: -1, failures: 0, lockedUntil: 0 };
      this.accounts.set(accountId, a);
    }
    return a || null;
  }

  beginMfaEnrollment(accountId, { issuer = "Winkit", label = accountId } = {}) {
    const a = this.#account(accountId, true);
    const secret = base32Encode(randomBytes(20));
    a.pending = { secret, exp: this.now() + IDENTITY_LIMITS.enrollmentTtlMs };
    const iss = String(issuer).slice(0, 64), lab = String(label).slice(0, 128);
    const otpauthUri = `otpauth://totp/${encodeURIComponent(iss + ":" + lab)}?secret=${secret}&issuer=${encodeURIComponent(iss)}&digits=${IDENTITY_LIMITS.totpDigits}&period=${IDENTITY_LIMITS.totpPeriodSec}`;
    this.#audit("mfa_enrollment_begun", accountId);
    return { secret, otpauthUri, expiresAt: a.pending.exp };
  }

  #matchTotp(secret, codeStr) {
    // Returns the matched counter or -1. Constant-time per candidate.
    if (!/^\d{6}$/.test(codeStr)) return -1;
    const buf = base32Decode(secret);
    const counter = Math.floor(this.now() / 1000 / IDENTITY_LIMITS.totpPeriodSec);
    let matched = -1;
    for (let d = -IDENTITY_LIMITS.totpWindow; d <= IDENTITY_LIMITS.totpWindow; d++) {
      const candidate = hotp(buf, counter + d, IDENTITY_LIMITS.totpDigits);
      if (timingSafeEqual(Buffer.from(candidate), Buffer.from(codeStr))) matched = counter + d;
    }
    return matched;
  }

  #issueRecovery(a) {
    const codes = Array.from({ length: IDENTITY_LIMITS.recoveryCodes }, recoveryCode);
    a.recoveryHashes = new Set(codes.map((c) => sha256(normalizeRecovery(c))));
    return codes;
  }

  confirmMfa(accountId, codeInput) {
    const a = this.#account(accountId);
    if (!a?.pending) throw new IdentityError("enrollment_expired", "no pending enrollment");
    if (this.now() > a.pending.exp) { a.pending = null; throw new IdentityError("enrollment_expired", "enrollment expired"); }
    this.#checkLocked(a); // confirm guesses count toward the same lockout
    const matched = this.#matchTotp(a.pending.secret, String(codeInput || "").replace(/[\s-]+/g, ""));
    if (matched < 0) this.#fail(a, accountId); // throws mfa_invalid; 5 -> locked
    a.secret = a.pending.secret;
    a.pending = null;
    a.lastCounter = matched; // the confirming code cannot be replayed as a login
    a.failures = 0; a.lockedUntil = 0;
    const recoveryCodes = this.#issueRecovery(a);
    this.#audit("mfa_enabled", accountId);
    return { enabled: true, recoveryCodes };
  }

  #fail(a, accountId) {
    a.failures += 1;
    if (a.failures >= IDENTITY_LIMITS.maxFailures) {
      a.lockedUntil = this.now() + IDENTITY_LIMITS.lockoutMs;
      a.failures = 0;
      this.#audit("mfa_locked", accountId);
    }
    throw new IdentityError("mfa_invalid", "invalid code");
  }

  #checkLocked(a) {
    if (a.lockedUntil > this.now()) {
      throw new IdentityError("mfa_locked", "too many failures", { retryAfterMs: a.lockedUntil - this.now() });
    }
  }

  // Shared factor check for verify/disable/regenerate. Returns method.
  #verifyFactor(a, accountId, codeInput) {
    this.#checkLocked(a);
    const raw = String(codeInput || "");
    const digits = raw.replace(/[\s-]+/g, "");
    if (/^\d{6}$/.test(digits)) {
      const matched = this.#matchTotp(a.secret, digits);
      if (matched >= 0) {
        if (matched <= a.lastCounter) throw new IdentityError("mfa_replay", "code already used");
        a.lastCounter = matched;
        a.failures = 0;
        return "totp";
      }
      this.#fail(a, accountId);
    }
    const rec = normalizeRecovery(raw);
    if (/^[A-Z2-9]{12}$/.test(rec)) {
      const hash = sha256(rec);
      if (a.recoveryHashes.has(hash)) {
        a.recoveryHashes.delete(hash);
        a.failures = 0;
        return "recovery";
      }
    }
    this.#fail(a, accountId);
  }

  verifyMfa(accountId, codeInput) {
    const a = this.#account(accountId);
    if (!a?.secret) throw new IdentityError("mfa_not_enabled", "MFA not enabled");
    const method = this.#verifyFactor(a, accountId, codeInput);
    this.#audit("mfa_verified", accountId);
    return { ok: true, method, recoveryRemaining: a.recoveryHashes.size };
  }

  regenerateRecoveryCodes(accountId, codeInput) {
    const a = this.#account(accountId);
    if (!a?.secret) throw new IdentityError("mfa_not_enabled", "MFA not enabled");
    // Check shape first so a recovery code is not consumed by a refusal.
    if (!/^\d{6}$/.test(String(codeInput || "").replace(/[\s-]+/g, ""))) {
      throw new IdentityError("mfa_invalid", "regeneration requires a TOTP code");
    }
    this.#verifyFactor(a, accountId, codeInput);
    const recoveryCodes = this.#issueRecovery(a);
    this.#audit("recovery_regenerated", accountId);
    return { recoveryCodes };
  }

  disableMfa(accountId, codeInput) {
    const a = this.#account(accountId);
    if (!a?.secret) throw new IdentityError("mfa_not_enabled", "MFA not enabled");
    this.#verifyFactor(a, accountId, codeInput);
    a.secret = null; a.pending = null; a.recoveryHashes.clear(); a.lastCounter = -1;
    this.#audit("mfa_disabled", accountId);
    return { enabled: false };
  }

  mfaStatus(accountId) {
    const a = this.#account(accountId);
    return {
      enabled: Boolean(a?.secret),
      pending: Boolean(a?.pending && a.pending.exp > this.now()),
      recoveryRemaining: a ? a.recoveryHashes.size : 0,
      lockedUntil: a && a.lockedUntil > this.now() ? a.lockedUntil : null,
    };
  }

  checkSignup({ email, ip } = {}) {
    const normalized = normalizeEmail(email);
    if (!validEmail(normalized)) return { allowed: false, reason: "invalid_email", retryAfterMs: null };
    const t = this.now(), cutoff = t - IDENTITY_LIMITS.signupWindowMs;
    const domain = normalized.split("@")[1];
    const buckets = [
      ["ip", String(ip || "unknown").slice(0, 64), IDENTITY_LIMITS.signupPerIpPerHour, "ip_velocity"],
      ["email", normalized, IDENTITY_LIMITS.signupPerEmailPerHour, "email_velocity"],
      ["domain", domain, IDENTITY_LIMITS.signupPerDomainPerHour, "domain_velocity"],
    ];
    for (const [kind, key, limit, reason] of buckets) {
      const map = this.signup[kind];
      const kept = (map.get(key) || []).filter((at) => at > cutoff);
      if (kept.length) map.set(key, kept); else map.delete(key);
      if (kept.length >= limit) {
        return { allowed: false, reason, retryAfterMs: kept[0] + IDENTITY_LIMITS.signupWindowMs - t };
      }
      // Bound bucket memory under unique-key spray: expired keys are
      // otherwise retained forever. Sweep once at capacity; still full
      // fails closed (generic velocity) instead of growing unbounded.
      if (!map.has(key) && map.size >= IDENTITY_LIMITS.signupMaxKeys) {
        for (const [k, arr] of map) if (!arr.some((at) => at > cutoff)) map.delete(k);
        if (map.size >= IDENTITY_LIMITS.signupMaxKeys) {
          return { allowed: false, reason, retryAfterMs: IDENTITY_LIMITS.signupWindowMs };
        }
      }
    }
    for (const [kind, key] of buckets) {
      const map = this.signup[kind];
      map.set(key, [...(map.get(key) || []), t]);
    }
    return { allowed: true, reason: null, retryAfterMs: null };
  }

  registerDataStore(name, handlers) {
    if (typeof name !== "string" || !/^[a-z][a-z0-9_-]{0,63}$/.test(name) ||
        typeof handlers?.export !== "function" || typeof handlers?.delete !== "function") {
      throw new IdentityError("invalid_store", "store needs name + export/delete functions");
    }
    if (!this.stores.has(name) && this.stores.size >= IDENTITY_LIMITS.maxStores) {
      throw new IdentityError("capacity", "store capacity");
    }
    this.stores.set(name, handlers);
  }

  async exportAccount(accountId) {
    checkAccountId(accountId);
    const stores = {}, failures = [];
    for (const [name, handlers] of this.stores) {
      try {
        const clean = redactValue(dropSecretKeys(await handlers.export(accountId)));
        if (JSON.stringify(clean ?? null).length > IDENTITY_LIMITS.exportMaxBytes) {
          throw new Error("export exceeds " + IDENTITY_LIMITS.exportMaxBytes + " bytes");
        }
        stores[name] = clean;
      } catch (e) {
        failures.push({ store: name, error: String(e?.message || e).slice(0, 200) });
      }
    }
    this.#audit("account_exported", accountId);
    return { accountId, exportedAt: this.now(), stores, failures, complete: failures.length === 0 };
  }

  async deleteAccount(accountId, { confirm } = {}) {
    checkAccountId(accountId);
    if (confirm !== accountId) throw new IdentityError("confirm_required", "confirm must echo the account id");
    const deleted = [], failures = [];
    for (const [name, handlers] of this.stores) {
      try { await handlers.delete(accountId); deleted.push(name); }
      catch (e) { failures.push({ store: name, error: String(e?.message || e).slice(0, 200) }); }
    }
    // Identity state goes regardless of store failures: a half-deleted
    // account must not keep a live MFA factor. Failures stay in the report.
    this.accounts.delete(accountId);
    const normalized = normalizeEmail(accountId);
    if (validEmail(normalized)) this.signup.email.delete(normalized);
    this.#audit("account_deleted", accountId);
    return { accountId, deleted, failures, complete: failures.length === 0 };
  }

  snapshot() {
    const body = {
      v: 1,
      accounts: [...this.accounts.entries()].map(([id, a]) => ({
        id, secret: a.secret, pending: a.pending ? { ...a.pending } : null,
        recoveryHashes: [...a.recoveryHashes], lastCounter: a.lastCounter,
        failures: a.failures, lockedUntil: a.lockedUntil,
      })),
      auditLog: this.auditLog.map((e) => ({ ...e })),
    };
    return { ...body, integrity: sha256(JSON.stringify(body)) };
  }

  restore(snap) {
    const { integrity, ...body } = snap || {};
    if (!integrity || sha256(JSON.stringify(body)) !== integrity || body.v !== 1 || !Array.isArray(body.accounts)) {
      throw new IdentityError("snapshot_corrupt", "snapshot integrity check failed");
    }
    // Integrity is an unkeyed hash (corruption check, not authenticity —
    // caller stores the snapshot private), so every field is still
    // shape/bound-validated before it can poison lockout or memory.
    const corrupt = (m) => new IdentityError("snapshot_corrupt", m);
    if (body.accounts.length > IDENTITY_LIMITS.maxAccounts) throw corrupt("too many accounts");
    if (body.auditLog !== undefined &&
        (!Array.isArray(body.auditLog) || body.auditLog.length > IDENTITY_LIMITS.auditMax ||
         body.auditLog.some((e) => !e || typeof e !== "object" || Array.isArray(e)))) {
      throw corrupt("audit log shape");
    }
    const validSecret = (v) => v === null ||
      (typeof v === "string" && v.length >= 16 && v.length <= 128 && /^[A-Z2-7]+$/.test(v));
    const accounts = new Map();
    for (const rec of body.accounts) {
      if (!rec || typeof rec !== "object") throw corrupt("account record shape");
      checkAccountId(rec.id);
      if (accounts.has(rec.id)) throw corrupt("duplicate account id");
      if (!validSecret(rec.secret ?? null)) throw corrupt("secret shape");
      let pending = null;
      if (rec.pending != null) {
        if (typeof rec.pending !== "object" || !validSecret(rec.pending.secret) ||
            rec.pending.secret === null || !Number.isFinite(rec.pending.exp)) {
          throw corrupt("pending shape");
        }
        pending = { secret: rec.pending.secret, exp: rec.pending.exp };
      }
      const hashes = rec.recoveryHashes ?? [];
      if (!Array.isArray(hashes) || hashes.length > IDENTITY_LIMITS.recoveryCodes ||
          hashes.some((h) => typeof h !== "string" || !/^[0-9a-f]{64}$/.test(h))) {
        throw corrupt("recovery hashes shape");
      }
      if (!Number.isInteger(rec.lastCounter) || rec.lastCounter < -1) throw corrupt("lastCounter shape");
      if (!Number.isInteger(rec.failures) || rec.failures < 0 || rec.failures > IDENTITY_LIMITS.maxFailures) {
        throw corrupt("failures shape");
      }
      if (!Number.isFinite(rec.lockedUntil) || rec.lockedUntil < 0) throw corrupt("lockedUntil shape");
      accounts.set(rec.id, {
        secret: rec.secret ?? null, pending,
        recoveryHashes: new Set(hashes),
        lastCounter: rec.lastCounter,
        failures: rec.failures, lockedUntil: rec.lockedUntil,
      });
    }
    this.accounts = accounts;
    this.auditLog = (body.auditLog || []).map((e) => ({ ...e }));
    this.auditSeq = this.auditLog.reduce(
      (m, e) => Math.max(m, Number.isInteger(e.seq) ? e.seq + 1 : 0), 0);
  }
}
