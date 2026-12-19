<!--
Thanks for contributing. Winkit contributors: see server/winkit/CONTRIBUTING.md.
One change per PR, from a branch. Never commit secrets.
-->

## What changed

<!-- What, and why. Link the issue if there is one. -->

## Territory

<!-- Paths touched. Note any generated files (e.g. apps/winkit Pages export)
     and why they are included. -->

## Verification

<!-- Commands you actually ran and their results. Delete what does not apply,
     but do not claim a gate you did not run. -->

- [ ] `npm test` (in `server/winkit/`) — result:
- [ ] `npm run typecheck` — result:
- [ ] `npm run lint` — result:
- [ ] `npm run build` — result:
- [ ] Installer / first-run touched: clean-profile `--check` / `--dry-run`
      and `npm run test:stranger` — result:
- [ ] Web UI touched: Pages export rebuilt (`npm run export:pages`), or
      explained why not:

## Honest limits

<!-- What remains unverified (e.g. real Ollama pull, real VM boot, a real
     provider key, a clean stranger machine)? "None" is a claim — make it
     only if you ran it. -->

## Checklist

- [ ] No secrets, keys, tokens, pairing codes, or personal data in the diff,
      tests, fixtures, or screenshots
- [ ] New behaviour has a test; bug fix has a regression test where practical
- [ ] Docs updated if behaviour, install steps, or limits changed
- [ ] `server/winkit/CHANGELOG.md` updated under *Unreleased* (Winkit changes)
- [ ] Access-widening changes (authority, adapter policy, approval gates,
      sandbox) are explicit, fail-closed, and tested
