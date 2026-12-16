# 123 — Batch-4 catch review: 33 fingerprints classified (BATCH3 REVIEW BUILDER-123)

Review of the 33 NEW silent-catch fingerprints batch 4 (118-graduation4)
introduces at `scripts/` paths, held from landing until this review exists.
**Verdict: LOG-IT = 0, JUSTIFIED-SILENT = 33.** Every site's failure is already
surfaced through a verdict/step in the tool's own report, a verified-below
cleanup check, a race guard whose outcome is reported, or a tally whose
undercount is caught by a downstream byte/hash assert. There is nothing to
log without duplicating the report channel these drills already have.

Consequently `sprint/123-batch4review.patch` is **legitimately empty (0 bytes,
do not `git apply` it)** — an empty file is the honest deliverable, exactly as
in 111. The landing vehicle is the gate-generated candidate allowlist
(`sprint/123-allowlist.json`, fpVersion 2), to be copied over
`scripts/catch-allowlist.json` in the same step as the 118 patch. No logging
edits were invented to fill a patch, and `scripts/catch-allowlist.json` in the
real tree was not touched (md5 `7e2e15a0…` at both ends of this build).

Method: fresh temp tree (current real tree, no `sprint/`) + 118 applied →
`catchgate check --json` re-derived exactly 33 NEW (bundledrill 6,
firstbackup 3, grandrestore 6, rehearsal 11, vmboot 7; encbundle/fuzz/probes
introduce **zero**), then every site was read in context in the landed copies.

## The 33-site verdict table

Idioms: **probe** = failure becomes a handled null/verdict · **race** =
best-effort op on a possibly-exited/vanished peer, outcome reported by the
surrounding step · **verified-below** = cleanup attempt immediately followed
by an existence/state check that FAILs if it didn't work · **tally** =
report-only byte/file counting where a vanished mid-scan entry is expected.

### `scripts/bundledrill.mjs` (6)

| Site | Kind | Verdict | Reason |
|---|---|---|---|
| :374 pair-body `json().catch(() => null)` | noop | JUSTIFIED | Probe: null body → FAIL "pairing failed" detail (375). |
| :377 runs-body `json().catch(() => null)` | noop | JUSTIFIED | Probe: null → `actual=null` → FAIL detail with status (378–382). |
| :386 SIGTERM `kill` catch | empty | JUSTIFIED | Race: already-exited child; `exited` boolean drives the shutdown step (387–398). |
| :391 SIGKILL catch | empty | JUSTIFIED | Cleanup after timeout race; port-free verification follows (392–398). |
| :404 finally SIGKILL catch | empty | JUSTIFIED | Cleanup race; `original-unchanged` + `cleanup` steps verify after (407–418). |
| :414 temp `rmSync` catch | empty | JUSTIFIED | Verified-below: `existsSync` + cleanup step FAIL if still present (416–418). |

### `scripts/firstbackup.mjs` (3)

| Site | Kind | Verdict | Reason |
|---|---|---|---|
| :131 `measureHome` file `statSync` catch | empty | JUSTIFIED | Tally/race: file vanished between readdir and stat → entry skipped in plan sizing only (the real backup walk stats unguarded and fails loudly). |
| :133 `measureHome` symlink `lstatSync` catch | empty | JUSTIFIED | Tally/race: same mid-scan vanish, sizing only. |
| :239 `latestBundle` `statSync` catch (`m=0`) | empty | JUSTIFIED | Race: bundle deleted mid-scan sorts oldest; the chosen bundle is opened/hashed by the following verify steps, which fail loudly if unreadable. |

### `scripts/grandrestore.mjs` (6) — same drill idioms as bundledrill

| Site | Kind | Verdict | Reason |
|---|---|---|---|
| :545 pair-body json catch → null | noop | JUSTIFIED | Probe: FAIL detail "pairing failed" (546). |
| :548 runs-body json catch → null | noop | JUSTIFIED | Probe: `actual=null` → FAIL detail (549–553). |
| :557 SIGTERM catch | empty | JUSTIFIED | Race; `exited` drives shutdown step (558–567). |
| :562 SIGKILL catch | empty | JUSTIFIED | Cleanup race; port-free verified in step. |
| :573 finally SIGKILL catch | empty | JUSTIFIED | Cleanup race; `original-unchanged` step verifies after (576–582). |
| :585 temp `rmSync` catch | empty | JUSTIFIED | Verified-below: `removed` + cleanup step FAIL if present (587–589). |

