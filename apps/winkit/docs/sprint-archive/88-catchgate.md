# CATCHATE (Builder-88) — silent-catch allowlist gate

- **Gate:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/88-catchgate.mjs` (170 lines, pure Node builtins)
- **Allowlist:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/88-allowlist.json` (268 lines, 34 fingerprints)
- **Tests:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/88-catchgate.test.mjs` (135 lines, node:test, 5 tests)
- **This report:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/88-catchgate.md`
- No source files edited by Builder-88 (daemon md5 `a8516787…` stable across baseline+checks;
  the tree is being edited concurrently by other builders — see drift note).

## Scanner integration (documented choice)

`27-catchaudit.mjs` is CLI-only (its sole export is `VERSION`; `main()` runs on import), so the
gate **subprocesses** it: `node sprint/27-catchaudit.mjs --json --root <root>` and parses stdout.
`--root` (added in Builder-27) makes the same gate work on temp fixture trees and the real tree.

## Fingerprint design (precise)

For each scanner hit, read-only extraction from the source file at the hit location:

```
normalizedContext = collapseWhitespace(prevNonEmptyLine + "\n" + catchLine + "\n" + nextNonEmptyLine)
fingerprint       = sha256(fileRelPath + "|" + kind + "|" + normalizedContext)   (hex)
```

