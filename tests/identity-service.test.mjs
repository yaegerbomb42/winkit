/* Step 74 identity core: TOTP MFA + recovery codes + signup abuse throttle
   + account export/deletion across registered stores.
   Failing-first: server/winkit/daemon/platform/identity-service.mjs did not
   exist before this lane (grep totp/recovery/deleteAccount on main: 0).
   Run: node --test tests/identity-service.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import {
  IdentityService, IdentityError, IDENTITY_LIMITS,
  totpCode, base32Encode, base32Decode,
} from "../server/winkit/daemon/platform/identity-service.mjs";

const T0 = 1700000000000;
function svc(extra = {}) {
  let t = T0;
  const s = new IdentityService({ now: () => t, ...extra });
  s.advance = (ms) => { t += ms; };
  s.at = () => t;
  return s;
}
const code = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof IdentityError, String(e)); return e.code; } assert.fail("expected throw"); };
async function acode(fn) { try { await fn(); } catch (e) { assert.ok(e instanceof IdentityError, String(e)); return e.code; } assert.fail("expected throw"); }
function enroll(s, acct = "alice@example.com") {
  const { secret } = s.beginMfaEnrollment(acct, { issuer: "Winkit", label: acct });
  const out = s.confirmMfa(acct, totpCode(secret, { at: s.at() }));
  return { secret, recoveryCodes: out.recoveryCodes };
}

test("RFC 6238 vectors + base32 roundtrip", () => {
  const secret = base32Encode(Buffer.from("12345678901234567890"));
  assert.equal(secret, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  assert.equal(totpCode(secret, { at: 59000, digits: 8 }), "94287082");
  assert.equal(totpCode(secret, { at: 1111111109000, digits: 8 }), "07081804");
  assert.equal(totpCode(secret, { at: 1234567890000, digits: 8 }), "89005924");
  assert.deepEqual(base32Decode(secret), Buffer.from("12345678901234567890"));
  assert.ok(Object.isFrozen(IDENTITY_LIMITS));
});

test("enroll: pending not active, confirm enables + issues recovery codes once", () => {
  const s = svc();
  const e = s.beginMfaEnrollment("alice@example.com", { issuer: "Winkit", label: "alice@example.com" });
  assert.match(e.otpauthUri, /^otpauth:\/\/totp\/Winkit%3Aalice%40example\.com\?secret=[A-Z2-7]+&issuer=Winkit&digits=6&period=30$/);
  assert.equal(s.mfaStatus("alice@example.com").enabled, false);
  assert.equal(code(() => s.verifyMfa("alice@example.com", totpCode(e.secret, { at: s.at() }))), "mfa_not_enabled");
  const out = s.confirmMfa("alice@example.com", totpCode(e.secret, { at: s.at() }));
  assert.equal(out.enabled, true);
  assert.equal(out.recoveryCodes.length, IDENTITY_LIMITS.recoveryCodes);
  assert.equal(new Set(out.recoveryCodes).size, out.recoveryCodes.length);
  for (const c of out.recoveryCodes) assert.match(c, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  // status never leaks secret or codes
  const blob = JSON.stringify(s.mfaStatus("alice@example.com"));
  assert.ok(!blob.includes(e.secret) && !out.recoveryCodes.some((c) => blob.includes(c)));
});

test("verify: window +-1 step, replay of same/older counter refused", () => {
  const s = svc();
  const { secret } = enroll(s);
  s.advance(30000);
  assert.equal(s.verifyMfa("alice@example.com", totpCode(secret, { at: s.at() })).method, "totp");
  assert.equal(code(() => s.verifyMfa("alice@example.com", totpCode(secret, { at: s.at() }))), "mfa_replay");
  // previous step code (inside window) is also replay once a newer counter accepted
  assert.equal(code(() => s.verifyMfa("alice@example.com", totpCode(secret, { at: s.at() - 30000 }))), "mfa_replay");
  // next-step code accepted (clock skew), then current becomes replay
  assert.equal(s.verifyMfa("alice@example.com", totpCode(secret, { at: s.at() + 30000 })).ok, true);
  s.advance(30000);
  assert.equal(code(() => s.verifyMfa("alice@example.com", totpCode(secret, { at: s.at() }))), "mfa_replay");
});

test("pending enrollment expires; re-enroll does not disable active MFA until confirmed", () => {
  const s = svc();
  const e1 = s.beginMfaEnrollment("bob@example.com", {});
  s.advance(IDENTITY_LIMITS.enrollmentTtlMs + 1);
  assert.equal(code(() => s.confirmMfa("bob@example.com", totpCode(e1.secret, { at: s.at() }))), "enrollment_expired");
  const { secret } = enroll(s, "bob@example.com");
  const e2 = s.beginMfaEnrollment("bob@example.com", {});
  assert.notEqual(e2.secret, secret);
  s.advance(30000);
  assert.equal(s.verifyMfa("bob@example.com", totpCode(secret, { at: s.at() })).ok, true); // old still active
  s.confirmMfa("bob@example.com", totpCode(e2.secret, { at: s.at() }));
  s.advance(30000);
  assert.equal(code(() => s.verifyMfa("bob@example.com", totpCode(secret, { at: s.at() }))), "mfa_invalid");
  assert.equal(s.verifyMfa("bob@example.com", totpCode(e2.secret, { at: s.at() })).ok, true);
});

test("recovery codes: single-use, hashed at rest, regenerate invalidates old, low warning", () => {
  const s = svc();
  const { secret, recoveryCodes } = enroll(s);
  const snap = JSON.stringify(s.snapshot());
  for (const c of recoveryCodes) assert.ok(!snap.includes(c.replaceAll("-", "")) && !snap.includes(c));
  const r = s.verifyMfa("alice@example.com", recoveryCodes[0].toLowerCase());
  assert.deepEqual([r.method, r.recoveryRemaining], ["recovery", IDENTITY_LIMITS.recoveryCodes - 1]);
  assert.equal(code(() => s.verifyMfa("alice@example.com", recoveryCodes[0])), "mfa_invalid");
  s.advance(30000);
  const regen = s.regenerateRecoveryCodes("alice@example.com", totpCode(secret, { at: s.at() }));
  assert.equal(code(() => s.verifyMfa("alice@example.com", recoveryCodes[1])), "mfa_invalid");
  assert.equal(s.verifyMfa("alice@example.com", regen.recoveryCodes[0]).method, "recovery");
});

test("failure lockout: bounded attempts, correct code refused while locked, unlocks after window", () => {
  const s = svc();
  const { secret } = enroll(s);
  for (let i = 0; i < IDENTITY_LIMITS.maxFailures; i++) {
    assert.equal(code(() => s.verifyMfa("alice@example.com", "000000")), "mfa_invalid");
  }
  const err = (() => { try { s.verifyMfa("alice@example.com", totpCode(secret, { at: s.at() })); } catch (e) { return e; } })();
  assert.equal(err.code, "mfa_locked");
  assert.ok(err.retryAfterMs > 0 && err.retryAfterMs <= IDENTITY_LIMITS.lockoutMs);
  s.advance(IDENTITY_LIMITS.lockoutMs + 30000);
  assert.equal(s.verifyMfa("alice@example.com", totpCode(secret, { at: s.at() })).ok, true);
});

test("disable requires valid factor; malformed account/code rejected", () => {
  const s = svc();
  const { secret, recoveryCodes } = enroll(s);
  assert.equal(code(() => s.disableMfa("alice@example.com", "000000")), "mfa_invalid");
  assert.equal(s.mfaStatus("alice@example.com").enabled, true);
  s.disableMfa("alice@example.com", recoveryCodes[0]);
  assert.equal(s.mfaStatus("alice@example.com").enabled, false);
  assert.equal(code(() => s.verifyMfa("alice@example.com", totpCode(secret, { at: s.at() }))), "mfa_not_enabled");
  for (const bad of ["", "__proto__", "x".repeat(129), "a\nb", 42, null]) {
    assert.equal(code(() => s.beginMfaEnrollment(bad, {})), "invalid_account");
  }
  const s2 = svc(); enroll(s2);
  for (const bad of ["", "12345", "abcdef", null, 123456]) {
    assert.equal(code(() => s2.verifyMfa("alice@example.com", bad)), "mfa_invalid");
  }
});

test("signup throttle: per-IP, per-email, per-domain velocity with retryAfter; window slides", () => {
  const s = svc();
  for (let i = 0; i < IDENTITY_LIMITS.signupPerIpPerHour; i++) {
    assert.equal(s.checkSignup({ email: `u${i}@d${i}.example`, ip: "203.0.113.7" }).allowed, true);
  }
  const blocked = s.checkSignup({ email: "new@example.com", ip: "203.0.113.7" });
  assert.deepEqual([blocked.allowed, blocked.reason], [false, "ip_velocity"]);
  assert.ok(blocked.retryAfterMs > 0);
  // different IP fine; same email velocity across IPs
  for (let i = 0; i < IDENTITY_LIMITS.signupPerEmailPerHour; i++) {
    s.checkSignup({ email: "victim@example.com", ip: `198.51.100.${i}` });
  }
  assert.equal(s.checkSignup({ email: " Victim@Example.com ", ip: "198.51.100.99" }).reason, "email_velocity");
  assert.equal(s.checkSignup({ email: "not-an-email", ip: "198.51.100.1" }).reason, "invalid_email");
  s.advance(IDENTITY_LIMITS.signupWindowMs + 1);
  assert.equal(s.checkSignup({ email: "new@example.com", ip: "203.0.113.7" }).allowed, true);
});

test("export: all stores, secret keys/strings redacted, failures named not hidden", async () => {
  const s = svc();
  const KEY = "sk-ant-" + "testsecret".repeat(3) + "1234";
  s.registerDataStore("profile", { export: async () => ({ email: "a@example.com", apiKey: KEY, note: "key " + KEY, nested: { token: KEY, ok: 1 } }), delete: async () => {} });
  s.registerDataStore("runs", { export: async () => { throw new Error("db down"); }, delete: async () => {} });
  const out = await s.exportAccount("alice@example.com");
  assert.equal(out.complete, false);
  assert.deepEqual(out.failures.map((f) => f.store), ["runs"]);
  const blob = JSON.stringify(out);
  assert.ok(!blob.includes(KEY));
  assert.equal(out.stores.profile.nested.ok, 1);
  assert.ok(!("apiKey" in out.stores.profile) && !("token" in out.stores.profile.nested));
});

test("delete: confirm required, every store attempted, MFA wiped, incomplete reported, idempotent", async () => {
  const s = svc();
  enroll(s);
  const deleted = [];
  s.registerDataStore("profile", { export: async () => ({}), delete: async (id) => { deleted.push("profile:" + id); } });
  s.registerDataStore("runs", { export: async () => ({}), delete: async () => { throw new Error("locked"); } });
  assert.equal(await acode(() => s.deleteAccount("alice@example.com", { confirm: "yes" })), "confirm_required");
  assert.deepEqual(deleted, []);
  const r1 = await s.deleteAccount("alice@example.com", { confirm: "alice@example.com" });
  assert.deepEqual([r1.complete, r1.deleted, r1.failures.map((f) => f.store)], [false, ["profile"], ["runs"]]);
  assert.equal(s.mfaStatus("alice@example.com").enabled, false);
  const r2 = await s.deleteAccount("alice@example.com", { confirm: "alice@example.com" });
  assert.equal(r2.complete, false); // runs still failing: honest, not fake-complete
});

test("audit ledger hash-chained, no secrets/codes/emails; snapshot restore atomic", () => {
  const s = svc();
  const { secret, recoveryCodes } = enroll(s);
  s.advance(30000);
  s.verifyMfa("alice@example.com", totpCode(secret, { at: s.at() }));
  const audit = s.audit();
  assert.ok(audit.length >= 3);
  for (let i = 1; i < audit.length; i++) assert.equal(audit[i].prev, audit[i - 1].hash);
  const blob = JSON.stringify(audit);
  assert.ok(!blob.includes(secret) && !blob.includes("alice@example.com") && !recoveryCodes.some((c) => blob.includes(c)));
  const s2 = svc();
  s2.restore(s.snapshot());
  s2.advance(60000);
  assert.equal(s2.verifyMfa("alice@example.com", totpCode(secret, { at: s2.at() })).ok, true);
  const corrupt = s.snapshot(); corrupt.accounts = [];
  assert.equal(code(() => s2.restore(corrupt)), "snapshot_corrupt");
  assert.equal(s2.mfaStatus("alice@example.com").enabled, true); // unchanged
});

test("audit-fix: confirm guesses lock out; signup buckets bounded; restore validated; snapshot copy", async () => {
  const s = svc();
  const { secret } = s.beginMfaEnrollment("victim@example.com");
  for (let i = 0; i < IDENTITY_LIMITS.maxFailures; i++) {
    assert.equal(code(() => s.confirmMfa("victim@example.com", "000000")), "mfa_invalid");
  }
  // Even the correct code is refused while locked (was: unlimited guesses).
  assert.equal(code(() => s.confirmMfa("victim@example.com", totpCode(secret, { at: s.at() }))), "mfa_locked");
  s.advance(IDENTITY_LIMITS.lockoutMs + 1000);
  // Pending (10m) expired during lockout (15m): re-enroll, then confirm works.
  const again = s.beginMfaEnrollment("victim@example.com");
  assert.equal(s.confirmMfa("victim@example.com", totpCode(again.secret, { at: s.at() })).enabled, true);

  // Unique-key signup spray cannot grow buckets past the cap.
  const s2 = svc();
  let denied = 0;
  for (let i = 0; i < IDENTITY_LIMITS.signupMaxKeys + 500; i++) {
    if (!s2.checkSignup({ email: `u${i}@d${i}.com`, ip: `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}` }).allowed) denied++;
  }
  assert.ok(denied > 0, "spray beyond cap denied");
  assert.ok(s2.signup.email.size <= IDENTITY_LIMITS.signupMaxKeys);
  s2.advance(IDENTITY_LIMITS.signupWindowMs + 1000);
  assert.equal(s2.checkSignup({ email: "fresh@example.com", ip: "192.0.2.1" }).allowed, true);

  // Restore rejects poisoned shapes even with a recomputed integrity hash.
  const { createHash } = await import("node:crypto");
  const sha = (x) => createHash("sha256").update(x).digest("hex");
  const forge = (body) => ({ ...body, integrity: sha(JSON.stringify(body)) });
  const base = { id: "a@example.com", secret: null, pending: null, recoveryHashes: [], lastCounter: -1, failures: 0, lockedUntil: 0 };
  assert.equal(code(() => s.restore(forge({ v: 1, accounts: [base, base], auditLog: [] }))), "snapshot_corrupt");
  assert.equal(code(() => s.restore(forge({ v: 1, accounts: [{ ...base, failures: "x" }], auditLog: [] }))), "snapshot_corrupt");
  assert.equal(code(() => s.restore(forge({ v: 1, accounts: [{ ...base, recoveryHashes: Array(100).fill("a".repeat(64)) }], auditLog: [] }))), "snapshot_corrupt");
  assert.equal(code(() => s.restore(forge({ v: 1, accounts: [], auditLog: Array(IDENTITY_LIMITS.auditMax + 1).fill({}) }))), "snapshot_corrupt");
  assert.equal(s.mfaStatus("victim@example.com").enabled, true); // untouched

  // Snapshot is a copy: mutating it cannot reach live state.
  const snap = s.snapshot();
  snap.auditLog.push({ forged: true });
  assert.ok(!s.audit().some((e) => e.forged));
  const seqs = s.audit().map((e) => e.seq);
  assert.equal(new Set(seqs).size, seqs.length);
});
