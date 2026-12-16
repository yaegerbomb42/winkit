# 51 — Unified retention across all winkit backup stores

**Deliverables:** `sprint/51-retention.mjs` (562 lines, pure Node builtins) and
`sprint/51-retention.test.mjs` (**4 tests, 4 pass / 0 fail**). Built
incrementally: minimal last-N ranking over a 42-style dest first, read back,
then expanded to the full four-store manager below. It is the counterpart to
42's `gc`: 42 collects orphans inside one store; 51 decides, **across every
store**, which manifests may die — and only then which blobs become garbage.

## The four stores (identified by manifest files, not assumed paths)

| Kind | Root (flags) | Series | Manifest | Deletion unit | Payload |
|---|---|---|---|---|---|
| `ws42` | `--ws-dest` (repeatable) | per workspace dir | `<ws>/manifests/<ts>.json` (fallback: lone `<ws>/manifest.json`) | the manifest file | shared CAS `<dest>/_blobs/` |
| `core46` | `--core-dest` (repeatable) | one per dest (`core`) | `<ts>/manifest.json` | the manifest file | shared CAS `<dest>/_blobs/` |
| `home16` | `<home>/snapshots/` | `home-snapshots` | `<stamp>-<sha7>/manifest.json` (`createdAt`) | **whole snapshot dir** | `files/<rel>` inside it |
| `arch25` | `<home>/archive/` | per `<id>` (from `<id>-<YYYYMMDD>`) | `<id>-<date>/ARCHIVE-MANIFEST.json` | **whole archive dir** | files inside it |

Absent roots are reported `ABSENT`, never errors. **Blob dirs are per-store
and independent**: reclaim is always computed against the owning store's
`_blobs/` from that store's kept manifests only. (If two stores ever shared
one `_blobs/`, a blob referenced by the *other* store's kept manifests would
need protecting too — don't share blob dirs across kinds; state it, don't
discover it the hard way.)

Timestamps: `takenAt` → `createdAt` → `appliedAt` → archive dirname date →
manifest mtime (source recorded per record). `--now <ISO>` overrides the
clock (used by tests and drills for determinism).

## Policy (union of keep rules, per series)

Keep a manifest if **any** rule fires; delete otherwise:

- **last-N** — newest `--keep-last` (default 5) by takenAt;
- **daily** — newest manifest of each UTC calendar day with age `< --daily-days` (default 7);
- **weekly** — newest manifest of each Monday-start UTC week with age `< --weekly-weeks × 7d` (default 4w);
- **newest** — the series' newest manifest, always (even `--keep-last 0`, even if ancient).

Boundary semantics are strict-`<` on age for daily/weekly windows and
bucket-newest within each bucket, so overlaps resolve deterministically:
e.g. a manifest 7.1d old is outside the daily window and can only survive
as its week's newest (or via last-N/newest).

## Commands & safety

```bash
node sprint/51-retention.mjs plan  [--ws-dest D …] [--core-dest D …] [--home H]
                                   [--keep-last 5] [--daily-days 7] [--weekly-weeks 4] [--now ISO] [--out plan.json] [--json]
node sprint/51-retention.mjs apply --plan plan.json [--json]
```

- **`plan` is read-only** (writes only its own `--out` file): per-series
  `manifest|age|KEEP/DELETE[reasons]` table, CAS reclaim estimate (blobs
  referenced **only** by deleted manifests, real blob sizes), dir-unit bytes
  for 16/25 stores.
- **`apply` executes only a generated plan**, then:
  1. re-discovers stores from the plan's roots — **any unparseable manifest
     halts everything** (listed; nothing deleted);
  2. rebuilds decisions with the plan's policy+`now` and **refuses a stale
     plan** if any decision changed since planning (stores moved under us);
  3. deletes **only** plan-listed units (manifest files unlink; snapshot/
     archive dirs `rm -r`, each re-validated inside its store parent);
  4. recomputes the referenced-blob set from kept manifests and deletes
     only plan-listed blobs still unreferenced (42-gc discipline);
  5. **post-verifies**: hashes every payload of every kept manifest
     (CAS blobs, snapshot `files/`, archived files) — failures exit 1.

## Tests (real results: 4 pass, 0 fail)

Fixed `--now 2026-06-15T12:00:00Z`; fixture series crafted at the boundaries:

