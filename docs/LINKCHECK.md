# LINKCHECK — hub + apps local reference checker

`ops/scripts/linkcheck.mjs` is the repeatable version of the link half of the
QA-LINKS audit (`QA-LINKS.md`). Read-only: it never edits a file.

## What it checks

The GitHub Pages user site is served with this repo root as the site root, so
every local ref is resolved with that assumption:

- **HTML** (hub `index.html` + `apps/**/*.html`): `src`, `href`, `action`,
  `poster` and `srcset` candidates. Refs inside HTML comments are ignored.
- **CSS** (`assets/**` + `apps/**`): `url(...)` and string `@import`.
  Bare package imports (e.g. `@import "tailwindcss"`) are skipped.
- **Manifests** (hub + apps `manifest.webmanifest` / `manifest.json`): every
  `icons[].src`.
- **Fragments**: `#id` refs, both same-file and `path/index.html#id`, must match
  an `id`/`name` in the target HTML.

A ref passes when it is an existing file, an existing directory with
`index.html`, or extensionless with a `<ref>.html` sibling. External URLs
(`http(s)://`, `//host`, `data:`, `mailto:`, `tel:`, `javascript:`, `blob:`) are
counted as skipped and never fetched. Dynamic values (inline-JS expressions in
an attribute) and backend runtime endpoints (`/socket.io/`, `/api/`, `/ws`) are
skipped as non-static/non-files.

## Usage

```bash
node ops/scripts/linkcheck.mjs              # table output
node ops/scripts/linkcheck.mjs --json       # machine-readable
node ops/scripts/linkcheck.mjs --quiet      # tables + broken refs only
node ops/scripts/linkcheck.mjs --report LINKCHECK-REPORT.md
```

Exit codes: `0` every local ref resolves · `1` at least one broken ref ·
`2` usage error / not a site repo root.

## Latest run — 2026-12-17 (branch `muse/sq3-linkcheck`)

30 HTML, 14 CSS, 11 manifest files · **174 refs checked, 173 OK, 1 broken,
30 skipped** · exit `1`.

| Group | Files | Refs | OK | Broken | Skipped |
|---|---|---|---|---|---|
| (hub) | 3 | 21 | 21 | 0 | 5 |
| curaitor | 3 | 4 | 4 | 0 | 0 |
| drive | 3 | 4 | 3 | 1 | 0 |
| dweebs-orig | 3 | 27 | 27 | 0 | 2 |
| gamewithfam | 16 | 40 | 40 | 0 | 13 |
| loop | 3 | 6 | 6 | 0 | 2 |
| puckoff | 4 | 9 | 9 | 0 | 7 |
| stickshot-orig | 2 | 3 | 3 | 0 | 0 |
| winkit | 16 | 56 | 56 | 0 | 1 |
| world | 2 | 4 | 4 | 0 | 0 |

The only broken ref is the already-known QA-LINKS finding (report-only, app
territory, not fixed here):

```
apps/drive/index.src.html:318  script[src]="/src/main.ts"  -> missing
```

That file is the Vite build input, not the deployed Drive entry
(`apps/drive/index.html` resolves cleanly). The drive lane owns it; per
`QA-LINKS.md` the fix is to keep it out of the served tree rather than rewrite
the TS path for Pages.

The hub and every deployed app entry have zero broken local refs.
