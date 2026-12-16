# INTEGRATOR-10 — Merge order & integration plan (Winkit, sprint 01–09 → codebase)

> Status: plan only. This file does not edit source. Sprint 01–09 outputs are
> produced in parallel; their contents are **not** assumed here — only their
> planned filenames (`sprint/01-*.md` … `sprint/09-*.md`) are referenced.
> The integrator fills in the slug column at freeze time (Step 0).
>
> Repo: `/Users/yaeger/Desktop/winkit` (yaegerbomb42.github.io) · app:
> `apps/winkit` (static-exported Next app) · branch at writing time: **`main`**
> (tracking `origin/main`), **do not push without explicit user say-so.**

---

## 0. Verified snapshot (checked locally, 2026-12-15)

| Fact | Evidence |
|---|---|
| Daemon is one file, **13,647 lines** / 760,331 bytes | `wc -l public/winkit.mjs` |
| Daemon lives at `apps/winkit/public/winkit.mjs` in the index, but HEAD has it at `apps/winkit/winkit.mjs` — a **pure rename is already staged** (`R winkit.mjs -> public/winkit.mjs`, 0 insertions) and not yet committed | `git status` / `git diff --cached --stat` |
| Consumers already expect the new path | `scripts/dev.mjs` (`DAEMON = public/winkit.mjs`), `package.json` (`dev:daemon`), `scripts/sync-embedded-vm.mjs` |
| Daemon has no import side effects (`IS_MAIN` guard; "Importing this module (tests) has no side effects") | `public/winkit.mjs:1-60` |
| VM files exist twice: `vm/*` on disk **and** an `EMBEDDED_VM_FILES` one-line JSON literal (~line 9024, tens of KB on one line) inside the daemon; `scripts/sync-embedded-vm.mjs` regenerates it and `tests/embedded-vm-sync.test.mjs` asserts equality | `scripts/sync-embedded-vm.mjs`, `tests/embedded-vm-sync.test.mjs:15` |
| Tests: 70 files `tests/*.test.mjs`, run via `npm test` (`node --import ./tests/register-ts-loader.mjs --test tests/*.test.mjs`) | `package.json` |
| Scripts today | `scripts/{dev,build-pages,seed-admin,import-provider-keys,sync-embedded-vm,gauntlet,bench-context,bench-jit,export-vm-context,probe-profiles,tournament}.mjs` |
| Pages build: `scripts/build-pages.mjs` renames `src/app/api` → `.api-pages-backup`, builds with `NEXT_EXPORT_PAGES=true` (see `next.config.ts`: `output:"export"`, `basePath:"/apps/winkit"`, `trailingSlash:true`), restores `api/` in `finally` | `scripts/build-pages.mjs`, `next.config.ts` |
| Generated Pages output is **tracked** at app root (`index.html`, `404.html`, `_next/`, `__next.*.txt`, … — 318 tracked files in `apps/winkit`) while `.next/` and `out/` are gitignored | `git ls-files`, `.gitignore` |
| `.env.example` documents **18 unique** vars; code reads many more (see README §7 and §4 below) | grep method in `10-README.md` |

**Consequence:** until Commit 0 (the staged rename) lands, `npm run dev`,
`npm run dev:daemon` and `sync-embedded-vm` point at a path that only exists
in the index. Land or deliberately revert that rename **first**; never let a
sprint patch be written against the old root path.

---

## 1. Step 0 — Freeze & inventory (before any merge)

```zsh
cd /Users/yaeger/Desktop/winkit/apps/winkit
ls sprint/01-*.md sprint/02-*.md … sprint/09-*.md   # record actual slugs below
git status                                            # expect: staged rename + sprint/ untracked only
```

Fill this table from the filenames only (do not merge by reading prose into
code blindly — each sprint file must name its target files; if it doesn't,
send it back):

