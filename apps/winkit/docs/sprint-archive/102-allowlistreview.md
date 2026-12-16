# ALLOWLIST REVIEW (Builder-102) — 121 rubber-stamped hits, properly classified

- **Patch:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/102-allowlistreview.patch` (198 lines, 11,974 bytes; md5 `b70b3a31a8c02a2e0b3ebdd0ca84b3b0`) — logging-only, 18 LOG-IT sites in 9 script files
- **Candidate allowlist:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/102-allowlist.json` (765 lines; 103 entries / 102 unique fingerprints)
- **Generator / verifier:** `sprint/102-gen.mjs`, `sprint/102-verify.mjs`
- **This report:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/102-allowlistreview.md`
- **Safety:** real tree untouched by Builder-102 (md5s of all 9 patched scripts identical
  before/after; patch applied only in temp copies, temp trees deleted).

## What happened & what this fixes

After Builder-88's gate (34 fingerprints), Graduation Batch-2 (Builder-105) landed 16 more
tools into `scripts/` and the allowlist was regenerated with `update --force-new` — twice
(→79, then →121 hits) without per-site review. This review reads **every one of the current
121 hits in context**, classifies it, patches the 18 LOG-IT sites in temp-verified form, and
regenerates a justified-only candidate baseline (103 entries) whose delta vs the rubber-stamped
allowlist is fully accounted: **removed = 18 sites logged (17 unique fingerprints) + 1 pre-existing
stale fingerprint pruned; added = 0.**

Counts snapshot (verify run): scanner hits 121 (HIGH 12 · MEDIUM 101 · LOW 8);
real `scripts/catch-allowlist.json` = 122 entries / 120 unique (121 hits' fingerprints with
2 duplicate pairs + 1 stale). Candidate: 103 entries / 102 unique (HIGH 12 · MEDIUM 83 · LOW 8).

**Duplicate fingerprints (2 pairs, fingerprint weakness to note):**
`retention.mjs:139`≡`158` (manifests-readdir twins — both LOG-IT here, so the collision
self-resolves) and `retention.mjs:142`≡`161` (lone-manifest probes — both JUSTIFIED, remain
collided: one fingerprint covers two sites; deleting one twin would not stale-warn).
Cause: copy-pasted twin blocks have identical prev/catch/next lines. Fix proposal (future):
widen normalizedContext to ±2 non-empty lines each side — the twins diverge at +3 lines
(different `kind:` in the following `pushRecords` call), so ±2…3 would separate them without
invalidating unrelated fingerprints wholesale (still a full re-baseline).

**Pattern smell (>30% of a file's catches are silent-empty, approx. by substring count):**
vm-doctor 52% (11/21) · vaultaudit 56% (5/9) · retention 47% (9/19) · preflight 43% (6/14) ·
dormancy 42% (8/19) · wsbackup 42% (11/26) · stores 41% (9/22) · Workspace.tsx 67% (4/6) ·
LoadingScreen 100% (1/1) · _vm.ts 38% (3/8) · watchdog-escalation 33% (1/3).
Daemon is 4% (14/339) by contrast. Smell ≠ unjustified per-site (most below are justified
probes), but these files' authors reach for `catch {}` as a default — worth a lint conversation.

## Verdict table — all 121 sites

Legend: **LOG-IT** = patched in 102 patch (pattern noted) · **JUSTIFIED** = remains allowlisted.

### public/winkit.mjs (14) — all JUSTIFIED (reconciles with 81/88 classifications)
| Line | Verdict | Reason |
|---|---|---|
| 2250 findOnPath | JUSTIFIED | PATH existence probe; miss = continue loop by design. |
| 9484 touchHostHeartbeat | JUSTIFIED | 15 s×workspace heartbeat write; persistent failure would spam, surfaces via HITL staleness. |
| 12386 passRec dispose (empty) | JUSTIFIED | SSE teardown: cancelling an already-finished upstream body during drain/finish race. (Inner `?.catch?.()` noop is a scanner blind spot — not counted.) |
| 12404 gwRec dispose (empty + noop) | JUSTIFIED | Same teardown race on reader cancel; dispose is drain-only idempotent cleanup. |
| 12548 stRec dispose (empty + noop) | JUSTIFIED | Same as gwRec. |
| 12783–12790 cleanup ×5 | JUSTIFIED | Shutdown drain: dead-client write/end races + sock.end + 100 ms reap loop; `clear()` unconditional, 5 s force-exit bounds. (Batch-1/81 classification stands.) |
| 5089 daemonHealthSnapshot | JUSTIFIED | Best-effort pool probe with pre-declared `{status:"unknown"}` default. |
| 5094 daemonHealthSnapshot | JUSTIFIED | `readdir(RUNS_DIR)` with `[]` default; snapshot is itself diagnostic surface (borderline, documented in 88). |

### scripts/supervisor.mjs (9) — all JUSTIFIED
| Line | Verdict | Reason |
|---|---|---|
| 522 write | JUSTIFIED | Guards the failure-report `stderr`/file write itself — self-referential logger guard. |
| 905 checkUrl | JUSTIFIED | `res.body.cancel()` on **every** health probe; routine consume-cleanup churn. |
| 930 done | JUSTIFIED | `new URL(url)` parse; failure keeps raw url, fetch below reports failure verdict. |
| 933 done | JUSTIFIED | Ping-fallback body discard; verdict from status. |
| 941 done | JUSTIFIED | `res.text()` failure → empty text → explicit malformed/failure verdict below. |
| 943 done | JUSTIFIED | `JSON.parse` failure → `body=null` → explicit malformed-payload verdict below. |
| 1032 watchdogTick | JUSTIFIED | Token-file read; emptiness immediately logs one-time warn via `this.log` (next lines). |
| 1337 onSignal | JUSTIFIED | `uncaughtException` handler's own stderr-write guard — last-resort reporter. |
| 1344 onSignal | JUSTIFIED | `unhandledRejection` handler's own stderr-write guard — same. |

### scripts/preflight.mjs (6) — 1 LOG-IT
| Line | Verdict | Reason / pattern |
|---|---|---|
| 54 engines read | JUSTIFIED | Failure converts to `node.engines` WARN row (detail conflates unreadable with unpinned — visible, advisory). |
| **84 syntax enumerate** | **LOG-IT → patched** | `readdirSync(scripts/)` failure silently shrinks syntax-check coverage while row claims daemon+scripts checked. Pattern: preflight `add("syntax.enumerate", "WARN", …)` row. |
| 113 finally rmSync | JUSTIFIED | Temp-home cleanup in `finally`; leftover litter only. |
| 177 statSync(HOME) | JUSTIFIED | Probe whose null result drives the very next explicit FAIL/WARN rows. |
| 214 dirSizeBytes walk | JUSTIFIED | Per-entry race (vanished mid-walk) in advisory size accounting. |
| 225 backup search readdir | JUSTIFIED | Failure → `backupName=null` → explicit WARN row when oversized. |

### scripts/retention.mjs (9) — 3 LOG-IT
| Line | Verdict | Reason / pattern |
|---|---|---|
| **64 dirBytes readdir** | **LOG-IT → patched** | Unreadable subdir silently undercounts bytes used for retention reporting. Pattern: non-ENOENT `console.error("[retention] unreadable dir skipped…")`. |
| 102 readManifestRecord lstat | JUSTIFIED | Metadata fallback for `takenAt`; parse problems already reported via `problem`. |
| **139 manifests readdir (ws42)** | **LOG-IT → patched** | Unreadable manifests dir → zero records silently (retention thinks no backups exist). Non-ENOENT console.error. (Fingerprint twin of :158.) |
| 142 lone-manifest lstat | JUSTIFIED | Existence probe for the legacy fallback layout; missing is the normal case. (Twin of :161.) |
| **158 manifests readdir (vmhome78)** | **LOG-IT → patched** | Same as :139 for vmhome stores. |
| 161 lone-manifest lstat | JUSTIFIED | Same probe as :142. |
| 369 verifyKeptRecord lstat | JUSTIFIED | Null stat immediately becomes `blob missing/not-regular` error entry. |
| 379 verifyKeptRecord lstat | JUSTIFIED | Null stat becomes `snapshot file missing` error entry. |
| 389 verifyKeptRecord lstat | JUSTIFIED | Null stat becomes `archived file missing` error entry. |

### scripts/stores.mjs (9) — 5 LOG-IT
| Line | Verdict | Reason / pattern |
|---|---|---|
| **46 walkStats readdir** | **LOG-IT → patched** | Unreadable subdir silently omitted from the inventory report (the tool's product). Non-ENOENT console.error. |
| 129 lstat topFiles | JUSTIFIED | Readdir-then-stat race on a vanished file; size defaults 0 in stats only. |
| **133 discoverStateHome outer readdir** | **LOG-IT → patched** | Whole-home listing failure → empty subdir inventory in the report, no signal. Non-ENOENT console.error. |
| **221 _blobs readdir** | **LOG-IT → patched** | Blob inventory silently empty (retention accounting blind). Non-ENOENT console.error (missing `_blobs` is routine → ENOENT stays quiet). |
| 223 blob lstat (in loop) | JUSTIFIED | Mid-scan deletion race; persistent unreadability surfaces at :221 first. |
| **232 manifests readdir** | **LOG-IT → patched** | Same manifests-blindness as retention:139. Non-ENOENT console.error. |
| **241 lone-manifest probe (lstat+parse)** | **LOG-IT → patched** | Corrupt lone manifest (parse throw) hidden entirely. Non-ENOENT console.error naming the file. |
| 341 finally closeSync | JUSTIFIED | FD cleanup in `finally`; close races are benign. |
| 376 lstat in discoverWkenc | JUSTIFIED | Vanished-file race; header already parsed, stat is display metadata. |

### scripts/vm-doctor.mjs (11) — 1 LOG-IT
| Line | Verdict | Reason / pattern |
|---|---|---|
| 99 httpProbe JSON.parse | JUSTIFIED | Best-effort body enrichment; raw `text` (300 ch) is retained in the result. |
| 144 listVmContainers parse | JUSTIFIED | Comment-documented per-line skip of unparseable docker output; other lines still listed. |
| 192 checkDir lstat | JUSTIFIED | Null stat becomes explicit `warn/missing` row. |
| 215 findDaemonSource existsSync | JUSTIFIED | Existence probe (existsSync does not throw); null result is reported by caller row. |
| **224 claudeHintRow readFileSync** | **LOG-IT → patched** | Daemon source unreadable → hint row falsely concludes "not installed". Pattern: `console.error("[vm-doctor] claudeHintRow: daemon source unreadable: …")`. |
| 327 legacy workspace existsSync | JUSTIFIED | Dead guard around a non-throwing probe; absence of the row = legacy dir absent, correct. |
| 340 collectStatus httpProbe catch | JUSTIFIED | `httpProbe` already converts fetch failures to `{ok:false,error}`; this outer catch is a dead second layer. |
| 347 runs statSync (loop) | JUSTIFIED | Per-file vanish race during newest-run scan. |
| 348 runs readdir | JUSTIFIED | Failure leaves `runCount=null` — honest unknown in the status object. |
| 390 scanStaleCandidates HOME readdir | JUSTIFIED | Adjunct heal-plan scan; HOME state itself is already reported by `checkDir` rows. |
| 438 heal-plan statSync age | JUSTIFIED | Per-file vanish race in a scan-then-stat sequence. |

### scripts/watchdog.mjs (4) — all JUSTIFIED
| Line | Verdict | Reason |
|---|---|---|
| 258 small-file read/parse | JUSTIFIED | Layered fallback: parse failure degrades to mtime-based event time below. |
| 272 tail-window read | JUSTIFIED | Failure falls through to the full-read fallback (comment-documented). |
| 279 full-read fallback | JUSTIFIED | Final fallback sets `lastEventMs` from file mtime — stall detection survives, source is labelled `ndjson-mtime`. |
| 534 defaultLogger | JUSTIFIED | The logger's own stderr-write guard — self-referential (supervisor:522 pattern). |

### scripts/watchdog-escalation.mjs (1 current hit) — LOG-IT
| Line | Verdict | Reason / pattern |
|---|---|---|
| **248 emit onEvent** | **LOG-IT → patched** | Subscriber throw swallowed entirely (Batch-1 logged the isomorphic daemon fan-out). Pattern: file's own `this.config.logger("onEvent subscriber failed: …")`. |

(Plus 1 **stale** allowlist fingerprint, ctx `maybeWebhook` — the orchestrator's hand-logged
body-cancel site; pruned by the candidate baseline, counted in the delta below.)

### scripts/dormancy.mjs (8) — 4 LOG-IT
| Line | Verdict | Reason / pattern |
|---|---|---|
| **123 meta parse (bump)** | **LOG-IT → patched** | Corrupt `.meta.json` silently unmaps run→workspace (dormancy classification input). `console.error("[dormancy] unreadable run meta …")`. |
| **165 home readdir (push)** | **LOG-IT → patched** | Home listing failure → admin-pattern discovery silently empty. console.error naming home. |
| **179 visit parse** | **LOG-IT → patched** | Unreadable/corrupt candidate JSON silently contributes no admin patterns. console.error naming the file. |
| **193 workspaces readdir** | **LOG-IT → patched** | Workspaces root unreadable → dormancy plan silently empty. console.error naming root. |
| 205 legacy lstat probe | JUSTIFIED | Existence probe for the legacy default dir; missing is the normal case. |
| 360 applyPlan prior manifest | JUSTIFIED | Idempotence probe: corrupt/absent prior manifest → safe re-copy (copy-only apply, never deletes). |
| 381 applyPlan lstat src | JUSTIFIED | Null stat becomes explicit `MISMATCH-SOURCE` status. |
| 386 applyPlan dest hash | JUSTIFIED | Hash failure → `destOk=false` → re-copy path converts it. |

### scripts/journal-tail.mjs (2) — all JUSTIFIED
| 225 restartWatcher | JUSTIFIED | `watcher.close()` guard, comment-documented "already gone"; watcher nulled unconditionally after. |
| 280 stop | JUSTIFIED | Same close-guard in `stop()`; `resolveStopped()` proceeds regardless. |

### scripts/journal.mjs (1) — JUSTIFIED
| 95 errorMessage stringify | JUSTIFIED | Circular-object stringify failure falls through to type-based message ("fall through" comment). |

### scripts/pagesguard.mjs (3) — all JUSTIFIED
| 122 trackedNext stat | JUSTIFIED | Advisory byte total only; missing referenced assets FAIL elsewhere in the same audit. |
| 138 newestSrc stat | JUSTIFIED | Freshness mtime scan; a vanished tracked src in a fresh checkout cannot occur, and freshness is WARN-level. |
| 146 newestExport stat | JUSTIFIED | Same freshness scan on the export side; referenced-missing is a hard FAIL elsewhere. |

### scripts/restore.mjs (2) — all JUSTIFIED
| 144 lstat | JUSTIFIED | Null stat becomes explicit `bad("MISSING", …)` verification error. |
| 181 target lstat | JUSTIFIED | Target-guard probe; nonexistent target is the expected path (`tst` null proceeds). |

### scripts/testwatch.mjs (2) — 1 LOG-IT
| Line | Verdict | Reason / pattern |
|---|---|---|
| 95 loaderFromPackage | JUSTIFIED | Documented "fall through: no loader" — downstream test failures surface normally. |
| **223 finish timeout kill** | **LOG-IT → patched** | SIGKILL failure after timeout is invisible (hung child looks like a slow test). Pattern: `console.error("testwatch: timeout SIGKILL failed: …")` (file's existing prefix idiom; Batch-1 logged the isomorphic daemon timer). |

### scripts/vaultaudit.mjs (5) — all JUSTIFIED
| 84 classifyVaultKeyFormat | JUSTIFIED | Dead guard — `Buffer.from(s,"base64")` does not throw; fallback returns `"invalid"`. |
| 138 ping poll | JUSTIFIED | Connection-refused is the expected state while the probe daemon boots (retry loop). |
| 143 stop SIGTERM | JUSTIFIED | Guarded by `exited || exitCode !== null` check first; kill race then escalates to SIGKILL below. |
| 146 stop SIGKILL | JUSTIFIED | Same race after the bounded wait; probe verdict already computed from rows. |
| 261 finally rmSync temp homes | JUSTIFIED | Temp cleanup in `finally`; leftover litter only, verdict already recorded. |

### scripts/vmhome.mjs (8) — 1 LOG-IT
| Line | Verdict | Reason / pattern |
|---|---|---|
| 108 treeBytes size add | JUSTIFIED | Dead guard: `st.size` property access on an already-lstat'ed stat cannot throw. |
| 168 symlink lstat | JUSTIFIED | Vanish race; size defaults 0 in advisory breakdown. |
| 185 child symlink lstat | JUSTIFIED | Same race in depth-2 breakdown. |
| 186 child file statSync | JUSTIFIED | Same race; entry defaults 0 bytes. |
| 187 child countFilesShallow | JUSTIFIED | Same race; count defaults 0. |
| 318 exclude statSync | JUSTIFIED | Same race in excluded-size accounting. |
| 347 staging rm noop | JUSTIFIED | Cleanup before torn-file retry; retry overwrites staging from a fresh hash. |
| **501 doRestore chmod** | **LOG-IT → patched** | Restored file mode silently wrong (content still hash-verifies — permissions are the invisible part). Pattern: file's own `failures.push({rel, error: "chmod failed: …"})`. |

### scripts/wsbackup.mjs (11) — 1 LOG-IT
| Line | Verdict | Reason / pattern |
|---|---|---|
| 125 manifests readdir | JUSTIFIED | Missing `manifests/` dir is the normal legacy layout (fallback probe next). |
| 129 legacy lstat | JUSTIFIED | Existence probe returning the legacy path or []. |
| 173 putBlob blob-exists lstat | JUSTIFIED | Existence probe driving the dedupe fast-path. |
| 181 putBlob tmp unlink (noop) | JUSTIFIED | Cleanup before hash-mismatch retry; same tmp path is overwritten next attempt. |
| 186 putBlob tmp unlink (noop, EEXIST branch) | JUSTIFIED | Cleanup before returning the existing blob record. |
| 191 putBlob tmp unlink (noop, catch) | JUSTIFIED | Cleanup before retry; final attempt rethrows the real error. |
| 323 verify blob lstat | JUSTIFIED | Null becomes explicit `MISSING-BLOB` verification error. |
| 335 restore target lstat | JUSTIFIED | Target-guard probe; nonexistent is the expected path. |
| 407 doVerify blob lstat | JUSTIFIED | Null becomes explicit `missing[]` entry. |
| 419 doVerify blobs readdir | JUSTIFIED | Empty names → no orphans reported, but every referenced blob is already checked above (missing fires per-blob). |
| **448 doGc blobs readdir** | **LOG-IT → patched** | GC silently plans zero deletions when `_blobs` is unreadable — a no-op GC masquerading as "nothing to collect". Pattern: `console.error("[wsbackup] _blobs dir unreadable (GC plan empty): …")`. |

### src/ (16) — all JUSTIFIED (Batch-3 exclusions, re-read and re-confirmed unchanged)
`_vm.ts` 85/128/146 transport-detection fallbacks (3) · `daemon.ts` 186/253/307/346 link/poll probes
whose failures are returned as values driving UI state (4) · `auth.ts` 304 cookie-decode log-spam
guard (1) · `CatalogBrowser` 58 disposable cache (1) · `ConnectorsPanel` 114 clipboard fallback (1) ·
`LoadingScreen` 265 font preload (1) · `ProviderProfilesPanel` 108 8 s poll (1) ·
`Workspace.tsx` 319/336/344/357 localStorage probes (4). Zero LOG-IT in src.

Zero-hit graduated tools (clean, no silent catches): `service.mjs`, `claudeready.mjs`,
`pushready.mjs`, `streaminventory.mjs`, `journalaudit.mjs`, `journalgrep.mjs`, `journalstats.mjs`.

**Totals: LOG-IT 18** (preflight 1, retention 3, stores 5, vm-doctor 1, escalation 1,
dormancy 4, testwatch 1, vmhome 1, wsbackup 1) · **JUSTIFIED 103**.

## Patch summary (102-allowlistreview.patch, 18 sites, 9 files)

Logging-only, return semantics preserved:
- `preflight.mjs:84` — `add("syntax.enumerate","WARN",…)` row (file's own idiom).
- `retention.mjs:64,139,158` + `stores.mjs:46,133,221,232,241` + `dormancy.mjs:123,165,179,193`
  + `wsbackup.mjs:448` — `console.error("[<tool>] … (<code>)")`, discovery sites gated on
  `e.code !== "ENOENT"` (missing dir/file is the designed-for probe outcome there; real
  errors like EACCES/EISDIR now surface). Dormancy/run-meta sites log unconditionally
  (a listed file that cannot be read is never the expected case).
- `vm-doctor.mjs:224` — stderr line naming the unreadable daemon source.
- `watchdog-escalation.mjs:248` — `this.config.logger("onEvent subscriber failed: …")` (file idiom).
- `testwatch.mjs:223` — `console.error("testwatch: timeout SIGKILL failed: …")`.
- `vmhome.mjs:501` — `failures.push({rel, error:"chmod failed: …"})` (file's verification idiom).

## Baseline delta: 79-era allowlist → candidate (sprint/102-allowlist.json)

Current real `scripts/catch-allowlist.json` (122 entries / 120 unique) → candidate
**103 entries / 102 unique**: removed **18 unique fingerprints** = 17 from the 18 patched
LOG-IT sites (retention :139/:158 share one fingerprint — the documented twin collision)
+ 1 pre-existing stale (escalation `maybeWebhook`, hand-logged by the orchestrator);
**added = 0**. Verified mechanically in temp (see transcript): pre/post scan delta
121 → 103 hits with exactly the 18 LOG-IT tuples removed; gate `update` (no `--force-new`)
regenerated the candidate; fingerprint-set diff printed and asserted in the harness.

## Verification transcript (temp tree, quoted)

```text
pre-patch hits=121
PASS patch applies (plain git apply from temp root)
PASS node --check every patched script (9 files)
PASS scan delta: removed sites == 18 logged sites — pre=121 post=103 removed=18
PASS landed gate check vs OLD allowlist PASSes (patched sites = stale only)
PASS probe: stores _blobs EACCES logs new [stores] line, exit unchanged (0)
    → [stores] _blobs dir unreadable: …/probe-dest/_blobs (EACCES)
