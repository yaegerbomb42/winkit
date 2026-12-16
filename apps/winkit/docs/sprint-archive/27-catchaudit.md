# CATCHAUDIT — Builder-27 Report (silent-catch hardening plan)

- **Deliverable:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/27-catchaudit.mjs` (pure Node builtins; `node --check` ✅; 416 lines at verification)
- **This report:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/27-catchaudit.md`
- **Hard rule honoured:** no source files edited. This plan is **logging-only** — every proposed change
  adds a log line inside an existing catch and leaves all control flow (fallbacks, returns, `continue`s) byte-identical.

## Method & honest limitations

Regex + brace-matching scan (comments/strings skipped while matching braces), **no AST parser**.
Default scope: `public/winkit.mjs`, `scripts/*.mjs`, `shared/*.mjs`, `src/**/*.{ts,tsx,mjs}`
(skipping `node_modules/.next/_next/sprint`); `--include-tests`/`--include-vm` widen it for reconciliation.
Context = nearest preceding `function NAME` / `const NAME =` / `async NAME(` / method within 40 lines,
else `(top-level/unknown)`. Template-literal `${}` code and regex literals can fool the
string/comment ranges; only empty/no-op handler *shapes* are reported (a catch that swallows via
fallback-return is out of shape-scope). Tier heuristic (documented in the tool, adjustable via
`--high-keywords`): **HIGH** = executable hit in `public/winkit.mjs` with a keyword
(`auth|session|pair|secret|vault|token|listen|spawn|writeFile|mkdir`) in the 40-line look-back window;
**MEDIUM** = other daemon code + other executable src/scripts/shared code; **LOW** = comments, tests/fixtures, `src/components/` UI.

## Real counts (default run) + reconciliation vs QA-07's 315

```
CATCHAUDIT 1.0.0 — scope: 189 files | total hits: 329 | empty-catch: 218 | noop-catch: 111
tiers: HIGH 107 · MEDIUM 197 · LOW 25 | daemon: 157 (HIGH 107, MEDIUM 50, LOW 0) | string-literal matches excluded: 50
```

| Scope | empty-catch | noop-catch | total | Notes |
|---|---:|---:|---:|---|
| QA-07 (per-line regex; incl. tests+vm; excl. line 9024) | 203 | 112 | **315** | sprint/07-qa.md §M1 |
| **CATCHAUDIT default** (daemon+scripts+shared+src) | 218 | 111 | **329** | 189 files |
| CATCHAUDIT `--include-tests --include-vm` (QA-like scope) | 235 | 114 | **349** | 270 files; tests +10, vm +10 |
| ↳ of which daemon (`public/winkit.mjs`) | **135** | **22** | **157** | **exact match with QA-07's daemon subset** ✔ |

**Delta explained (+34 like-for-like, 349 vs 315):**
1. `scripts/supervisor.mjs` (17 MEDIUM empty-catches) was added by another builder *after* QA-07 ran — not in QA's count. Adjusted: 332.
2. Brace-matching finds **18 multi-line empty catches** (hit-line has no closing `}`; e.g. `public/winkit.mjs:8578`,
   `src/lib/gauntlet.ts:227`, `src/lib/campaigns.ts:117`) that QA-07's per-line regex structurally missed.
   332 − 315 = +17 ≈ those 18, net of small shape-variant differences (`.catch(e=>{})`, comment-only blocks, `return;` forms).
3. 50 string-literal matches (mostly the embedded VM sources at `public/winkit.mjs:9024`) are counted separately
   and excluded here; QA-07 excluded that line explicitly, so this is not a delta driver.

By group (default): daemon 157 · src 152 (127 MEDIUM + 25 LOW UI) · scripts 20 · shared 0.
Top files: `public/winkit.mjs` 157, `scripts/supervisor.mjs` 17, `src/lib/agent.ts` 16, `src/lib/storage.ts` 16,
`src/lib/daemon.ts`/`memory.ts`/`swarm.ts` 9 each. Keyword frequency within HIGH: token 41, writeFile 40, secret 30,
listen 24, auth 20, mkdir 19, session/pair 11 ea, spawn/vault 8 ea.
Gate checks (real): default exit 0 · `--fail-above HIGH` exit **1** · `--fail-above 200` exit 0 ·
`--high-keywords auth,session` → HIGH drops 107 → **29** (total unchanged 329) · `--json` stdout parses clean (`JSON_OK total=329 hits=329`).

