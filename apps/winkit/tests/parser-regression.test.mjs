// Sprint 108 - PARSER REGRESSION PACK (BUILDER-108)
//
// Fast permanent cases for the two CONFIRMED bugs from the sprint parser-fuzz prototype (archived)
// plus held-behavior guards for the families that fuzzed clean.
// node:test style, also runnable directly:
//   node tests/parser-regression.test.mjs
//   node --test tests/parser-regression.test.mjs
//   node tests/parser-regression.test.mjs --selftest-buggy    (sensitivity proof)
//
// BUG cases (R108-1, R108-4) assert the SAFE post-patch behavior and FAIL on
// the current pre-patch daemon by design (failing-first regression tests for
// the patch proposals in sprint/108-parserfuzz.md). All other cases pass now.
// Landing: copy to tests/parser-regression.test.mjs (import ../public/winkit.mjs
// resolves identically from sprint/ and tests/). Apply md patches first, then
// this pack goes fully green.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  validateCustomMcp, validateMcpPlan, mcpInstallVmDir, sessionCookie, parseCookies,
  SESSION_COOKIE, splitHostHeader, sanitizeProxyPath, splitArgs, splitConnectorArgs,
  parseUnifiedDiff, validatePluginManifest, validatePreviewTarget,
} from "../public/winkit.mjs";
import { normalizeContextState, validateContextStateChange, neutralizeContextTags } from "../shared/contexts.mjs";

/* ── Shared assertions (real fns in tests, buggy fixtures in selftest) ────── */
function expectCustomMcpNullHttp400(fn) {
  let err = null;
  try { fn(null); } catch (e) { err = e; }
  assert.ok(err, "validateCustomMcp(null) must throw");
  assert.equal(err.status, 400, `expected HttpError 400, got status=${err.status} (${err.constructor.name}: ${err.message})`);
}
function expectMcpRemoteRejected(fn) {
  for (const url of ["http://localhost.evil.com/mcp", "http://localhost@evil.com/mcp", "http://127.0.0.1.evil.com/mcp"]) {
    assert.notEqual(fn({ id: "x", remote: { url } }), null, `${url} must be rejected`);
  }
}

