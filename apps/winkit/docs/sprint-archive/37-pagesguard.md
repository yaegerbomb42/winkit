# PAGES GUARDIAN BUILDER-37 — `sprint/37-pagesguard.mjs`

Status: **built incrementally (minimal `audit` → run/read back → expanded),
fixture-tested (5/5), and run against the real repo** including a fresh
integrity snapshot of today's export at `sprint/37-manifest.json`.
Pure Node builtins; read-only git only (`ls-files`, `rev-parse`). No git
writes, no source edits outside `sprint/37-*`.

Why this exists: sprint/29 proved the committed export under `apps/winkit/`
**is** the live GitHub Pages deployment (DO-NOT-UNTRACK). This tool guards
that deployment against the specific ways it silently breaks: a referenced
chunk deleted/never committed, a chunk edited without updating the HTML,
`basePath` drifting from the served prefix, or `src/` moving ahead of the
export without a rebuild.

---

## 1. Design

Script: `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/37-pagesguard.mjs`
Options: `--app <path>` (default `apps/winkit`, relative to repo root;
`--repo <path>` overrides root discovery, `--prefix` overrides the expected
served prefix, defaulting to `/` + app path).

| Command | Behaviour |
|---|---|
| `audit` (default) | Parses `src`/`href` `/_next/…` references from `<app>/index.html` + `404.html`; **every referenced file must exist on disk** (missing ⇒ FAIL `asset.missing`, naming the URL + referencing HTML). Unreferenced `_next` files (tracked ∪ on-disk, excluding the 3 runtime manifests `_buildManifest.js`/`_ssgManifest.js`/`_clientMiddlewareManifest.js`) are listed as **stale candidates (WARN)** — caveat in §3. Freshness: newest mtime among **tracked** `src/**` (`git ls-files`) vs newest export output (`index.html`/`404.html`/tracked+disk `_next`); src newer by **>60 s ⇒ WARN** `freshness.stale-export` naming the newest src file. Tracked-export sanity: `git ls-files <app>/_next` count/bytes, `.nojekyll` at repo root (absent ⇒ FAIL — Jekyll would drop `_next/`), and `basePath` consistency: `next.config.ts` basePath must equal the expected prefix **and** every HTML `_next` ref must start with it (mismatch ⇒ FAIL). Audit report also carries `sha256` per referenced asset. Exit 1 on any FAIL; `--json` supported. |
| `snapshot --out <file>` | Writes `{generatedAt ISO, app, assets:[{path (repo-relative), bytes, sha256}]}` for referenced+existing assets (creates parent dirs). Exits 1 if any referenced asset is missing (snapshot of a broken export is still written, loudly). |
| `verify --manifest <file>` | Re-hashes current referenced assets vs manifest: `MISSING` (in manifest, gone from disk), `MISMATCH` (bytes/sha256 differ), `REMOVED` (on disk, no longer referenced), `NEW` (referenced now, not in manifest). **Exit 1 on MISSING/MISMATCH**; NEW/REMOVED are reported but non-failing (they signal an intentional rebuild — re-snapshot). |

## 2. Fixture tests — `sprint/37-pagesguard.test.mjs`

Temp app tree mimicking the export shape (`apps/winkit/{index.html,404.html,
next.config.ts,_next/static/chunks/{a.js,b.css},src/index.ts}` + root
`.nojekyll`, git-init + commit, mtimes pinned via `utimesSync`):

```text
$ node --check sprint/37-pagesguard.mjs && node --check sprint/37-pagesguard.test.mjs
TOOL-CHECK-OK / TEST-CHECK-OK
$ node --test sprint/37-pagesguard.test.mjs
✔ complete export PASSes (refs exist, basePath ok, fresh, no stale)
✔ deleted referenced chunk FAILs naming it            (exit 1, MISSING …/a.js)
✔ src newer than export by >60s WARNs stale-export     (src/index.ts named, gate still exit 0)
✔ basePath mismatch FAILs                              (/apps/other vs /apps/winkit)
✔ snapshot -> verify OK; tamper one byte -> verify MISMATCH (exit 1, b.css named)
ℹ tests 5 · pass 5 · fail 0 · duration ~623 ms
```

## 3. Real-repo results (today's export)

