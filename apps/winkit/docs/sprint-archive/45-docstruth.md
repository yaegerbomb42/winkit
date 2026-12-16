# DOCS TRUTH BUILDER-45 — claim inventory, verdicts, and merge-ready patches

**Tool:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/45-docstruth.mjs` (pure Node builtins, deterministic, read-only)
**Patch:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/45-docpatches.patch` (111 lines, 10 hunks, 4 files — **not applied to the real tree**)
**Docs judged:** `README.md` (repo root), `apps/winkit/README.md`, `apps/winkit/TODO.md`, `apps/winkit/WHY.md`
**Measured:** 2026-12-15 local, this machine (Node v26.12.0). No real doc edited by BUILDER-45;
orchestrator merges the patch.

## 1. Tool inventory (repeatable)

```bash
node sprint/45-docstruth.mjs          # Markdown table to stdout
node sprint/45-docstruth.mjs --json   # {summary, claims} JSON
```

Judge-run today (after v2 path-resolution fix — v1 naively reported 177 "missing"):

```
repo-README: 42 lines, 47 claim occurrences
app-README:  34 lines, 4 claim occurrences
TODO:       111 lines, 126 claim occurrences
WHY:        122 lines, 184 claim occurrences
TOTAL 361 occurrences | by kind {"numeric":48,"path":234,"absolute":13,"checkbox":58,"version":8}
checkboxes checked=54 unchecked=4
paths total=234 routes(not-files)=130 missing-files=8
```

Extraction rules: checkboxes `- [ ]`/`- [x]`; numeric lines (≥1 number ≥10 or ratio);
backtick path spans resolved against app root, repo root, and — for bare filenames — a walk of
`src/vm/scripts/tests/shared/public`. Route/template/glob/identifier spans (`/api/*`, `<id>.meta.json`,
`feat/phases-a-d`) are classified `exists:null` ("not a literal file"), not false-missing. The 8
remaining missing-file hits are all runtime-home files (`~/.winkit/auth.json`, `~/.winkit/sessions.json`,
`~/.winkit/vault.enc`, `~/.claude/settings.json`, in-VM `winkit-mcp.lock.json`) plus the one genuinely
absent repo file `winkit-icon.html` (WHY.md:7,22 — see claim 36). Tool limits, stated honestly:
regex-only (no semantics), bare-name walk is first-hit sorted, route existence is never verified.

## 2. Measured baseline (today, quoted from judge runs — the yardstick for verdicts)

| Quantity | Measured today | Command / evidence |
|---|---|---|
| Test suite | **770 tests · 769 pass · 0 fail · 1 skipped** (PG env-skip) | `npm test` (12.6s). Orchestrator's "769 (754+4+11, 1 skip)" = pass count; total is 770. `tests/supervisor.test.mjs` + `tests/compute-regression.test.mjs` (11 `test(`) are the new files. |
| Gauntlet | **score 100** | `npm run gauntlet` → `gauntletScore: 100`, runId `2026-12-16T03-02-53-385Z` (UTC) |
| Typecheck / lint | exit 0 / exit 0 (Babel 500KB deopt note on daemon only) | `npm run typecheck`, `npm run lint` |
| Daemon | `VERSION = "0.2.0"` at `public/winkit.mjs:35`; canonical path `public/winkit.mjs` (root copy gone) | grep; `git status` shows `RM winkit.mjs -> public/winkit.mjs` uncommitted |
| Supervisor landed | YES — `scripts/supervisor.mjs` + `tests/supervisor.test.mjs` on disk, `supervise` scripts in `package.json:11-12` | ls/grep |
| Post-fuzz daemon bugs | **2 fixed**: R1 darwin strict-GPU must return `backend:"error"` (`public/winkit.mjs:747,773`); R2 NaN caps — `safeCpus = Math.max(1, …)` (`:620`) | `tests/compute-regression.test.mjs` header (R1/R2/R3 + sensitivity proof) |
| Silent catches | **329 hits** (218 empty + 111 noop, catchaudit scope: daemon+scripts+shared+src, 189 files); daemon subset **157** | `node sprint/27-catchaudit.mjs`. QA-07's 315 used a wider scope (incl. tests+vm) — same daemon number, different denominator. |
| Env vars | **110 source vars · 18 documented · 81 undocumented (39 `WINKIT_*`) · 11 in-VM-only** | `node sprint/24-envaudit.mjs`. QA-07 counted 80/62/45 with a narrower scan — method differs, both quoted. |
| Pages artifacts | **23** tracked export files under `apps/winkit/` (of 318 tracked total there) | `git ls-files apps/winkit` |
| Loader | still deprecated `module.register()` (`tests/register-ts-loader.mjs:1-2`) | read |
| Seccomp | still `SCMP_ACT_ALLOW` denylist (`public/winkit.mjs:477`) | read `:466-490` |
| Repo shape | `apps/` has **9** directories; `deploy_all.sh` absent at repo root; `.nojekyll` + `index.html` present | ls |

