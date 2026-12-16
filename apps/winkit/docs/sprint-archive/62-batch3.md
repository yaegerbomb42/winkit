# BATCH-3 — Scripts patch (ready) + Src patch proposals (Builder-62)

- **Scripts patch:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/62-batch3-scripts.patch` (212 lines, 8,857 bytes; md5 `fd0d968fa86ec60c81823df7f532ccd1`)
- **Src patch:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/62-batch3-src.patch` (1,825 lines, 95,006 bytes; md5 `133fba29f18f109952423de0cbc9d080`)
- **Generators:** `sprint/62-scripts-gen.mjs` (300 lines), `sprint/62-src-gen.mjs` (319 lines) — re-runnable, re-audit fresh
- **Verifiers:** `sprint/62-scripts-verify.mjs` (115 lines), `sprint/62-src-verify.mjs` (110 lines)
- **This report:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/62-batch3.md`
- **Safety:** real `scripts/` and `src/` were **never edited** by Builder-62 (generators/verifiers
  read them and patch only temp copies). Proof: real tree contains **zero** `[b3:` markers and zero
  `Batch-3 (builder-62)` helper strings (`grep -r '[b3:' src scripts` → 0); md5s of the four patched
  scripts are unchanged across generation+verification. `git status` on `src/` shows only pre-existing
  concurrent lanes (41's errorInfo/ErrorBanner, Workspace/VmScreen edits landing mid-session — those
  files' hashes moved during the session from other builders; neither generator writes src).

> ⚠️ **Apply lesson (Batch-1/2):** apply from the **repo root** with
> `git apply --directory=apps/winkit <abs patch path>`. Applying from `apps/winkit/` silently
> skips root-relative patches with exit 0. Both patches use app-root paths
> (`a/scripts/…`, `a/src/…`), so the *same* `--directory=apps/winkit` invocation is correct for both.
> Always grep-prove the landing afterwards (counts below).

## Reconciliation: 27-audit → post-Batch-1 → post-Batch-2 → today

Fresh `sprint/27-catchaudit.mjs` run today (189 files):

| Scope | 27-audit | Post-B1 | Post-B2 | **Today** |
|---|---:|---:|---:|---:|
| daemon `public/winkit.mjs` | 157 | 89 | 2 | **2** (the 2 documented exclusions) |
| `scripts/*.mjs` | 20 | 20 | 20 | **20** (supervisor 17, dev 1, import-keys 1, seed-admin 1) |
| `src/**` | 152 | 152 | 152 | **152** (63 empty + 89 noop; MEDIUM 127 + LOW/UI 25) |
| **Total** | **329** | **261** | **174** | **174** |

Δ 329 → 174 = Batch-1 (69) + Batch-2 (87) − 1 new `scan` site found at Batch-2 re-scan and patched there.
Scripts/src counts are **unchanged** since the 27-audit despite supervisor.mjs and the errorInfo
taxonomy landing meanwhile (supervisor was already in the 27 count; taxonomy changed logging
*infrastructure*, not catch shapes).

**Taxonomy verified by reading `src/lib/errorInfo.ts`:** `formatErrorForLog(err: unknown, context?)`
at line 444 — pure (zero imports, client-safe), never throws, one-line redacted
(`[winkit-error] kind=… tone=… headline=… detail=…`). It is the only logging import the src patch adds.

## Part A — Scripts patch (16 sites, ready to apply)

Per-script minimal helper inserted after the imports (Batch-1 daemon redaction semantics copied —
same regex, same `ENOENT/ENOTDIR` suppression; prints `[winkit:<script>:<tag>] <code> <msg>`):

```js
function logCatch(tag, err) {
  if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return;
  const raw = String((err && err.message) || err || "").slice(0, 300);
  const msg = raw.replace(/(token|secret|password|passwd|pair|code|authorization|api[_-]?key)\b[^=\s:=]*\s*[=:]\s*\S+/gi, "$1=[redacted]");
  console.error(`[winkit:seed-admin:${tag}] ${err && err.code ? err.code + " " : ""}${msg}`);
}
```

| File:Line | Context | Why it matters |
|---|---|---|
| scripts/dev.mjs:149 | killTree | Fallback kill after process-group kill fails — shutdown can hang silently. |
| scripts/import-provider-keys.mjs:172 | writeVault (providers.json read) | Corrupt providers.json silently reset to empty before vault write. |
| scripts/seed-admin.mjs:48 | seedFile (auth.json read) | Corrupt auth.json silently discarded then overwritten — log is the only trace. |
| scripts/supervisor.mjs:450 | rotate | Log-file unlink failure during rotation silently ignored. |
| scripts/supervisor.mjs:459 | rotate | Rotated rename failures silently skip retention steps. |
| scripts/supervisor.mjs:463 | rotate | Final rename to `.1` failure silently loses rotation. |
| scripts/supervisor.mjs:557 | log | Supervisor file-writer failure dropped (stdout copy may still work). |
| scripts/supervisor.mjs:559 | log | stdout write failure dropped (supervisor run under closed pipe). |
| scripts/supervisor.mjs:570 | emit | Child-stream echo to stdout failure dropped. |
| scripts/supervisor.mjs:642 | acquireLock | Stale lock unlink failure can block startup diagnosis. |
| scripts/supervisor.mjs:648 | acquireLock | Lock fd close failure (leak on retry path). |
| scripts/supervisor.mjs:661 | releaseLock | Lockfile release failure leaves stale lock for next start. |
| scripts/supervisor.mjs:688 | p (webhook alert) | `res.body.cancel()` after alert webhook — rare path, kept. |
| scripts/supervisor.mjs:811 | killChild | Kill failure during restart/stop silently ignored. |
| scripts/supervisor.mjs:992 | finish | `closeAllConnections` failure during shutdown. |
| scripts/supervisor.mjs:1102 | onSignal | Second-signal stdout notice failure (stderr log still viable). |

**Scripts exclusions (4, supervisor):** L475 (`write()` — catch guards the failure-report
`stderr.write` itself; logging to the same broken stderr is self-referential) · L835
(`checkUrl` `res.body.cancel()` — runs on *every* health probe) · L1115/L1122
(`uncaughtException`/`unhandledRejection` handlers' own `stderr.write` guards —
last-resort reporters on the same stream).

**Verification (temp tree, `--directory=apps/winkit`): 7/7 PASS, exit 0**

```text
PASS patch applies (git apply --directory=apps/winkit from temp root)
PASS patch actually applied per file (anti-silent-skip grep counts) — dev.mjs:1/1 import-provider-keys.mjs:1/1 seed-admin.mjs:1/1 supervisor.mjs:13/13
PASS node --check every patched script (4)
PASS probe (empty-catch): seed-admin exit/behaviour unchanged on corrupt auth.json — exit=0
PASS probe (empty-catch): patched seedFile catch logged [winkit:seed-admin:seedFile] — [winkit:seed-admin:seedFile] Expected property name or '}' in JSON at position 2 (line 1 column 3)
PASS probe: no password marker / planted token in any output — password-in-output=false leak-in-output=false
TOTAL checks=7 pass=7 fail=0
```

Scripts contain only the empty-catch pattern (noop=0), so the seed-admin probe covers the pattern
space; supervisor sites are verified by syntax + grep counts + generator parity (per-file
candidates == audit counts). Negative test `--no-patch` → exit 1 (3 FAILs). Patch stats: 16 removed
site lines, 4 helpers inserted.

## Part B — Src patch proposal (136 sites, apply-tested)

Pattern (return semantics preserved exactly):
`catch {}`→`catch (e) { console.warn("[b3:<ctx>]", formatErrorForLog(e)); }` ·
`.catch(() => null)`→`.catch((e) => { console.warn("[b3:<ctx>]", formatErrorForLog(e)); return null; })` ·
`.catch(() => {})`→block form. Import handling: extends the existing `errorInfo` import where present
(`VmScreen.tsx`: `classifyError` → `formatErrorForLog, classifyError`), else inserts
`import { formatErrorForLog } from "@/lib/errorInfo";` after the last import statement, else at top
(after `"use client"` where present) for the 5 zero-import files (`campaigns.ts`, `ollama.ts`,
`machines.ts`, `memory.ts`, `verifyGate.ts`). No ErrorBanner/rendering code touched — catch bodies only.

**Src exclusions (16, predicate-based — contexts/kinds/vicinity, not fragile line numbers):**

| Site(s) | Reason |
|---|---|
| `daemon.ts` startDockerRuntime (185) | Failure already returned `{ok:false,error}` + UI-surfaced; auto-boot retries would repeat the warn. |
| `daemon.ts` post (252) | Generic transport helper; null is the offline signal for polling callers. |
| `daemon.ts` requestLocalAutoPair (306) | Link-state probe; failure returned as `{available:false}` driving UI. |
| `daemon.ts` daemonRunStatus noop (345) | Run-status poll; daemon-down is an expected polled state (SSE-parse empty catch in same fn KEPT). |
| `preview/_vm.ts` 85/128/146 | Transport detection + daemon-unreachable→docker-exec fallback: routine when daemon off (comment-documented). |
| `Workspace.tsx` ×4 localStorage | Storage-availability probes (layout/log/inspector persist+restore); in-memory state still applies. |
| `CatalogBrowser` writeCached (57) | Disposable IDB snapshot cache; quota failures routine, read fallback handles absence. |
| `LoadingScreen` fonts.load (265) | Cosmetic font preload raced against 1200 ms timeout; fallback font by design. |
| `server/auth.ts` parseCookieHeader (303) | Attacker-controlled malformed cookies; per-cookie warns = log-spam vector. |
| `ProviderProfilesPanel` poll (107) | 8 s usage-meter poll; daemon-offline routine (comment-documented). |
| `ConnectorsPanel` copy (113) | Clipboard-blocked fallback (comment-documented, text still selectable). |

**Src sites by file (136 in 58 files; lines at generation snapshot):**

| File | n | Lines | File | n | Lines |
|---|---:|---|---|---:|---|
| app/api/campaigns/[id]/assets/[assetId]/route.ts | 1 | 32 | lib/agent.ts | 16 | 230,571,850,1037,1130,1263,1291,1311,1315,1363,1364,1399,1414,1433,1455,1459 |
| app/api/campaigns/[id]/export/route.ts | 1 | 38 | lib/autoCompute.ts | 1 | 170 |
| app/api/campaigns/[id]/generate/route.ts | 1 | 51 | lib/autonomous.ts | 2 | 188,203 |
| app/api/campaigns/[id]/route.ts | 1 | 26 | lib/campaigns.ts | 3 | 117,399,407 |
| app/api/campaigns/_model.ts | 1 | 166 | lib/checkpointsClient.ts | 2 | 25,52 |
| app/api/campaigns/_store.ts | 1 | 76 | lib/connectors/mcpBridgeServer.ts | 2 | 131,222 |
| app/api/campaigns/route.ts | 1 | 28 | lib/connectors/ollama.ts | 2 | 205,243 |
| app/api/compute/vps/[...path]/route.ts | 1 | 47 | lib/connectorsClient.ts | 1 | 122 |
| app/api/connectors/slack/route.ts | 2 | 156,236 | lib/daemon.ts | 5 | 108,115,129,316,380 |
| app/api/genomes/[id]/route.ts | 1 | 15 | lib/gauntlet.ts | 5 | 227,282,364,1074,1099 |
| app/api/genomes/activate/route.ts | 1 | 30 | lib/machines.ts | 1 | 146 |
| app/api/genomes/mutate/route.ts | 1 | 22 | lib/memory.ts | 9 | 675,775,776,796,823,874,879,910,911 |
| app/api/genomes/route.ts | 1 | 31 | lib/modelRouter.ts | 1 | 599 |
| app/api/genomes/store.ts | 2 | 58,59 | lib/providers/probe.ts | 2 | 140,225 |
| app/api/providers/probe-saved/route.ts | 1 | 40 | lib/server/auth.ts | 1 | 262 |
| app/api/sessions/[id]/events/route.ts | 1 | 74 | lib/server/compute.ts | 1 | 20 |
| app/api/skill-packs/[id]/export/route.ts | 1 | 22 | lib/server/http.ts | 2 | 23,32 |
| app/api/skill-packs/[id]/route.ts | 1 | 24 | lib/server/persistence.ts | 1 | 284 |
| app/api/skill-packs/route.ts | 1 | 27 | lib/server/skills-store.ts | 1 | 38 |
| app/api/skills/route.ts | 2 | 21,34 | lib/server/vault.ts | 3 | 24,35,44 |
| app/api/swarm/[runId]/route.ts | 1 | 46 | lib/settings.ts | 2 | 115,136 |
| app/api/swarm/route.ts | 1 | 61 | lib/settingsV2.ts | 4 | 26,32,214,226 |
| app/api/vm/mcp/install/route.ts | 1 | 24 | lib/storage.ts | 16 | 97,241,247,276,285,296,306,330,335,336,341,343,344,353,354,363 |
| components/CatalogBrowser.tsx | 1 | 133 | lib/swarm.ts | 9 | 394,548,549,598,686,728,898,910,911 |
| components/ComputeModeToggle.tsx | 1 | 111 | lib/verifyGate.ts | 1 | 83 |
| components/ConnectorsPanel.tsx | 1 | 97 | components/LibraryPanes.tsx | 3 | 68,85,236 |
| components/MemoryPanel.tsx | 1 | 50 | components/ProviderProfilesPanel.tsx | 5 | 122,132,149,217,226 |
| components/SkillPackRunner.tsx | 2 | 331,352 | components/TimeTravelBar.tsx | 1 | 132 |
| components/TopographicField.tsx | 1 | 148 | components/VmScreen.tsx | 1 | 246 |

**Verification (temp tree, `--directory=apps/winkit`): 15/15 PASS, exit 0**

```text
PASS patch applies (git apply --directory=apps/winkit from temp root)
PASS patch actually applied (b3: sites present, no silent skip) — b3-sites=136 expected=136
PASS tsc --noEmit clean on patched tree — 0 diagnostics
PASS test tests/ux-polish.test.mjs — tests=8 pass=8 fail=0
PASS test tests/agent-status.test.mjs — tests=3 pass=3 fail=0
PASS test tests/persistence-auth.test.mjs — tests=8 pass=8 fail=0
PASS test tests/auth-routes.test.mjs — tests=9 pass=9 fail=0
PASS test tests/campaigns.test.mjs — tests=25 pass=25 fail=0
PASS test tests/skills.test.mjs — tests=7 pass=7 fail=0
PASS test tests/swarm-verify.test.mjs — tests=15 pass=15 fail=0
PASS test tests/gauntlet.test.mjs — tests=9 pass=9 fail=0
PASS test tests/secrets.test.mjs — tests=5 pass=5 fail=0
PASS test tests/connectors-bridge.test.mjs — tests=19 pass=19 fail=0
PASS test tests/daemon-http.test.mjs — tests=6 pass=6 fail=0
TOTAL checks=15 pass=15 fail=0
```

Honest transcript note: the *first* src-verifier run showed 13/15 — `auth-routes` (2 fails) and
`secrets` (file crash) — diagnosed as **harness temp-tree incompleteness** (missing `scripts/` and
`vm/` copies those tests shell out to/import), not patch defects: both pass on the real tree and in
the fixed temp tree (above). Negative test `--no-patch` → exit 1 (apply + anti-skip FAILs).

## Merge order & exact invocations (separate patches, either order — disjoint files)

```bash
# 0) PRE-MERGE verifiers (temp trees; run BEFORE applying each patch to the real tree):
cd /Users/yaeger/Desktop/winkit/apps/winkit
node sprint/62-scripts-verify.mjs    # expect 7/7 PASS
node sprint/62-src-verify.mjs        # expect 15/15 PASS
#    (if either patch fails git apply --check below due to concurrent drift, regenerate:
#     node sprint/62-scripts-gen.mjs / node sprint/62-src-gen.mjs, then re-verify.)

# 1) SCRIPTS patch — FROM THE REPO ROOT (never the apps/winkit subdir: silent skip, exit 0):
cd /Users/yaeger/Desktop/winkit
git apply --check --directory=apps/winkit /Users/yaeger/Desktop/winkit/apps/winkit/sprint/62-batch3-scripts.patch
git apply --directory=apps/winkit /Users/yaeger/Desktop/winkit/apps/winkit/sprint/62-batch3-scripts.patch
grep -c 'logCatch("' apps/winkit/scripts/dev.mjs apps/winkit/scripts/import-provider-keys.mjs apps/winkit/scripts/seed-admin.mjs apps/winkit/scripts/supervisor.mjs
#    expect: dev 1, import-provider-keys 1, seed-admin 1, supervisor 13

# 2) SRC patch — same repo-root invocation:
git apply --check --directory=apps/winkit /Users/yaeger/Desktop/winkit/apps/winkit/sprint/62-batch3-src.patch
git apply --directory=apps/winkit /Users/yaeger/Desktop/winkit/apps/winkit/sprint/62-batch3-src.patch
grep -r "\[b3:" apps/winkit/src | wc -l    # expect 136

# 3) POST-MERGE (do NOT rerun the verify harnesses — they re-apply patches to temp copies
#    of the now-patched tree by design):
cd /Users/yaeger/Desktop/winkit/apps/winkit
for f in scripts/*.mjs; do node --check "$f" || exit 1; done
npm run typecheck
npm run lint
node sprint/27-catchaudit.mjs        # expect only documented exclusions remain (daemon 2 + scripts 4 + src 16)
npm test                             # full gate vs current baseline (source-grep tests may need expectation updates if any assert the old catch shapes)
```

Nothing was committed by Builder-62.
