# Sprint 108 — Parser Fuzz (BUILDER-108, Census Campaign #2)

- Fuzzer: `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/108-parserfuzz.mjs` (seeded mulberry32, `--seed/--iters/--json`, import-only; every iteration exercises every family, so per-family iterations = `--iters`)
- Regression pack: `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/108-regression.mjs` (14 `node:test` cases; **12 pass / 2 fail on the current daemon — the 2 failures are exactly the confirmed bugs below, failing-first by design**; 14/14 on a patched temp copy)
- Build was incremental: discovery greps → minimal fuzzer (`--iters 100`: 300 checks, 0 failures) read back → full campaign. Oracle discipline per sprint-56/84: throw classification predeclared from call-site evidence; two fuzzer-side fixes during development are disclosed under Verification.

## Catalog (discovered by grep, contracts read from source + call sites)

Line refs are as discovered this session (daemon file drifts under concurrent edits; function names are the stable identifiers).

### Daemon parsers / builders
| Target | Line | Contract (from source) |
|---|---|---|
| `splitHostHeader(value)` | 112 | `null` or `{hostname (lowercased, IPv6 bracketed), port\|null}`; rejects whitespace/`@`/`\`/`?`/`#`, malformed brackets/ports outside 1..65535 |
| `parseCookies(header)` | 345 | object of `name → decodeURIComponent(value)`; malformed escapes kept raw (comment: must not crash auth); last duplicate wins |
| `sessionCookie(token, opts)` | 380 | `winkit_session=<encodeURIComponent(token)>; Path=/; HttpOnly; Max-Age=floor(maxAgeSec)` + SameSite/Secure/Partitioned by flags; opts object required (destructured, no default) |
| `parseUnifiedDiff(patch, maxLines, maxBytes)` | 1140 | `{hunks, truncated, bytes}`; lines classified by first char ` `,`+`,`-`; caps break before exceeding; caller passes git stdout text (`:1066`) |
| `splitArgs(s)` | 2293 | whitespace tokens with simple single/double quotes, **no escape processing** |
| `splitConnectorArgs(text)` | 4140 | shell-like: double-quoted escapes `\"`/`\\` unescaped via `\\(.)→$1`; single quotes literal |

### Daemon validators / sanitizers
| Target | Line | Contract |
|---|---|---|
| `createSecurityPolicy(params)` + `validateRequest` | 125 / 179 | Host allowlist+port (421), present-Origin allowlist (403), cross-site Sec-Fetch rejection with navigation/no-cors/iframe-referer exceptions; callers pass literal policy + Node req |
| `isValidWorkspaceId` / `WORKSPACE_ID_RE` | 429/428 | string matching `^[a-z0-9][a-z0-9_-]{1,47}$` |
| `namespaceAllows(ns, id)` | 368 | null ns ⇒ true; `prefix*` wildcard; else exact |
| `sanitizeProxyPath(rawPath)` | 1243 | ≤3 decode passes (malformed → null); rejects NUL/backslash, residual `%2e/%2f/%5c`, `.`/`..` segments; else leading-slash, slash-collapsed path. Caller `routeSecretRequest:1274` |
| `validateCustomMcp(input)` | 4149 | returns `{def, env, headers}` or **throws HttpError 400/409** (documented); name regex, stdio command allowlist, args bounds, http(s)-or-loopback URL without credentials; caller `saveCustomMcp:4245` |
| `sanitizePlanContext` / `sanitizeBrainContext` / `sanitizeRuntimePlan` | 4474 / 4495 / 3636 | client-body sanitizers: null or bounded/clamped shapes (sprint-56/84 carryover, light re-fuzz here) |
| `sanitizeAutonomousRunBody(body)` | 8162 | JSON-clone + delete `prompt/sessionId/attachments/browserUseKey`, `provider.apiKey`, secret-ish `env` keys; callers pass stored/client run bodies (`:8392`…) |
| `validatePluginManifest(m)` | 9405 | `null` if valid else reason string; id regex, mcp.command string, or actions shell/cdp_eval well-formed; caller `loadWorkspacePlugins:9427` |
| `validateMcpPlan(plan)` | 9812 | `null` or reason string; stdio branch pins digest/exact version/identifier/command/installDir/--ignore-scripts; remote branch: HTTPS or http-loopback. Caller `installMcpPlan:10091` throws HttpError 422 on a problem string — **plan is client-supplied (`body.plan`)** |
| `parseListeningPorts(text)` | 13073 | sorted unique LISTEN (state `0A`) ports from `/proc/net/tcp` text; caller passes command stdout (`:13218`) |
| `previewRoute(pathname)` / `validatePreviewTarget(port, path, detected)` / `isPreviewablePort` / `detectDevPorts` | 13108 / 13125 / 13068 / 13088 | route parse (port validity deferred); target validation rejects encoded traversal, returns decoded/re-encoded path; port 1024..65535 excluding infra ports; known-framework ports first |
| `classifyToolRisk(name, input)` | 3588 | thin wrapper over shared classifier: never-throw enum `read\|write\|execute\|destructive_or_external` |

