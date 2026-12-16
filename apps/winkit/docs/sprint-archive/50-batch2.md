# BATCH-2 — Merge-ready logging-only patch for remaining daemon catches (Builder-50)

- **Patch:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/50-batch2.patch` (745 lines, 36,708 bytes; md5 `e94472ecdecaf2f0b926cf88e39e4d43`)
- **Generator:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/50-batch2-gen.mjs` (270 lines)
- **Verifier:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/50-batch2-verify.mjs` (207 lines)
- **This report:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/50-batch2.md`
- **Snapshot:** generated against daemon md5 `ae6b1f1b3a39853de0fe9d4ca0e8b79d`
  (13,743 lines at snapshot). The daemon is being edited concurrently by other builders —
  if `git apply --check` fails at merge time, **re-run the generator** (it re-audits fresh),
  never hand-edit hunks.
- **CRITICAL SAFETY honoured:** real `public/winkit.mjs` never edited by Builder-50 — md5
  `ae6b1f1b…` identical before/after generation and after both verifier runs.

> ⚠️ **git-apply lesson (from Batch-1, orchestrator-confirmed):** `git apply` run from a repo
> *subdir* silently skips root-relative patches **with exit 0**. Apply from the repo root with
> `git apply --directory=apps/winkit <abs patch path>`, and always prove the landing by grepping
> for `logCatch("b2:` afterwards (the verifier does exactly this anti-silent-skip check).

## What the patch does

- **Reuses Batch-1's live `logCatch` helper as-is** — generator asserts exactly one
  `function logCatch` definition exists and emits **no** new helper (calls go 70 → 157).
- At each of **87 sites** inserts `logCatch("b2:<context>", e);`, preserving return semantics
  exactly (`catch{}`→`catch(e){logCatch…}`, `.catch(()=>null)`→`…{ logCatch…; return null; }`, etc.).
  No control-flow changes; only stderr. Secret values are never passed to the helper
  (call sites pass only `e`; helper redacts message text and suppresses routine `ENOENT/ENOTDIR`).
- Patch stats: 87 site-lines replaced; 87 `b2:` additions; grouped hunks by region.

## Reconciliation: 27-audit (329) → post-Batch-1 → Batch-2

Fresh re-scan with `sprint/27-catchaudit.mjs` on the current daemon (Batch-1 applied):

| Scope | empty | noop | total | daemon tiers |
|---|---:|---:|---:|---|
| 27-audit default (pre-Batch-1) | 218 | 111 | **329** | daemon 157 (HIGH 107 / MED 50; 135e+22n) |
| **Post-Batch-1 re-scan (now)** | 158 | 103 | **261** | daemon **89** (HIGH 38 / MED 51; 75e+14n) |
| Δ explained | −60 | −8 | **−68** | Batch-1 patched 69 sites, **+1 new site** appeared since (below) |

- Scanner verification of Batch-1: its 69 patched sites are logCatch-bearing and **no longer counted**
  (re-scan daemon = 89, not 157); live helper defs=1, calls=70 before Batch-2 generation ✔.
- The +1: `scan` catch at L10499 (`journalTailInfo` tail-read) — snippet-key absent from the 27-audit
  hit set; added by concurrent orchestrator edits after the audit. Included in Batch-2.
- **Batch-2 chosen: 87** = 89 remaining − 2 exclusions. Composition: HIGH 37 + MEDIUM 50
  (matches the 27-plan's Batch-2 estimate of 87 = 37 HIGH + 50 MEDIUM, with the new `scan`
  MEDIUM site swapped for the excluded heartbeat MEDIUM site). Kinds: 73 empty-catch + 14 noop-catch.
- **Export-count drift (assignment said 406):** fresh import measures **407** exports
  (+1 `loadRunMeta`, added post-Batch-1). The verifier expects 407 and says so in its output —
  flagged here rather than silently keeping 406.

## Exclusions (2, with reasons)

| Site | Reason |
|---|---|
| `findOnPath` L2241 (`accessSync X_OK` probe) | Benign false-positive (since 27-report): PATH misses are routine control flow; excluded in Batch-1 too. |
| `touchHostHeartbeat` L9400 (`mkdir`+write `host.alive`) | Runs on a 15 s interval × workspace count: a persistent failure would spam stderr every 15 s and mask other lines; the failure already surfaces via HITL stale-lock behaviour. Deliberate silence. |

