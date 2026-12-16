# BATCH-1 — Merge-ready logging-only patch for daemon HIGH catch sites (Builder-35)

- **Patch:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/35-batch1.patch` (591 lines, 30,154 bytes; md5 `793e0130496765ff55f0388444998b5b`)
- **Generator:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/35-batch1-gen.mjs` (276 lines) — re-runnable, regenerates the patch from a fresh audit
- **Verifier:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/35-batch1-verify.mjs` (181 lines)
- **This report:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/35-batch1.md`
- **CRITICAL SAFETY honoured:** the real `public/winkit.mjs` was **never edited** by this builder.
  Its md5 was `ea9e63356003805cf8dd6c6184939532` before generation, after generation, and after
  both verifier runs (checked each time). The patch was applied **only** inside temp copies.

## What the patch does (and does not do)

- Adds **one helper** (`logCatch`) immediately after `const VERSION = "0.2.0";` (line ~36, after all
  imports — a safe anchor verified against the file head). Function declarations hoist, so no call-site
  ordering issue exists anywhere below.
- At each of **69 sites** it inserts `logCatch("b1:<context>", e);` inside the previously empty/no-op
  handler, preserving the handler's return semantics exactly:
  `catch {}` → `catch (e) { logCatch(...); }` · `catch (e) {}` → `catch (e) { logCatch(...); }` ·
  `.catch(() => {})` → `.catch((e) => { logCatch(...); })` ·
  `.catch(() => null)` → `.catch((e) => { logCatch(...); return null; })` (null preserved!) ·
  one multi-line empty catch gets the log line on its own indented line.
- **No control-flow changes, no behaviour changes besides stderr.** All fallbacks/returns untouched.
  Patch stats: 69 site-lines removed/replaced, 70 `logCatch(` additions (69 sites + 1 definition).
- **Secret safety:** `logCatch` logs only tag + `err.code` + redacted/truncated `err.message`.
  It never receives request bodies, tokens, pairing codes, or header values (call sites pass only `e`).
  `ENOENT`/`ENOTDIR` are suppressed by design (expected first-run missing files, e.g. `sessions.json`,
  operator `token`) — suppression is logging policy only; the existing fallbacks already handled those.

```js
function logCatch(tag, err, extra = "") {
  if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return;
  const raw = String((err && err.message) || err || "").slice(0, 300);
  const msg = raw.replace(/(token|secret|password|passwd|pair|code|authorization|api[_-]?key)\b[^=\s:=]*\s*[=:]\s*\S+/gi, "$1=[redacted]");
  console.error(`[winkit:${tag}]${extra ? " " + extra : ""} ${err && err.code ? err.code + " " : ""}${msg}`);
}
```

## Selection & line-drift report

Selection = fresh `27-catchaudit` run, daemon (`public/winkit.mjs`) HIGH tier ∩ keywords
`{auth,session,pair,token,listen,spawn}` (the Batch-1 definition from 27-catchaudit.md) → **70 sites**,
minus 1 exclusion (below) = **69 patched**. Generator integrity gates: scanner parity with audit
(candidates=157, audit-daemon=157, empty=135/noop=22), every site located by (line,kind) queue,
no overlapping edits, `logCatch` call count == sites+1. Generation transcript (snapshot
`ea9e6335…`): `batch1 selected=70 keep=69 excluded=1 · edits=129 logCatch-calls=70`.

**Drift since the 27 audit is real and was handled by regenerating, not hand-adjusting:**
the daemon changed under concurrent builders during this sprint (13,647 → 13,663 lines;
md5 `1f9bb0cc…`(QA-07) → `bc3009a0…` → `ea9e6335…`(patch snapshot)).
At the `bc3009a0` snapshot, positional comparison vs the 27-audit hit sequence was
**157/157 identical (kind|context|snippet)** with shifts `{0: 7 sites, +5: 150 sites}` — zero sites
added/removed/re-kindled. The patch was generated against the later `ea9e6335` snapshot
(line-mismatch vs a fresh audit at generation time = 0). **If the tree drifts again before merge,
`git apply --check` will fail loudly and you must re-run the generator** (see merge instructions) —
never hand-edit hunks.

## Site table (69 patched sites; lines are patch-snapshot lines)