### Shared (`shared/contexts.mjs`, imported by daemon at `:33`, not re-exported — fuzzed by direct import)
`isContextId` (30, regex + dangerous-key set), `normalizeContextState` (52, always usable `{version,states}`, drops malformed/dangerous/`auto`), `contextStateOf` (63), `applyContextStateChange` (69, **documented throws** `Error("invalid context id")` / `Error("state must be pinned, auto or pruned")`), `validateContextStateChange` (79, `{ok,status,error}` validator, never throws), `mergeContextState` (89), `contextStatePayload` (94, budget finite>0 round else 200000), `neutralizeContextTags` (135, strips live `winkit_contexts` tags), `visibleContextCount` (270). Also discovered: `mcpInstallSlug` (daemon `:9789`, slug+FNV hash — fuzzed cheaply as validateMcpPlan support).

**Excluded with reasons:** fs/workspace-coupled callers and formatters — `loadWorkspacePlugins` (fs readdir; its validator is fuzzed), `saveCustomMcp`/`installMcpPlan` (vault/install side effects; validators fuzzed), `withPinnedBodies` (real `readBody` is fs), `pinnedSummaryLines`/`contextSummaryLines`/`contextsPromptSummary` (prompt formatting/allocation — separate campaign), `routeSecretRequest` (routing policy over `sanitizeProxyPath`, fuzzed), `sessionFacts` (56 precedent: canonical-messages renderer).

## Results (3000 iters/seed; every iteration exercises every family)

| Run | Checks | Failures | Contract-throws | Exit |
|---|---|---|---|---|
| seed 42 | 275,213 | **102** | 3,300 | 1 |
| seed 1337 | 275,607 | **102** | 3,212 | 1 |

Failures are confined to exactly two invariants on both seeds:

| Invariant | seed 42 | seed 1337 | Cluster |
|---|---|---|---|
| `validateMcpPlan: valid iff intent-oracle valid` | 90 | 85 | **BUG-2** |
| `validateCustomMcp: invalid input throws HttpError400/409 only` | 12 | 17 | **BUG-1** |

Contract-throws by target (seed 42 / 1337): createSecurityPolicy 1332/1287, sessionCookie 878/879, parseUnifiedDiff 301/293, detectDevPorts 319/267, validatePreviewTarget 175/174, validateRequest 123/128, splitHostHeader 28/29, sanitizeProxyPath 25/26, neutralizeContextTags 23/30, mcpInstallSlug 27/34, parseListeningPorts 20/17, policy.checkHost 16/15, parseCookies 33/33. (Shapes: non-iterable policy extras / non-string bindHost, lone-surrogate tokens, missing cookie opts, non-string diff input, non-array `detected`/listening pools, null req, exotic `{toString:undefined}` coercions.)

## Findings

### BUG-1 — Low-Medium: `validateCustomMcp(null)` throws TypeError instead of documented HttpError 400
- Minimal repro (executed): `validateCustomMcp(null)` → `TypeError: Cannot read properties of null (reading 'name')`; `validateCustomMcp(undefined)` correctly throws HttpError 400 (default `{}`).
- Root cause (proven by reading): entry dereferences `input.name` via `cleanText(input.name, 64)` with no null guard; the `= {}` default only covers `undefined`.
- Reachability (proven call chain): `saveCustomMcp(workspaceId, body)` (`:4244`) calls `validateCustomMcp(body)` where the HTTP layer passes `body.custom` (`:13734`) — a request JSON `{"custom":null}` reaches it verbatim and yields a 500-class TypeError instead of the documented 400. Counts: 12/17 iterations (generator null inputs). Severity Low-Medium (authenticated workspace API; malformed-body crash of the validation path, no data impact).
- Patch P1 in `sprint/108-regression.mjs` companions below / Patch proposals: one-line guard `if (!input || typeof input !== "object") input = {};`.

