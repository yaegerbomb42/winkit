# Security Policy

Winkit runs an agent with shell, file, browser, and (optionally)
computer-use VM access on your own machine, and it can hold provider API
keys in a host vault. Security reports are taken seriously.

## Reporting a vulnerability

**Do not open a public issue for a security vulnerability.**

Report privately through GitHub's private vulnerability reporting for this
repository:

<https://github.com/yaegerbomb42/winkit/security/advisories/new>

Please include what you found and where, steps to reproduce (ideally against
a clean install), what an attacker gains, and your Winkit version and
platform. Do not include real provider keys, pairing codes, tokens, or
personal data in a report — redact them; a description of the shape is
enough.

## What to expect

- Acknowledgement as soon as the maintainer sees the report. Winkit is a
  small project, so there is **no guaranteed response-time SLA** — please do
  not disclose publicly until a fix is available or the maintainer agrees a
  timeline with you.
- A fix, a workaround, or an honest "this is a known limitation, documented
  here" answer.
- Credit in the release notes if you want it.

## Supported versions

Winkit is pre-1.0. Only the latest `main` / latest release receives
security fixes. If you self-host, stay current and re-run the installer to
update.

## Detailed scope

The full policy — in-scope areas (vault/key handling, pairing and daemon
auth, sandbox and authority profiles, adapter egress, installer), out-of-
scope cases, and safe defaults to keep — lives with the daemon source at
[`server/winkit/SECURITY.md`](server/winkit/SECURITY.md). This root file
exists so GitHub's Security tab and community profile can find the policy;
the two files must agree on the reporting route above.

Machine-readable contact: <https://winkit.live/.well-known/security.txt>
