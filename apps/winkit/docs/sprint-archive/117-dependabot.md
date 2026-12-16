# DEPENDABOT BUILDER-117 — config generator, checker, and landing patch

**Generator/checker:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/117-dependabot.mjs` (pure Node builtins)
**Candidate config:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/117-dependabot.yml` (31 lines, `check` PASS)
**Patch:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/117-dependabot.patch` (adds ONLY `.github/dependabot.yml`; `git apply --check` clean, applied copy byte-identical to candidate)
**Real `.github/dependabot.yml`: NOT created by this build** (orchestrator applies the patch).

## 1. Ecosystem rationale (why exactly these two)

- **`github-actions` (directory `/`)** — the workflow (`winkit-ci.yml`) now SHA-pins
  `checkout@11d5960a… # v4.4.0` and `setup-node@49933ea5… # v4.4.0` (115). Without Dependabot those
  pins rot silently; with it, bump PRs arrive weekly and the version comment stays reviewable in the diff.
- **`npm` (directory `/apps/winkit`)** — the only app satisfying *both* gates: a lockfile
  (`apps/winkit/package-lock.json`, verified present) and a CI job that actually tests bumps
  (typecheck/lint/catchgate/full suite, 106). A bump PR that breaks Next 16 surfaces as a red
  `winkit-ci` run before merge — that is the safety property being bought.
- **Nothing else.** Other `apps/<slug>` dirs (`drive` even has its own `package.json` +
  `package-lock.json`) have no CI job in this workflow; Dependabot PRs for them would be untested
  noise. Extend scope app-by-app, each time paired with a CI gate — never wholesale.

## 2. Cadence / grouping / commit style choices

| Choice | Value | Why |
|---|---|---|
| github-actions schedule | weekly, Monday | one quiet weekly action batch; limit 5 PRs |
| github-actions group | `github-actions`, patterns `["*"]` | checkout+setup-node bump together in one PR |
| npm schedule | weekly, Monday | same review window as actions |
| npm limit | 10 open PRs | grouped, so 10 is a ceiling not a flood |
| npm group | `winkit-deps`, patterns `["*"]` | one grouped PR per week max in practice; minor/patch/major together (majors still surface as the group's diff + CI red if breaking) |
| commit-message | `prefix: chore` + `include: scope` | repo git-log style is conventional scopes (`chore(pages):`, `chore(config):`, `feat(daemon):` — recent subjects cited from `git log --oneline`); Dependabot renders e.g. `chore(deps): bump next from 16.4.6 to … in /apps/winkit` |

No `version:` pinning anywhere in the config (check mode rejects inline versions): Dependabot
resolves versions itself from the lockfile/upstream; the config controls cadence, grouping, and limits only.
YAML sanity reuses `sprint/101-ci.mjs` `validateYaml` generics (tabs/odd-indent) — its workflow-specific
checks (jobs/permissions/VERIFY_STEPS) are filtered out and documented, since dependabot.yml is not a workflow.

## 3. Interaction with SHA pins (known friction, mitigations)

Dependabot **does** update SHA-pinned actions and will propose the new SHA. Known friction: Dependabot
rewrites the `uses:` line and **may drop or drift the trailing `# v4.4.0` comment** (it preserves
comments imperfectly across versions). Mitigations, in order:
1. Header comment in the candidate config already warns reviewers to re-pin the comment.
2. **Proposal (not in this patch):** add a one-line header comment above the first `uses:` in
   `winkit-ci.yml` — `# Action SHAs pinned (115); Dependabot bumps land as PRs — keep the # vX.Y.Z
   comment in sync when reviewing.` — so every bump PR diff itself reminds the reviewer.
3. Bump PRs must be merge-gated on `winkit-ci` green (repo settings: require status checks) — a bad
   action bump reds the verify job before merge.
Generator drift note (from 115, still open): `101-ci.mjs buildWorkflow()` must emit the pinned strings
(orchestrator landed that alongside 115); Dependabot config does not interact with the generator.

## 4. Merge instructions

```bash
cd /Users/yaeger/Desktop/winkit
git apply apps/winkit/sprint/117-dependabot.patch
node apps/winkit/sprint/117-dependabot.mjs check   # expect PASS (defaults to .github/dependabot.yml)
```

Rollback: delete `.github/dependabot.yml` (no other state depends on it).

## 5. Limits (honest)

- **No live PR creation tested** — that needs the file pushed to GitHub; first Monday cycle is the real test.
- npm grouped majors (e.g. a Next major) will arrive mixed with minors in one PR; CI red is the signal,
  splitting is a human decision at review time.
- The checker is a line parser for this config *shape*, not a YAML parser (limits in code): anchors,
  flow mappings beyond `patterns: ["*"]`, or multi-line scalars would need parser work before use.
- `check` resolves npm directories against the real repo root — run it from a checkout that contains
  `apps/winkit/package-lock.json` (verified today, 288,095 B).

## 6. Verification log (this build)

- `node --check` OK (tool + test). Parser bug caught by tests (groups-section reset) and fixed before real run.
- `node --test sprint/117-dependabot.test.mjs` → **4 pass / 0 fail**: generator ecosystems/dirs/limits/commit-message fields; generated config passes sanity+structural check vs the real repo; tab-broken sample fails; CLI check good-fixture PASS / bad-fixture (missing npm, hourly interval, limit 0) exit 1 with named problems.
- Real proof: `generate --out sprint/117-dependabot.yml` (self-check PASS) → `check` PASS both entries
  quoted (`github-actions @ / weekly/limit5`, `npm @ /apps/winkit weekly/limit10`) → patch via temp git repo →
  fresh-tree `git apply --check` exit 0 → apply → **byte-identical** to candidate (`cmp`) → check PASS on applied copy.
- Temp trees deleted; real `.github/` still contains only `workflows/`; no edits outside `sprint/117-*`.
