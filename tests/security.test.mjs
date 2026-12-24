import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { daemon, tmp } from "./helpers.mjs";

const { createSecurityPolicy, validateRequest, corsHeaders, securityHeaders, splitHostHeader, RateLimiter, PairingCodes, SessionStore, TicketStore, sessionCookie, isValidWorkspaceId, containerName, safeEqual, parseCookies, routeSecretRequest, loadOrCreateVncPassword, proxyPortFrom, viewerBase, vncPasswordFile, namespaceAllows } = daemon;

const policy = createSecurityPolicy({ port: 7777, appOrigin: "http://localhost:3000", bindHost: "127.0.0.1" });
const req = (headers) => ({ headers });

test("splitHostHeader parses hosts and rejects malformed values", () => {
  assert.deepEqual(splitHostHeader("LocalHost:7777"), { hostname: "localhost", port: 7777 });
  assert.deepEqual(splitHostHeader("[::1]:7777"), { hostname: "[::1]", port: 7777 });
  assert.equal(splitHostHeader("evil.com@127.0.0.1"), null);
  assert.equal(splitHostHeader(""), null);
});

test("Host validation blocks DNS rebinding and wrong ports", () => {
  assert.equal(policy.checkHost("127.0.0.1:7777"), true);
  assert.equal(policy.checkHost("localhost:7777"), true);
  assert.equal(policy.checkHost("[::1]:7777"), true);
  assert.equal(policy.checkHost("attacker.example:7777"), false);
  assert.equal(policy.checkHost("localhost:1234"), false);
  assert.equal(policy.checkHost(undefined), false);
});

test("Origin allowlist", () => {
  assert.equal(validateRequest(policy, req({ host: "127.0.0.1:7777", origin: "http://localhost:3000" })).ok, true);
  const bad = validateRequest(policy, req({ host: "127.0.0.1:7777", origin: "https://evil.example" }));
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 403);
  assert.equal(validateRequest(policy, req({ host: "127.0.0.1:7777", origin: "null" })).ok, false);
  assert.equal(validateRequest(policy, req({ host: "rebind.example:7777", origin: "http://localhost:3000" })).status, 421);
});

test("cross-site requests without Origin are rejected except navigation and static subresources", () => {
  const base = { host: "127.0.0.1:7777", "sec-fetch-site": "cross-site" };
  assert.equal(validateRequest(policy, req({ ...base, "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" })).ok, false);
  assert.equal(validateRequest(policy, req({ ...base, "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" })).ok, true);
  assert.equal(validateRequest(policy, req({ ...base, "sec-fetch-mode": "no-cors", "sec-fetch-dest": "script" })).ok, true);
  assert.equal(validateRequest(policy, req({ ...base, "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" }), { websocket: true }).ok, false);
  assert.equal(validateRequest(policy, req({ host: "127.0.0.1:7777" })).ok, true);
});

test("CORS and PNA headers only for allowed origins", () => {
  const ok = corsHeaders(policy, req({ origin: "http://localhost:3000", "access-control-request-private-network": "true" }));
  assert.equal(ok["access-control-allow-origin"], "http://localhost:3000");
  assert.equal(ok["access-control-allow-private-network"], "true");
  const noPna = corsHeaders(policy, req({ origin: "http://localhost:3000" }));
  assert.equal(noPna["access-control-allow-private-network"], undefined);
  const bad = corsHeaders(policy, req({ origin: "https://evil.example", "access-control-request-private-network": "true" }));
  assert.equal(bad["access-control-allow-origin"], undefined);
  assert.equal(bad["access-control-allow-private-network"], undefined);
});

test("securityHeaders: nosniff + no-referrer always, HSTS only on https, no frame/CSP breakage", () => {
  const https = securityHeaders(req({ host: "api.winkit.live", "x-forwarded-proto": "https" }));
  assert.equal(https["x-content-type-options"], "nosniff");
  assert.equal(https["referrer-policy"], "no-referrer");
  assert.equal(https["x-permitted-cross-domain-policies"], "none");
  assert.match(https["strict-transport-security"], /^max-age=31536000$/);
  // Plain-http local daemon must never pin HSTS (paired/local first run).
  const local = securityHeaders(req({ host: "127.0.0.1:7777" }));
  assert.equal(local["strict-transport-security"], undefined);
  assert.equal(local["x-content-type-options"], "nosniff");
  const forwardedHttp = securityHeaders(req({ host: "winkit.live", "x-forwarded-proto": "http" }));
  assert.equal(forwardedHttp["strict-transport-security"], undefined);
  // Ticket viewer is iframed cross-origin and preview proxies user content:
  // a global frame/CSP header would break both, so neither may appear here.
  for (const h of [https, local]) {
    assert.equal(h["x-frame-options"], undefined);
    assert.equal(h["content-security-policy"], undefined);
  }
  // Wiring: the central router applies them before request validation, so
  // health, errors and OPTIONS carry them too (not just authed routes).
  const src = fs.readFileSync(new URL("../public/winkit.mjs", import.meta.url), "utf8");
  const router = src.slice(src.indexOf("const server = http.createServer"));
  assert.ok(router.indexOf("securityHeaders(req)") > -1, "router applies securityHeaders");
  assert.ok(router.indexOf("securityHeaders(req)") < router.indexOf("validateRequest(policy, req)"), "headers set before validation/errors");
});