> Bug found & fixed during verification: `process.exit()` after printing truncated piped stdout at exactly
> 64 KiB. Fixed by setting `process.exitCode` and draining naturally — now `--json | parser` is clean.

## (1) Top 20 HIGH sites (daemon, in line order) — why each matters

All in `public/winkit.mjs`. "kw" = high keywords matched in the 40-line look-back window (lexical heuristic — audit the reason, not just the tier).

| # | Line (ctx) | kw | Why it matters |
|---:|---|---|---|
| 1 | 300 `load@294` | session,pair,token | Sessions file read/parse fails → **all sessions silently dropped** (corrupt ≡ missing): users mysteriously logged out, no signal. |
| 2 | 306 `save@302` | session,pair,token,writeFile | `writeFileSync(sessions, 0o600)` fails → in-memory sessions reported saved but **not persisted**; restart loses auth state. |
| 3 | 437 `ensurePrivateDir@425` | mkdir | `chmodSync(dir,0o700)` fails silently → private dir keeps broader perms than intended (security silent-degrade). |
| 4 | 585 `loadOrCreateVncPassword@575` | mkdir | Pre-write `rmSync` of VNC password file fails → stale password file lingers into the rewrite path. |
| 5 | 587 `loadOrCreateVncPassword@575` | writeFile,mkdir | `chmodSync(file,0o600)` on the **VNC password** fails silently → password file may be world-readable. |
| 6 | 858 `run@856` | secret | Serialised task queue tail `.catch(()=>{})`: a queued task's rejection reason is dropped (caller still gets `next`, but chain diagnostics vanish). |
| 7 | 948 `refreshLargeExcludes@928` | writeFile,mkdir | Cache read fails → exclude list silently resets to empty → oversized files can be force-indexed/added. |
| 8 | 1360 `(top-level/unknown)` | secret | Gateway streaming `res.write(c)` fails after `writeHead(upstream.status)` → **truncated response body with a 200 already sent**, indistinguishable client-side from a complete body. |
| 9 | 1385 `shot@1383` | secret,token | Stale `/tmp/winkit-shot.png` removal fails → risk of returning a **previous frame** as a fresh screenshot. |
| 10 | 1566 `readPort@1564` | auth,secret,token,mkdir | `secret-proxy.port` read fails → silent fallback to env/0 → secret-proxy calls fail mysteriously inside the VM, no host-side trace. |
| 11 | 1992 `emitWorkspace@1990` | listen | A throwing workspace listener silently loses that event (other listeners continue) — UI/state desync with zero evidence. (kw is literally `listeners` — a true lexical positive.) |
| 12 | 2011 `allowContainerAccess@2010` | secret,token,listen | `chownSync(file,1000,1000)` fails → container agent can't read the granted file; failure surfaces later as unrelated VM errors. |
| 13 | 2012 `allowContainerAccess@2010` | secret,token,listen | Same for `chmodSync(file,mode)` grant — silent permission-denial time-bomb for secret/env files. |
| 14 | 2023 `startSecretProxy@2015` | secret,token,listen | Stale Unix-socket `unlinkSync` fails → subsequent `listen` fails/hangs with the root cause hidden. |
| 15 | 2060 `writeReadOnlyFileAtomic@2055` | auth,secret,token,listen,writeFile | `chmodSync(tmp,mode)` on an **atomic secret-file write** fails → final file mode broader than intended, silently. |
| 16 | 2066 `writeReadOnlyFileAtomic@2055` | auth,secret,token,listen,writeFile | Cleanup `rmSync(file)` fails inside atomic write → stale target/temp secret files accumulate, rollback state unclear. |
| 17 | 2071 `writeReadOnlyFileAtomic@2055` | auth,secret,token,listen,writeFile | Temp-file `rmSync(tmp)` fails → orphaned `.<name>.<pid>.<rand>.tmp` secret-bearing temp files left behind. |
| 18 | 2081 `writeSecretProxyPort@2076` | auth,secret,token,writeFile | Whole port-file publish (`ensurePrivateDir` + atomic write) fails silently → container keeps stale env port; secret proxy unreachable. |
| 19 | 2225 `findOnPath@2218` | session | PATH probe `accessSync(X_OK)` — **benign by design, kw incidental** (40-line window). Logging here would spam; review-tier false positive, keep silent deliberately. |
| 20 | 2294 `feed@2286` | spawn | Timeout path `child.kill("SIGTERM")` fails silently → run can outlive its timeout with no trace (docker/child lifecycle). |

