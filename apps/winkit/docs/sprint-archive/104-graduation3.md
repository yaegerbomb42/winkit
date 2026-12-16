# 104 — Graduation batch 3: clearing the hub blockers (GRADUATION-3 BUILDER-104)

Third graduation batch, in dependency order from the 93/105 inventories:
**(1)** the `16-update` hub with a semantics-preserving generalization of its
dirty-tree allowlist, then its trivial dependents (**31/38/46**); **(2)**
journal-family verification (already landed in batch 2 — confirmed clean);
**(3)** `68-storehealth`, unblocked by 46 landing here; **(4)** 53-wiring,
closed as already-landed-via-96; **(5)** 30-errors closed via the `src` merge,
plus the top-2 import-only daemon tools (`19-fuzz`, `12-probes`) landed with
their existing CLIs. Patch: `sprint/104-graduation3.patch` (11 files,
mechanically generated, **not applied**). `scripts/catch-allowlist.json` is
deliberately **not** touched — Review-102 owns it; the gate delta this batch
creates is reported in §Catchgate for 102 to absorb.

## 1. 16-update hub: decoupling design (semantics preserved byte-for-byte)

The blocker was never the imports (none — builtins only) but the
dirty-tree allowlist: `classifyDirty(entries, sprintPrefix)` (line 367) plus
`getPreflight` computing `sprintPrefix` from `<repo>/sprint` (lines 404–409)
encode "dirty worktree allowed only under `sprint/`". Landing `scripts/update.mjs`
with that logic untouched would freeze sprint-era semantics into the permanent
tool; generalizing it carelessly would change update-train safety decisions.

**Design (as landed in the patch):**

- `classifyDirty(entries, sprintPrefix)` — **unchanged signature and logic**.
  Existing tests (`classifyDirty(entries, "apps/winkit/sprint/")`,
  `getPreflight(repo)`) pass against the landed copy verbatim — that is the
  byte-for-byte behaviour proof (25/25 landed tests, below).
- New exported `classifyDirtyMulti(entries, prefixes, {allowSprintShorthand})`:
  same per-prefix matching variants as `classifyDirty`, applied over a list;
  the cwd-relative `"sprint/"` shorthand counts only when the flag is set.
- `getPreflight(repo, opts = {})`: when `opts.allowedDirtyPrefixes` is a
  non-empty array, classification uses `classifyDirtyMulti` with
  `allowSprintShorthand = prefixes.includes(sprintPrefix)`; otherwise the
  original `classifyDirty` path runs **exactly** as before. The returned
  object gains `allowedDirtyPrefixes` only when opts supplied it (`sprintDirty`
  field name kept for compatibility). Blocked-message and plan-step titles use
  a `dirtyLabel` that is `"sprint/"` by default — identical output by default.
- CLI: repeatable `--allow-dirty-prefix <p>` (parseArgs + resolveConfig +
  both `getPreflight` call sites). Default (no flag) = today's behaviour,
  proven by the semantics probe in verification.

Semantics probe (landed copy, temp tree):

```
default allowed: apps/winkit/sprint/new.mjs
custom allowed: apps/winkit/scripts/update.mjs
custom+sprintShorthand allowed: apps/winkit/sprint/new.mjs
```

i.e. default allows sprint-only; custom `apps/winkit/scripts/` allows scripts/
only; including the sprint prefix in the list re-enables the shorthand —
exactly the intended generalization with zero default drift.

**Dependents landed here (trivial retargets only):** `31-backupdrill`
(import `./16-update.mjs` → `./update.mjs`, own-path strings ×4),
`38-bootdrill` (imports `./16-update.mjs` + `./31-backupdrill.mjs` → both
landed siblings; daemon entry via `REPO_DIR/public/winkit.mjs` portable
as-is), `46-corebackup` (import → `./update.mjs`, own-path ×11). Their full
drills were smoke-run in the temp tree (bootdrill: `ok:true` exit 0 — a real
daemon boot/snapshot/restore cycle; backupdrill `--json`: executes, reports
`ok:false` on an empty temp home with no snapshot sources, exit 1 is its
drill-fail path, not a crash).

**Steps remaining for the rest of the chain (counted, not landed):**