## 3. Verdicts (39 judged claims: TRUE 16 · STALE 8 · FALSE 7 · UNVERIFIABLE 8)

### Repo-root `README.md`
| # | Claim (quote shortened) | Loc | Verdict | Evidence |
|---|---|---|---|---|
| 1 | "65 live pods (9 unified + 56 original/adapted…)" | `:5` | **UNVERIFIABLE** | Served-site count; on disk `apps/` has 9 dirs. No patch (cannot measure live hub from tree). |
| 2 | "56 staged original/adapted apps" (structure) | `:12` | **FALSE** (on disk) | `ls /Users/yaeger/Desktop/winkit/apps` = 9 dirs. → patched to disk count w/ date. |
| 3 | "`.nojekyll` required so Pages serves `/_next/`" | `:13` | **TRUE** | File exists at repo root. |
| 4 | sslip.io VPS base URL | `:21` | **UNVERIFIABLE** | External host; not probed by judge. |
| 5 | VPS route list (`/api/health` … `/api/send-sms`) | `:26` | **UNVERIFIABLE** | VPS code not in this repo. (Winkit's *own* routes live in `apps/winkit/src/app/api/` — different surface.) |
| 6 | `./deploy_all.sh` one-command deploy | `:30-36` | **UNVERIFIABLE** | Absent at repo root; text scopes it to `yaeger-hub/` (outside repo). |
| 7 | "Zero secrets live in this repo… keys on VPS mode 600" | `:40` | **TRUE** (tracked files) | Only `.env.example` tracked under `apps/winkit` (`.gitignore:16-19`). VPS mode-600 half unverifiable. |

### `apps/winkit/README.md` (manifesto — judged only on checkable claims)
| # | Claim | Loc | Verdict | Evidence |
|---|---|---|---|---|
| 8 | "Pruned from my 70 apps" | `:5` | **UNVERIFIABLE** | No in-repo evidence either way. |
| 9 | "there will be no bugs on day-0 launch" | `:20` | **FALSE** (absolute) | Sprint-19 fuzzer: 931 invariant failures pre-fix; 2 daemon bugs since fixed (regression pack R1/R2); 329 silent catches today. → patched with measured-state pointer (voice kept). |
| 10 | Winking icon / ASCII loading-screen wink | `:32-33` | **TRUE** | `src/components/LoadingScreen.tsx` exists (2,600ms ASCII wink). |

### `apps/winkit/TODO.md`
| # | Claim | Loc | Verdict | Evidence |
|---|---|---|---|---|
| 11 | §4 unchecked: Computer-Use Action Server, SoM/AT-SPI, Claude Code + browser-use in VM | `:60-62` | **FALSE** | Built + live-verified 2026-12-13 (WHY.md:82-107; `sprint/26-backlog.md` §4). → patched to `[x]`. |
| 12 | §4 unchecked: pluggable app adapters | `:63` | **STALE** | Partially shipped via `winkit-plugins` meta-MCP (WHY.md:88,106); general frame still open. → patched: stays `[ ]`, gains shipped-scope note. |
| 13 | "`tests/context-stores.test.mjs` (8 tests) passes" | `:73` | **TRUE** (by suite) | Full suite green today (769 pass) includes it; judge did not recount this file alone. |
| 14 | PG paths "proved" by 6-test live suite | `:83` | **TRUE** (scoped) | Route-handler level (WHY.md:58-60); still skips without `TEST_DATABASE_URL` (`tests/persistence-live.test.mjs:23` — today's 1 skip). |
| 15 | Phase A–D checked boxes (sampled) | `:6-24` | **TRUE** | Tool-resolved paths exist; daemon canonical at `public/winkit.mjs`. Unchecked count overall: exactly the 4 in §4 (tool: 54 checked / 4 unchecked). |

### `apps/winkit/WHY.md`
| # | Claim | Loc | Verdict | Evidence |
|---|---|---|---|---|
| 16 | "zero day-0 bugs" (goal line) | `:5` | **FALSE** (absolute) | Same evidence as claim 9. → patched to scoped aspiration + pointer. |
| 17 | Next 16 / React 19 / Tailwind v4 | `:11` | **TRUE** | `package.json`: next 16.4.6, react 19.2.6, tailwindcss 4.1.17. |
| 18 | "running locally via `npm run dev` on localhost:3000" | `:21` | **STALE** | 2026-12-13 snapshot presented as present tense. → patched with snapshot date. |
| 19 | Branch `feat/phases-a-d` (section label) | `:28` | **STALE** | Current work is on `main` with uncommitted tree (`sprint/10-integrator.md:9`); historical label. No patch (history marker). |
| 20 | Pairing: 421 Host reject, 2-min codes, revoked after 5 | `:31` | **TRUE** | `sprint/12-probes.mjs` judge-rerun 65/65 incl. pairing group. |
| 21 | "Docker is not available in the build environment… still need a live Docker check" | `:41` | **FALSE** | Superseded *in the same file* by the 2026-12-13 Colima live test (`:98-110`). → patched to superseded-scoped statement. |
| 22 | Seccomp "weaker than Docker's default" | `:42` | **TRUE** | Still `SCMP_ACT_ALLOW` denylist at `public/winkit.mjs:477` today. |
| 23 | "`krunkit`… is not implemented" | `:45` | **TRUE** | No krunkit backend in tree (unchanged). |
| 24 | "`npm test` 51/51" (Phase B verification) | `:53` | **STALE** | True then; today 769 pass/1 skip. → patched with appended dated measurement (history kept). |
| 25 | "Approval gating is advisory… Docker is still unavailable" | `:54` | **FALSE** | PreToolUse *holds* shipped Phase D (`:87`, live `:105`); detached runs live-verified `:107`. → patched. (Same line's budget-matrix mismatch sub-claim: **TRUE**, formula is truth.) |
| 26 | Browser-driven PG refresh is "the remaining gap" | `:60` | **TRUE** | Still the 1 env-skip today; no browser-driven proof since. |
| 27 | "`npm test` passes 67/67" (Phase C) | `:71` | **STALE** (historical) | Phase-dated record; no patch (narrative history, not a current-tense claim). |
| 28 | "Docker is not available here" (Phase C lesson) | `:76` | **STALE** | Superseded by `:98` live test in same file. → patched to past-tense scoped form. |
| 29 | "`npm test` passes 754/754 with 1 intentional skip" | `:91` | **STALE** | Today: 770 total / 769 pass / 1 skip. → patched with dated measurement. |
| 30 | Gauntlet "100/100" | `:91` | **TRUE** | Judge-rerun today: `gauntletScore: 100`. |
| 31 | "typecheck, lint, build pass" (2026-12-13) | `:91` | **TRUE** (typecheck+lint) / **UNVERIFIABLE** (build) | Judge re-ran typecheck+lint exit 0 today; did not re-run `next build`. |
| 32 | Shims attach stdin only when `require.main === module` | `:94` | **TRUE** (spot) | Pattern present in shim sources/embedded copies; suite green (no post-suite hang). |
| 33 | Mac Docker live-test findings + checklist all `[x]` | `:98-121` | **TRUE** (dated record) | Internally consistent dated record; judge did not re-exercise Docker today. |
| 34 | Provider config rot (revoked keys, retired Groq/NVIDIA models) | `:109` | **UNVERIFIABLE** (now) | External upstream state; judge does not probe stored secrets. Was evidenced 2026-12-13. |
| 35 | "`npm test` (754 pass, 0 fail)" | `:110` | **STALE** | Today 769 pass / 0 fail / 1 skip. → patched. |
| 36 | "`winkit-icon.html`" as a referenced source file | `:7,22` | **FALSE** (on disk) | `find` over repo (excl. node_modules): no such file. → patched both lines to scoped "prototype, not in this repo". |
| 37 | LoopGuard exact thresholds (≥3 in 6, 40-unit quantization…) | `:85` | **UNVERIFIABLE** | Code claim not re-measured today. |
| 38 | Version spot-checks: settle `<0.25%`, zod `4.6.7` | `:82,66` | **TRUE** | Daemon settle pattern `full < 0.25`; `package.json` zod 4.6.7. |
| 39 | 512-frame ring, 350ms write-behind numbers | `:51` | **UNVERIFIABLE** | Not re-measured today (listed to show the class exists). |

## 4. Patch summary (`sprint/45-docpatches.patch`)

10 hunks · 4 files · FALSE/STALE claims only · no prose-voice rewrites (each hunk is a number,
checkbox, date-scope, or one-sentence replacement):

| File | Hunks | Corrections |
|---|---|---|
| `apps/winkit/TODO.md` | 1 | §4 `:60-62` `[ ]`→`[x]`; `:63` gains shipped-scope note (claims 11–12) |
| `apps/winkit/WHY.md` | 7 | zero-bugs scope (`:5`, claim 16); Docker superseded (`:41`, `:76`); advisory-approval replaced (`:54`); 51/51 dated append (`:53`); 754→769/770 dated (`:91`, `:110`); `winkit-icon.html` scoped (`:7`, `:22`); snapshot date (`:21`) |
| `apps/winkit/README.md` | 1 | day-0 clause scoped to measured state (claim 9) |
| `README.md` (repo) | 1 | "56 staged apps" → 9 on-disk dirs w/ date (claim 2) |

**Verification (temp copies only, real tree untouched — confirmed by empty `git status` on the docs):**

```
$ git apply --check -p1 --verbose sprint/45-docpatches.patch   # in fresh temp copy of the 4 docs
Checking patch apps/winkit/TODO.md...      check-exit:0
Checking patch apps/winkit/WHY.md...
Checking patch apps/winkit/README.md...
Checking patch README.md...
$ git apply -p1 …  → APPLY-OK; patched TODO unchecked count = 1 (only :63 remains)
```

On the patched temp copy the tool reports checkboxes **57 checked / 1 unchecked** (was 54/4).
Its path-missing count in that bare temp tree is meaningless (no `src/` present) and is not quoted
as a result — only the checkbox delta is.

## 5. Claims-budget rule proposal (for the orchestrator to adopt)

> **Numeric or absolute claims in docs must carry a date or a verification command in the same
> sentence — so they rot loudly instead of silently.**
>
> 1. Any count (`769 pass`, `512-frame`, `65 pods`) is written as `769 pass (measured 2026-12-15,
>    npm test)` or `512-frame ring (public/winkit.mjs RunJournal)`. Undated numbers are presumed
>    stale at review.
> 2. Absolutes (`never`, `always`, `no bugs`, `100%`) require a scoped subject + date, or they are
>    rewritten to aspiration language pointing at the measured section.
> 3. Checkbox flips require an evidence pointer on the same line (test run, live-test section, or
>    commit) — TODO §4 rotted precisely because flips had no pointer discipline.
> 4. Doc-touching PRs run `node sprint/45-docstruth.mjs --json | …` and paste the delta:
>    new numeric claims without date/command, and any new missing-file paths, block the doc change.
>    (Tool extension path: flag numeric lines lacking `\d{4}-\d{2}-\d{2}` or a backticked command
>    as `budget-violation` candidates — deliberately not implemented in v1; human judgment first.)

## 6. Verification log (this build, 2026-12-15)

- `node --check sprint/45-docstruth.mjs` → OK (v1 false-missing 177 → v2 routes/templates
  classified, missing-files 8, all explained).
- `node sprint/45-docstruth.mjs --json` → 361 occurrences (numeric 48 · path 234 · absolute 13 ·
  checkbox 58 · version 8).
- `npm test` → 770 tests / 769 pass / 0 fail / 1 skipped. `npm run gauntlet` → score 100.
  `npm run typecheck` → exit 0. `npm run lint` → exit 0. (`npm run build` NOT re-run — claim 31.)
- `git apply --check` in temp copy → exit 0, 4/4 files; apply → OK; real docs untouched
  (`git status` empty for all four paths).
- Known deltas incorporated and re-verified, with one correction: suite pass count 769 ✓
  (total 770 incl. skip); daemon canonical at `public/winkit.mjs` ✓ (`:35` VERSION 0.2.0);
  two post-fuzz bugs fixed ✓ (R1/R2 in `tests/compute-regression.test.mjs`); supervisor landed
  in `scripts/` ✓.
