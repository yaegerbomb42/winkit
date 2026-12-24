import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Mirror audit 2026-12-23 (queued after #789): the server daemon keys
// every rate limiter through clientAddressForRateLimit — forwarded
// headers count only from a configured trusted proxy, and the XFF
// chain is walked from the nearest hop so the spoofable left-most
// entry cannot rotate buckets. The apps (local) daemon never got the
// helper: handlePair and the public-metrics limiters key on the raw
// TCP peer, so behind any reverse proxy every client shares one
// pairing/metrics bucket (one attacker locks out pairing for all),
// and there is no trusted-proxy configuration at all.
process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-pair-proxy-home-"));
const daemon = await import("../../../apps/winkit/public/winkit.mjs");

const here = path.dirname(fileURLToPath(import.meta.url));
const appsSrc = () =>
  fs.readFileSync(path.join(here, "..", "..", "..", "apps", "winkit", "public", "winkit.mjs"), "utf8");
const serverSrc = () => fs.readFileSync(path.join(here, "..", "public", "winkit.mjs"), "utf8");
function fnSource(src, name) {
  const start = src.indexOf(`export function ${name}(`);
  assert.ok(start >= 0, `${name} present`);
  const end = src.indexOf("\n}\n", start);
  assert.ok(end > start, `${name} body closed`);
  return src.slice(start, end + 3);
}
const req = (peer, headers = {}) => ({ socket: { remoteAddress: peer }, headers });

test("apps clientAddressForRateLimit is byte-identical to server", () => {
  assert.equal(typeof daemon.clientAddressForRateLimit, "function");
  assert.equal(
    fnSource(appsSrc(), "clientAddressForRateLimit"),
    fnSource(serverSrc(), "clientAddressForRateLimit"));
});

test("untrusted peer: forwarded headers are ignored (no bucket rotation)", () => {
  const f = daemon.clientAddressForRateLimit;
  assert.equal(typeof f, "function");
  const env = { WINKIT_TRUSTED_PROXIES: "172.17.0.1" };
  assert.equal(f(req("203.0.113.9", { "x-forwarded-for": "198.51.100.7" }), env), "203.0.113.9");
  assert.equal(f(req("203.0.113.9", { "x-real-ip": "198.51.100.7" }), env), "203.0.113.9");
  assert.equal(f(req("203.0.113.9", { "x-forwarded-for": "198.51.100.7" }), {}), "203.0.113.9");
});

test("trusted peer: nearest untrusted XFF hop wins, spoofed left entries ignored", () => {
  const f = daemon.clientAddressForRateLimit;
  assert.equal(typeof f, "function");
  const env = { WINKIT_TRUSTED_PROXIES: "172.17.0.1" };
  assert.equal(
    f(req("172.17.0.1", { "x-forwarded-for": "198.51.100.7, 172.17.0.1" }), env),
    "198.51.100.7");
  // Client prepends a fake entry; the proxy appends the real peer.
  assert.equal(
    f(req("172.17.0.1", { "x-forwarded-for": "10.0.0.1, 198.51.100.7" }), env),
    "198.51.100.7");
  // X-Real-IP only with no XFF chain.
  assert.equal(f(req("172.17.0.1", { "x-real-ip": "198.51.100.8" }), env), "198.51.100.8");
  assert.equal(
    f(req("172.17.0.1", { "x-forwarded-for": "198.51.100.7", "x-real-ip": "198.51.100.8" }), env),
    "198.51.100.7");
  // Trusted peer with no forwarded headers keys on the peer itself.
  assert.equal(f(req("172.17.0.1"), env), "172.17.0.1");
});

test("runner default trusts the docker-bridge proxy; explicit empty overrides", () => {
  const f = daemon.clientAddressForRateLimit;
  assert.equal(typeof f, "function");
  const headers = { "x-forwarded-for": "198.51.100.7" };
  assert.equal(f(req("172.17.0.1", headers), { WINKIT_RUNNER: "1" }), "198.51.100.7");
  assert.equal(f(req("172.17.0.1", headers), { WINKIT_COMPUTE_MODE: "runner" }), "198.51.100.7");
  assert.equal(
    f(req("172.17.0.1", headers), { WINKIT_RUNNER: "1", WINKIT_TRUSTED_PROXIES: "" }),
    "172.17.0.1");
  // IPv4-mapped peers/chains normalize before the trust check.
  assert.equal(
    f(req("::ffff:172.17.0.1", { "x-forwarded-for": "::ffff:198.51.100.7" }),
      { WINKIT_TRUSTED_PROXIES: "172.17.0.1" }),
    "198.51.100.7");
  assert.equal(f(req(""), {}), "unknown");
  assert.equal(f({}, {}), "unknown");
});

test("apps handlePair + public-metrics limiters key through the helper", () => {
  const src = appsSrc();
  const start = src.indexOf("async function handlePair(req, res)");
  assert.ok(start >= 0, "handlePair present");
  const body = src.slice(start, src.indexOf("host-local auto-pair secret", start));
  assert.ok(body.includes("const ip = clientAddressForRateLimit(req);"),
    "handlePair keys the pair limiter on the trusted-proxy-aware address");
  assert.ok(!body.includes("req.socket.remoteAddress"),
    "handlePair does not key on the raw TCP peer");
  const metrics = src.match(/publicMetricsLimiter\.hit\(clientAddressForRateLimit\(req\)\)/g) || [];
  assert.equal(metrics.length, 2, "both public-metrics limiter sites use the helper");
  assert.ok(!src.includes("publicMetricsLimiter.hit(req.socket.remoteAddress"),
    "no public-metrics limiter keys on the raw TCP peer");
});