| Tool | Remaining decoupling |
|---|---|
| `58-encbundle` | Land with bundle-format tag `"sprint/58"` **frozen** (line 113 validates `h.tool === "sprint/58"` — renaming breaks existing `.wkenc` bundles); only usage strings change (×6). 1 decision + renames |
| `64-firstbackup` | After 58: import retargets ×2 (16 ✓ landed here, 46 ✓ landed here) + test spawn retargets (58 path) — counted: 3 path edits |
| `65-bundledrill` | After 58: import retargets ×4 (16/31/46/58) + test sibling refs — counted: 4 imports |
| `71-grandrestore` | Same 4 imports as 65 |
| `77-vmboot` | Imports 16 ✓ + 31 ✓ (this batch) **plus subprocesses `sprint/71-grandrestore.mjs`** (2 textual refs: header line 28, usage line 95) — retarget after 71 lands |
| `97-rehearsal` | Import 16 ✓ landed here (1 retarget) + test spawn of itself (1) — cheapest of the chain, batch-4 first candidate |

## 2. Journal family: verified landed-clean (no patch hunks)

`grep "sprint/" scripts/journal*.mjs` after batch 2: exactly four hits, all
comments (dashboard-mock provenance notes in `journal.mjs:15`, companion
notes in `journal-tail.mjs:5` / `journalstats.mjs:19`). Zero functional
references — no imports, subprocess paths, or default paths point at `sprint/`.
The `22-player.js` parity fixture is handled by candidate resolution in the
landed test (runs against `../sprint/22-player.js` in the real tree; explicit
skip in sprint-less trees). **Item closes with no patch.**

## 3. 68-storehealth: unblocked and landed

Correction to the 105 assumption: 46 had **not** landed in batch 2 (it was
excluded with the chain). This batch lands `scripts/corebackup.mjs`, which
clears 68's third blocker. Landed with 3 counted retargets, all done:

1. Subprocess inventory: `path.join(HERE, "60-stores.mjs")` → `"stores.mjs"`
   (landed in 93; same `scripts/` dir now) + comment/usage strings.
2. Default snapshot path: `path.join(HERE, "68-health-snapshot.json")` →
   `path.join(HERE, "..", "logs", "68-health-snapshot.json")` (generated data
   belongs in `logs/`, not beside tools; usage text updated to match).
3. Test spawns: `68-storehealth` → `../scripts/storehealth.mjs`,
   `42-wsbackup` → `../scripts/wsbackup.mjs` (landed 105),
   `46-corebackup` → `../scripts/corebackup.mjs` (landed here).

Smoke: `snapshot` + `check` against a temp home both exit 0 (the tool's `--help`
is a usage-error exit 2 with usage text — preserved as-is; its landed tests
cover the CLI surface).

## 4. 53-watchdog-wiring: closes as already landed via 96

`scripts/watchdog-escalation.mjs` (328 lines, landed by the 96 patch) contains
**zero imports** (grep-verified): the 34 `statusV2` truth table is inlined
(`export function statusV2` at line 113, "sprint/34 statusV2 (inlined)"), as
is the v1 `evaluateRun` fallback path with its `verdictSource` tagging
(line 211). This item required no extraction patch — the inlining 96 chose is
the decoupling. Sprint's `53-watchdog-wiring.mjs` is now a duplicate proof
artifact → delete-candidate after soak (see End-state).

## 5. 30-errors closes via src; import-only top-2 landed

**30-errors:** its header states the destination is a merge over
`src/lib/errorInfo.ts`, and that merge has landed (Builder-41): the full new
taxonomy (`daemon-unreachable`, `daemon-stale`, `vm-not-running`,
`rate-limited`, `server-5xx`…) is present in `src/lib/errorInfo.ts`
(lines 30–53). No `scripts/errors.mjs` is needed; the sprint file is a
delete-candidate (superseded by the src merge).

**Top-2 import-only daemon tools by value** (imports `../public/winkit.mjs`,
which ports sprint→scripts unchanged): **`19-fuzz` → `scripts/fuzz.mjs`** —
already a complete deterministic CLI (`--seed/--iters/--json`, exit codes,
repro-encoded failures); smoke `--seed 42 --iters 200` exit 0, and via
`npm run fuzz`. **`12-probes` → `scripts/probes.mjs`** — executable probe
runner over the daemon's pure policy functions, exit-coded summary; smoke run
exit 0 (all probes pass against the live daemon source). Remaining four
(14-fleet-sim, 43-census, 56-contextfuzz, 83-triage) deferred: each is
import-only with no CLI contract — 1 CLI-entry decision each before landing.

## Catchgate report (allowlist deliberately untouched — Review-102 absorbs)

Running `node scripts/catchgate.mjs check --max-high 12` in the patched temp
tree **fails with 25 NEW fingerprints** from the landed copies (same catches
the sprint originals always had, newly fingerprinted at `scripts/` paths):