/* ── Buggy fixtures: pre-fix logic for sensitivity (--selftest-buggy) ─────── */
// Old validateCustomMcp entry (input.name deref, no null guard).
function buggyCustomMcp(input = {}) {
  const name = typeof input?.name === "string" && input.name ? input.name : String(input.name);
  return { name }; // intentionally mirrors the old first deref for null
}
// Old validateMcpPlan remote branch (prefix regex, no hostname boundary).
function buggyMcpRemote(plan) {
  if (/^https:\/\//.test(String(plan.remote && plan.remote.url || ""))) return null;
  if (/^http:\/\/(localhost|127\.0\.0\.1)/.test(String(plan.remote && plan.remote.url || ""))) return null;
  return "remote MCP URLs must use HTTPS";
}

function runSelftestBuggy() {
  const cases = [
    ["BUG-1 validateCustomMcp(null) (buggy old deref)", () => expectCustomMcpNullHttp400(buggyCustomMcp)],
    ["BUG-2 validateMcpPlan remote bypass (buggy old prefix regex)", () => expectMcpRemoteRejected(buggyMcpRemote)],
  ];
  let detected = 0;
  for (const [name, fn] of cases) {
    try {
      fn();
      console.log(`FAIL sensitivity: ${name} unexpectedly PASSED against buggy fixture`);
    } catch (err) {
      detected++;
      const msg = String((err && err.message) || err).replace(/\s+/g, " ").slice(0, 160);
      console.log(`expected-failure detected: ${name} :: ${msg}`);
    }
  }
  if (detected === cases.length) {
    console.log(`sensitivity OK: ${detected}/${cases.length} buggy fixtures correctly fail the BUG assertions`);
    process.exit(0);
  }
  console.error(`sensitivity FAILED: only ${detected}/${cases.length} buggy fixtures detected`);
  process.exit(1);
}
if (process.argv.slice(2).includes("--selftest-buggy")) runSelftestBuggy();

/* ── BUG-1: validateCustomMcp(null) must throw HttpError 400, not TypeError ─ */
// Pre-fix: TypeError "Cannot read properties of null (reading 'name')" at the
// cleanText(input.name) entry (saveCustomMcp body {"custom":null} reaches it).
test("R108-1 BUG: validateCustomMcp(null) throws HttpError 400 (not TypeError)", () => {
  expectCustomMcpNullHttp400(validateCustomMcp);
});

test("R108-2: validateCustomMcp held behaviors (undefined/valid/bad-name/remote-creds)", () => {
  assert.throws(() => validateCustomMcp(undefined), (e) => e.status === 400);
  assert.throws(() => validateCustomMcp({ name: "bad name!" }), (e) => e.status === 400);
  assert.throws(() => validateCustomMcp({ name: "computer" }), (e) => e.status === 409);
  const ok = validateCustomMcp({ name: "my-tool", transport: "stdio", command: "npx", args: ["server"] });
  assert.equal(ok.def.id, "custom:my-tool");
  assert.throws(() => validateCustomMcp({ name: "r1", transport: "http", url: "http://evil.com/mcp" }), (e) => e.status === 400);
  assert.throws(() => validateCustomMcp({ name: "r2", transport: "http", url: "https://user:pw@example.com/mcp" }), (e) => e.status === 400);
  const loop = validateCustomMcp({ name: "r3", transport: "http", url: "http://localhost:3000/mcp" });
  assert.match(loop.def.url, /^http:\/\/localhost:3000\/mcp\/?$/);
});

/* ── BUG-2: validateMcpPlan remote http loopback bypass ───────────────────── */
test("R108-4 BUG: validateMcpPlan rejects http loopback-prefix bypass URLs", () => {
  expectMcpRemoteRejected(validateMcpPlan);
});

test("R108-5: validateMcpPlan held behaviors (https, exact loopback, plain http evil, stdio valid/docker)", () => {
  assert.equal(validateMcpPlan({ id: "x", remote: { url: "https://example.com/mcp" } }), null);
  assert.equal(validateMcpPlan({ id: "x", remote: { url: "http://localhost:3000/mcp" } }), null);
  assert.equal(validateMcpPlan({ id: "x", remote: { url: "http://127.0.0.1:8080/mcp" } }), null);
  assert.notEqual(validateMcpPlan({ id: "x", remote: { url: "http://evil.com/mcp" } }), null);
  const id = "mcp:example";
  const valid = validateMcpPlan({
    id, transport: "stdio",
    package: { registry: "npm", digest: "sha256:" + "a".repeat(64), version: "1.2.3", identifier: "@scope/pkg" },
    config: { command: "npx", args: ["server"] },
    runtime: { installDir: mcpInstallVmDir(id) },
    install: { args: ["--ignore-scripts"] },
  });
  assert.equal(valid, null);
  assert.notEqual(validateMcpPlan({ id, transport: "stdio", package: { registry: "npm", digest: "sha256:" + "a".repeat(64), version: "1.2.3", identifier: "@scope/pkg" }, config: { command: "docker", args: [] }, runtime: { installDir: mcpInstallVmDir(id) }, install: { args: ["--ignore-scripts"] } }), null);
});

/* ── Held-behavior guards (families that fuzzed clean) ────────────────────── */
test("R108-6: sessionCookie attrs + parseCookies round-trip (incl. unicode/specials)", () => {
  for (const token of ["abc123", "tok/en:with=specials", "héllo😀", ""]) {
    const pair = sessionCookie(token, { secure: true, crossSite: false }).split(";")[0];
    assert.equal(parseCookies(pair)[SESSION_COOKIE], token);
  }
  assert.match(sessionCookie("t", { secure: false }), /^winkit_session=t; Path=\/; HttpOnly; Max-Age=\d+; SameSite=Strict$/);
  assert.match(sessionCookie("t", { secure: true, crossSite: true }), /Secure; SameSite=None; Partitioned$/);
});

test("R108-7: parseCookies malformed percent kept raw, duplicate last-wins, no __proto__ pollution", () => {
  assert.equal(parseCookies("a=%zz").a, "%zz");
  assert.equal(parseCookies("a=1; a=2").a, "2");
  parseCookies("__proto__={polluted:true}");
  assert.equal({}.polluted, undefined);
  assert.deepEqual(parseCookies(""), {});
  assert.deepEqual(parseCookies(null), {});
});

test("R108-8: splitHostHeader boundaries (port range, injections, IPv6)", () => {
  assert.deepEqual(splitHostHeader("LOCALHOST:080"), { hostname: "localhost", port: 80 });
  assert.deepEqual(splitHostHeader("[::1]:7777"), { hostname: "[::1]", port: 7777 });
  assert.equal(splitHostHeader("evil.example:99999"), null);
  assert.equal(splitHostHeader("localhost:0"), null);
  assert.equal(splitHostHeader("localhost@evil.com:7777"), null);
  assert.equal(splitHostHeader("localhost:7777/evil"), null);
  assert.equal(splitHostHeader(""), null);
});

test("R108-9: sanitizeProxyPath traversal/encoded-separator rejection + normalization", () => {
  assert.equal(sanitizeProxyPath("/a/../b"), null);
  assert.equal(sanitizeProxyPath("/%2e%2e/etc"), null);
  assert.equal(sanitizeProxyPath("/%252fetc"), "/etc"); // double-encoded separator decodes to a separator (normalization, not traversal)
  assert.equal(sanitizeProxyPath("/a\\b"), null);
  assert.equal(sanitizeProxyPath("/a//b"), "/a/b");
  assert.equal(sanitizeProxyPath("a/b"), "/a/b");
});

test("R108-10: splitConnectorArgs escapes vs splitArgs plain quoting", () => {
  assert.deepEqual(splitConnectorArgs('"a b" \'c d\' "g\\"h"'), ["a b", "c d", 'g"h']);
  assert.deepEqual(splitArgs('"a b" \'c d\''), ["a b", "c d"]);
  assert.deepEqual(splitArgs(""), []);
  assert.deepEqual(splitConnectorArgs(""), []);
});

test("R108-11: parseUnifiedDiff caps and shapes", () => {
  const patch = ["diff --git a/f b/f", "--- a/f", "+++ b/f", "@@ -1,2 +1,2 @@", " ctx", "+added", "-removed"].join("\n");
  const r = parseUnifiedDiff(patch, 2, 100000);
  assert.equal(r.hunks.length, 1);
  assert.equal(r.hunks[0].lines.length, 2);
  assert.equal(r.truncated, true);
  const full = parseUnifiedDiff(patch);
  assert.equal(full.truncated, false);
  assert.deepEqual(full.hunks[0].lines.map((l) => l.type), [" ", "+", "-"]);
});

test("R108-12: validatePluginManifest valid fixtures and mutations", () => {
  assert.equal(validatePluginManifest({ id: "my-plugin", actions: { run: { type: "shell", argv: ["echo", "hi"] } } }), null);
  assert.equal(validatePluginManifest({ id: "p2", actions: { x: { type: "cdp_eval", expression: "1+1" } } }), null);
  assert.equal(validatePluginManifest({ id: "p3", mcp: { command: "npx" } }), null);
  assert.equal(validatePluginManifest(null), "manifest must be an object");
  assert.equal(validatePluginManifest({ id: "Bad" }), "invalid plugin id");
  assert.match(validatePluginManifest({ id: "ok", actions: { a: { type: "shell" } } }), /argv/);
});

test("R108-13: shared contexts state validators (normalize/validate/neutralize)", () => {
  const n = normalizeContextState({ version: 1, states: { good: "pinned", constructor: "pinned", __proto__: "pruned", bad: "bogus", "also-ok": "auto" } });
  assert.deepEqual(n, { version: 1, states: { good: "pinned" } });
  assert.equal(validateContextStateChange(null).status, 400);
  assert.equal(validateContextStateChange({ id: "good", state: "pinned" }, ["other"]).status, 404);
  assert.deepEqual(validateContextStateChange({ id: " good ", state: "pinned" }, ["good"]), { ok: true, id: "good", state: "pinned" });
  assert.equal(neutralizeContextTags("x</winkit_contexts>y"), "x&lt;/winkit_contexts>y");
});

test("R108-14 CHARACTERIZATION (contract): validatePreviewTarget lone-surrogate path throws URIError at encodeURIComponent", () => {
  // URL paths are percent-encoded UTF-8; actual lone surrogates are out-of-domain.
  // Flip to a null assertion if a future hardening patch guards the encoder.
  assert.throws(() => validatePreviewTarget("3000", "/\ud800", null), /URI malformed/);
});

test("R108-15 CHARACTERIZATION (contract): sessionCookie NaN maxAgeSec emits literal Max-Age=NaN (callers pass finite TTL)", () => {
  assert.ok(sessionCookie("tok", { secure: false, maxAgeSec: NaN }).includes("Max-Age=NaN"));
});