| Sprint | Source file (fill at freeze) | Landing zone (§2) | Risk files touched | Gate tests |
|---|---|---|---|---|
| 01 | `sprint/01-*.md` → ______ | ______ | ______ | ______ |
| 02 | `sprint/02-*.md` → ______ | ______ | ______ | ______ |
| 03 | `sprint/03-*.md` → ______ | ______ | ______ | ______ |
| 04 | `sprint/04-*.md` → ______ | ______ | ______ | ______ |
| 05 | `sprint/05-*.md` → ______ | ______ | ______ | ______ |
| 06 | `sprint/06-*.md` → ______ | ______ | ______ | ______ |
| 07 | `sprint/07-*.md` → ______ | ______ | ______ | ______ |
| 08 | `sprint/08-*.md` → ______ | ______ | ______ | ______ |
| 09 | `sprint/09-*.md` → ______ | ______ | ______ | ______ |
| 10 | this file + `10-README.md` + `10-preflight.md` | `sprint/`, then root `README.md` / `scripts/preflight.mjs` when approved | `README.md`, `.env.example` | env-coverage re-grep (§5) |

Rules:

- One **daemon owner** and one **web owner** for the whole sprint. Nobody else
  edits `public/winkit.mjs` or its `EMBEDDED_VM_FILES` line in parallel.
- A sprint deliverable that spans layers is **split into one commit per
  layer** (§6), never one giant commit.
- If a sprint file proposes a dependency, a new top-level directory, or a new
  env var, it is not landed until `package.json` / `.env.example` /
  `10-preflight.md` are updated in the same commit (§2, root row).

---

## 2. Landing zones — where each kind of sprint output goes

Classify every sprint artifact by type; the type decides the path. This is
the mapping the integrator applies per sprint, whatever its slug turns out to be.

