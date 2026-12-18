# E2E smoke & integrity suite

A fast, deterministic, **zero-dependency** Node 22 test suite (`node:test` +
`node:assert/strict`, Node built-ins only, **no network**) that guards the
GitHub Pages hub tree: every app under `apps/<slug>/`, the
`YAEGER_API_BRIDGE` contract, secret hygiene, and the `server/yaeger-api`
backend sources. It runs from the repo root in well under 10 seconds.

## Run it

```bash
node --test tests/e2e/
```

That is the entire contract — no `npm install`, no build step. CI runs the
same command on every pull request and on pushes to `main`
(see `.github/workflows/e2e-smoke.yml`).

Individual checks can be run on their own, e.g.:

```bash
node --test tests/e2e/broken-refs.test.mjs
node --test tests/e2e/secrets.test.mjs
```

All paths are resolved relative to the repo root (derived from the test
files' own location), so the suite also works from any working directory.

## What is checked

| # | Test file | Check |
|---|-----------|-------|
| 1 | `apps-index.test.mjs` | Every directory in `apps/*` has an `index.html` that parses sanely: `<!doctype html>`, `<html>`, `<head>`, a non-empty `<title>`, a `<meta name="viewport">`, and balanced `<script>…</script>` tags. Script balancing is a sequential scan, so a `"<script>"` string inside bundled JS does not count as an unbalanced open tag. |
| 2 | `broken-refs.test.mjs` | No broken local references in **any** `apps/**/*.html` (recursive). Extracts `<script src>`, `<link href>` (stylesheet / icon / apple-touch-icon / mask-icon / manifest / modulepreload / preload), and `<img src>`; verifies each local target exists on disk. Relative refs resolve against the HTML file's directory; root-absolute refs (`/x/y`) resolve against the repo root (GitHub Pages serves the repo root, so `/apps/winkit/_next/…` resolves correctly). Query/hash are stripped and `%`-escapes decoded. External (`http(s):`, `//`), `data:`, `blob:`, `mailto:`, `javascript:`, and pure fragment/query refs are skipped. `<a href>` is deliberately **not** checked. |
| 3 | `bridge.test.mjs` | YAEGER_API_BRIDGE integrity: runs `node ops/scripts/check-bridge.mjs` via `child_process` (`process.execPath`) and asserts exit code 0 plus `PASS` in its output. Independently asserts every bridged HTML file has exactly one `<!-- YAEGER_API_BRIDGE -->` open marker and one `<!-- /YAEGER_API_BRIDGE -->` close marker (files with neither are the known bridge-less exceptions the upstream checker already sanctions: `apps/loop/**`, `apps/winkit/**`). |
| 4 | `secrets.test.mjs` | Secrets/leaks. File list comes from `git ls-files` (tracked files) plus untracked non-ignored files (`git ls-files --others --exclude-standard`, so a just-created scratch secret is caught *before* commit); if git is unavailable it falls back to a filesystem walk excluding `.git` and `node_modules`. Asserts no tracked `.env` / `.env.*` (except `.env.example`), `*.pem`, `*.key`, `id_rsa*`, or `*.bak.*` files. Scans text files under 2 MB (binary sniff: no NUL in the first 4 KiB) for high-confidence token shapes: private-key headers, AWS access-key IDs, GitHub tokens, Anthropic/OpenAI-style `sk-…` keys, Slack tokens, Google API keys, and Groq keys (patterns live in `lib/secrets.mjs`). Hits are reported as `file:line` with the value **redacted** (prefix fragment + length only). |
| 5 | `server.test.mjs` | `server/yaeger-api`: `node --check` passes on `server.mjs` and `realtime.mjs`; `realtime.mjs` statically exports `setupRealtime` (regex on the source — the module is deliberately **not** imported, since `socket.io` may not be installed); `package.json` is valid JSON with `"type": "module"`; `docker-compose.yml` exists. Also `node --check` on every `.mjs`/`.js` file under `ops/scripts/`. |
| 6 | `app-packages.test.mjs` | Every `apps/<slug>/package.json` (when present) is valid JSON. |

Every failure message names the file and the concrete reason (and, for broken
refs, the resolved missing target path; for secrets, the redacted match).

## Layout

```
tests/e2e/
  README.md                  this file
  index.js                   directory-entry shim (see below)
  allowlist.mjs              documented exceptions (see below)
  apps-index.test.mjs        check 1
  broken-refs.test.mjs       check 2 (+ helper unit tests)
  bridge.test.mjs            check 3
  secrets.test.mjs           check 4 (+ scanner unit tests)
  server.test.mjs            check 5
  app-packages.test.mjs      check 6
  lib/
    repo.mjs                 repo-root resolution, app/HTML walks
    html.mjs                 quote-aware tag/attr parsing, ref resolution,
                             script balancing, sanity + bridge-marker counts
    git.mjs                  tracked-file listing with walk fallback
    secrets.mjs              filename rules + secret patterns + redaction
```

Shared helpers live in `lib/*.mjs`; tests are `*.test.mjs` at this level so
`node --test tests/e2e/` discovers them (and only them).

`index.js` is a small CommonJS shim, not a test: on Node 22,
`node --test tests/e2e/` executes the directory as a main entry point
(directory entry resolution looks for `index.js`) rather than expanding it
to the test files inside, which would fail with `MODULE_NOT_FOUND` before
anything ran. The shim imports every `*.test.mjs` in sorted order, so the
required command runs exactly the same tests as the glob form
`node --test "tests/e2e/*.test.mjs"`. On Node versions that expand
directories natively, test discovery ignores `index.js` and runs the tests
directly. Do not rename it to `.mjs` — directory entry resolution does not
consider `index.mjs`.

## The allowlist (`allowlist.mjs`)

CI must be green on today's tree, so a small number of **pre-existing,
intentional** quirks are allowlisted — each entry requires a `reason` stating
why it is not a real problem. Prefer fixing a genuine broken reference over
allowlisting it. Current entries:

- **Broken ref (1):** `apps/drive/index.src.html` → `/src/main.ts`. This file
  is the Vite *dev-server* entry template for `apps/drive`: under
  `vite dev` the web root is `apps/drive/`, so the ref resolves to the
  existing `apps/drive/src/main.ts`. The deployed `apps/drive/index.html` is
  the build output and does not reference it. Pre-existing, tracked.
- **Secret-pattern hits (7):** all in winkit tests, all obvious fixtures —
  a checkpoint test that writes only a `BEGIN PRIVATE KEY` header line into a
  temp workspace to prove secrets are excluded from snapshots, labelled
  test-secret constants, labelled fake connector tokens, and an
  alphabet-sequence fixture for key-prefix detection. Mirrored copies under
  `server/winkit/tests/` are listed separately.
- **Filenames (0):** none needed today.

How to add an entry (last resort, after auditing the finding):

- Broken ref: `{ file: "apps/<…>/page.html", ref: "<exact ref as written>", reason: "…" }`
- Secret hit: `{ file: "<path>", pattern: "<pattern name from lib/secrets.mjs>", reason: "…" }`
  — match by pattern *name*, never paste a real secret value into this file.
- Filename: `{ file: "<path>", reason: "…" }`

Hygiene rules enforced by the suite:

- A **stale** allowlist entry (one that no longer matches any finding) fails
  the suite — remove the entry when you fix the underlying issue.
- A finding that matches no entry fails the suite with an actionable message.

For real secrets: rotate the credential, remove it from git, and never commit
`.env` files — the VPS copies are the only ones that exist (mode `600`).

## Notes

- The suite never touches the network, the VPS, or any app's runtime deps.
- `server/yaeger-api/realtime.mjs` is checked statically only; importing it
  would require `socket.io` to be installed.
- Runtime is dominated by the secrets scan over tracked text files; total
  wall time is a few seconds.
