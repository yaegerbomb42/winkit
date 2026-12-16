# journalgrep — streaming search over WINKIT run journals (BUILDER-69)

A grep that understands frames: `sprint/69-journalgrep.mjs` streams every
`~/.winkit/runs/*.ndjson` line-by-line (never whole-file), parses each frame through
the shared `sprint/22-journal.mjs` logic (`parseJournal` / `humanLine` / `eventSeq` /
`eventTypeKey` — imported, not reimplemented), and matches the pattern against **both**
the raw NDJSON line and the rendered `humanLine`, so rendered-only text
(`tool result: …`) and raw-only payload text (`"error_status":502`) are both findable.

```sh
node sprint/69-journalgrep.mjs search checkpoint                       # substring, both modes
node sprint/69-journalgrep.mjs search 'tool result:' --human-only      # rendered text only
node sprint/69-journalgrep.mjs search '"error_status":502' --raw-only  # payload text only
node sprint/69-journalgrep.mjs search 'checkpoin.' --regex --type winkit:checkpoint
node sprint/69-journalgrep.mjs search targetframe -C 2 --run bbbbbbbb  # ±2 seq context
node sprint/69-journalgrep.mjs search needle --stats                   # hits on stdout, stats on stderr
node sprint/69-journalgrep.mjs --stats                                 # counts only, no frames printed
```

## Semantics

- **Hit format:** `<runId8> seq=<n> <type> <humanLine truncated to 160 chars>`.
  Context frames (`-C/--context N`, default 0, max 3) use the same format indented
  by two spaces, selected by **seq proximity** (±N seqs of the hit, same run, from a
  bounded per-run buffer — frames older than the window are dropped, hard cap 1000).
- **Filters:** `--type <substr>` (repeatable/comma-separated; matched against type and
  `winkit:<event>`), `--since-seq`/`--until-seq` inclusive, `--run <id-prefix>`,
  `--max-hits <n>` (default 200 printed hits, `0` = unlimited; then
  `... truncated at N (use --max-hits 0 for unlimited)` on stderr; scanning/stats
  continue), `--files-from <listfile>` (one journal path per line, `#` comments ok).
- **Malformed lines** are counted per run and reported in the stderr summary/stats —
  never a crash; in raw-inclusive modes a malformed line can itself match
  (printed as `seq=— malformed …`). Unreadable files get one `WARN:` line and are skipped.
- **Exit codes (documented in `--help`):** `0` = ≥1 hit (or `--stats`-only success),
  `1` = zero hits, `2` = usage error / invalid regex / unreadable runs dir or listfile.
  Broken pipe (e.g. `| head`) exits quietly with 0 instead of an EPIPE stack trace.
- **Stats** (`--stats`, on stderr): runs scanned, frames, hits (printed), malformed,
  warnings, total + slowest scan time, hits-by-type, and a per-run table.

## Real results (`~/.winkit/runs`, read-only)

Fleet scanned: **24 journals, 325 frames, 440,479 bytes total — full scan ≈10 ms**
(slowest single journal 2 ms), so the linear scan is effectively free at current sizes.

**(a) `search checkpoint --stats`** → 35 hits (winkit=35), scan 10 ms. Reconciled with
Integrity-36's 24 checkpoints: the extra 11 hits are `winkit:run:policy_applied` frames
matching via the raw/human field `checkpointBeforeWrite`. The type-restricted form
`search checkpoint --type winkit:checkpoint` returns **exactly 24 hits — one checkpoint
frame per run, matching the auditor**. Samples:

```
0189044d seq=8 winkit checkpoint 24b3b46 · 0 files +0/−0 · turn turn-mxktxsiy-2
036baf73 seq=20 winkit checkpoint c09c029 · 1 files +1/−0 · turn turn-mxmjudsz-6
acc0f378 seq=29 winkit checkpoint ece1380 · 1 files +435/−0 · turn turn-mxl4od6s-3
```

**(b) `search api_retry --stats`** → **30 hits**, all `system` (3 runs × 10 retries,
matching the 59-census count), scan 9 ms. Samples:

```
bb230df1 seq=4 system system:api_retry server_error (502) attempt 1/10 · retry in 511ms
c09cfa62 seq=4 system system:api_retry authentication_failed (401) attempt 1/10 · retry in 516ms
e3c928f6 seq=10 system system:api_retry authentication_failed (401) attempt 7/10 · retry in 39381ms
```

**Distinctive token `computer_observe`** → 37 hits (system=22 via raw `system:init`
tool lists, assistant=11, user=2, result=2), scan 10 ms. Samples:

```
0189044d seq=4 system system:init · 64 tools · /workspace · deepseek-ai/DeepSeek-V3
036baf73 seq=4 assistant The user wants me to run a live-test checklist: 1. call computer_observe with som=true …
036baf73 seq=9 assistant ⚙ mcp__computer__computer_observe
```

Zero-hit and invalid-regex behaviour verified live: `search zzz-no-such-token` exits 1
with empty stdout; `search '[' --regex` exits 2 with `error: invalid regex: …` and no stack trace.

## Limits (honest)

- **Substring search on raw JSON also matches keys/structure** (`"checkpoint"` matches
  `checkpointBeforeWrite`, `"type"` matches every frame). Use `--human-only` for prose
  tokens, `--raw-only` for payload tokens, `--type` to pin frame kinds.
- **No index** — every search is a linear streaming scan. At the current fleet size
  (440 KB / 325 frames ≈ 10 ms) that is the right trade; it would remain acceptable to
  hundreds of MB before an index pays off. Per-run scan times are in `--stats`.
- Context is seq-proximity within a run (frames with seq-less hits fall back to the
  last C buffered frames); context frames obey `--type`/seq-range filters but not the pattern.
- Max-hits caps *printed* hits; with `--stats`, counting continues past the cap so stats stay exact.

## Tests

`sprint/69-journalgrep.test.mjs` — **10/10 pass** (run twice consecutively), spawning the
CLI against temp fixture journals built from census shapes (assistant/tool_use, user
tool_result, system api_retry, winkit checkpoint, result): human-only vs raw-only match
split (`tool result:` vs `"error_status":502`), regex + invalid-regex exit 2, type filters
(repeatable/comma), `±2` context exact frame set with indent convention, max-hits truncation
message, zero-hit exit 1, malformed-line tolerance with exact counts, `--stats` exact fleet
totals (3 runs / 25 frames / hits-by-type) and stats-only mode, seq-range + run-prefix
combination, `--files-from` restriction with unreadable-file WARN-and-continue.
Bugs found by the minimal real-fleet run before the suite: EPIPE stack trace when piped
to `head` (now a quiet exit 0), double-WARN + inflated scanned-count for unreadable files
(now single WARN; only opened files count as scanned).
`node --check` clean on `69-journalgrep.mjs` and its test. Downstream suites untouched
and still green: 22-journal 17/17, 36-journalaudit 10/10, 47-journal-tail 8/8, 59-humanline 9/9.