- **alpha (42)**: 13 manifests. Kept by last-5 (exactly-5th boundary),
  daily-only (days 5–7 beyond last-5; second same-day manifest *not* daily),
  weekly-only (Sunday of prior week; 26d-old inside 4w). Deleted: the 7.1d
  manifest (outside daily window, not its week's newest), the same-week
  older Sunday-week loser, and the 36d manifest (>4w).
- **beta**: single 2026-01-01 manifest ⇒ kept via `newest`.
- **core46**: 2-manifest series ⇒ both inside last-5, both kept.
- **home16**: 6 recent daily snapshots kept; the ~100d one deletes (dir unit).
- **arch25**: both inside last-5 kept at defaults; with `--keep-last 1` the
  older archive expires while the series newest survives.
- **Reclaim**: exactly the 3 unique blobs of deleted manifests (260 B in the
  fixture arithmetic); the blob shared with a kept manifest is excluded.
- **Apply**: only planned files/dirs/blobs gone; shared+kept blobs intact;
  `post-verify PASS`; a fresh plan afterwards proposes zero deletions.
- **Unparseable**: broken manifest copy halts `plan` (exit 1, file named);
  corrupting a kept manifest between plan and apply makes `apply` refuse
  with nothing deleted.

## Real proof (read-only on real stores; temp dest for the drill)

On this machine there are **no retention-managed stores yet** — honestly:

```
$ node sprint/51-retention.mjs plan        # real ~/.winkit, no dest flags
[home16] ~/.winkit/snapshots — ABSENT
[arch25] ~/.winkit/archive   — ABSENT
no stores found … totals: keep 0, delete 0
```

So the drill first created a **real** 42 backup of the `default` workspace
into a temp dest via 42's CLI (4 files, 25,240 B, 4 blobs — same numbers as
sprint/42's proof), then injected aged manifest **copies** into that temp
dest only (ages 1,2,3,4,5,6,9,10,39,40d referencing the real blobs, plus one
50d manifest referencing a synthetic 1,234-byte blob):

```
totals: keep 8 manifest(s), delete 4; reclaim 1 blob(s)/1234 B
apply → DELETED-MANIFEST injected-9d/39d/40d/50d.json · DELETED-BLOB b1654232…
        post-verify PASS — Deleted 4 manifest file(s), 0 dir unit(s), 1 blob(s).
blobs remaining: 4        (the 4 real default-workspace blobs, untouched)
```

Decisions match hand computation: last-5 = real+1–4d, daily adds 5d/6d,
weekly adds the 10d Sunday (newest of its week), deletes = 9d (same-week
loser), 39d/40d (>4w), 50d (synthetic-blob manifest — the only reclaim,
1,234 B, because every aged clone shares the kept real blobs). Temp dest
deleted afterwards; real `~/.winkit` has no `snapshots/` or `archive/` and
was never written to.

## Retention guidance

- **Cadence:** backup often (42/core46 incrementals are cheap — unchanged
  blobs are reused), run `51 plan` on a schedule (e.g. weekly) and eyeball
  the table; `apply` only when the plan matches expectation. Retention is
  where storage actually shrinks; without it, CAS stores grow by every
  unique version ever written.
- **Defaults are a starting point, sized for humans:** last-5 + 7 daily +
  4 weekly covers "oops, yesterday / last week / last month" recoveries
  with bounded growth. Raise `--keep-last` for small stores, lower it where
  blobs are huge (VM-home-sized content) — the union policy means the
  *loosest* rule dominates, so tune the rule that dominates your series.
- **Never prune manifests by hand without gc/retention:** deleting a
  manifest orphans its unique blobs silently (42 `verify` will show them as
  orphans; 51 is the tool that makes the decision explicitly).
- **Encryption note (from sprint 16/31 findings):** 16-style snapshot
  manifests and `files/` payloads copy the home state **including
  credential-shaped files that pass its filters** (the daemon's
  snapshot/ checkpoint exclusions are about *workspace* checkpoints, and
  16's drill found snapshot material sensitive enough to warrant `0600`
  files and `0700` dirs). Treat every retention-managed store — 42/46 CAS
  dests and 16 snapshots alike — as credential-bearing: keep dest roots
  `0700`, prefer encrypted volumes for off-machine copies, and remember
  51's `apply` will also *delete the manifest* that was your only map to
  those payloads. Retention deletes history by design; choose windows
  accordingly. (42's own backup already refuses secret-shaped workspace
  files — `.env*`, `*.pem`, `*.pass`, `*.key` — but snapshot/core stores
  have different inclusion rules; don't assume one tool's exclusions
  protect another store.)
- **Verify after apply, always:** 51 post-verifies internally, but a
  periodic standalone `42 verify` / `46 verify` on the dest is the audit
  that retention didn't strand you — run it after every apply in scripts.

## Limits

- Retention deletes **manifests/units**; for CAS stores the payload reclaim
  is exactly "blobs only deleted manifests referenced" — blobs referenced
  by kept manifests are immortal until their last referencing manifest
  expires, by design.
- 16/25 dir-unit deletion is whole-directory (payload included); there is
  no per-file partial retention inside a snapshot/archive.
- Timestamps trust manifest fields (a manifest with a forged future
  `takenAt` is "newest" forever). Mtime fallback exists for field-less
  manifests; either way the plan table *shows* every timestamp used —
  read it before applying.
- One clock per run (`--now`); series in different timezones still bucket
  by UTC — deliberate, documented, and visible in reasons.
- Concurrent backup during `apply` can race the stale-plan guard (refusal
  is the outcome, not corruption) — run retention when backups are idle.