| Line | Context | Pattern |
|---:|---|---|
| 300 | load | empty-catch->logCatch |
| 306 | save | empty-catch->logCatch |
| 1390 | shot | empty-catch->logCatch |
| 1571 | readPort | empty-catch->logCatch |
| 1997 | emitWorkspace | empty-catch->logCatch |
| 2016 | allowContainerAccess | empty-catch->logCatch |
| 2017 | allowContainerAccess | empty-catch->logCatch |
| 2028 | startSecretProxy | empty-catch->logCatch |
| 2065 | writeReadOnlyFileAtomic | empty-catch->logCatch |
| 2071 | writeReadOnlyFileAtomic | empty-catch->logCatch |
| 2076 | writeReadOnlyFileAtomic | empty-catch->logCatch |
| 2086 | writeSecretProxyPort | empty-catch->logCatch |
| 2299 | feed | empty-catch->logCatch |
| 2409 | ensureDockerRunning | empty-catch->logCatch |
| 3234 | recyclePoolSlot | noop-catch(=>{})->logCatch |
| 3235 | recyclePoolSlot | empty-catch->logCatch |
| 3246 | createPoolSlot | empty-catch->logCatch |
| 3562 | checkpointEvent | empty-catch->logCatch |
| 4073 | writeVaultData | empty-catch->logCatch |
| 4089 | writeConnectorStore | empty-catch->logCatch |
| 4402 | verifyServiceConnector | noop-catch(=>null)->logCatch (returns null preserved) |
| 4679 | writeModelsSnapshot (ctx unknown) | empty-catch->logCatch |
| 4950 | pumpWorkspaceQueue (ctx unknown) | noop-catch(=>{})->logCatch |
| 4993 | stopRun | empty-catch->logCatch |
| 6354 | runBets | empty-catch->logCatch |
| 6371 | runBets | empty-catch->logCatch |
| 6393 | hypothesis | empty-catch->logCatch |
| 6583 | transition | empty-catch->logCatch |
| 6584 | transition | empty-catch->logCatch |
| 6588 | journal | empty-catch->logCatch |
| 6619 | stop | empty-catch->logCatch |
| 6743 | runBuilder | empty-catch->logCatch |
| 6782 | costUsd | empty-catch->logCatch |
| 7487 | transition | empty-catch->logCatch |
| 7493 | persist | empty-catch->logCatch |
| 7499 | journal | empty-catch->logCatch |
| 7544 | stop | empty-catch->logCatch |
| 8080 | end | empty-catch->logCatch |
| 8144 | runScoreboardCommand | noop-catch(=>{})->logCatch |
| 8391 | detectVerifyCheckCommands | empty-catch->logCatch |
| 8458 | setBadge | empty-catch->logCatch |
| 8513 | setVerifyConfig | empty-catch->logCatch |
| 8583 | onState | empty-catch(multi-line)->logCatch |
| 8985 | pumpWorkspaceQueue (ctx unknown) | noop-catch(=>{})->logCatch |
| 9011 | schedulerTick | noop-catch(=>{})->logCatch |
| 10324 | writeMeta | empty-catch->logCatch |
| 10332 | append | empty-catch->logCatch |
| 10335 | append | empty-catch->logCatch |
| 10344 | finish | empty-catch->logCatch |
| 10463 | pruneRunJournals | empty-catch->logCatch |
| 10469 | pruneRunJournals | empty-catch->logCatch |
| 12062 | aerr | empty-catch->logCatch |
| 12107 | applyCompaction | empty-catch->logCatch |
| 12197 | modelRejected | empty-catch->logCatch |
| 12209 | modelRejected | empty-catch->logCatch |
| 12255 | line | empty-catch->logCatch |
| 12570 | writeLocalPairSecret | empty-catch->logCatch |
| 12581 | cleanup | empty-catch->logCatch |
| 12627 | issuePairingCode | empty-catch->logCatch |
| 12775 | rejectUpgrade | empty-catch->logCatch |
| 13070 | finish | empty-catch->logCatch |
| 13071 | finish | empty-catch->logCatch |
| 13085 | finish | empty-catch->logCatch |
| 13120 | handlePreviewUpgrade | empty-catch->logCatch |
| 13144 | touchBoth | empty-catch->logCatch |
| 13405 | pumpWorkspaceQueue (ctx unknown) | noop-catch(=>{})->logCatch |
| 13425 | pumpWorkspaceQueue (ctx unknown) | noop-catch(=>{})->logCatch |
| 13618 | loadOperatorToken | empty-catch->logCatch |
| 13623 | loadOperatorToken | empty-catch->logCatch |

## Exclusions (with reasons)

