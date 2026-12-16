# ACTION PIN BUILDER-115 — SHA-pin `actions/checkout` + `actions/setup-node`

**Patch:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/115-actionpins.patch` (2 hunks, 4 lines; `git apply --check` clean in a fresh temp tree)
**Real workflow untouched** (`uses:` still `@v4` ×4 — orchestrator applies). No other actions exist in the workflow.

## 1. Research evidence (read-only network, quoted 2026-12-15)

| Query | Result |
|---|---|
| `curl https://api.github.com/repos/actions/checkout/commits/v4` | sha `11d5960a326750d5838078e36cf38b85af677262`, committer date `2026-07-16T19:43:47Z`, msg "backport fixes to releases-v4 (#2524)" |
| `curl https://api.github.com/repos/actions/setup-node/commits/v4` | sha `49933ea5288caeca8642d1e84afbd3f7d6820020`, committer date `2025-04-02T19:20:51Z`, msg "Bump @action/cache from 4.0.2 to 4.0.3 (#1262)" |
| `git ls-remote https://github.com/actions/checkout 'refs/tags/v4*'` | `refs/tags/v4` → `11d5960a…` **and** `refs/tags/v4.4.0` → `11d5960a…` (identical); series v4.0.0…v4.4.0 listed |
| `git ls-remote https://github.com/actions/setup-node 'refs/tags/v4*'` | `refs/tags/v4` → `49933ea5…` **and** `refs/tags/v4.4.0` → `49933ea5…` (identical); series v4.0.0…v4.4.0 listed |

Two independent sources agree: today's `v4` tags point exactly at the `v4.4.0` commits, so the pins below
change **provenance, not behavior** — the workflow will run the identical code it runs today, immutably.

| Action | Pin | Human version |
|---|---|---|
| `actions/checkout` | `actions/checkout@11d5960a326750d5838078e36cf38b85af677262` | `# v4.4.0` |
| `actions/setup-node` | `actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020` | `# v4.4.0` |

## 2. Patch summary

Both jobs (verify `:19-20`, export-check `:45-46`): `uses:` lines only. No command lines touched.

**Verification (temp copy, all quoted):**
- `git apply --check -p1` from a fresh repo-layout temp tree → exit 0; apply → 4 pinned lines present.
- `sprint/101-ci.mjs validateYaml(patched)` → `{ok:true, errors:[]}` (identical to original).
- `sprint/106-cigreen.mjs` parser on patched YAML → 6 verify steps, **deep-equal to the original parse** and `crossCheckSteps` vs `VERIFY_STEPS` → `{ok:true}` — pinning changed zero commands.
- `npm run catchgate` → `PASS no new silent catches` exit 0 (workflow file is outside catchgate's scanned roots; unaffected by construction and by run).
- Real `.github/workflows/winkit-ci.yml` untouched (`uses:` still `@v4`; temp trees deleted).

## 3. Merge instructions

```bash
cd /Users/yaeger/Desktop/winkit          # repo root
git apply apps/winkit/sprint/115-actionpins.patch
# sanity (optional, mirrors this build's checks):
node apps/winkit/sprint/106-cigreen.mjs --no-export   # expect GREEN, parser MATCH
```

**Rollback:** single-hunk-group revert — `git apply -R apps/winkit/sprint/115-actionpins.patch`
(or revert the merge commit). Nothing else depends on the pin format.

## 4. Residuals & follow-ups (honest)

1. **Generator drift (important):** `sprint/101-ci.mjs buildWorkflow()` still emits `@v4` tags — the next
   `101 generate` would silently un-pin the landed workflow. Land the same two strings in 101's
   `buildWorkflow` (and regenerate `sprint/101-winkit-ci.yml`) **in the same commit** as this patch,
   or accept the drift knowingly. 106's parser cross-check compares steps, not `uses:` lines, so it will not catch this.
2. **Node version floats:** `node-version: 22` (setup-node `with:`) resolves latest 22.x at run time.
   Acceptable today via setup-node's own pinning discipline; `engines: >=20.9` in `package.json` vs CI 22
   vs local 26 (106 report) is drift to watch, not fix by pinning a patch version — prefer
   `node-version-file` only if a `.nvmrc` becomes the repo standard (none exists).
3. **Bump policy (proposal):** re-pin quarterly or on a security advisory for either action; each bump is
   this same 4-line mechanical patch with fresh API/ls-remote evidence quoted in the commit/PR body.
4. **Dependabot proposal (proposal only, NOT created)** — `.github/dependabot.yml`:

```yaml
version: 2
updates:
  - package-ecosystem: "github-actions"
    directory: "/"
    schedule:
      interval: "quarterly"
    open-pull-requests-limit: 2
```

   Dependabot understands SHA-pinned actions and proposes bump PRs preserving the `# vX.Y.Z` comment style.

## 5. Verification log (this build)

- Network research quoted in §1 (API + ls-remote agree on both SHAs ↔ v4.4.0). No SHA invented; had the network failed, this build would have stopped at proposal-only.
- Patch mechanically generated from a temp copy (exact-string replace, asserted counts 2+2), `git apply --check` clean, applied copy verified.
- 101 `validateYaml` ok, 106 step-equality proven, catchgate PASS — all quoted in §2.
- No edits to the real workflow; no commits. Temp trees deleted.