### BUG-2 — Low-Medium: `validateMcpPlan` remote-http loopback check is a prefix regex with no host boundary
- Minimal repros (executed, all return `null` = accepted): `{id:"x", remote:{url:"http://localhost.evil.com/mcp"}}`, `http://localhost@evil.com/mcp` (userinfo trick — real host is `evil.com`), `http://127.0.0.1.evil.com/mcp`. Controls behave: `http://evil.com/mcp` rejected, `http://localhost:3000/mcp` and `https://…` accepted.
- Root cause (proven by reading): the remote branch tests `/^http:\/\/(localhost|127\.0\.0\.1)/` on the raw string — a prefix match, not a hostname parse. Contrast `validateCustomMcp`, which parses `new URL` and compares `u.hostname` exactly.
- Reachability (proven): `installMcpPlan` (`:10089`) validates the **client-supplied** `body.plan` and throws 422 only on a problem string; bypass shapes return null and proceed as a plaintext-http remote MCP to an attacker-chosen host (MITM-able transport the policy exists to prevent). Counts: seed 42 extraction via enlarged-log temp copy (deleted after) proved **all 90** counted failures are exactly these three URL shapes (35/28/27); seed 1337's 85 attributed by identical generator+mechanism (labeled inference).
- Patch P2 below: parse with `URL`, accept https any host, http only when `hostname ∈ {localhost, 127.0.0.1}` exactly (mirrors the existing regex's intended set; `[::1]` http remains rejected as today — see O4).

### Observations (not counted bugs)
- **O1 (contract-boundary):** `sessionCookie("tok", {maxAgeSec: NaN})` emits literal `Max-Age=NaN`. Live callers pass the finite default (`:12735` passes no maxAgeSec). Regression R108-15 characterizes.
- **O2 (contract):** `validatePreviewTarget` throws `URIError` from `encodeURIComponent(seg)` on actual lone-surrogate path strings. URL paths are percent-encoded UTF-8, so lone surrogates are out-of-domain (encoded surrogates are rejected earlier by `sanitizeProxyPath`→null). Initially counted once in the 200-iter smoke, then classified CONTRACT with this rationale (disclosed; R108-14 characterization). A future hardening could safe-encode, but no in-domain input reaches it.
- **O3 (by-design bound):** `sanitizeProxyPath` is not idempotent for quadruple-encoded input (`/%25252520x` → `/%20x` → `/ x`) — the 3-pass decode bound is in the source; all safety invariants (no traversal/residual `%2e|%2f|%5c`) held. Not asserted as idempotence in fuzzer or pack.
- **O4 (minor inconsistency):** `validateMcpPlan` rejects `http://[::1]/…` (regex has no bracket form) while `validateCustomMcp` accepts loopback `[::1]` via URL hostname. Usability papercut only; P2 deliberately preserves current acceptance set.
- **O5 (by design):** `splitArgs` does no escape processing (comment: "simple quotes") while `splitConnectorArgs` unescapes double-quoted segments — fuzzed against per-function oracles, no defect.
- **O6 (contract):** `validatePreviewTarget` with string `detected="3000"` accepts via substring `includes` coercion; callers pass `parseListeningPorts` arrays. Fuzzer asserts the port-in-list property only for array `detected`.

### Clean bill (zero failures, both seeds, ~275k checks each)
splitHostHeader oracle, parseCookies oracle + no-prototype-pollution, sessionCookie attrs oracle + round-trip (valid-token domain), workspace-id/namespace oracles, parseUnifiedDiff oracle+caps, sanitizeProxyPath safety properties, createSecurityPolicy/validateRequest/checkHost/isAllowedOrigin oracles, splitArgs/splitConnectorArgs oracles + structured round-trips, sanitizers (planContext/brain/runtimePlan/autonomous-body secret stripping + no-mutation), validatePluginManifest oracle, parseListeningPorts oracle, previewRoute oracle, validatePreviewTarget (array/null detected domain), isPreviewablePort/detectDevPorts oracles, classifyToolRisk oracle, mcpInstallSlug oracle, and the full shared-contexts family (normalize/validate/merge/payload/neutralize/counts, apply-change documented throws only). Determinism held everywhere it was asserted.

## Patch proposals (mechanically generated, temp-tree verified, NOT applied)

Generated by asserted-unique exact-string replacement + `difflib.unified_diff` on a snapshot copy; verified in a fresh temp tree mirroring `apps/winkit/{public,shared,sprint}`: `git apply --check` clean → applied → `node --check` clean → regression pack on the patched copy **14/14**. Re-run `git apply --check` against current source before applying (daemon file drifts).

```diff
--- a/public/winkit.mjs
+++ b/public/winkit.mjs
@@ -4147,6 +4147,7 @@
 
 /** Validates a custom MCP definition; secret values are returned separately from the stored config. */
 export function validateCustomMcp(input = {}) {
+  if (!input || typeof input !== "object") input = {};
   const name = cleanText(input.name, 64);
   if (!CONNECTOR_NAME_RE.test(name)) throw new HttpError(400, "name must be letters, digits, dot, dash or underscore");
   if (BUILTIN_MCP_NAMES.has(name)) throw new HttpError(409, name + " is a built-in server name");
@@ -9828,8 +9829,10 @@
     const runtime = plan.runtime || {};
     if (runtime.installDir !== mcpInstallVmDir(plan.id)) return "installDir must be " + mcpInstallVmDir(plan.id);
     if (p.registry === "npm" && !(plan.install && Array.isArray(plan.install.args) && plan.install.args.includes("--ignore-scripts"))) return "install must use --ignore-scripts";
-  } else if (!/^https:\/\//.test(String(plan.remote && plan.remote.url || "")) && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(String(plan.remote && plan.remote.url || ""))) {
-    return "remote MCP URLs must use HTTPS";
+  } else {
+    let u;
+    try { u = new URL(String((plan.remote && plan.remote.url) || "")); } catch { return "remote MCP URLs must use HTTPS"; }
+    if (u.protocol !== "https:" && !(u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname))) return "remote MCP URLs must use HTTPS";
   }
   return null;
 }
```

## Regression pack (`108-regression.mjs`, 14 tests)

- **BUG cases (fail on current daemon, pass patched):** R108-1 `validateCustomMcp(null)` → HttpError 400; R108-4 three bypass URLs rejected.
- **Held-behavior cases (pass now):** R108-2/3/5 validator contracts, R108-6 cookie round-trip/attrs, R108-7 malformed-cookie handling + no pollution, R108-8 host boundaries, R108-9 proxy-path traversal, R108-10 split escapes, R108-11 diff caps, R108-12 plugin manifest, R108-13 shared contexts.
- **Characterizations (pass now, deliberate contracts):** R108-14 lone-surrogate preview throw, R108-15 NaN Max-Age emission.
- Sensitivity (`--selftest-buggy`): old-logic fixtures for both bugs detected — `sensitivity OK: 2/2` (`status=undefined TypeError…`, `http://localhost.evil.com/mcp must be rejected`), exit 0.
- Landing: after applying the patches above, copy verbatim to `tests/parser-regression.test.mjs` (import `../public/winkit.mjs` resolves from both `sprint/` and `tests/`; shared import `../shared/contexts.mjs` likewise). Landing pre-patch would leave R108-1/R108-4 red — land patches first or land with those two tracked as known-bug failures.

## Verification (real runs)

- `node --check` clean on both new files. Minimal first: 100 iters → 300 checks, 0 failures, read back; then expanded.
- Fuzzer-development disclosures (before full runs): generator crash on exotic-object map keys fixed generator-side; `extraHosts:null` meta corrected (for-of throws on null too); lone-surrogate `validatePreviewTarget` throw reclassified CONTRACT by domain evidence (O2) — none of these tuning steps touch a target failure class (BUG-1/BUG-2 counts unchanged by them).
- Full runs: seed 42 `SUMMARY seed=42 iters=3000 checks=275213 failures=102 contractThrows=3300` exit 1 (0.57 s); seed 1337 `checks=275607 failures=102 contractThrows=3212` exit 1 (0.57 s). Seed-42 attribution extraction (temp enlarged-log copy, deleted): all 90 MCP-plan failures = 35× `localhost@evil.com`, 28× `localhost.evil.com`, 27× `127.0.0.1.evil.com`; other 12 = `input:null` TypeErrors.
- Regression: current daemon **12 pass / 2 fail** (only R108-1 + R108-4) `duration_ms=5.83`; patched temp copy **14/14** `duration_ms=5.16`; sensitivity **2/2** exit 0.
- Existing suites untouched and green: `node --test tests/compaction.test.mjs tests/contexts-state-daemon.test.mjs` → **14 pass / 0 fail** `duration_ms=119.25`.
- No daemon/source files edited (patches exist only as proposals above + temp-tree verification).