Considered-and-kept: existence/capability probes (`detectCapabilities` L1755/1763, `exists` L3920/3935,
`probeSidecar`) — kept because the helper suppresses `ENOENT/ENOTDIR`, so routine misses stay quiet
while real errors (`EACCES`, `EISDIR`, …) now log. Cleanup `rmSync/rmdirSync/unlinkSync` sites kept
for the same suppression reason.

## Site table (87 patched sites; lines are patch-snapshot lines; E=empty, N=noop)

| Line | Context | Pat | Line | Context | Pat |
|---:|---|---|---:|---|---|
| 440 | ensurePrivateDir | E | 6196 | result | E |
| 448 | ensurePrivateDir | E | 6210 | (unknown) site6210 | E |
| 593 | loadOrCreateVncPassword | E | 6220 | (unknown) site6220 | E |
| 596 | loadOrCreateVncPassword | E | 6259 | result | E |
| 598 | loadOrCreateVncPassword | E | 6292 | executePivot | E |
| 874 | run | N{} | 6298 | executePivot | E |
| 964 | refreshLargeExcludes | E | 6309 | consumeRfc | E |
| 1107 | currentFiles | E | 6342 | gateCycle | E |
| 1376 | (unknown) site1376 | E | 7162 | extractJsonObject | E |
| 1476 | a | E | 7169 | extractJsonObject | E |
| 1755 | detectCapabilities | E | 7880 | kind | E |
| 1763 | detectCapabilities | E | 8025 | runBuilder | E |
| 1781 | probeSidecar | E | 8074 | persistAutonomousSnapshot | E |
| 1880 | tickWorkspace | E | 8256 | walk | E |
| 1891 | tickWorkspace | N{} | 8318 | startAutonomous | E |
| 1914 | tick | E | 8339 | startAutonomous | N{} |
| 1941 | sweepIdle | E | 8380 | autonomousBoot | N{} |
| 2002 | thermalPoll | E | 8381 | autonomousBoot | E |
| 2520 | waitScreen | E | 9062 | tick | E |
| 2554 | directorySizeBytes | E | 9393 | recoverStaleHitlLock | E |
| 2579 | enforceWorkspaceQuota | N(null) | 9422 | hitlTakeOver | E |
| 2706 | reconcileVm | N(null) | 9429 | hitlResume | E |
| 2795 | writeGpuFallback | E | 9469 | installClaudeHooks | E |
| 3264 | createPoolSlot | N{} | 9627 | read | E |
| 3301 | adoptPoolContainers | N{} | 9668 | **contextStats** | E |
| 3315 | adoptPoolContainers | N{} | 9798 | activateLockedMcp | E |
| 3336 | poolReconcile | N{} | 9852 | installNpmInVm | E |
| 3364 | (unknown) site3364 | N{} | 9898 | resolvePypiScript | E |
| 3401 | (unknown) site3401 | N{} | 9952 | finish | E |
| 3440 | claimPoolContainer | E | 9953 | finish | E |
| 3461 | (unknown) site3461 | E | 9958 | finish | E |
| 3468 | (unknown) site3468 | E | 10031 | installMcpPlan | E |
| 3477 | poolBoot | N{} | 10499 | scan (new since 27) | E |
| 3478 | poolBoot | N{} | 10799 | imageDims | E |
| 3542 | readEnvFile | E | 11043 | applyModelCommand | E |
| 3730 | desc | E | 12782 | proxyPortFrom | E |
| 3787 | resetLibraryTask | E | | | |
| 3920 | exists | E | | | |
| 3935 | exists | E | | | |
| 4178 | listConnectors | E | | | |
| 4932 | (unknown) site4932 | E | | | |
| 4938 | (unknown) site4938 | E | | | |
| 4952 | (unknown) site4952 | E | | | |
| 6025 | load | E | | | |
| 6034 | load | E | | | |
| 6048 | recordTasteEvent | E | | | |
| 6064 | distillTaste | E | | | |
| 6080 | ensureDecisions | E | | | |
| 6090 | appendGraveyard | E | | | |
| 6115 | measure | E | | | |
| 6166 | result | E | | | |