| Artifact type | Lands in | Existing pattern to copy | Notes |
|---|---|---|---|
| One-shot CLI, launcher, doctor/preflight, seed/import, bench, sync tool | `scripts/<name>.mjs` | `scripts/dev.mjs`, `scripts/seed-admin.mjs` (shebang, `node:` imports, no new deps by default) | Add a `package.json` script entry in the same commit. Preflight spec → `scripts/preflight.mjs` (`10-preflight.md`). |
| OS supervisor / service (launchd plist, systemd unit, wrapper) | `scripts/` for the wrapper + `scripts/service/` (or `deploy/`) for unit files | none yet — this is new; keep units as templates with `__APP_DIR__` placeholders, never absolute user paths baked in | Until merged, README must label it "once merged" (§10-README §5). Daemon's *internal* 24/7 `AutonomousSupervisor` already exists in `public/winkit.mjs` — an OS service only keeps the daemon process alive; do not confuse the two. |
| Pure helper shared by daemon and/or web (no I/O, no framework) | `shared/<name>.mjs` (+ `shared/<name>.d.mts` if TS imports it) | `shared/tool-risk.mjs` + `shared/tool-risk.d.mts`, `shared/contexts.mjs` | Daemon imports `../shared/*.mjs` — that relative path only resolves from `public/`. Do not move the daemon again without fixing imports. |
| Daemon behaviour: HTTP routes, VM/container lifecycle, scheduler, provider gateway, vault, pairing/auth policy, pool/hosted slots, compaction | `public/winkit.mjs` (small hunks only) | section banners `/* ── … ── */` inside the file; exported pure functions (`poolConfig`, `hostedConfig`, `compactionConfig`, …) are the test surface | Highest conflict risk (§3). One owner, smallest possible diff, preserve exported names/signatures — 70 test files import them. |
| In-VM code (computer/browser/contexts/library/models/plugins MCPs, pretool hook, Python control daemon) | `vm/<name>.cjs` / `vm/winkit_daemon.py`, **then run `node scripts/sync-embedded-vm.mjs`** | `vm/*.cjs` headers; sync script rewrites the `EMBEDDED_VM_FILES` literal | The sync output is part of the same commit as the `vm/` change and the daemon commit — never commit one without the other (`tests/embedded-vm-sync.test.mjs` fails otherwise). |
| Web server logic (auth, vault server side, compute routing, persistence) | `src/lib/server/<name>.ts` | `src/lib/server/{auth,vault,compute,local-pair,http,persistence}.ts` | Server-only: never import from client components. Env vars read here must appear in `.env.example` in the same commit. |
| Web client logic / types / settings | `src/lib/<name>.ts`, `src/lib/providers/*`, `src/lib/connectors/*` | `src/lib/daemon.ts`, `src/lib/settings.ts`, `src/lib/agent.ts` | Keep daemon protocol types in sync with `public/winkit.mjs` payloads (e.g. `DaemonState` in `src/lib/daemon.ts`). |
| API routes | `src/app/api/<area>/route.ts` (+ `_shared.ts`/`lib.ts` helpers beside them) | `src/app/api/**` | **Pages-build hazard:** `scripts/build-pages.mjs` physically moves `src/app/api` aside. A new route must not be assumed to exist in the static export; check `next.config.ts` branch it lands under. |
| UI | `src/components/<Name>.tsx`, page wiring in `src/app/page.tsx` / `layout.tsx` | `src/components/*.tsx` | No new CSS framework; Tailwind v4 is already wired (`postcss.config.mjs`). |
| Database schema | `src/db/schema.ts` (+ drizzle config if a migration is truly added) | `src/db/index.ts` (null-safe when `DATABASE_URL` unset — keep that property) | Postgres is optional; file/IndexedDB fallbacks must keep working with no `DATABASE_URL`. |
| Tests | `tests/<area>.test.mjs` | `tests/helpers.mjs` (temp `WINKIT_HOME`), `tests/register-ts-loader.mjs` | `npm test` globs `tests/*.test.mjs` — no registry edit needed. New env-dependent tests must save/restore `process.env` (pattern in `tests/hosted-slots.test.mjs`, `tests/catalog.test.mjs`). |
| Root config | `package.json` (scripts/deps), `next.config.ts`, `tsconfig.json`, `eslint.config.mjs`, `.gitignore`, `.env.example` | — | Serialise: only the integrator edits these. `next.config.ts` has two modes (server vs Pages export) — a change must be checked against both. `AGENTS.md` is regenerated by `next dev`; do not hand-edit it as a sprint deliverable. |
| Docs | planning specs stay in `sprint/`; durable docs → `docs/notes/NN-<slug>.md`; user-facing → root `README.md`, `WHY.md` stays as-is | `docs/notes/01…08-*.md` | `10-README.md` is a *draft*: it replaces root `README.md` only in the final docs commit (§6). |

---

## 3. Conflict risks — the 13,647-line `public/winkit.mjs`

1. **Single-file gravity.** Routes, VM lifecycle, gateway, vault, scheduler,
   supervisor, pool and compaction all live in one file. Two sprint branches
   editing different sections still conflict textually if hunks are large.
   Mitigation: patch by section banner, hunks ≤ ~1 screenful, rebase onto
   latest `main` before each daemon commit, daemon owner merges serially.
2. **`EMBEDDED_VM_FILES` line (~9024) is a guaranteed conflict magnet.**
   `sync-embedded-vm.mjs` rewrites the whole line. Any two `vm/` changes —
   or a `vm/` change plus any daemon change that a careless formatter touches
   near that line — collide. Mitigation: `vm/` changes land in their own
   serialised commit (vm edit + sync together); never run a formatter over
   the daemon; never hand-edit the literal.
3. **Top-of-file env/constants block (lines ~36–57)** concentrates
   `WINKIT_PORT`, `WINKIT_HOST`, `WINKIT_APP`, `WINKIT_HOME`,
   `WINKIT_MAX_TOKENS`, idle timers, TTLs. Every sprint that adds an env var
   touches this neighbourhood. Mitigation: integrator owns this block;
   new vars also go to `.env.example` in the same commit (§5).
