# SETTLE BUILDER-126 — freeze-readiness evidence recorder

Status: **tool built; recorded against today's real tree (verdict
FREEZE-NOT-YET, 2 blockers with evidence). Fixture suite 5/5 PASS.**
Snapshot: `sprint/126-settle.json` (recorded 2026-12-16T03:39:04Z).
Read-only on the repo except that snapshot file itself (sprint lab).
Tool: `sprint/126-settle.mjs` (pure Node builtins; reuses sprint/119's
status logic by subprocess when present — hash cross-check `MATCH 119` —
else recomputes the identical excl-sprint hash algorithm inline).

## 1. What was recorded (today's tree, quoted)

```text
$ node sprint/126-settle.mjs record
settle126 recorded: …/sprint/126-settle.json
  HEAD 92498a78036bd3e5b459b5bb0d3d457e3fbd05b3 exclHash 826abb7bc2da… (MATCH 119)
  PASS a-candidate-allowlist — newest candidate 123-allowlist.json 4e9aed256166 vs landed 4e9aed256166 IDENTICAL; gate pass=true; candidates=4
  PASS b-fingerprint-v2 — fpVersion=2 duplicates=0 gateAvailable=true
  PASS c-graduation3-present — 10/10 Batch-3 (104) files present
  PASS d-regression-tests-present — daemon-drain.test.mjs=present context-regression.test.mjs=present parser-regression.test.mjs=present
  PASS e-supervisor-health-marker — daemonHealthPath/SUPERVISOR_DAEMON_HEALTH_PATH present
  PASS f-ci-pins-intact — workflow present; SHA-pinned uses=4; unpinned uses=0
  FAIL g-batch4-held — scripts/encbundle.mjs PRESENT — Batch-4 (118) landed; HELD expectation violated (needs its own settle decision)
  FAIL h-sprint-quiet-120s — 24 sprint/ file(s) written within 120s (newest apps/winkit/sprint/126-settle.mjs 9s ago)
  verdict: FREEZE-NOT-YET (quiet requires 120s with no sprint/ writes)
```

Blockers, precisely (not softened):

1. **g-batch4-held** — `scripts/encbundle.mjs` is **present** in the tree
   at record time. It was absent at my first check this session
   (`ls: No such file`) and landed mid-session (with the Batch-4/118
   batch). The held-expectation condition therefore honestly FAILs:
   Batch-4 is no longer “pending” — it needs its own settle decision
   (its catchsites are inside the 161-hit landed allowlist, gate passes,
   but nobody has declared 118 settled for freeze purposes).
2. **h-sprint-quiet-120s** — 24 sprint files written within 120 s
   (368 sprint files scanned; newest included this tool's own
   `126-settle.mjs` at 9 s — the recorder's snapshot file itself is
   excluded from the scan, the tool source is not). Parallel agents are
   actively writing sprint/ right now, including `123-*`, `121-*`,
   `122-*` artifacts. Freeze is unsafe until a genuine 120 s quiet
   window exists.

Everything else passes with evidence: newest allowlist candidate
(123, sha `4e9aed…`) is byte-identical to the landed
`scripts/catch-allowlist.json` (161 hits, HIGH 12/12 at the gate limit,
duplicates 0); fpVersion 2 active in the scanner; supervisor /health
markers present; CI workflow present with all 4 `uses:` pinned to
40-hex SHAs and zero unpinned refs.

Partition at record time: tracked-modified 5 (`package.json`,
`public/winkit.mjs`, `scripts/supervisor.mjs`, `src/lib/daemon.ts`,
`tests/live-fixes.test.mjs`), untracked-non-sprint 68 paths (graduation
batches + tests + `.github/`), sprint untracked 366 files.
Dirty excl-sprint hash `826abb7b…` (moved from 119-era `8173397c…` by
today's landings — the hash is a fingerprint, not a stable identity).

## 2. Diff (immediate, no-change expected)

```text
$ node sprint/126-settle.mjs diff --against sprint/126-settle.json
  HEAD: unchanged 92498a7
  dirty hash (excl. sprint/): unchanged
  settle flips: none
  verdict now: FREEZE-NOT-YET (quiet requires 120s with no sprint/ writes)
  exit: 0
```

Exit 0 because neither HEAD changed nor any previously-PASS condition
regressed (g/h were already FAIL in the snapshot). **Exclusion scope,
documented:** sprint/ paths are excluded from the dirty hash and from
new/resolved path diffing (covered instead by the quiet-window condition
and the sprint file count + newest-mtime evidence in the snapshot).
A sprint-only change between record and diff therefore shows as
“unchanged” in hash terms while still appearing in quiet evidence.

## 3. Fixture tests (`node --test sprint/126-settle.test.mjs` — 5/5 PASS)

1. **record→diff clean:** FREEZE-READY snapshot, immediate diff exit 0,
   hash reproducible.
2. **Tracked touch:** modifying a tracked file → hash CHANGED + path
   named in new-dirty list (no settle regression ⇒ exit 0 documented).
3. **HEAD advance:** fixture commit → `HEAD: CHANGED`, exit 1.
4. **Condition flip:** deleting the candidate allowlist → flip
   `PASS->FAIL a-candidate-allowlist (REGRESSION)`, exit 1.
5. **Quiet window:** sprint file utimed to now → NOT-YET with
   `h-sprint-quiet-120s` blocker named.

One real bug found by the fixtures: the recorder's own output file
(`126-settle.json`, written inside sprint/) tripped its own quiet check
on the next diff — the scan now excludes that exact filename
(same self-write class as sprint/119's generate outputs).

## 4. Freeze-day usage

```zsh
cd /Users/yaeger/Desktop/winkit/apps/winkit
node sprint/126-settle.mjs record                 # evidence snapshot (sprint/126-settle.json)
# ... writers pause; wait >=120s silent ...
node sprint/126-settle.mjs diff --against sprint/126-settle.json   # exit 1 = tree moved / settle regressed: re-record, do not freeze
node sprint/119-freeze.mjs status                 # settle cross-check (a/b/c/e must PASS)
node sprint/119-freeze.mjs generate               # still required: 126 records evidence, 119 builds the guarded script
sleep 130                                          # generate's own sprint writes must age out of the quiet window
node sprint/119-freeze.mjs execute --confirm-freeze
```

Recorded verdict today: **FREEZE-NOT-YET** — blockers are (g) Batch-4
landed mid-session without a settle decision and (h) no quiet window.
Neither is a tooling defect; both are the tree telling the truth.