## Verification transcript (real, this session)

Generator: `batch2 selected=89 keep=87 excluded=2 · scanner parity 89=89 (empty=75 noop=14) ·
live helper defs=1 existing-calls=70 · edits=159 logCatch-calls=157`.
Verifier (**14/14 PASS, exit 0**) — temp tree mirrors `tmp/apps/winkit/{public,shared}`,
patch applied from temp root via `git apply --directory=apps/winkit`, port 17885, temp home:

```text
PASS temp-tree layout (tmp/apps/winkit/public + shared)
PASS patch applies (git apply --directory=apps/winkit from temp root)
PASS patch actually applied (b2: sites present, no silent skip) — b2-sites=87 expected=87
PASS node --check patched daemon — syntax OK
PASS import smoke (407 exports expected) — exports=407 status=0
PASS daemon /ping HTTP 200 on :17885 — status=200 winkit=true
PASS local-pair secret present in temp home — secret length=43 (value not printed)
PASS probe A: wrong pairing code -> 401 — status=401
PASS probe A: wrong-code marker absent from ALL daemon output — marker occurrences=0
PASS probe B: local-pair exchange -> 200 + token — status=200 token-issued=true
PASS probe B: GET /contexts -> 200 despite seeded EISDIR (fallback unchanged) — status=200
PASS probe B: patched contextStats catch logged [winkit:b2:contextStats] — [winkit:b2:contextStats] EISDIR EISDIR: illegal operation on a directory, read
PASS secret-in-log: no marker/local-secret/token in any b2: log line — b2-lines=1 leaked=none
PASS SIGTERM clean exit — exit={"code":0,"signal":null}
TOTAL checks=14 pass=14 fail=0
```

Probe B mechanics: `WINKIT_MEMORY.md` seeded as a **directory** at
`$WINKIT_HOME/workspaces/default/` before spawn; local-pair exchange → token → `GET /contexts`
→ `contextStats` read fails `EISDIR`, patched catch logs, handler still returns 200. Wrong-code
marker, local-pair secret, and issued token were all grepped against `b2:` lines: zero hits.
**Negative test:** `node sprint/50-batch2-verify.mjs --no-patch` → **exit 1** (4 FAILs: apply
skipped, b2-sites=0, probe-B log absent, secret-check precondition) — integrity gating works.

## Orchestrator merge instructions

```bash
# 1) PRE-MERGE verify (temp tree only):
cd /Users/yaeger/Desktop/winkit/apps/winkit && node sprint/50-batch2-verify.mjs   # expect 14 PASS, exit 0
#    (if the daemon drifted since snapshot ae6b1f1b…, regenerate first:
#     node sprint/50-batch2-gen.mjs && node sprint/50-batch2-verify.mjs)

# 2) APPLY FROM THE REPO ROOT — never from apps/winkit (subdir apply silently skips, exit 0!):
cd /Users/yaeger/Desktop/winkit
git apply --check --directory=apps/winkit /Users/yaeger/Desktop/winkit/apps/winkit/sprint/50-batch2.patch
git apply --directory=apps/winkit /Users/yaeger/Desktop/winkit/apps/winkit/sprint/50-batch2.patch

# 3) PROVE IT LANDED (anti-silent-skip):
grep -c 'logCatch("b2:' apps/winkit/public/winkit.mjs    # expect 87
grep -c 'logCatch('     apps/winkit/public/winkit.mjs    # expect 157 (70 Batch-1 + 87 Batch-2, incl. definition)
cd apps/winkit && node --check public/winkit.mjs

# 4) POST-MERGE tests (do NOT rerun the verify harness now — the patch is already applied by design):
node sprint/20-testwatch.mjs --files tests/daemon-http.test.mjs,tests/compute.test.mjs,tests/files.test.mjs,tests/contexts-state-daemon.test.mjs,tests/pool.test.mjs --runs 1
node sprint/27-catchaudit.mjs    # daemon should now report only the 2 documented exclusions
npm test                          # full gate vs current baseline
```

Nothing was committed by Builder-50. Remaining after Batch-2 (by design): daemon 2 exclusions
above; scripts 20 + src 152 silent catches are Batches 3–4 in the 27-plan.