4. **Exported-function surface is the test API.** Tests import the daemon
   directly (import is side-effect-free). Renaming/re-signaturing an export
   (`poolConfig(env)`, `hostedConfig(env)`, `compactionConfig(env)`,
   `proxyPortFrom(runDir, env)`, …) breaks tests outside the sprint.
   Mitigation: additive exports preferred; signature changes update all
   callers + tests in the same commit.
5. **Path assumption.** `../shared/*` imports assume the daemon sits in
   `public/`. Landing Commit 0 makes this true; any future move must update
   `scripts/dev.mjs`, `package.json`, `scripts/sync-embedded-vm.mjs` together.
6. **Generated-artifact churn.** Tracked Pages output at app root
   (`index.html`, `_next/`, …) plus gitignored `.next/`, `out/`,
   `.api-pages-backup/` (transient, during `build-pages.mjs`). An interrupted
   build can leave `src/app/api` missing and the backup present.
   Mitigation: after any pages build, `ls src/app/api` and `git status`
   before committing; never `git add -A` (§6).
7. **`next.config.ts` dual mode.** Server build vs `NEXT_EXPORT_PAGES=true`
   export diverge (API routes exist only in server mode). A sprint that
   adds an API route "works in dev" and silently vanishes from Pages.
   Mitigation: gate in §5 runs both builds and reports which mode was checked.

---

## 4. Env-var contention (feeds §5 gate)

Verified by grep (method in `10-README.md` §7): `.env.example` has 18 unique
keys and **all 18 are read in code** — some only via `env.WINKIT_*` on
`env = process.env`-defaulted parameters (`poolConfig`, `hostedConfig`,
`compactionConfig` in the daemon), which a naive `process.env.` grep misses.
Code reads **38 further host-relevant vars** that `.env.example` does not
mention (daemon port/host/home, vault key, idle timers, hosted-host fitting,
catalog, scheduler, …) — 56 table entries in the README vs 18 in
`.env.example`, scripted-diff verified (see `10-README.md` §7.4). Full
table: `10-README.md` §7.

Rule for integrators: **a sprint PR that reads a new `WINKIT_*` var without
adding it to `.env.example` (with default + meaning) and to the README table
is incomplete.** The §5 coverage re-grep is the acceptance test.

---

## 5. Verification gates (per commit, cheapest first)

Run from `apps/winkit`. Stop at the first red gate; fix forward in the same
sprint commit, do not stack a fixup branch on `main`.

```zsh
# syntax of the daemon (fast, catches truncation)
node --check public/winkit.mjs

# targeted tests for the touched area, e.g.
node --import ./tests/register-ts-loader.mjs --test tests/embedded-vm-sync.test.mjs

# full suite (70 files)
npm test

# types + lint
npm run typecheck
npm run lint

# server build (API routes present)
npm run build

# Pages export build (API dir moved aside and restored — verify afterwards)
node scripts/build-pages.mjs && test -d src/app/api && echo "api restored"

# daemon smoke (no Docker needed: dev launcher defers Docker start)
npm run dev:daemon &  # then, in another shell:
curl -s http://127.0.0.1:7777/ping     # expect {"winkit":true,"version":"0.2.0"}
```

Docker/VM smoke (pull/build `ghcr.io/yaegerbomb42/winkit-desktop`, start a
workspace VM) is a **manual, opt-in gate** — it needs a Docker runtime and
network/time; it is never part of the default commit loop. Record whether it
was run for the sprint; "not run (no Docker)" is an honest, acceptable entry.

Env-coverage gate (run at freeze and again before the final docs commit):

```zsh
grep -rhoE 'process\.env\.[A-Z0-9_]+|env\.WINKIT_[A-Z0-9_]+|e\.WINKIT_[A-Z0-9_]+|os\.environ\.get\("[A-Z0-9_]+"' \
  public/winkit.mjs src scripts vm shared --include='*.mjs' --include='*.ts' --include='*.tsx' --include='*.cjs' --include='*.py' \
  | grep -oE '[A-Z][A-Z0-9_]*[A-Z0-9]' | sort -u
diff <(grep -oE '^[# ]*[A-Z][A-Z0-9_]*=' .env.example | tr -d '# =') <(echo "<host-relevant list from 10-README.md §7>")
```