- `prev/next` = nearest non-empty lines around the catch line; whitespace (incl. newlines) collapsed.
- Blank-line insertions anywhere above/below therefore **cannot** change a fingerprint
  (proven by test). Editing the catch's immediate neighbourhood, moving it to a different
  preceding/following statement, or changing its kind **does** (intended — that's a new site).
- Scanner `tier/context/snippet` are carried into the allowlist for humans
  (`{fingerprint,file,kind,tier,contextLabel}`) but are **not** in the hash (tier is heuristic
  and may be retuned without invalidating identities).

**Collision quantification (current tree): 0 duplicate fingerprints among 34 hits.**
Near-collisions that the prev/next context resolves: the two `gwRec` dispose hits and two
`stRec` hits (same line, empty+noop kinds — separated by `kind`); the two `(top-level/unknown)`
Workspace catches (separated by differing prev/next `localStorage` lines); five `cleanup`
daemon sites (separated by differing catch-line content). Residual collision risk is confined
to genuinely identical neighbouring code (e.g. copy-pasted `catch {}` after identical lines in
the same file+kind) — there are none today; if one appears, baseline counts it once in the
allowlist while `check` still reports it as one fingerprint covering two sites (documented limit).

**Inherited scanner limits (gate inherits them):** regex+brace-matching, no AST. Known blind
spot found during classification: optional-chain noop handlers (`r.body?.cancel()?.catch?.(() => {})`
at the passRec dispose, daemon ~L12375) evade the scanner's `.catch(` shape — the *outer* empty
catch there is fingerprinted, the inner optional noop is not seen by either tool.

## Reconciliation: 81-classification (26) → today (34)

Fresh scans during this session read 29 → 32 → 34 hits as concurrent SSE/token/fuzz/health
patches landed mid-session (one scan even raced a partial write of `_vm.ts`); the baseline
below was frozen in a stable window (daemon md5 `a8516787…` unchanged across baseline+checks,
two consecutive full scans identical at 34).

| Area | Builder-81 | Today | Δ |
|---|---:|---:|---|
| daemon `public/winkit.mjs` | 6 (HIGH 6) | **14 (HIGH 12, MEDIUM 2)** | +8 |
| `scripts/supervisor.mjs` | 4 | 4 | 0 |
| `src/**` | 16 | 16 | 0 |
| **Total** | **26** | **34** | **+8, all daemon** |

The +8 daemon sites (read + classified here; all JUSTIFIED-SILENT, now allowlisted):
- **SSE dispose-cancel family (5):** `passRec` outer empty catch, `gwRec` empty+noop pair,
  `stRec` empty+noop pair — `dispose()` cancelling already-finished upstream bodies/readers
  during drain/finish races; same race-tolerant teardown justification as the 81 cleanup sites.
- **`sock.end()` in shutdown drain (+1 cleanup):** ending live upgrade sockets; same drain family.
- **`daemonHealthSnapshot` ×2 (MEDIUM, new):** `healthVmPool()` and `RUNS_DIR` readdir in the
  health-snapshot aggregator, with pre-declared defaults (`{status:"unknown"}`, `[]`) —
  best-effort degradation by design. *Borderline call, documented:* a persistent readdir
  failure would silently report zero metas; accepted because the snapshot is itself the
  diagnostic surface and `RUNS_DIR` is created at startup — revisit if health data is ever
  used for alerting decisions.

Nothing from the 81 justified set disappeared (tuple diff: 0 removed).

**HIGH-belt consequence:** justified HIGH is now **12**, so the spec'd default `--max-high 6`
correctly **fails** on today's tree (see transcript). Recommendation: raise the CI gate to
`--max-high 12` in the same PR that lands this allowlist (the 6 extra HIGH sites are the
justified dispose/cleanup family above); keep 6 as the *tool* default so an unreviewed
threshold raise is always an explicit, visible choice.

## Gate commands (CI-ready)

```bash
# from apps/winkit (paths relative there): 
node sprint/88-catchgate.mjs baseline --out sprint/88-allowlist.json     # (re)create allowlist — review every entry first
node sprint/88-catchgate.mjs check --max-high 12                          # CI gate (recommended threshold, see above)
node sprint/88-catchgate.mjs check                                        # strict default: HIGH<=6 (currently FAILS by design, see below)
node sprint/88-catchgate.mjs check --json                                 # machine-readable report
node sprint/88-catchgate.mjs update --allowlist sprint/88-allowlist.json  # regenerate; REFUSES new hits unless --force-new
# temp/fixture trees (tests + drills):
node sprint/88-catchgate.mjs check --root <tmpRoot> --allowlist <path> --max-high 12
```

Exit semantics (`check`): **0** = every current fingerprint allowlisted and HIGH ≤ max-high
(stale allowlist entries are WARN-only, listed, exit unchanged — pruning is housekeeping);
**1** = ≥1 new fingerprint (named with file:line) or HIGH > max-high;
**2** = usage/scan/allowlist errors. `update` exits 1 and leaves the file byte-identical if new
hits exist without `--force-new` (anti-rubber-stamp); with `--force-new` it rewrites and reports count.

Update workflow: (1) run `check`, read each NEW site in context; (2) decide justified vs log-it —
log-it sites get a logging patch (Batch-1/2/3 patterns), never an allowlist entry; (3) for justified
sites, `update --force-new` **in the same PR** with the classification written into the PR description
and this allowlist regenerated; (4) stale entries disappear on the next `update`.

## Real-tree proof (quoted, snapshot daemon `a8516787…`)

```text
$ node sprint/88-catchgate.mjs baseline --out sprint/88-allowlist.json
baseline -> .../sprint/88-allowlist.json hits=34 tiers={"HIGH":12,"MEDIUM":14,"LOW":8} duplicates=0

$ node sprint/88-catchgate.mjs check            # default --max-high 6
catchgate check root=.../apps/winkit hits=34 tiers={"HIGH":12,"MEDIUM":14,"LOW":8} duplicates=0
FAIL HIGH-GATE count=12 > max-high=6
FAIL see above                                  # exit 1
$ node sprint/88-catchgate.mjs check --max-high 12
catchgate check root=.../apps/winkit hits=34 tiers={"HIGH":12,"MEDIUM":14,"LOW":8} duplicates=0
PASS no new silent catches                      # exit 0 (newHits=0, stale=0 in --json)
```

Counts by file (34): daemon 14 · supervisor 4 · src/lib/daemon.ts 4 · _vm.ts 3 ·
Workspace.tsx 4 · auth.ts/CatalogBrowser/ConnectorsPanel/LoadingScreen/ProviderProfilesPanel 1 ea.

**Planted-catch drill** (temp root with a copy of the real `scripts/supervisor.mjs` + one appended
empty catch, checked against the real allowlist): exit **1**, exactly 1 newHit —
`a1bcddda… scripts/supervisor.mjs:1158 [empty-catch] ctx=plantedDrill` — while the 4 real
supervisor fingerprints matched (no false new hits from the copy). Real tree untouched (md5s above).

**Tests** (`node --test sprint/88-catchgate.test.mjs`): **5/5 PASS** —
baseline→check clean; new catch FAILs naming fingerprint+file; deleted site → stale WARN exit 0;
+10 blank-line shift → still PASS (fingerprint stability); update refuses new hits without
`--force-new` (allowlist byte-identical after refusal) and succeeds with it.

## ESLint belt-and-suspenders (from Builder-81, unchanged)

`eslint-config-next` enables no catch rule; explicit `no-empty` (`allowEmptyCatch:false`) flags
bare empty catches but misses comment-only catches and `.catch(()=>{})` no-ops entirely.
Keep catchgate as the primary gate; add `no-empty` only if editor-time feedback is wanted,
accepting disable-comments on the justified empty sites.

Nothing was committed by Builder-88. To adopt: land `88-catchgate.mjs` + `88-allowlist.json`,
wire CI `check --max-high 12` (or accept the default-6 failure as a forcing function to patch
the 6 newest HIGH dispose/drain sites instead — either is defensible; silencing neither is).
