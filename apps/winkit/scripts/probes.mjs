// Sprint 12 - BUILDER-12 probes (import-only, no daemon subprocess, pure Node builtins)
// Imports the real module directly: ../public/winkit.mjs
// Run: node scripts/probes.mjs ; exits non-zero if any probe FAILs.
import assert from "node:assert/strict";
import {
  createSecurityPolicy,
  PairingCodes,
  SessionStore,
  TicketStore,
  isValidWorkspaceId,
  validateRequest,
} from "../public/winkit.mjs";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

let passed = 0;
let failed = 0;
const failures = [];

function probe(name, fn) {
  try {
    fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (err) {
    failed++;
    failures.push(`${name} :: ${err && err.message ? err.message : err}`);
    console.log(`FAIL ${name} :: ${err && err.message ? err.message : err}`);
  }
}

function clock(start = 1_700_000_000_000) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; }, get: () => t };
}

// Tamper helper: flip the last character to a different one (tokens are base64url).
function tamper(s) {
  const last = s[s.length - 1];
  return s.slice(0, -1) + (last === "A" ? "B" : "A");
}

/* ── Baseline ─────────────────────────────────────────────────────────────── */
if (IS_MAIN) {
  probe("baseline: all required imports are functions/classes", () => {
    assert.equal(typeof createSecurityPolicy, "function");
    assert.equal(typeof PairingCodes, "function");
    assert.equal(typeof SessionStore, "function");
    assert.equal(typeof TicketStore, "function");
    assert.equal(typeof isValidWorkspaceId, "function");
    assert.equal(typeof validateRequest, "function");
  });

  /* ── Security policy: Host checks (winkit.mjs:111-151) ────────────────────── */
  const PORT = 17877;
  const policy = createSecurityPolicy({ port: PORT, appOrigin: "http://localhost:3000", bindHost: "127.0.0.1" });

  probe("policy host: legit localhost:<port> allowed", () => {
    assert.equal(policy.checkHost(`localhost:${PORT}`), true);
  });
  probe("policy host: legit 127.0.0.1:<port> allowed", () => {
    assert.equal(policy.checkHost(`127.0.0.1:${PORT}`), true);
  });
  probe("policy host: legit [::1]:<port> allowed", () => {
    assert.equal(policy.checkHost(`[::1]:${PORT}`), true);
  });
  probe("policy host: uppercase LOCALHOST:<port> allowed (case-insensitive)", () => {
    assert.equal(policy.checkHost(`LOCALHOST:${PORT}`), true);
  });
  probe("policy host: spoofed evil.example:<port> rejected", () => {
    assert.equal(policy.checkHost(`evil.example:${PORT}`), false);
  });
  probe("policy host: spoofed evil.example (no port) rejected", () => {
    assert.equal(policy.checkHost("evil.example"), false);
  });
  probe("policy host: localhost on wrong port rejected", () => {
    assert.equal(policy.checkHost("localhost:9999"), false);
  });
  probe("policy host: localhost with no port (direct, non-TLS) rejected", () => {
    assert.equal(policy.checkHost("localhost"), false);
  });
  probe("policy host: path injection localhost:<port>/evil rejected", () => {
    assert.equal(policy.checkHost(`localhost:${PORT}/evil`), false);
  });
  probe("policy host: userinfo injection localhost@evil.example rejected", () => {
    assert.equal(policy.checkHost(`localhost@evil.example:${PORT}`), false);
  });
  probe("policy host: lookalike localhost.evil.com rejected", () => {
    assert.equal(policy.checkHost(`localhost.evil.com:${PORT}`), false);
  });
  probe("policy host: lookalike evil-localhost rejected", () => {
    assert.equal(policy.checkHost(`evil-localhost:${PORT}`), false);
  });
  probe("policy host: trailing-dot localhost. rejected (fail-closed)", () => {
    assert.equal(policy.checkHost(`localhost.:${PORT}`), false);
  });
  probe("policy host: empty/missing host rejected", () => {
    assert.equal(policy.checkHost(""), false);
    assert.equal(policy.checkHost(undefined), false);
    assert.equal(policy.checkHost(null), false);
  });
  probe("policy host: evil host + spoofed X-Forwarded-Port still rejected", () => {
    assert.equal(policy.checkHost(`evil.example:${PORT}`, { "x-forwarded-port": String(PORT), "x-forwarded-proto": "https" }), false);
  });
  probe("policy host: legit host behind TLS proxy (https forwarded, portless) allowed", () => {
    assert.equal(policy.checkHost("localhost", { "x-forwarded-proto": "https" }), true);
  });

  /* ── Security policy: Origin checks (winkit.mjs:118-154) ──────────────────── */
  probe("policy origin: app origin http://localhost:3000 allowed", () => {
    assert.equal(policy.isAllowedOrigin("http://localhost:3000"), true);
  });
  probe("policy origin: loopback app origin http://127.0.0.1:3000 allowed", () => {
    assert.equal(policy.isAllowedOrigin("http://127.0.0.1:3000"), true);
  });
  probe("policy origin: daemon origin http://localhost:<port> allowed", () => {
    assert.equal(policy.isAllowedOrigin(`http://localhost:${PORT}`), true);
  });
  probe("policy origin: foreign https://evil.com rejected", () => {
    assert.equal(policy.isAllowedOrigin("https://evil.com"), false);
  });
  probe("policy origin: literal 'null' origin rejected", () => {
    assert.equal(policy.isAllowedOrigin("null"), false);
  });
  probe("policy origin: lookalike http://localhost:3000.evil.com rejected", () => {
    assert.equal(policy.isAllowedOrigin("http://localhost:3000.evil.com"), false);
  });
  probe("policy origin: wrong port http://localhost:9999 rejected", () => {
    assert.equal(policy.isAllowedOrigin("http://localhost:9999"), false);
  });
  probe("policy origin: non-string/empty origins rejected (no throw)", () => {
    assert.equal(policy.isAllowedOrigin(undefined), false);
    assert.equal(policy.isAllowedOrigin(null), false);
    assert.equal(policy.isAllowedOrigin(""), false);
    assert.equal(policy.isAllowedOrigin(12345), false);
  });

  /* ── validateRequest: full request gate (winkit.mjs:165-190) ──────────────── */
  const req = (headers) => ({ headers });

  probe("validateRequest: legit host + no Origin allowed (baseline)", () => {
    const r = validateRequest(policy, req({ host: `localhost:${PORT}` }));
    assert.equal(r.ok, true);
  });
  probe("validateRequest: spoofed Host -> 421 misdirected", () => {
    const r = validateRequest(policy, req({ host: `evil.example:${PORT}` }));
    assert.equal(r.ok, false); assert.equal(r.status, 421);
  });
  probe("validateRequest: foreign Origin https://evil.com -> 403", () => {
    const r = validateRequest(policy, req({ host: `localhost:${PORT}`, origin: "https://evil.com" }));
    assert.equal(r.ok, false); assert.equal(r.status, 403);
  });
  probe("validateRequest: allowed app Origin -> ok", () => {
    const r = validateRequest(policy, req({ host: `localhost:${PORT}`, origin: "http://localhost:3000" }));
    assert.equal(r.ok, true);
  });
  probe("validateRequest: literal 'null' Origin -> 403", () => {
    const r = validateRequest(policy, req({ host: `localhost:${PORT}`, origin: "null" }));
    assert.equal(r.ok, false); assert.equal(r.status, 403);
  });
  probe("validateRequest: Sec-Fetch-Site cross-site, cors mode, no Origin -> 403", () => {
    const r = validateRequest(policy, req({ host: `localhost:${PORT}`, "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" }));
    assert.equal(r.ok, false); assert.equal(r.status, 403);
  });
  probe("validateRequest: Sec-Fetch-Site same-site, cors mode, no Origin -> 403", () => {
    const r = validateRequest(policy, req({ host: `localhost:${PORT}`, "sec-fetch-site": "same-site", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" }));
    assert.equal(r.ok, false); assert.equal(r.status, 403);
  });
  probe("validateRequest: Sec-Fetch-Site same-origin, no Origin -> ok", () => {
    const r = validateRequest(policy, req({ host: `localhost:${PORT}`, "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors" }));
    assert.equal(r.ok, true);
  });
  probe("validateRequest: cross-site top-level navigation (documented pairing-link exception) -> ok", () => {
    const r = validateRequest(policy, req({ host: `localhost:${PORT}`, "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" }));
    assert.equal(r.ok, true);
  });
  probe("validateRequest: cross-site navigation exception does NOT apply to WebSocket -> 403", () => {
    const r = validateRequest(policy, req({ host: `localhost:${PORT}`, "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" }), { websocket: true });
    assert.equal(r.ok, false); assert.equal(r.status, 403);
  });
  probe("validateRequest: cross-site iframe navigation with evil Referer -> 403", () => {
    const r = validateRequest(policy, req({ host: `localhost:${PORT}`, "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe", referer: "https://evil.com/page" }));
    assert.equal(r.ok, false); assert.equal(r.status, 403);
  });
  probe("validateRequest: cross-site iframe navigation with allowed Referer -> ok", () => {
    const r = validateRequest(policy, req({ host: `localhost:${PORT}`, "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe", referer: "http://localhost:3000/page" }));
    assert.equal(r.ok, true);
  });
  probe("validateRequest: cross-site no-cors subresource (documented noVNC exception) -> ok", () => {
    const r = validateRequest(policy, req({ host: `localhost:${PORT}`, "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors", "sec-fetch-dest": "script" }));
    assert.equal(r.ok, true);
  });

  /* ── PairingCodes (winkit.mjs:241-280) ────────────────────────────────────── */
  probe("pairing: issue + redeem correct code succeeds", () => {
    const pc = new PairingCodes({ ttlMs: 120_000 });
    const { code, expiresAt } = pc.issue();
    assert.equal(typeof code, "string"); assert.ok(code.length >= 16);
    assert.ok(expiresAt > Date.now());
    assert.equal(pc.active, true);
    assert.deepEqual(pc.redeem(code), { ok: true });
  });
  probe("pairing: redeemed code cannot be reused (single-use)", () => {
    const pc = new PairingCodes({});
    const { code } = pc.issue();
    assert.equal(pc.redeem(code).ok, true);
    assert.equal(pc.redeem(code).ok, false);
    assert.equal(pc.active, false);
  });
  probe("pairing: wrong long code rejected, correct code still works before limit", () => {
    const pc = new PairingCodes({});
    const { code } = pc.issue();
    assert.equal(pc.redeem("x".repeat(32)).ok, false);
    assert.equal(pc.redeem(code).ok, true);
  });
  probe("pairing: brute force - revoked after 5 wrong long codes, correct code then fails", () => {
    const pc = new PairingCodes({ maxFailures: 5 });
    const { code } = pc.issue();
    let last;
    for (let i = 0; i < 5; i++) last = pc.redeem("y".repeat(32));
    assert.equal(last.ok, false); assert.equal(last.revoked, true);
    assert.equal(pc.redeem(code).ok, false);
    assert.equal(pc.active, false);
  });
  probe("pairing: short/empty/non-string guesses do not count toward revocation", () => {
    const pc = new PairingCodes({});
    const { code } = pc.issue();
    for (let i = 0; i < 10; i++) assert.equal(pc.redeem("x").ok, false);
    assert.equal(pc.redeem("").ok, false);
    assert.equal(pc.redeem(null).ok, false);
    assert.equal(pc.redeem(undefined).ok, false);
    assert.equal(pc.redeem(123456789012345678).ok, false);
    assert.equal(pc.redeem(code).ok, true);
  });
  probe("pairing: expired code rejected (injected clock)", () => {
    const c = clock();
    const pc = new PairingCodes({ ttlMs: 1_000, now: c.now });
    const { code } = pc.issue();
    assert.equal(pc.active, true);
    c.advance(1_001);
    assert.equal(pc.active, false);
    const r = pc.redeem(code);
    assert.equal(r.ok, false);
  });
  probe("pairing: redeem with no active code fails", () => {
    const pc = new PairingCodes({});
    assert.equal(pc.active, false);
    assert.equal(pc.redeem("z".repeat(32)).ok, false);
  });
  probe("pairing: re-issue invalidates previous code", () => {
    const pc = new PairingCodes({});
    const first = pc.issue().code;
    const second = pc.issue().code;
    assert.notEqual(first, second);
    assert.equal(pc.redeem(first).ok, false);
    assert.equal(pc.redeem(second).ok, true);
  });
  probe("pairing: whitespace-padded correct code still redeems (trim)", () => {
    const pc = new PairingCodes({});
    const { code } = pc.issue();
    assert.equal(pc.redeem("  " + code + "  ").ok, true);
  });

  /* ── SessionStore (winkit.mjs:283-329) ────────────────────────────────────── */
  probe("session: create + verify round-trip preserves scope/label/namespace", () => {
    const ss = new SessionStore({ ttlMs: 60_000 });
    const { token, expiresAt, scope } = ss.create({ scope: "workspace", label: "test", namespace: "ws1" });
    assert.equal(typeof token, "string"); assert.ok(token.length >= 16);
    assert.equal(scope, "workspace"); assert.ok(expiresAt > Date.now());
    const v = ss.verify(token);
    assert.ok(v); assert.equal(v.scope, "workspace"); assert.equal(v.label, "test"); assert.equal(v.namespace, "ws1");
  });
  probe("session: only digest is stored, never the raw token", () => {
    const ss = new SessionStore({});
    const { token } = ss.create({});
    for (const k of ss.sessions.keys()) assert.notEqual(k, token);
    const v = ss.verify(token);
    assert.ok(v); assert.notEqual(v.digest, token); assert.match(v.digest, /^[0-9a-f]{64}$/);
  });
  probe("session: tampered token rejected", () => {
    const ss = new SessionStore({});
    const { token } = ss.create({});
    assert.equal(ss.verify(tamper(token)), null);
    assert.ok(ss.verify(token)); // original untouched
  });
  probe("session: garbage tokens rejected without throwing", () => {
    const ss = new SessionStore({});
    ss.create({});
    for (const bad of [null, undefined, "", "short", 123, "x".repeat(300), {}]) {
      assert.equal(ss.verify(bad), null);
    }
  });
  probe("session: expired token rejected and evicted (injected clock)", () => {
    const c = clock();
    const ss = new SessionStore({ ttlMs: 1_000, now: c.now });
    const { token } = ss.create({});
    assert.ok(ss.verify(token));
    c.advance(1_001);
    assert.equal(ss.verify(token), null);
    assert.equal(ss.sessions.size, 0);
  });
  probe("session: revoke invalidates; second revoke returns false", () => {
    const ss = new SessionStore({});
    const { token } = ss.create({});
    assert.equal(ss.revoke(token), true);
    assert.equal(ss.verify(token), null);
    assert.equal(ss.revoke(token), false);
  });
  probe("session: distinct tokens are independent", () => {
    const ss = new SessionStore({});
    const a = ss.create({ label: "a" }).token;
    const b = ss.create({ label: "b" }).token;
    assert.notEqual(a, b);
    assert.ok(ss.verify(a)); assert.ok(ss.verify(b));
    ss.revoke(a);
    assert.equal(ss.verify(a), null); assert.ok(ss.verify(b));
  });

  /* ── TicketStore (winkit.mjs:376-410) ─────────────────────────────────────── */
  probe("ticket: peek does not consume; consume is single-use", () => {
    const ts = new TicketStore({ ttlMs: 30_000 });
    const { ticket } = ts.issue("ws1", "digest1");
    assert.equal(ts.peek(ticket, "ws1"), true);
    assert.equal(ts.peek(ticket, "ws1"), true);
    assert.equal(ts.consume(ticket, "ws1"), true);
    assert.equal(ts.peek(ticket, "ws1"), false);
    assert.equal(ts.consume(ticket, "ws1"), false);
  });
  probe("ticket: wrong workspace rejected and does not consume original", () => {
    const ts = new TicketStore({});
    const { ticket } = ts.issue("ws1");
    assert.equal(ts.lookup(ticket, "ws2"), null);
    assert.equal(ts.consume(ticket, "ws2"), false);
    assert.equal(ts.peek(ticket, "ws1"), true);
    assert.equal(ts.consume(ticket, "ws1"), true);
  });
  probe("ticket: lookup returns bound workspaceId", () => {
    const ts = new TicketStore({});
    const { ticket } = ts.issue("my-ws_2", "sess");
    const t = ts.lookup(ticket, "my-ws_2");
    assert.ok(t); assert.equal(t.workspaceId, "my-ws_2");
  });
  probe("ticket: tampered ticket rejected", () => {
    const ts = new TicketStore({});
    const { ticket } = ts.issue("ws1");
    assert.equal(ts.consume(tamper(ticket), "ws1"), false);
    assert.equal(ts.peek(ticket, "ws1"), true);
  });
  probe("ticket: garbage ticket rejected without throwing", () => {
    const ts = new TicketStore({});
    ts.issue("ws1");
    for (const bad of [null, undefined, "", 123, {}]) {
      assert.equal(ts.lookup(bad, "ws1"), null);
      assert.equal(ts.consume(bad, "ws1"), false);
    }
  });
  probe("ticket: expired ticket rejected (injected clock)", () => {
    const c = clock();
    const ts = new TicketStore({ ttlMs: 1_000, now: c.now });
    const { ticket } = ts.issue("ws1");
    assert.equal(ts.peek(ticket, "ws1"), true);
    c.advance(1_001);
    assert.equal(ts.peek(ticket, "ws1"), false);
    assert.equal(ts.consume(ticket, "ws1"), false);
  });

  /* ── Workspace ID validation (winkit.mjs:414-415) ─────────────────────────── */
  probe("workspace-id: legit ids accepted", () => {
    for (const id of ["ws1", "my-workspace_1", "ab", "a1", "workspace-123"]) {
      assert.equal(isValidWorkspaceId(id), true, id);
    }
  });
  probe("workspace-id: traversal ids rejected", () => {
    for (const id of ["../../etc", "../etc", "a/../../etc", "/etc/passwd", "..", "ws1/../../etc", "a/b", "a\\b"]) {
      assert.equal(isValidWorkspaceId(id), false, id);
    }
  });
  probe("workspace-id: encoded/odd ids rejected", () => {
    for (const id of ["%2e%2e/etc", "ws 1", "-leading", "_leading", "UPPER", "ws.1", "ws%20"]) {
      assert.equal(isValidWorkspaceId(id), false, id);
    }
  });
  probe("workspace-id: empty/non-string ids rejected", () => {
    for (const id of ["", null, undefined, 123, {}, [], true]) {
      assert.equal(isValidWorkspaceId(id), false, String(id));
    }
  });
  probe("workspace-id: single char rejected, length bounds enforced (2..48)", () => {
    assert.equal(isValidWorkspaceId("a"), false);
    assert.equal(isValidWorkspaceId("ab"), true);
    assert.equal(isValidWorkspaceId("a" + "b".repeat(46)), true);  // 47 chars
    assert.equal(isValidWorkspaceId("a" + "b".repeat(47)), true);  // 48 chars (max)
    assert.equal(isValidWorkspaceId("a" + "b".repeat(48)), false); // 49 chars
  });

  /* ── Summary ──────────────────────────────────────────────────────────────── */
  console.log(`SUMMARY pass=${passed} fail=${failed} total=${passed + failed}`);
  if (failed > 0) {
    console.log("FAILURES:");
    for (const f of failures) console.log(" - " + f);
    process.exit(1);
  }

}
