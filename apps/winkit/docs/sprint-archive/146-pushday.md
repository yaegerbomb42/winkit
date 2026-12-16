# PUSH DAY BUILDER-146 — triple-gated push protocol (status / plan / execute)

**Tool:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/146-pushday.mjs` (pure Node builtins; git read-only in the real repo)
**Tests:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/146-pushday.test.mjs` — **5 pass / 0 fail** (temp bare remote, stub 94/126)
**Real proof:** `status` + `plan` quoted below; `execute` refusals only (missing flag exit 2, wrong phrase exit 1).
**No real fetch/push/commit was performed.** HEAD `92498a7…`, local `origin/main` `70848f0…`, and the
(absent) `FETCH_HEAD` are byte-identical before and after every real-repo invocation in this build.

## 1. Protocol

- **status** (read-only): HEAD/branch; ahead/behind vs the **local** `origin/main` ref (never fetched here);
  `FETCH_HEAD` age with a >24h/absent staleness warning (94's caveat, operationalized — absent today);
  dirty summary with `sprint/` counted separately (today: 1 untracked `apps/winkit/sprint/` entry,
  **not** gitignored — it will not push unless committed); secret-scan + export delegation to
  `sprint/94-pushready.mjs --json` (subprocess); settle gate delegation to `sprint/126-settle.mjs diff`
  (subprocess); suite pointer (status deliberately does **not** claim suite freshness — rerun 106).
- **plan** (zero writes): exact sequence fetch → 94 → 106-cigreen → 126 diff → execute → push → watch CI,
  each with its abort point; prints the confirmation phrase for the *current* HEAD.
- **execute --confirm-push PUSH-<head7>** — the only mutating mode, triple-gated **at execution instant**,
  in order: (1) phrase equals `PUSH-<current HEAD short7>`, (2) 126 settle diff clean (exit 0),
  (3) 94 secret scan clean (0 non-test hits, verdict ≠ NO-GO). Then fetch → re-check `behind>0`
  (abort: "remote moved — rebase required, manual") → `git push origin main` (300s timeout, inherited
  output, **no retry loop**) → read-only `gh run list` if gh works, else manual Actions URL.
  Any gate failure exits **before** fetch/push and changes nothing. Tool paths are env-overridable
  (`PUSHDAY_TOOL94`/`PUSHDAY_TOOL126`) — used by tests with stubs; defaults are the sprint siblings.

Freeze-day chain integration: **126 settle record → 131 conductor execute → 146 status/plan/execute → watch CI.**
146's settle gate is a *diff* against the 126 record (no HEAD change, no PASS→FAIL flip): note the
recorded verdict today is `FREEZE-NOT-YET (quiet requires 120s…)` yet diff is **clean** — gate-clean
means "nothing regressed since freeze evidence", not "freeze conditions all pass"; the quiet window
is 131/126's concern, this gate prevents pushing over a changed tree.

## 2. Real transcripts (quoted, 2026-12-15)

```
HEAD 92498a78036bd3e5b… (main) · ahead=13 behind=0 vs origin/main (70848f0…, local ref, not fetched)
FETCH_HEAD age: ABSENT — STALE: ahead/behind may be wrong; plan fetches first
dirty: 84 entries (excl. sprint/: 83; sprint/: 1, NOT gitignored)
confirm phrase: PUSH-92498a7
94 pushready: verdict=GO-WITH-NOTES secretNonTestHits=0
126 settle diff: clean=true (headChanged=false flips=0 verdictNow=FREEZE-NOT-YET quiet-window)
execute (no flag)      -> exit 2, usage printed, nothing run
execute PUSH-DEADBEEF  -> exit 1 REFUSED (phrase) expected PUSH-92498a7 — fetch never ran (FETCH_HEAD still absent after)
```

94's export-freshness field surfaced as `null` through 146's delegating parser (94's nested shape
differs from the keys probed) — informational only; 94's own verdict/hits came through correctly.
83 non-sprint dirty entries will not push until a human commits or stashes them (plan step 0).

## 3. Test evidence (temp bare remote only)

5/5 pass: phrase derivation changes with HEAD; status ahead/behind parsing incl. stale-ref behavior
(behind stays 0 until fetch, then 1); **happy-path execute pushes to a temp bare `file://` remote and
remote `main` == local HEAD**; refusals for wrong phrase (exit 1), missing flag (exit 2), stale settle,
dirty secret scan — remote byte-identical after every refusal; behind>0 abort after fetch with remote
and local HEAD both untouched. Test temp trees cleaned by this build after the run.

## 4. Rollback guidance (explicitly NOT remote reset)

There is **no force-push / remote-reset path in this tool and there must not be one**. If a push lands
bad work: `git revert` the offending commits on main and push the revert through the same triple gate.
If CI goes red post-push: fix forward on main (CI is the gate, history is append-only by policy here).

## 5. Limits

- `execute` re-runs the 94 secret scan but **not** the test suite — plan step 3 (106) is a human-run
  precondition; consider it mandatory by protocol, not enforced by the gate.
- Ahead/behind in `status` is only as fresh as the local remote-tracking ref (FETCH_HEAD warning is the tell).
- `gh` watch is best-effort read-only; absent/unauthed gh degrades to the printed Actions URL.
- 126/94 delegation assumes sprint siblings exist at their paths; missing tools make gates fail closed
  in execute (settle/scan unavailable ⇒ not clean ⇒ refuse) — deliberate.

## 6. Verification log (this build)

- `node --check` OK (tool + test); `node --test sprint/146-pushday.test.mjs` → **5 pass / 0 fail**.
- Real `status`/`plan` quoted §2 (13 ahead at `92498a7`, FETCH_HEAD absent, 94 GO-WITH-NOTES hits=0,
  126 diff clean); refusal demos exit 2 / exit 1 with HEAD+origin+FETCH_HEAD provably unchanged.
- No real fetch/push/commit; temp bare remotes + test fixtures deleted; no edits outside `sprint/146-*`.