### `scripts/rehearsal.mjs` (11)

| Site | Kind | Verdict | Reason |
|---|---|---|---|
| :97 `treeBytes` stat catch | empty | JUSTIFIED | Tally/race: vanished mid-walk → skipped in byte total (plan/report sizing). |
| :115 `planCopy` symlink lstat catch | empty | JUSTIFIED | Tally/race: plan undercounts a vanished link; the copy phase + byte assert surface real loss. |
| :122 `planCopy` file stat catch (`sz=0`) | empty | JUSTIFIED | Tally/race: same as above — plan is advisory, copy+assert is the gate. |
| :161 `copyHome` symlink catch (comment: dangling/racing link) | empty | JUSTIFIED | Race on a *live* source home; explicitly counted in the plan-vs-copy delta the rehearsal asserts. |
| :175 `chmodSync` catch (after successful copy) | empty | JUSTIFIED | Best-effort mode preservation; content already copied and size-asserted next (176). |
| :177 `copyFile` catch (comment: vanished mid-copy) | empty | JUSTIFIED | Race on live home; delta surfaces in the byte assert (per in-code comment). |
| :305 spot-check manifest parse catch | empty | JUSTIFIED | Sampling probe: unparseable manifest just yields no spot candidates; the restore itself already exit-gated at :300. |
| :354 bootCheck ping-fetch catch | empty | JUSTIFIED | Poll-loop transient (daemon starting); deadline expiry throws with log tail (:357). |
| :371 finally SIGTERM catch | empty | JUSTIFIED | Cleanup race; exit race follows (372). |
| :373 SIGKILL catch | empty | JUSTIFIED | Cleanup race; second exit race follows. |
| :516 stores-inventory parse catch | empty | JUSTIFIED | Informational phase: ok/warn comes from the subprocess exit status; parse failure → `kinds=[]` rendered as "(parsed none — see raw)" (:517). |

### `scripts/vmboot.mjs` (7)

| Site | Kind | Verdict | Reason |
|---|---|---|---|
| :340 `reader.cancel()` catch | empty | JUSTIFIED | Race/cleanup: outcome (ready/error/aborted-for-build) already decided and returned with detail (344–347). |
| :522 pair-body json catch → null | noop | JUSTIFIED | Probe: FAIL detail with status (527). |
| :595 SIGTERM catch | empty | JUSTIFIED | Race; `exited` drives shutdown step (596–606). |
| :601 SIGKILL catch | empty | JUSTIFIED | Cleanup race; port-free verified in step. |
| :623 finally SIGTERM catch | empty | JUSTIFIED | Cleanup race; inline exit-wait + SIGKILL fallback follow (624–628). |
| :628 SIGKILL catch | empty | JUSTIFIED | Last-resort cleanup; `default-untouched` step verifies container state after (635–642). |
| :645 temp `rmSync` catch | empty | JUSTIFIED | Verified-below: `removed` + cleanup step FAIL if present (647–649). |

## Pattern-smell callout (>30% silent share)

Silent-flagged catches as share of all `catch` keyword mentions in the landed
file (approximate denominator — includes mentions in comments/strings; the
scanner itself only reports silent-kind hits): **bundledrill 6/14 ≈ 43%**,
**grandrestore 6/16 ≈ 38%**, **rehearsal 11/35 ≈ 31%** cross the 30% line;
firstbackup 3/20 = 15% and vmboot 7/26 ≈ 27% do not; encbundle 0/7. The smell
is real but explained: these are drill harnesses whose reporting channel *is*
the step/verdict system, and every flagged site feeds it (see table). The
failure mode catchgate exists to prevent — a silently swallowed error with no
signal anywhere — occurs at none of the 33 sites. Future catches added to
these files should keep that property (verdict-bound) or log.

## Candidate allowlist + accounting (`sprint/123-allowlist.json`)

