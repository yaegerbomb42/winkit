# Security Policy

Winkit runs an agent with shell, file, browser, and (optionally) computer-use
VM access on your own machine, and it can hold provider API keys in a host
vault. Security reports are taken seriously.

## Reporting a vulnerability

**Do not open a public issue for a security vulnerability.**

Report privately through GitHub's private vulnerability reporting for this
repository:

<https://github.com/yaegerbomb42/yaegerbomb42.github.io/security/advisories/new>

Please include:

- What you found and where (file, route, or command, if known).
- Steps to reproduce, ideally against a clean install.
- What an attacker gains (for example: reading vault keys, escaping the VM
  sandbox, bypassing pairing/auth, or running commands on the host).
- The Winkit version (`~/.winkit/bin/winkit doctor` or the `VERSION` stamp)
  and your platform (macOS / Linux / Windows-WSL2, Node version).

Do not include real provider keys, pairing codes, tokens, or personal data
in a report. Redact them; a description of the shape is enough.

## What to expect

- Acknowledgement as soon as the maintainer sees the report. Winkit is a
  small project, so there is no guaranteed response-time SLA — please do not
  disclose publicly until a fix is available or the maintainer agrees a
  timeline with you.
- A fix, a workaround, or an honest "this is a known limitation, documented
  here" answer.
- Credit in the release notes if you want it.

## Supported versions

Winkit is pre-1.0 (`0.2.x`). Only the latest `main` / latest release receives
security fixes. If you self-host, stay current and re-run the installer to
update; see [`docs/self-hosting.md`](docs/self-hosting.md).

## Scope notes

In scope, especially:

- Vault / key handling: keys must never reach the VM, logs, trajectories,
  workspace bundles, or the browser beyond the entry field.
- Pairing and daemon auth: one-time pair codes, session handling, and any
  route reachable without pairing.
- Sandbox and authority profiles: escaping the VM, exceeding a granted
  authority profile, or bypassing approval gates for destructive or
  external actions.
- Adapter egress: an adapter reaching hosts or paths its policy denies.
- Installer: anything that writes outside the install prefix, needs
  elevated privileges, or executes unverified remote code beyond the
  documented one-command install.

Out of scope:

- Attacks that require already having your unlocked host account, your
  provider keys, or physical access to your machine.
- Model behaviour itself (a local or BYO-key model producing bad output).
  Winkit's job is to bound what a model can *do*; report escapes of those
  bounds.
- Denial of service against your own local daemon from your own machine.

## Safe defaults you should keep

- Keep the daemon bound to loopback unless you deliberately put it behind
  your own authenticated reverse proxy with TLS.
- Treat pairing links (`/#pair=…`) like passwords: they are one-time, but
  do not share screenshots of them.
- Review approval prompts for destructive or external actions; Persistent
  Mode still gates those, and disabling gates is your explicit choice.