test("RateLimiter enforces a fixed window", () => {
  let t = 0;
  const rl = new RateLimiter({ limit: 3, windowMs: 1000, now: () => t });
  assert.equal(rl.hit("a").ok, true);
  assert.equal(rl.hit("a").ok, true);
  assert.equal(rl.hit("a").ok, true);
  const blocked = rl.hit("a");
  assert.equal(blocked.ok, false);
  assert.ok(blocked.retryAfterMs > 0);
  assert.equal(rl.hit("b").ok, true);
  t = 1001;
  assert.equal(rl.hit("a").ok, true);
});

test("Pairing codes are one-time, expire, and are revoked after 5 failures", () => {
  let t = 0;
  const pc = new PairingCodes({ ttlMs: 120000, now: () => t });
  const { code } = pc.issue();
  assert.equal(pc.redeem("wrong").ok, false);
  assert.equal(pc.redeem(code).ok, true);
  assert.equal(pc.redeem(code).ok, false, "second use rejected");

  const second = pc.issue().code;
  t = 120001;
  assert.match(pc.redeem(second).reason, /expired/);

  t = 0;
  const third = pc.issue().code;
  const wrong = "x".repeat(32);
  for (let i = 0; i < 4; i++) assert.equal(pc.redeem(wrong).ok, false);
  const fifth = pc.redeem(wrong);
  assert.equal(fifth.revoked, true);
  assert.equal(pc.redeem(third).ok, false, "revoked code cannot be used");
});

test("empty or truncated pairing codes are ignored instead of burning attempts", () => {
  const pc = new PairingCodes({ ttlMs: 120000 });
  const { code } = pc.issue();
  for (const bad of ["", "   ", "short", "x".repeat(15), null, undefined, 42]) {
    assert.equal(pc.redeem(bad).ok, false, String(bad));
    assert.equal(pc.redeem(bad).revoked, undefined);
  }
  assert.equal(pc.redeem(code).ok, true, "the real code still works");
});

test("parseCookies tolerates malformed percent-encoding", () => {
  assert.deepEqual(parseCookies("a=1; b=hello%20world"), { a: "1", b: "hello world" });
  assert.deepEqual(parseCookies("winkit_session=bad%zzvalue; ok=2"), { winkit_session: "bad%zzvalue", ok: "2" });
  assert.deepEqual(parseCookies(""), {});
});