Regenerated in the temp tree by the gate itself (`catchgate update
--force-new`, `hits=161, new=33`) from the post-118 tree, under the current
**fpVersion 2** scheme (confirmed in `scripts/catchgate.mjs` header;
Review-102's v2 landed mid-session during the 111 build and the v1 candidate
from that era was regenerated — this candidate is v2-native, fingerprints
disjoint from any v1 artifact). Delta vs the current real
`scripts/catch-allowlist.json` (128 hits), computed by fingerprint set
difference:

- **Added: 33** — exactly the justified sites above (bundledrill 6,
  firstbackup 3, grandrestore 6, rehearsal 11, vmboot 7; encbundle 0).
- **Removed: 0** — LOG-IT = 0, so no site stopped being silent; and no
  pre-existing entry's site changed under the 118 patch.
- **Candidate:** 161 unique fingerprints / 161 hits (**duplicates = 0**),
  tiers `HIGH 12 · MEDIUM 108 · LOW 8`, fpVersion 2.
- **Stale: 0** in both generation and final verification under the v2 scheme.

## Temp transcripts (118 + candidate, fresh tree, no `sprint/`)

```
--- catchgate check (post-118, pre-candidate) ---
FAIL NEW ×33 (sites in §table) · exit 1 · hits=161
--- catchgate update --force-new (temp only) ---
update -> scripts/catch-allowlist.json hits=161 (new=33, forced)
--- with candidate allowlist copied over scripts/catch-allowlist.json ---
catchgate check --max-high 12: exit 0 · hits=161 duplicates=0 · PASS no new silent catches
--- planted-catch drill (appended empty catch to temp scripts/encbundle.mjs) ---
FAIL NEW 002f5df4… scripts/encbundle.mjs:346 [empty-catch] · exit 1   ← gate still bites
node --check landed (6 tools + 6 tests): 12/12 OK
landed tests (encbundle+firstbackup+bundledrill+grandrestore+vmboot+rehearsal):
  tests 30 · pass 30 · fail 0 · duration_ms 1856
encbundle round-trip header: tool="sprint/58" v=1 kdf=scrypt (frozen tag intact, from 118 verify)
```

## Merge choreography (ONE step, gate never red in-tree)

The 123 patch file is intentionally empty (LOG-IT = 0) — **do not
`git apply` it**. From the **repo root** (`/Users/yaeger/Desktop/winkit`;
118 paths root-relative `a/apps/winkit/...`, plain `git apply`, no
`--directory`):

```bash
git apply --check apps/winkit/sprint/118-graduation4.patch
git apply apps/winkit/sprint/118-graduation4.patch
cp apps/winkit/sprint/123-allowlist.json apps/winkit/scripts/catch-allowlist.json
cd apps/winkit && npm run catchgate        # expect exit 0, PASS (161 hits)
node --test tests/encbundle.test.mjs tests/firstbackup.test.mjs tests/bundledrill.test.mjs \
  tests/grandrestore.test.mjs tests/vmboot.test.mjs tests/rehearsal.test.mjs
```

If the baseline is regenerated again before merge (Review lane), regenerate
the candidate the same way (`catchgate update` in a post-118 tree) — the
25→33 classification above is semantics-based and survives re-fingerprinting;
only the fingerprint strings in the candidate file would change.

## Honest limits

- Classification is by reading every site in context (33/33) in the landed
  copies. At LOG-IT = 0 there is no logging edit to prove with a falsified
  probe; instead the planted-catch drill proves the detection path still
  fires post-candidate, and the 118 verification already demonstrated each
  site's surrounding verdict channel executing (full drills PASS, fixture
  drill PASS, preflight SKIP-NO-IMAGE).
- Fingerprints are context-sensitive by design (fpVersion 2 = prev/next two
  non-empty lines): any edit neighbouring a catch re-fingerprints it for the
  Review lane to absorb. This review's verdicts are about failure semantics.
- The candidate was generated against a snapshot of a concurrently moving
  tree (parallel builders are active); final verification in the generation
  tree reported stale = 0, duplicates = 0. If the tree moves again before
  merge, the regeneration fallback in Merge choreography applies.
- Real tree untouched by this build: `scripts/catch-allowlist.json`,
  `public/winkit.mjs`, and `package.json` md5s at handoff are in the builder
  report; all gate mutations happened in temp trees only.