```
scripts/update.mjs:1  scripts/backupdrill.mjs:1  scripts/bootdrill.mjs:7
scripts/corebackup.mjs:9  scripts/storehealth.mjs:7     (fuzz/probes: 0)
e.g. bead784e… scripts/update.mjs:583 [noop-catch] ctx=pollHealth
     3629765a… scripts/storehealth.mjs:230 [empty-catch] ctx=healthCheckStore
```

No allowlist change is included in this patch. Expected merge choreography:
land this patch and 102's allowlist update together (or accept a red gate
window between them, using the counts above as 102's intake list). One stale
entry also surfaced (`scripts/watchdog-escalation.mjs` maybeWebhook site gone)
— 102's prune domain, noted for completeness.

## Verification transcripts (fresh temp tree, NO `sprint/`, symlinked modules)

```
git apply --check / git apply: exit 0
node --check landed (7 tools + 3 tests): 10/10 OK
update --help: exit 0 · dry-run plan in temp tree: exit 0, preflight printed (HEAD recorded, upstream=none blocked-row expected)
update semantics probe: default=sprint-only · custom=scripts-only · custom+sprint=sprint (quoted §1)
backupdrill --json (temp home): executes, ok:false exit 1 (empty home has no snapshot sources — drill-fail path, not a crash)
bootdrill full drill (temp home): exit 0, {"ok": true, "drill": "winkit-boot-drill-38", …}
corebackup verify empty dest: exit 1 graceful ("no complete manifests in …")
storehealth snapshot + check (temp home): exit 0 / exit 0
fuzz --seed 42 --iters 200: exit 0 · probes: exit 0 (SUMMARY pass=…, fail=0)
landed tests (update+corebackup+storehealth): tests 25 · pass 25 · fail 0
catchgate check --max-high 12: exit 1, 25 NEW fingerprints / 5 files (above; report-only)
npm run fuzz -- --seed 7 --iters 20: exit 0 · package.json: all 7 new entries present, JSON valid
```

## Patch map + merge order

`104-graduation3.patch` (11 files): `scripts/update.mjs` (hub generalization),
`scripts/backupdrill.mjs`, `scripts/bootdrill.mjs`, `scripts/corebackup.mjs`,
`scripts/storehealth.mjs`, `scripts/fuzz.mjs`, `scripts/probes.mjs`,
`tests/update.test.mjs`, `tests/corebackup.test.mjs`,
`tests/storehealth.test.mjs`, `package.json` (7 entries, tail hunk after
`journalstats`). Merge from repo root:

```bash
git apply --check apps/winkit/sprint/104-graduation3.patch
git apply apps/winkit/sprint/104-graduation3.patch
cd apps/winkit && node scripts/catchgate.mjs check --max-high 12   # expect 25 NEW until 102's allowlist lands
node --test tests/update.test.mjs tests/corebackup.test.mjs tests/storehealth.test.mjs
```

Land together with (or immediately before) Review-102's allowlist update to
avoid a red-gate window on main.

## End-state projection: deleting `sprint/`

After this batch, sprint-only tools number ~84 non-test files, in four piles:
**(a) duplicates of landed copies** (~12: 04, 23, 15, 05, 51, 60, 88, 27, 87,
52-prototype, 53-wiring-vs-escalation, 34-prototype) — delete after soak;
**(b) delete-candidates** (~15: batch generators/verifiers, broken
33/83-regression, one-shot proofs per 93); **(c) remaining graduations**
(~20: 58 → 64/65/71/77/97 chain, 99-portal retarget, 101-ci after workflow
decision, import-only ×4, no-test tools ×5 with smokes, next-batch NOW
leftovers 20-testwatch already landed in 105 — recount at deletion time);
**(d) drills/harnesses/UI companions** (~20: 13/17/28 drills, 53/63/75
harnesses, 18/70/80/82/92 view+server pieces, 100-commitstack3,
101-snippet). Recommendation: **delete `sprint/` in batch 4's landing commit**
once (c) is empty — move (d)'s still-valued rigs to `tests/` helpers or
`scripts/*drill*` with the same born-in-scripts rule, and let evidence live in
the committed `.md` reports + test suites. Keeping an excluded-from-commits
directory as the permanent home of anything is the failure mode this track
exists to close; a short-lived lab that empties itself is the healthy form.

Real tree untouched by this build (all edits in temp copies; the patch is
additive copies + one `package.json` hunk — sprint originals remain until the
orchestrator's follow-up deletions).