PASS probe: no secret-shaped values in probe output — grep clean
PASS test tests/retention.test.mjs — tests=4 pass=4 fail=0
PASS test tests/stores.test.mjs — tests=5 pass=5 fail=0
PASS test tests/watchdog.test.mjs — tests=10 pass=10 fail=0
PASS gate update (no --force-new) succeeds post-patch — hits=103 (new=0)
PASS candidate allowlist diff — removedByPatch(unique)=17 addedVsReal=0
    removedVsReal(unique)=18 preExistingStale=1
TOTAL checks=12 pass=12 fail=0
```

(Note: the first verifier run failed its own diff assertion — removed-vs-real 18 ≠
removed-by-patch 17 — which is how the pre-existing stale fingerprint was detected and
accounted; the assertion now encodes `removedVsReal == removedByPatch + preExistingStale`.)

## Merge instructions (order matters — ONE orchestrator step, two moves)

```bash
# From the repo root, plain git apply (paths are a/apps/winkit/... — NO --directory):
cd /Users/yaeger/Desktop/winkit
git apply --check /Users/yaeger/Desktop/winkit/apps/winkit/sprint/102-allowlistreview.patch
git apply /Users/yaeger/Desktop/winkit/apps/winkit/sprint/102-allowlistreview.patch
cp /Users/yaeger/Desktop/winkit/apps/winkit/sprint/102-allowlist.json apps/winkit/scripts/catch-allowlist.json
# Prove it:
grep -c 'syntax.enumerate' apps/winkit/scripts/preflight.mjs   # 1
cd apps/winkit && npm run catchgate                            # PASS, hits=103
```

If `--check` fails on concurrent drift, regenerate the patch from `sprint/102-gen.mjs`
site list (re-verify line anchors) — never hand-edit hunks, and never re-run
`update --force-new` to make a drift failure disappear.

## Process fix (the actual lesson of this remediation)

`catchgate update --force-new` rubber-stamped 41 faults at Graduation-93 and again at
Batch-2 landing (79→121). **Banned in CI and docs going forward:** `update` without
`--force-new` is the only sanctioned regeneration path (it refuses when new fingerprints
appear); `--force-new` requires a linked per-site review table (this file is the template:
every new hit classified with a code-context reason *before* the baseline moves).
CI should run only `check --max-high 12` (see 88/95 reports for threshold rationale);
any PR that regenerates the allowlist must include the classification of every added
fingerprint in its description.

Nothing was committed by Builder-102.
