# BATCH-4 (residuals) — Zero unjustified silent catches (Builder-81)

- **Patch:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/81-batch4.patch` (6 lines, 532 bytes; md5 `c3fe17c88b6ac493b4b656640348d110`) — **intentionally empty** (header-only, 0 hunks; see below)
- **Generator:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/81-batch4-gen.mjs` (83 lines)
- **Verifier:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/81-batch4-verify.mjs` (188 lines)
- **This report:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/81-batch4.md`
- **Safety:** real daemon/scripts/src never edited by Builder-81 — daemon md5
  `e6191e1ffdaf3f2e6de4738d702a52c9` identical before/after generation and verification.
  (The daemon is actively edited by concurrent builders; all counts below are from the
  re-scan at generation snapshot `e6191e1b…`, 13,778 lines.)

## Headline outcome: LOG-IT = 0 (honest zero)

A fresh `sprint/27-catchaudit.mjs` scan finds **26** remaining silent catches. Every one was
read in context and classified **JUSTIFIED-SILENT** (below, per-site reasons). No sites were
invented to patch: `81-batch4.patch` therefore contains only an explanatory header — it is
**documentation, not a diff; do not git-apply it**. Closure is proven mechanically instead:
the verifier re-scans a temp copy and asserts the remaining hits equal the justified set exactly.

Reconciliation: 27-audit **329** → post-Batch-1 **261** → post-Batch-2 **174** (daemon 2) →
today **26** = daemon 6 (2 prior exclusions + 4 new shutdown-drain sites) + scripts 4
(Batch-3 exclusions) + src 16 (Batch-3 exclusions). Tiers today: HIGH 6 · MEDIUM 12 · LOW 8.

## Full residual classification table (all 26 remaining catches)

### Daemon — `public/winkit.mjs` (6)

| Line* | Context | Verdict | Reason (code context) |
|---:|---|---|---|
| 2241 | findOnPath | JUSTIFIED-SILENT | PATH probe loop: `accessSync(X_OK)` miss = continue to next dir by design; the findOnPath-type benign probe. |
| 9400 | touchHostHeartbeat | JUSTIFIED-SILENT | 15 s × workspace heartbeat write (`host.alive`); persistent failure would spam stderr every interval and surfaces via HITL stale-lock behaviour instead. |
| 12679† | cleanup (SSE drain) | JUSTIFIED-SILENT | Shutdown drain: `res.write(shutdown notice)` to possibly-dead SSE clients; write-to-destroyed-stream is an expected race, `liveSseResponses.clear()` + 5 s force-exit bound it. |
| 12680† | cleanup (SSE drain) | JUSTIFIED-SILENT | `sseRec.dispose()` during drain; removal is unconditional via `clear()` on the next line regardless of throw. |
| 12681† | cleanup (SSE drain) | JUSTIFIED-SILENT | `res.end()` on possibly-ended responses during drain; same bounded-cleanup race as above. |
| 12684† | cleanup (reapIdle) | JUSTIFIED-SILENT | `closeIdleConnections` on a **100 ms** reap interval for the ≤5 s drain window; logging = ~50 repeats of one state. Force-exit timer bounds it. (Adjacent `server.close` catch exits process — non-empty, not a site.) |

† Lines at first detection (12679–12684); the file drifted +9 lines in this region during the
session (12688–12693 at generation). Predicates are context-based, not line-based, for this reason.

### Scripts — `scripts/supervisor.mjs` (4)

| Line | Context | Verdict | Reason |
|---:|---|---|---|
| 484 | write | JUSTIFIED-SILENT | Catch guards the failure-report `stderr.write` itself — logging to the same broken stream is self-referential (Batch-3 exclusion, re-verified). |
| 844 | checkUrl | JUSTIFIED-SILENT | `res.body.cancel()` cleanup on **every** health probe; cancel-after-consume is routine churn. |
| 1124 | onSignal | JUSTIFIED-SILENT | `uncaughtException` handler's own `stderr.write` guard — last-resort reporter, same stream. |
| 1131 | onSignal | JUSTIFIED-SILENT | `unhandledRejection` handler's own `stderr.write` guard — same as above. |