## (2) SAFE logging snippet library (drop-in, logging-only)

**Rule for every pattern:** log *before* the existing fallback, change nothing else. Never log secret
values (tokens, pairing codes/secrets, passwords, `Authorization` headers, request bodies) — log
operation + tag + error `code` + truncated message through a redactor.

Daemon/shared helper (add once near the top of `public/winkit.mjs`; scripts get the same 6-liner locally):

```js
// Log a swallowed error WITHOUT leaking secrets. Logging-only: callers keep their fallback.
function logCatch(tag, err, extra = "") {
  const raw = String((err && err.message) || err || "").slice(0, 300);
  const msg = raw.replace(/(token|secret|password|passwd|pair|code|authorization|api[_-]?key)\b[^=\s:=]*\s*[=:]\s*\S+/gi, "$1=[redacted]");
  console.error(`[winkit:${tag}]${extra ? " " + extra : ""} ${err && err.code ? err.code + " " : ""}${msg}`);
}
```

Per site-kind patterns:

```js
// (a) daemon filesystem read/parse fallback (sites 1, 7, 10) — distinguish corrupt vs missing:
} catch (e) {
  logCatch("session-load", e, `file=${this.file}`);        // existing fallback below unchanged
  if (e && e.code !== "ENOENT") { /* existing corrupt-handling, unchanged */ }
}

// (b) daemon filesystem write (sites 2, 15-18) — e.code (ENOSPC/EACCES/EROFS) is the story:
try { fs.writeFileSync(this.file, data, { mode: 0o600 }); }
catch (e) { logCatch("session-save", e, `file=${this.file}`); /* existing swallow, unchanged */ }

// (c) daemon auth/session/pair/vault (Batch 1): tag + ids only, NEVER the digest/token/code itself:
catch (e) { logCatch("auth-pair", e, `scope=${scope} len=${String(code ?? "").length}`); }

// (d) daemon spawn/docker (site 20): log argv[0] basename + signal/code, never env/args with secrets:
const timer = setTimeout(() => { try { child.kill("SIGTERM"); } catch (e) { logCatch("spawn-timeout", e); } }, timeoutMs);

// (e) daemon promise-chain noop (site 6): keep chain alive, but record why the tail settled rejected:
this.tail = next.catch((e) => { logCatch("task-queue", e); });   // return value still undefined — unchanged

// (f) network stream (site 8): log AFTER writeHead — cannot unsend 200, but ops must see truncation:
try { for await (const c of upstream.body) res.write(c); }
catch (e) { logCatch("gateway-stream", e, `upstream=${upstream.status}`); }
res.end();   // unchanged

// (g) scripts/*.mjs CLI: stderr + existing exit behaviour (no new exit codes in this plan):
} catch (e) { console.error(`[seed-admin] ${e.code ?? ""} ${String(e.message ?? e).slice(0, 300)}`); /* unchanged */ }

// (h) src server routes (src/lib/server/*, src/app/api/**): server-side tag only;
//     DO NOT add the error to the HTTP response (responses stay byte-identical):
} catch (e) { console.error(`[api:${routeTag}]`, e?.code ?? "", String(e?.message ?? e).slice(0, 300)); /* existing response unchanged */ }

// (i) src browser/UI .catch(()=>{}) (LOW tier): dev-only breadcrumb, silent in prod:
.catch(() => { if (process.env.NODE_ENV === "development") console.debug(`[ui:${feature}]`, "suppressed"); })
```

## (3) Sequenced fix batches (logging-only; no control-flow changes)