```text
$ node sprint/37-pagesguard.mjs audit --app apps/winkit
pagesguard audit — app apps/winkit (prefix /apps/winkit) repo /Users/yaeger/Desktop/winkit
  referenced assets: 9  missing: 0
  stale candidates: 0
  tracked _next: 12 file(s), 1354200 bytes
  .nojekyll at repo root: present
  basePath: config="/apps/winkit" expected="/apps/winkit"
  freshness: fresh (delta 0s; newest src apps/winkit/src/lib/vps-proxy.ts @ 2026-12-15T20:23:13.766Z,
              newest export apps/winkit/index.html @ 2026-12-15T20:23:13.748Z)
  verdict: PASS (0 fail, 0 warn)          # exit 0
```

Numbers worth quoting:

- **Referenced assets: 9, missing: 0, stale candidates: 0.** Union of refs
  from `index.html` (9 unique: 7 `src` + 3 `href`, `0j1we3cwg31qe.js` in both)
  and `404.html` (8, a subset). Every referenced chunk/css exists on disk.
- **Tracked `_next`: 12 files, 1,354,200 bytes** = the 9 referenced assets
  (1,353,805 B) + 3 runtime manifests (395 B: `_buildManifest.js`,
  `_clientMiddlewareManifest.js`, `_ssgManifest.js` under
  `_next/static/axC834Bovp9A2pFZkQQlP/`). On-disk `_next` is exactly those
  12 files — no untracked extras, no missing tracked files. (Caveat on
  “stale”: Turbopack/Next runtimes can load chunks dynamically at runtime
  that never appear in HTML `src`/`href`; today the sets coincide, but a
  future stale-candidate WARN still needs a human/runtime check before
  deletion — the tool only ever WARNS on these.)
- **Freshness verdict: `fresh` by mtime (delta 0 s), with an honesty caveat.**
  In this checkout *every* file carries the same migration-copy mtime
  (`2026-12-15T20:23:13Z`; newest tracked src `src/lib/vps-proxy.ts` vs
  newest export `index.html` differ by 18 ms), so mtime ordering here
  proves “nothing was edited after the copy”, not “export was built after
  src”. The check earns its keep in a working tree where a developer edits
  `src/` after building (fixture test 3) and would need git-log dates, not
  mtimes, for a commit-level staleness proof — future work, not claimed here.
- **Snapshot artifact:** `sprint/37-manifest.json`
  (`generatedAt 2026-12-16T03:00:13.147Z`, app `apps/winkit`, 9 assets with
  repo-relative paths + bytes + sha256 — e.g. largest
  `1qhvt0a8t0q26.js` 677,679 B sha256 `f633886a…`). Standalone
  `verify --manifest sprint/37-manifest.json` immediately after: **9/9 OK,
  PASS, exit 0.** Refresh it whenever the export is rebuilt/recommitted;
  diffing it in CI is the deploy-integrity gate (a chunk edited without a
  rebuild, or vice versa, shows up as MISMATCH/NEW/REMOVED).

### `.git` size note (from sprint/29, not re-litigated here)

sprint/29 measured `.git` at **432,233,748 B (412.2 MiB, fs walk; `du`
≈417M)** for this repo, dominated by tracked media/binaries (largest:
`media/minimax-reel.mp4` 11.0 MB, a stack of `apps/puckoff` PNGs ~5 MB each)
— **not** by the 1.35 MB Pages export this tool guards. Largest-file risk
is flagged there as separate future work (e.g. Git LFS or asset hosting for
media); **no history rewrite is proposed in this round**, and nothing here
depends on it: Pages serves the committed export at any repo size, and
`pagesguard` only reads the working tree.

## 4. Usage

```zsh
cd /Users/yaeger/Desktop/winkit/apps/winkit
node sprint/37-pagesguard.mjs audit --app apps/winkit
node sprint/37-pagesguard.mjs snapshot --app apps/winkit --out sprint/37-manifest.json
node sprint/37-pagesguard.mjs verify --app apps/winkit --manifest sprint/37-manifest.json
node --test sprint/37-pagesguard.test.mjs
```

Suggested gate placement (for the integrator, not done here): after every
Pages rebuild+commit, run `snapshot` and commit the refreshed
`37-manifest.json` with the export; in CI, `verify` against the committed
manifest before deploy — a deleted chunk or a half-copied export then fails
loudly instead of shipping a blank page.