test("GitHub proxy sends .git-less smart-HTTP clones to github.com", () => {
  for (const p of [
    "/github/owner/repo/info/refs?service=git-upload-pack",
    "/github/owner/repo/git-upload-pack",
    "/github/owner/repo.git/info/refs?service=git-upload-pack",
    "/github/owner/repo.git/git-receive-pack",
  ]) {
    const r = routeSecretRequest("GET", p);
    assert.equal(r.ok, true, p);
    assert.match(r.upstreamUrl, /^https:\/\/github\.com\/owner\/repo/, p);
  }
  const api = routeSecretRequest("GET", "/github/repos/owner/repo");
  assert.match(api.upstreamUrl, /^https:\/\/api\.github\.com\//);
  assert.equal(routeSecretRequest("GET", "/github/../etc/passwd").ok, false);
});

test("Session store verifies, expires and revokes tokens", () => {
  let t = 1000;
  const ss = new SessionStore({ ttlMs: 5000, now: () => t });
  const { token } = ss.create();
  assert.equal(ss.verify(token).scope, "workspace");
  assert.equal(ss.verify(token + "x"), null);
  assert.equal(ss.verify("short"), null);
  t = 6001;
  assert.equal(ss.verify(token), null);
  t = 1000;
  const other = ss.create().token;
  assert.equal(ss.revoke(other), true);
  assert.equal(ss.verify(other), null);
});

test("session namespaces scope workspaces", () => {
  assert.equal(namespaceAllows(null, "anything"), true, "operator tokens are unbound");
  assert.equal(namespaceAllows("proj-a", "proj-a"), true);
  assert.equal(namespaceAllows("proj-a", "proj-b"), false);
  assert.equal(namespaceAllows("u123-*", "u123-default"), true);
  assert.equal(namespaceAllows("u123-*", "u999-default"), false);
  assert.equal(namespaceAllows("proj-a", ""), false);
  const ss = new SessionStore();
  const { token } = ss.create({ namespace: "proj-a" });
  assert.equal(ss.verify(token).namespace, "proj-a");
});

test("Session cookie attributes", () => {
  assert.match(sessionCookie("abc", { secure: false, crossSite: false }), /HttpOnly; Max-Age=\d+; SameSite=Strict$/);
  const https = sessionCookie("abc", { secure: true, crossSite: true });
  assert.match(https, /Secure/);
  assert.match(https, /SameSite=None/);
  assert.match(https, /Partitioned/);
});

test("VNC tickets are single-use, workspace-bound and expire", () => {
  let t = 0;
  const ts = new TicketStore({ ttlMs: 30000, now: () => t });
  const { ticket } = ts.issue("default");
  assert.equal(ts.peek(ticket, "default"), true);
  assert.equal(ts.peek(ticket, "default"), true, "peek does not consume");
  assert.equal(ts.consume(ticket, "other-ws"), false, "bound to workspace");
  assert.equal(ts.consume(ticket, "default"), true);
  assert.equal(ts.consume(ticket, "default"), false, "single use");
  const later = ts.issue("default").ticket;
  t = 30001;
  assert.equal(ts.consume(later, "default"), false, "expired");
  assert.equal(ts.consume("", "default"), false);
});

test("workspace ids and container names", () => {
  for (const ok of ["default", "proj-2", "a_b"]) assert.equal(isValidWorkspaceId(ok), true, ok);
  for (const bad of ["", "A", "-ab", "../x", "a/b", "x".repeat(49), "ab;rm", null]) assert.equal(isValidWorkspaceId(bad), false, String(bad));
  assert.equal(containerName("default"), "winkit-vm-default");
  assert.throws(() => containerName("../x"));
});

test("safeEqual", () => {
  assert.equal(safeEqual("abc", "abc"), true);
  assert.equal(safeEqual("abc", "abd"), false);
  assert.equal(safeEqual("abc", "abcd"), false);
  assert.equal(safeEqual("", ""), false);
});

test("daemon origin is allowed for its own VNC viewer (Host-gated)", () => {
  assert.equal(policy.isAllowedOrigin("http://127.0.0.1:7777"), true);
  assert.equal(policy.isAllowedOrigin("http://localhost:7777"), true);
  assert.equal(policy.isAllowedOrigin("https://evil.example"), false);
  assert.equal(validateRequest(policy, req({ host: "127.0.0.1:7777", origin: "http://127.0.0.1:7777" })).ok, true);
});

test("portless Host behind a reverse proxy is validated against the forwarded port", () => {
  const p = createSecurityPolicy({ port: 7777, appOrigin: "http://localhost:3000", extraHosts: ["vps.example.com"] });
  assert.equal(p.checkHost("vps.example.com"), false, "direct portless Host is still rejected");
  assert.equal(p.checkHost("vps.example.com", { "x-forwarded-proto": "https" }), true);
  assert.equal(p.checkHost("vps.example.com", { "x-forwarded-proto": "https", "x-forwarded-port": "443" }), true);
  assert.equal(p.checkHost("vps.example.com", { "x-forwarded-proto": "http", "x-forwarded-port": "80" }), true);
  assert.equal(p.checkHost("vps.example.com:7777"), true);
  assert.equal(p.checkHost("vps.example.com:1234", { "x-forwarded-proto": "https" }), false);
});

test("VNC password is persisted host-side and stable across daemon restarts", () => {
  const dir = tmp("winkit-vnc-");
  const first = loadOrCreateVncPassword(dir);
  assert.match(first, /^[A-Za-z0-9_-]{8}$/);
  assert.equal(loadOrCreateVncPassword(dir), first, "restart loads the same password");
  assert.equal(fs.statSync(path.join(dir, "vnc.password")).mode & 0o777, 0o600);
  assert.equal(vncPasswordFile(first).toString("hex"), vncPasswordFile(loadOrCreateVncPassword(dir)).toString("hex"));
});

test("viewerBase preserves reverse-proxy prefixes", () => {
  assert.equal(viewerBase("/workspaces/default/vnc/view"), "/workspaces/default/vnc");
  assert.equal(viewerBase("/api/compute/vps/workspaces/default/vnc/view/"), "/api/compute/vps/workspaces/default/vnc");
  assert.equal(viewerBase("/workspaces/default/vnc"), "/workspaces/default/vnc");
});

test("secret proxy port is read per request with the persisted file winning over stale env", () => {
  const dir = tmp("winkit-proxy-port-");
  assert.equal(proxyPortFrom(dir, { WINKIT_SECRET_PROXY_PORT: "1234" }), 1234);
  fs.writeFileSync(path.join(dir, "secret-proxy.port"), "43210\n");
  assert.equal(proxyPortFrom(dir, { WINKIT_SECRET_PROXY_PORT: "1234" }), 43210);
  assert.equal(proxyPortFrom(dir, {}), 43210);
  fs.rmSync(path.join(dir, "secret-proxy.port"));
  assert.equal(proxyPortFrom(dir, {}), 0);
});

test("seccomp clone rule only blocks CLONE_NEWUSER (valueTwo set so normal fork/clone is allowed)", () => {
  const rule = daemon.seccompProfile().syscalls.find((r) => r.names.length === 1 && r.names[0] === "clone");
  assert.ok(rule, "clone rule present");
  assert.equal(rule.args[0].op, "SCMP_CMP_MASKED_EQ");
  assert.equal(rule.args[0].value, 0x10000000);
  // Without valueTwo runc compares (flags & mask) == 0, which denies every ordinary clone/fork.
  assert.equal(rule.args[0].valueTwo, 0x10000000);
});