Reproduce any batch's site list:
`node sprint/27-catchaudit.mjs --json | python3 -c "…filter tier/group/keywords…"` (or read `--json-out`).
After each batch: re-run catchaudit (batch sites must drop to 0 *as empty/noop shapes*), `node --check` touched files, run the subset below.
Watch-out: a few tests may assert on stderr/output — subset failures of that shape mean "update the test's stderr expectation", not "revert the log".

### Batch 1 — daemon startup/auth (70 sites)
- **Sites:** `public/winkit.mjs` HIGH hits whose `matchedKeywords ∩ {auth,session,pair,token,listen,spawn}` (70 of 107 HIGH; includes Top-20 ##1,2,6,8,10,11,14,20).
- **Files:** `public/winkit.mjs` only.
- **Behaviour change:** none — stderr `[winkit:<tag>]` lines added inside existing catches (patterns a–f).
- **Verify:** `node --check public/winkit.mjs` + `node sprint/20-testwatch.mjs --files tests/daemon-http.test.mjs,tests/persistence-auth.test.mjs,tests/secrets.test.mjs,tests/local-dev.test.mjs,tests/auth-routes.test.mjs --runs 1` (expect exit 0; stderr lines are diagnostics, not failures).

### Batch 2 — daemon filesystem & remaining daemon (87 sites)
- **Sites:** the remaining `public/winkit.mjs` hits (50 MEDIUM + 37 HIGH-by-writeFile/mkdir/secret-only; includes Top-20 ##3–5,7,9,12,13,15–19 — note #19 `findOnPath`: deliberate no-log decision, documented in code comment).
- **Files:** `public/winkit.mjs` only. **Behaviour change:** none (patterns a,b,d,e).
- **Verify:** `node --check public/winkit.mjs` + testwatch subset `tests/files.test.mjs,tests/checkpoints.test.mjs,tests/vm-persistence.test.mjs,tests/embedded-vm-sync.test.mjs,tests/runtime-audit.test.mjs --runs 1`.

### Batch 3 — scripts + shared (20 sites)
- **Sites:** `scripts/*.mjs` 20 MEDIUM (incl. `scripts/supervisor.mjs` 17, `scripts/dev.mjs` kill-tree inner catch), `shared/*.mjs` 0.
- **Files:** `scripts/supervisor.mjs`, `scripts/dev.mjs`, any other scripts with hits per fresh `--json`.
- **Behaviour change:** none (pattern g; `dev.mjs` shutdown stays as-is).
- **Verify:** `node --check scripts/*.mjs` loop + testwatch `tests/local-dev.test.mjs,tests/gauntlet.test.mjs,tests/supervisor.test.mjs --runs 1` (supervisor test exists in-tree).

### Batch 4 — src (152 sites: 127 MEDIUM + 25 LOW)
- **Sites:** `src/**` — start with the 6 security-adjacent MEDIUM (`src/lib/server/auth.ts`, vault/http paths flagged in tool reasons), then `src/lib/*` (agent 16, storage 16, daemon/memory/swarm 9 ea), then `src/app/api/**`; LOW UI `.catch(()=>{})` last (pattern i, or deliberate-silence comments).
- **Files:** per fresh `--json` `byFile` table. **Behaviour change:** none (patterns h,i; HTTP responses unchanged).
- **Verify:** `npm run typecheck` + `npm run lint` + testwatch subset `tests/persistence-auth.test.mjs,tests/connectors-bridge.test.mjs,tests/storage.test.mjs,tests/agent-status.test.mjs --runs 1` — adjust names to files present at apply time via `--files 'tests/*.test.mjs'` spot subset.

**End-state gate (after Batch 4):** `node sprint/27-catchaudit.mjs --fail-above HIGH` should exit 0 with
HIGH=0 (deliberate-silence sites like `findOnPath` get an explanatory comment and are exempted by
keyword/scope config, not by logging spam); full `npm test` still 754 pass / 1 env-skip.

## Verification performed for this deliverable

`node --check sprint/27-catchaudit.mjs` ✅ · default run quoted above · `--json` piped parse ✅ (`JSON_OK total=329 hits=329`) ·
gates: default 0 / `--fail-above HIGH` 1 / `--fail-above 200` 0 · `--high-keywords auth,session` → HIGH 29 ·
daemon subset 157 = QA-07 exactly · files read back via absolute paths (see session transcript for `wc -lc`).
No source files edited; nothing committed.
