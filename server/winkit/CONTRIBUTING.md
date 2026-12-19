# Contributing to Winkit

Winkit is the free, open-source, bring-your-own-keys/compute agent system
that runs through the web app: open the site, pick a local model your machine
can run (or bring your own provider key), type a task, and watch the agent
work with the live VM, full trajectory, saved work, and replays in view.

Bug reports from a clean install are especially valuable — see the
[stranger test](docs/stranger-test-p0.md). If first run broke for you, that
is exactly the report we want.

## Where the code lives

- This directory (`server/winkit/` on `main`) is the Winkit source of truth:
  web app, daemon, installer, and tests. It is mirrored to the
  `winkit-source` branch, whose root is this directory — that is what the
  one-command installer clones.
- `apps/winkit/` on `main` is the GitHub Pages static export of the web app.
  Do not hand-edit it; it is rebuilt with `npm run export:pages`.
- Issue and pull-request templates live at the repository root (`.github/`),
  because that is the only place GitHub reads them from.

## Development setup

Requirements: **Node.js 22+** (22 LTS or newer; the installer enforces this),
`git`, and `npm`. Docker is optional and only needed for the computer-use VM.

```bash
git clone https://github.com/yaegerbomb42/yaegerbomb42.github.io.git
cd yaegerbomb42.github.io/server/winkit
npm install
npm run dev        # daemon + Next dev server together
```

To verify the install path the way a stranger hits it, use a clean profile:

```bash
./scripts/install.sh --check     # environment report, changes nothing
./scripts/install.sh --dry-run   # install plan, changes nothing
node scripts/helper.mjs --dry-run --no-open
npm run test:stranger            # headless landing -> first-task gate
```

## Gates before you open a pull request

All of these must pass; CI runs the same checks:

```bash
npm test           # node:test suite
npm run typecheck  # tsc --noEmit
npm run lint       # eslint
npm run build      # production web build
```

If you touched the installer, helper, pairing, or first-run flow, also run
`npm run test:stranger` and the clean-profile dry runs above, and say so in
the pull request. If you touched the web UI, rebuild the Pages export
(`npm run export:pages`) or explain why the export does not need it.

## Pull requests

- One change per pull request, from a branch — never commit directly to
  `main`.
- Describe what changed, why, and how you verified it (commands and results,
  not just "tests pass").
- New behaviour needs a test. Bug fixes need a test that fails without the
  fix where that is practical.
- Keep diffs reviewable: no drive-by reformatting of untouched files, no
  generated files unless the change requires them.
- Update docs in the same pull request when behaviour, install steps, or
  limits change. Update [`CHANGELOG.md`](CHANGELOG.md) under *Unreleased*.

## Hard rules

- **Never commit secrets.** No `.env` files (only `.env.example`), provider
  keys, tokens, pairing codes, or personal data — in code, tests, fixtures,
  screenshots, or logs. Test fixtures that need a key-shaped string must
  build it by concatenation so secret scanners stay clean.
- **Keys stay on the host.** Provider keys live in the host vault and must
  never reach the VM, trajectories, workspace bundles, or logs.
- **Honest limits.** Do not claim a capability is verified when it is only
  unit-tested or stubbed. Say what was actually run, on what, and what
  remains unverified (for example: real Ollama pull, real VM boot).
- **Fail closed.** Authority profiles, adapter policy, approval gates, and
  sandbox checks deny by default; a change that widens access needs an
  explicit, tested reason.
- **No paid-key assumptions.** Winkit must work with a local model or a
  user's own key. Do not add a flow that requires a paid account to try it.

## Reporting bugs and asking for features

Use the issue templates. For bugs, include your platform, Node version,
Winkit version, the exact command or flow, what you expected, what happened,
and `~/.winkit/bin/winkit doctor` output with anything secret redacted.

Security vulnerabilities are **not** public issues — see
[`SECURITY.md`](SECURITY.md).

## Code of conduct

Participation is governed by [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](LICENSE).
