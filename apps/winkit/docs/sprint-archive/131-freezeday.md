# FREEZE CONDUCTOR BUILDER-131 — freeze-day execution protocol

Status: **conductor built; fixture-proven (5/5); real-repo `status` +
`generate` + `await-quiet` (timeout) + `execute --dry-run` all exercised
read-only. NO execute in the real repo, no commits** (HEAD `92498a7…` and
excl-sprint hash `3b680a48…` verified identical before/after every real
run below; only sprint/131-* lab files written, which the hash excludes).
Tool: `sprint/131-freezeday.mjs` (~270 lines, pure Node builtins).
Delegation (documented choice): sprint/126-settle + sprint/119-freeze are
**subprocess CLIs** (both run their CLI on import and export nothing —
same caveat as sprint/37); the conductor shells to them and recomputes
the excl-sprint hash itself with the identical algorithm (cross-checked
against 119's embedded constant at generation).

## 1. Protocol timeline (freeze day)

```text
pause agents (no sprint/ writes) ─► 131 status ─► 131 generate ─► wait ≥120s quiet
  ─► 131 execute --confirm-freeze ─► post-verify (in execute) ─► 94 pushready ─► human push decision
```

| Step | Command | Gate semantics |
|---|---|---|
| status | `node sprint/131-freezeday.mjs status` | 126 record present + HEAD matches record + 126 diff clean + quiet **now** + 119-wrapper fingerprint current. Exit 1 unless all PASS. |
| generate | `node sprint/131-freezeday.mjs generate` | Delegates to 119 generate (copy-adapts the 113 engine, never edits 113 files). Conductor then re-hashes excl-sprint: mismatch → generated wrapper+core deleted, **exit 3** `tree moved during generation — retry when quiet`. |
| await-quiet | `node sprint/131-freezeday.mjs await-quiet [--quiet-sec 120] [--poll-sec 10] [--timeout-sec 600]` | Polls sprint/ every 10 s; any newly created/touched/deleted sprint file resets the timer **and is named** (tells the orchestrator which agent is still active). Timeout → **exit 4** listing still-active files. |
| execute | `node sprint/131-freezeday.mjs execute --confirm-freeze [--script <path>]` | Live gates at the execution instant: 126 settle-diff exit 0 + quiet ≥120 s verified now + wrapper fingerprint (HEAD + excl-sprint hash) matches + HEAD == script base. Any fail → abort **before** running anything (exit 2). Then bash the generated script (inherited stdio, 900 s), then post-verify (new commits listed, daemon `--check`, catchgate, typecheck, supervisor+drain+context+parser+ux-polish subset, non-sprint status). Prints `FREEZE COMPLETE` + the sprint/94 pointer. Never uploads — no remote-send strings exist in tool or generated scripts (grep-asserted). |
| dry-run | `node sprint/131-freezeday.mjs execute --dry-run [--script <path>]` | Same live gates printed PASS/FAIL + the exact `WOULD RUN` command; zero mutations (hash asserted in tests). |

Self-quiet nuance (proven live, §2): `generate` writes sprint/119-* files,
which themselves trip the 120 s window — so execute must run ≥120 s after
generate with no other sprint writes. That's protocol, not a bug.

## 2. Real-repo runs (quoted, read-only except sprint/131-*)

```text
$ node sprint/131-freezeday.mjs status        # exit 1
  PASS 126 record present — recordedAt=2026-12-16T03:39:04.921Z head=92498a7
  PASS HEAD matches record — 92498a7 vs current 92498a7
  PASS 126 diff clean (no regression) — exit: 0
  FAIL sprint quiet now — 1 file(s) written within 120s (newest sprint/131-freezeday.test.mjs)
  FAIL 119 wrapper present + fingerprint current — hash=8173397c… vs current 3b680a48… STALE — regenerate
  verdict: FREEZE-NOT-YET

$ node sprint/131-freezeday.mjs await-quiet --timeout-sec 20 --poll-sec 5   # exit 4
  waiting… newest sprint write apps/winkit/sprint/131-freezeday.test.mjs (13s ago) …
freezeday131: STILL ACTIVE after 20s — still-active writer file(s): apps/winkit/sprint/131-freezeday.test.mjs

$ node sprint/131-freezeday.mjs generate        # exit 0
freeze119 generated: …/sprint/119-commits.sh
  frozen: HEAD=92498a7… exclSprintHash=3b680a48d18f…
freezeday131 generate OK — fingerprint stable (3b680a48d18f)

$ node sprint/131-freezeday.mjs execute --dry-run   # exit 2 (gate abort, zero mutations)
  PASS settle-diff-clean
  FAIL sprint-quiet — 4 file(s) within 120s (newest apps/winkit/sprint/119-commits.sh)
  PASS fingerprint-match — script head=92498a7 hash=3b680a48d18f vs current … MATCH
freezeday131: ABORT before executing script — gate failure(s) above. No commits made by conductor.
```

HEAD (`92498a7…`) and excl-sprint hash (`3b680a48…`) identical before and
after all four runs. Note the await-quiet evidence: during the 20 s real
window the only sprint writer was this assignment's own test file —
parallel agents had gone quiet on sprint/ by then; the earlier `status`
run (minutes before) had shown wrapper staleness from the intervening
landings, which `generate` then refreshed.

## 3. Fixture tests (`node --test sprint/131-freezeday.test.mjs` — 5/5 PASS)

Temp git repos with a mini stack + fake sprint dir (real 126/119 tools
copied in, stub catchgate, injected `--script` mini-stack):

1. **await-quiet reset:** mid-wait sprint write detected, named
   (`active-writer.mjs … RESET`), quiet then reached → exit 0.
2. **Concurrent-touch generate:** stray non-sprint file lands during the
   stub engine's sleep → exit **3**, generated wrapper+core deleted.
3. **Execute refusals:** no `--confirm-freeze` (exit 2), stale fingerprint
   (exit 2), not-quiet (exit 2) — HEAD unchanged after each.
4. **Execute happy path:** settle aged quiet + fingerprint embedded via
   the conductor's own `hash` mode → wrapper asserts, 2 mini commits land,
   post-verify `FREEZE COMPLETE` equivalent (asserted in test).
5. **Dry-run zero mutation:** gates printed, `WOULD RUN` named, HEAD +
   excl-sprint hash + script bytes all unchanged.

Two test-harness bugs were found and fixed en route (lost `close`-event
races in async spawn tests; fixture missing the 119 tool the wrapper
invokes) — the conductor code itself needed one fix: `execute` now runs
the generated script with **inherited stdio** as specified (it previously
captured output, hiding mid-script failures).

## 4. Freeze-day operator checklist

```zsh
cd /Users/yaeger/Desktop/winkit/apps/winkit
# 0. Pause parallel sprint writers (all builders). Nothing to script — this is the human step.
node sprint/126-settle.mjs record            # fresh evidence snapshot (if older than the pause, re-record)
node sprint/131-freezeday.mjs status         # expect: record/diff PASS; quiet may FAIL → proceed to await-quiet
node sprint/131-freezeday.mjs generate       # exit 3 = tree moved mid-generation; retry when quiet
node sprint/131-freezeday.mjs await-quiet    # exit 4 names still-active writers — go tell them to stop
node sprint/131-freezeday.mjs execute --confirm-freeze
node sprint/94-pushready.mjs                 # refreshed readiness; push stays a separate human act
```

**Rollback (freeze executed, regret):** commits are local and unpushed —
`git reset --soft 92498a7…` (the pre-freeze HEAD recorded in the generated
wrapper's `EXPECTED_HEAD`) undoes the whole stack preserving worktree
content; then regenerate. Never force-push.

**Limits:** offline only (upstream state ≤ local refs, sprint/94 caveat);
porcelain-hash guard cannot see content-only edits to already-dirty files
(settle + staged-set asserts are the backstop); quiet window is
mtime-based (a coordination signal, not a lock); `await-quiet`'s
newest-file tracking assumes wall-clock mtimes are honest.
