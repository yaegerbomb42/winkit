# FINGERPRINT V2 (Builder-110) — resolve the retention-twin collision, version the scheme

- **Patch:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/110-fingerprint2.patch` (1,267 lines; md5 withheld — regenerate-safe, see merge notes)
  — modifies `scripts/catchaudit.mjs` + `scripts/catchgate.mjs` and replaces `scripts/catch-allowlist.json` in the **same patch**. **Not applied by Builder-110.**
- **Generator / verifier:** `sprint/110-gen.mjs`, `sprint/110-verify.mjs`
- **This report:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/110-fingerprint2.md`
- **Safety:** real `scripts/` untouched (md5s `26eb8bdf…`/`7ffb37ad…`/`a482d936…` identical
  before/after generation and verification; daemon `b00218c2…` likewise). All work in temp trees, deleted.

## 1) Collision repro (concrete)

Current gate output: `duplicates=1` — exactly one fingerprint value covers two sites:
`scripts/retention.mjs:142` and `scripts/retention.mjs:161` (the copy-pasted lone-manifest
probes in the ws42 and vmhome78 discovery blocks). Their ±1 normalized contexts are
**byte-identical**:

```text
:142  const single = path.join(wsDir, "manifest.json"); try { fs.lstatSync(single); files = [single]; } catch {} }
:161  const single = path.join(wsDir, "manifest.json"); try { fs.lstatSync(single); files = [single]; } catch {} }
```

Mechanism: v1 fingerprint = `sha256(file | kind | prev1 + catch + next1)`. The twins share
file, kind, context-guess (`pushRecords`), and all three context lines — the first divergence
is at the **second following non-empty line** (`pushRecords(… kind: "ws42" …)` at :144 vs
`for (const p of files) {` at :163). One fingerprint therefore covers both sites: deleting
either twin alone would not even stale-warn (the survivor keeps the fingerprint alive).

## 2) Widening choice: ±2 non-empty lines (evidence-based)

Duplicate counts on the current 103-hit tree by window size (recomputed from scanner output):

| Window | unique fingerprints | duplicate values |
|---|---:|---:|
| ±1 (v1, current) | 102 | **1** |
| **±2 (v2, chosen)** | **103** | **0** |
| ±3 | 103 | 0 |

±2 is the smallest widening that resolves **all** current duplicates: the twins' +2 line is
exactly where they diverge (`kind: "ws42"` vs the `for` loop header), so ±2 separates them
with the discriminating line included. ±3 also yields 0 but adds no separation today while
enlarging the invalidation surface (any edit within 3 lines of a catch churns its fingerprint,
103 sites deep) — rejected on churn grounds. Including the scanner's guessed function name
was evaluated and rejected: both twins guess `pushRecords`, so it would not separate them at
all, and guess flips (a function inserted/renamed within the 40-line look-back) would
invalidate fingerprints for reasons unrelated to the catch itself. Line-window context is
local and rename-agnostic; function name stays a human-readable `contextLabel` only.

**Versioning:** scanner JSON gains top-level `fpVersion: 2`; gate carries `FP_VERSION = 2`,
stamps it into the allowlist document **and every entry**, and hard-refuses mixed pairs —
scanner mismatch and allowlist mismatch both exit 2 with a regenerate instruction, never a
silent hash comparison across schemes. A v1 allowlist against the v2 gate is an error, not
103 "new" hits.

## 3) Migration proof (temp tree, quoted)

```text
PASS pre-patch: duplicates=1 (collision reproduced) — hits=103
PASS patch applies (plain git apply from temp root)
PASS node --check patched scanner+gate
PASS post-patch: check PASS, duplicates=0, hits unchanged — new=0 stale=0
PASS mixed-version guard: v1 allowlist vs v2 gate exits 2 — "allowlist fpVersion mismatch:
     gate expects 2, allowlist reports absent (v1) — regenerate baseline…"
PASS planted catch FAILs naming fingerprint+file — src/lib/memory.ts:918 plantedCatch110, exit 1
PASS blank-line shift (+10) still PASSes (88 property preserved)
PASS 12-line code insertion far from catches still PASSes — inserted@89, firstCatch~109
PASS sprint/88 gate tests vs patched copies — tests=5 pass=5 fail=0
TOTAL checks=9 pass=9 fail=0
```

(The 88-tests run used patched copies placed under a temp `sprint/` layout with the sibling
scanner resolution; the one assertion adapted was the baseline `tool` field string, which the
95 landing already changed to `scripts/catchaudit`.)

**Baseline delta (old → new allowlist):** entries 103 → 103, unique 102 → **103**,
tiers unchanged (HIGH 12 · MEDIUM 83 · LOW 8), hit identity by `(file, context, kind)`
multiset unchanged — every fingerprint rotates (hash input widened) plus `fpVersion: 2`
stamped per entry. No hits added/removed; the only semantic change is the twin pair now
carrying two distinct fingerprints (`retention.mjs:142` vs `:161`).

## 4) Merge instructions & rollback

```bash
# From the REPO ROOT (paths are already a/apps/winkit/... — plain git apply, NO --directory;
# --directory would double-prefix and fail loudly, verified in Batch-95):
cd /Users/yaeger/Desktop/winkit
git apply --check /Users/yaeger/Desktop/winkit/apps/winkit/sprint/110-fingerprint2.patch
git apply /Users/yaeger/Desktop/winkit/apps/winkit/sprint/110-fingerprint2.patch
# Prove it (atomicity: gate+scanner+allowlist land together or not at all):
grep -n '"fpVersion": 2' apps/winkit/scripts/catch-allowlist.json | head -1
cd apps/winkit && npm run catchgate        # PASS, duplicates=0
# Rollback (single step, restores v1 pair + v1 allowlist together):
git apply -R /Users/yaeger/Desktop/winkit/apps/winkit/sprint/110-fingerprint2.patch
```

**Process note:** an `fpVersion` bump is a three-way change — scanner, gate, and baseline
must land in **the same commit**, always. The mixed-version guards exist precisely so a
partial land (new gate + old allowlist, staged by hand) fails loudly with exit 2 instead of
comparing incomparable hashes. Future widenings bump to 3 the same way: prove separation
evidence first (as §2), regenerate, land atomically.

Nothing was committed or applied by Builder-110.