| Site | Reason |
|---|---|
| `findOnPath` accessSync probe (L2230 in audit snapshot) | **Benign false-positive (flagged in 27-catchaudit.md):** PATH existence probing — misses are routine control flow on every lookup; logging (even ENOENT-suppressed) adds startup/KVM noise for EACCES-style hits. Deliberately left silent. |
| Inner `.on("error", () => {})` on the opener spawn inside `issuePairingCode` (same line as a patched outer catch) | Not a `.catch` shape (out of audit scope): detached browser-opener is cosmetic; async opener failure is irrelevant to pairing. Outer synchronous catch *is* patched. |
| — considered and **kept**, despite incidental keywords — | `runBets`/`transition`/`journal`/`stop` sites (kw=`token` from token-counting window): keywords are incidental, but the catches guard rollback/persist/journal/stopCycle — consequential, logging is correct. `emitWorkspace` (kw=`listen` from `listeners`): fan-out swallow hides listener crashes — kept. `shot` rmSync: stale-frame risk — kept (ENOENT suppressed anyway). |

## Verification transcript (real, this session)

Generator: `selected=70 keep=69 excluded=1 · scanner parity 157=157 · edits=129 logCatch-calls=70`.
Verifier (temp tree `tmp/public/winkit.mjs` + `tmp/shared/`, temp git repo, port **17885**,
`WINKIT_DEFER_DOCKER_START=1`, temp `WINKIT_HOME`) — **12/12 PASS, exit 0**:

```text
PASS temp-tree layout (public/winkit.mjs + shared/)
PASS patch applies (git apply in temp tree)
PASS node --check patched daemon — syntax OK
PASS import smoke (406 exports expected) — exports=406 status=0
PASS daemon /ping HTTP 200 on :17885 — status=200 winkit=true
PASS startup pairing code captured from daemon stdout — code length=32 (value not printed)
PASS probe A: wrong pairing code -> 401 — status=401
PASS probe A: wrong-code marker absent from ALL daemon output — marker occurrences=0
PASS probe B: correct pairing code -> 200 (save failure swallowed as before) — status=200 token-issued=true
PASS probe B: patched sessions.save catch logged [winkit:b1:save] — [winkit:b1:save] EACCES EACCES: permission denied, open '.../winkit-home/sessions.json.<pid>.tmp'
PASS secret-in-log: no marker/code/token in any b1: log line — b1-lines=1 leaked=none
PASS SIGTERM clean exit — exit={"code":0,"signal":null}
TOTAL checks=12 pass=12 fail=0
```

Probe mechanics (honest details): wrong-code path itself hits no patched catch (the 401 is returned
normally; the unique marker `WRONGPAIRCODE…` was verified absent from *all* daemon output).
The falsified-error probe that exercises a patched catch is **Probe B**: with `WINKIT_HOME` chmodded
`0555`, a correct pairing code (read from the daemon's own startup operator print, never printed by
the harness) returns **200 + token exactly as before**, while `sessions.save()`'s `atomicWrite` fails
`EACCES` and the new `[winkit:b1:save]` line appears. Secret check is scoped to `b1:` log lines
(the daemon's pre-existing startup print of the pairing link is operator-console output, not a
`logCatch` line, and none of marker/code/token appear in any `b1:` line).
**Negative test:** with the patch file temporarily removed, the harness exits **1** (3 FAILs:
apply, probe-B log, secret-check precondition) — integrity gating works; patch restored intact (md5 above).

## Orchestrator merge instructions

```bash
cd /Users/yaeger/Desktop/winkit/apps/winkit
# 1) PRE-MERGE verify (temp tree only — safe before applying; do NOT rerun step 3 after applying):
node sprint/35-batch1-gen.mjs          # regenerate ONLY if the daemon drifted since the snapshot above
node sprint/35-batch1-verify.mjs       # expect: 12 PASS, exit 0
# 2) APPLY to the real tree:
git apply --check sprint/35-batch1.patch   # must pass; if it fails, regenerate (step 1), never hand-edit hunks
git apply sprint/35-batch1.patch
node --check public/winkit.mjs
# 3) POST-MERGE checks (real tree):
node --input-type=module -e "const m=await import('./public/winkit.mjs'); console.log(Object.keys(m).length)"  # expect 406 (with temp WINKIT_HOME)
node sprint/20-testwatch.mjs --files tests/daemon-http.test.mjs,tests/compute.test.mjs,tests/persistence-auth.test.mjs,tests/secrets.test.mjs,tests/local-dev.test.mjs --runs 1
node sprint/27-catchaudit.mjs --json-out /tmp/post-batch1.json   # Batch-1 daemon sites should be gone (remaining daemon HIGH = Batch-2 writeFile/mkdir/secret-only sites)
npm test   # full suite gate: expect 754 pass / 0 fail / 1 env-skip (TEST_DATABASE_URL unset), as in QA-07 Run 2
```

Notes: hunks are grouped by region automatically by git diff. If a post-merge test asserts on exact
stderr, that test's expectation is the thing to update (logging-only change by design).
Nothing was committed by Builder-35.