### Src (16) — all Batch-3 exclusions, re-read and re-confirmed

| File:Line | Context | Verdict | Reason |
|---|---|---|---|
| src/app/api/preview/_vm.ts:85 | previewWsTarget | JUSTIFIED-SILENT | `daemonTarget()` transport detection; daemon-offline is the routine docker-exec fallback. |
| src/app/api/preview/_vm.ts:128 | listeningPorts | JUSTIFIED-SILENT | Same transport detection in the ports probe. |
| src/app/api/preview/_vm.ts:146 | j (empty) | JUSTIFIED-SILENT | Comment-documented "Daemon unreachable — docker-exec fallback below". |
| src/lib/daemon.ts:186 | startDockerRuntime | JUSTIFIED-SILENT | Failure returned `{ok:false,error}` + UI-surfaced; auto-boot retries would repeat a warn. |
| src/lib/daemon.ts:253 | post | JUSTIFIED-SILENT | Generic transport helper; `null` is the offline signal polling callers already handle. |
| src/lib/daemon.ts:307 | requestLocalAutoPair | JUSTIFIED-SILENT | Link-state probe; failure returned `{available:false}` driving UI state. |
| src/lib/daemon.ts:346 | daemonRunStatus (noop) | JUSTIFIED-SILENT | Run-status poll: daemon-down is an expected polled state. (SSE-parse empty catch in same fn was patched Batch-3.) |
| src/lib/server/auth.ts:304 | parseCookieHeader | JUSTIFIED-SILENT | Attacker-controlled malformed percent-escapes; per-cookie warns = log-spam vector, raw value kept by design. |
| src/components/CatalogBrowser.tsx:58 | writeCached | JUSTIFIED-SILENT | Disposable IDB snapshot cache write; quota failures routine, read fallback handles absence. |
| src/components/ConnectorsPanel.tsx:114 | copy | JUSTIFIED-SILENT | Clipboard-blocked fallback, comment-documented ("text is still selectable"); permission-denied routine in iframes. |
| src/components/LoadingScreen.tsx:265 | frame | JUSTIFIED-SILENT | `document.fonts.load` cosmetic preload raced against 1200 ms timeout; fallback font by design. |
| src/components/ProviderProfilesPanel.tsx:108 | ctx (poll) | JUSTIFIED-SILENT | 8 s usage-meter poll, comment-documented "daemon offline: keep last meter value". |
| src/components/Workspace.tsx:319 | Workspace | JUSTIFIED-SILENT | `localStorage.setItem` layout persist probe; blocked storage expected, in-memory state applies. |
| src/components/Workspace.tsx:336 | (unknown) | JUSTIFIED-SILENT | `localStorage.setItem` log-collapse persist probe — same as above. |
| src/components/Workspace.tsx:344 | (unknown) | JUSTIFIED-SILENT | `localStorage.setItem` inspector persist probe — same as above. |
| src/components/Workspace.tsx:357 | sync | JUSTIFIED-SILENT | `localStorage.getItem` restore on mount; blocked storage falls back to defaults. |

**LOG-IT count: 0.** No falsified-error probe for a newly-logged site is possible (there are none);
the verifier instead proves closure + tree health (below).

## Verification transcript (temp tree, real output)

Generator: `TOTAL hits=26 justified=26 log-it=0`, dead-predicate guard passed (all 19 predicates
matched ≥1 hit), wrote header-only patch. Verifier — **12/12 PASS, exit 0**:

```text
PASS temp-tree layout (tmp/apps/winkit/{public,scripts,src,…})
PASS patch is intentionally empty (0 hunks, header states 0 LOG-IT) — hunks=0 bytes=528 (nothing to git-apply, by design)
PASS closure: temp re-scan == JUSTIFIED set exactly (26, 0 unjustified) — hits=26 expected=26
PASS node --check daemon + Batch-3 scripts (temp tree) — 5 files
PASS tsc --noEmit clean on temp tree — 0 diagnostics
PASS import smoke (407 exports) — exports=407
PASS daemon /ping HTTP 200 on :17885 (unchanged tree) — status=200
PASS wrong pairing code -> 401, marker absent from all daemon output — status=401 marker-hits=0
PASS SIGTERM clean exit — exit={"code":0,"signal":null}
PASS test tests/ux-polish.test.mjs — tests=8 pass=8 fail=0
PASS test tests/daemon-http.test.mjs — tests=6 pass=6 fail=0
PASS test tests/supervisor.test.mjs — tests=4 pass=4 fail=0
TOTAL checks=12 pass=12 fail=0
```

Closure method: the verifier embeds an independent 26-entry `(file|context|kind)` multiset and
asserts the temp-tree 27-audit hits equal it **exactly** (no missing, no extra) — any future
unjustified catch anywhere in daemon/scripts/src breaks this check. There is no apply/anti-skip
step (nothing to apply); the empty-patch parse check replaces it.

## Permanent guard proposal

### CI gate (recommended primary — catchaudit allowlist)

The justified residual is **26 total: HIGH 6 · MEDIUM 12 · LOW 8** (daemon HIGH 6, scripts MEDIUM 4,
src MEDIUM 8 + LOW 8). `27-catchaudit.mjs --fail-above` semantics today: tier mode fails on any hit
≥ tier; integer mode fails if HIGH count > N. Updated gate spec:

```bash
# Passes today (HIGH == 6 justified). Fails the moment a 7th HIGH silent catch appears.
node sprint/27-catchaudit.mjs --fail-above 6
# NOT sufficient alone: integer mode gates only HIGH. Full closure needs the allowlist
# comparison (as in 81-batch4-verify.mjs): run --json and assert the hit multiset equals
# the 26-entry JUSTIFIED set in 81-batch4.md; any extra tuple = fail, any missing tuple =
# justified set shrank (update the allowlist deliberately, in the same PR).
```

Suggested CI wiring: `node sprint/27-catchaudit.mjs --json | <allowlist-assert>` as a required
check, with the allowlist living next to the gate script (seed it from the 26 tuples in
`81-batch4-verify.mjs`). Thresholds to encode: total ≤ 26, HIGH ≤ 6, and zero non-allowlisted hits.

### ESLint `no-empty` evaluation (tested on a temp copy)

Empirical results (temp dir, real `eslint-config-next`, ESLint 9 flat):
- **Project config as-is: no protection.** `eslint-config-next/core-web-vitals` enables neither
  `no-empty` nor any catch rule (grep of the dist: no `no-empty`); sample `catch {}` passes exit 0.
- **Explicit `no-empty` with `allowEmptyCatch:false`:** flags `catch {}` and `catch (e) {}` (exit 1)
  but does **not** flag comment-only catches (`catch { /* daemon offline */ }` counts as non-empty
  to the rule) and does **not** flag `.catch(() => {})` no-op promises (not block statements).
  With the default `allowEmptyCatch:true` it flags nothing relevant.
- **Verdict:** config supports the rule cleanly *mechanically* (flat-config rules object works),
  but as a guard it is strictly weaker than the catchaudit allowlist: it misses comment-only
  empties and all promise no-ops, and enabling it repo-wide would demand ~19 disable-comments on
  the justified empty catches. Recommendation: adopt the catchaudit allowlist gate as primary;
  add `no-empty` (allowEmptyCatch:false) only as belt-and-suspenders if the team prefers
  editor-time feedback, accepting disables on the documented justified sites.

Nothing was committed by Builder-81, and **no merge action is required for Batch-4** (empty patch) —
the deliverable is the classification + closure proof + guard thresholds above.