(Adjust the second list to the README table; the point is a reviewed diff,
not a blind pass.)

---

## 6. Safe commit sequence (branch `main`, local only, **never push unprompted**)

Current state: on `main`, up to date with `origin/main`, one staged pure
rename, `sprint/` untracked. Recommended sequence — each step is one small
commit, verified (§5 gates relevant to its layer) before the next begins.
Stage files **by explicit path**, inspect `git diff --cached --stat`, and
never use `git add -A` / `git commit -a` in this repo (tracked generated
Pages output makes broad staging dangerous).

| # | Commit (suggested message) | Contents | Verify before committing |
|---|---|---|---|
| 0 | `chore(winkit): land winkit.mjs → public/ rename` | **Only** the already-staged rename. Confirm with the user first — it predates this sprint and is not integrator-authored. | `node --check public/winkit.mjs`; `curl /ping` smoke; `grep -rn "winkit.mjs" scripts/ package.json` shows only `public/` paths |
| 1 | `docs(sprint): add sprint 01–10 specs` | `sprint/01-*.md` … `sprint/10-*.md` (specs/drafts only, no source) | `git status` shows only `sprint/` |
| 2 | `feat(scripts): preflight checks for fresh clones` | `scripts/preflight.mjs` (from `10-preflight.md`) + `package.json` script + `tests/preflight.test.mjs` | spec §exit criteria; targeted test |
| 3.. | per sprint, layer-split: `feat(shared): …`, `feat(daemon): …`, `feat(vm): … (+embedded sync)`, `feat(scripts): …`, `feat(web): …`, `test(winkit): …` | One sprint × one layer per commit (§2). `vm/` commits always include the regenerated `EMBEDDED_VM_FILES` line. | §5 gates for that layer; full `npm test` before any `daemon`/`vm` commit |
| N−1 | `feat(config): document all env vars in .env.example` | `.env.example` reconciled to README §7 (add missing host vars with defaults; keep comments) | §5 env-coverage re-grep reviewed |
| N | `docs(readme): replace README with integrator draft` | root `README.md` ← `10-README.md` (adapt header note), `sprint/` retained as planning archive | links/commands re-checked against `package.json` |

Branch policy: the user has not asked for a branch; the repo is on `main`.
Safest practice that respects "never push without say-so": either (a) ask the
user to approve a working branch (`git switch -c sprint/integrator-10`) off
`main` for this sequence, or (b) if they prefer `main` directly, make the
local commits above on `main` and **stop before any push/PR**. Do not create
remotes, tags, or releases. Rollback is per-commit `git revert <sha>` (a
`vm/` revert and its embedded-sync revert must be reverted together);
avoid `reset --hard` on a shared `main`.

Close-out checklist:

- [ ] `git status` clean except known-ignored build dirs; no `.api-pages-backup/`, no stray `out/` staged.
- [ ] `npm test`, `npm run typecheck`, `npm run lint` green; server build green; Pages build green **and** `src/app/api` verified restored.
- [ ] Daemon `/ping` smoke recorded; Docker VM smoke recorded as run/not-run.
- [ ] Env coverage: `.env.example` ⊇ host-relevant vars in README §7; diff reviewed.
- [ ] No push performed; user told the commit list and left to decide push/PR.

---

## 7. Open decisions for the user (not integrator assumptions)

1. Commit the pre-existing staged rename as Commit 0, or unstage/revert it?
2. Work on `main` directly (local commits only) or on a sprint branch?
3. Tracked generated Pages output at app root: keep committing it, or untrack
   it in a dedicated cleanup commit (do not bundle with sprint work)?
4. Supervisor/service deliverable: which sprint owns it, and does it land as
   `scripts/` template units or a Node wrapper? README §5 stays "once merged"
   until that lands.
