import { test } from "node:test";
import assert from "node:assert/strict";
import { clientAddressForRateLimit } from "../public/winkit.mjs";
import { Waitlist } from "../daemon/ops/waitlist.mjs";

// Production shape: Nginx (172.17.0.1) proxies every browser request to the
// daemon, appending the real client to X-Forwarded-For. Keying limiters on
// the TCP peer made the waitlist 5/hour + 20/day for ALL users combined.
const env = { WINKIT_TRUSTED_PROXIES: "172.17.0.1" };
const proxied = (xff, extra = {}) => ({
  socket: { remoteAddress: "172.17.0.1" },
  headers: { "x-forwarded-for": xff, ...extra },
});

test("two clients behind the proxy peer get separate limiter keys", () => {
  assert.equal(clientAddressForRateLimit(proxied("203.0.113.7"), env), "203.0.113.7");
  assert.equal(clientAddressForRateLimit(proxied("198.51.100.9"), env), "198.51.100.9");
});

test("waitlist: client 2 unaffected after client 1 exhausts 5/hour", () => {
  const w = new Waitlist({ append: () => {}, maxPerDay: 100 });
  const join = (xff, n) => w.join(
    { email: `u${n}@example.com`, tier: "pro", consent: true },
    clientAddressForRateLimit(proxied(xff), env));
  for (let i = 0; i < 5; i++) assert.equal(join("203.0.113.7", i).ok, true);
  assert.equal(join("203.0.113.7", 5).ok, false); // client 1 capped
  assert.equal(join("198.51.100.9", 6).ok, true); // client 2 unaffected
});

test("forwarded headers are never trusted from a non-proxy peer", () => {
  const direct = { socket: { remoteAddress: "203.0.113.7" },
    headers: { "x-forwarded-for": "198.51.100.9", "x-real-ip": "198.51.100.9" } };
  assert.equal(clientAddressForRateLimit(direct, env), "203.0.113.7");
  // Explicitly empty config disables trust even for the bridge peer.
  assert.equal(clientAddressForRateLimit(proxied("198.51.100.9"),
    { WINKIT_TRUSTED_PROXIES: "" }), "172.17.0.1");
});

test("spoofed left-most XFF entries cannot rotate the bucket", () => {
  // Client sent XFF: 1.1.1.1; Nginx appended the real peer 203.0.113.7.
  assert.equal(clientAddressForRateLimit(proxied("1.1.1.1, 203.0.113.7"), env), "203.0.113.7");
  assert.equal(clientAddressForRateLimit(proxied("2.2.2.2, 203.0.113.7"), env), "203.0.113.7");
});

test("trusted hops in the chain are skipped; X-Real-IP only without XFF", () => {
  const two = { WINKIT_TRUSTED_PROXIES: "172.17.0.1,10.0.0.2" };
  assert.equal(clientAddressForRateLimit(proxied("203.0.113.7, 10.0.0.2"), two), "203.0.113.7");
  const realIp = { socket: { remoteAddress: "172.17.0.1" }, headers: { "x-real-ip": "203.0.113.7" } };
  assert.equal(clientAddressForRateLimit(realIp, env), "203.0.113.7");
  // XFF present: a client-passed X-Real-IP must not override the chain.
  assert.equal(clientAddressForRateLimit(
    proxied("203.0.113.7", { "x-real-ip": "198.51.100.9" }), env), "203.0.113.7");
});

test("runner default trusts the docker-bridge proxy; mapped peers normalize", () => {
  // Live VPS: daemon binds the bridge, NPM proxies from 172.17.0.1. With no
  // explicit config in runner mode that peer is the trusted proxy, so the
  // fix is live without an env change; explicit empty (above) opts out.
  assert.equal(clientAddressForRateLimit(proxied("203.0.113.7"),
    { WINKIT_RUNNER: "1" }), "203.0.113.7");
  const mapped = { socket: { remoteAddress: "::ffff:172.17.0.1" },
    headers: { "x-forwarded-for": "203.0.113.7" } };
  assert.equal(clientAddressForRateLimit(mapped, env), "203.0.113.7");
  assert.equal(clientAddressForRateLimit({}, env), "unknown");
  assert.equal(clientAddressForRateLimit(proxied(""), env), "172.17.0.1");
});
