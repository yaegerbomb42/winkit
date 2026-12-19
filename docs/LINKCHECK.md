# LINKCHECK — site local reference checker

`ops/scripts/linkcheck.mjs` checks that every local reference in the site
resolves on disk. Read-only: it never edits a file.

## What it checks

GitHub Pages serves this repo root as the site root, so refs resolve with
that assumption:

- **HTML** (`index.html` + `apps/**/*.html`): `src`, `href`, `action`,
  `poster`, `srcset`. Refs inside HTML comments are ignored.
- **CSS** (`assets/**` + `apps/**`): `url(...)` and string `@import`.
- **Manifests**: every `icons[].src`.
- **Fragments**: `#id` refs must match an `id`/`name` in the target HTML.

External URLs, dynamic inline-JS values, and backend runtime endpoints
(`/socket.io/`, `/api/`, `/ws`) are skipped.

## Usage

```bash
node ops/scripts/linkcheck.mjs              # table output
node ops/scripts/linkcheck.mjs --json       # machine-readable
node ops/scripts/linkcheck.mjs --quiet      # tables + broken refs only
node ops/scripts/linkcheck.mjs --report LINKCHECK-REPORT.md
```

Exit codes: `0` every local ref resolves · `1` at least one broken ref ·
`2` usage error / not a site repo root.
