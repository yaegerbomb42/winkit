# Implementation Note 13: VM Authority Profiles

> Source: Architecture & code spec for `vm/authority.cjs`, `vm/pretool-hook.cjs` and `tests/authority-profiles.test.mjs`.

Authority profiles are the deterministic, ordered policy for every tool call
made inside the Winkit VM. Four profiles trade freedom for safety. Guardrails
(host escape, secret exfiltration, unapproved external actions) are evaluated
before any profile-specific rule, so no profile can opt out of them. Every
decision carries a stable `ruleId` for logs, tests and UI.

## Profiles

| Profile | Intent |
|---|---|
| `safe-read` | Read-only tools plus harmless shell inspection |
| `workspace-auto` | **Default.** Builds, tests, git, installs, browser and file work inside `/workspace` run without a prompt |
| `vm-full` | Full root/service/daemon control inside the sandboxed VM, while host escape and secret exfiltration stay blocked |
| `yolo-sandbox` | Maximum speed for disposable sandboxes; every action is audited and secret exfiltration is still a hard deny |

The web app does not expose a profile picker: the profile is configuration,
read from the VM environment.

## Selecting a profile

`WINKIT_AUTHORITY_PROFILE` selects the profile. Aliases are accepted and mapped
onto the canonical names:

| Aliases | Profile |
|---|---|
| `safe`, `safer`, `read`, `read-only`, `readonly` | `safe-read` |
| `workspace`, `auto`, `default` | `workspace-auto` |
| `vm`, `full`, `root` | `vm-full` |
| `yolo`, `sandbox`, `unrestricted` | `yolo-sandbox` |

Unknown or empty values fall back to `workspace-auto`, so a typo can never
silently grant `vm-full`.

The `PreToolUse` hook only evaluates profiles when `WINKIT_AUTHORITY_PROFILE` is
set. Without it the legacy HITL rules apply unchanged: destructive shell
commands are denied, high-stakes actions (pay, purchase, delete, transfer,
send, publish) ask, `hitl.mode` can be `high_stakes` (default), `all_writes` or
`never`, and connector sends/deletes always ask outside `never` mode.

## Kill switch

Any of these denies every tool call for every profile, including legacy mode:

- `WINKIT_AUTHORITY_KILL` set to a truthy value (`1`, `true`, `yes`, `on`,
  `kill`, `deny`),
- a sentinel file `authority.kill` in the run directory,
- `WINKIT_AUTHORITY_KILL_FILE` (or legacy `WINKIT_KILL_SWITCH`) pointing at a
  sentinel file,
- `ctx.killSwitch: true` from an embedding caller.

The run directory is `WINKIT_RUN_DIR` (default `/run/winkit`).

## Audit log

Every profile decision is appended as one JSON object per line:
`ts`, `profile`, `tool`, `decision`, `ruleId`, `reason` and redacted `args`.
The file is `WINKIT_AUTHORITY_AUDIT` or `<run dir>/authority-audit.jsonl`, mode
`0600`. Redaction removes credentials by key name, `Bearer`/`Basic` shapes,
well-known token prefixes, `key=value` assignments and URL userinfo. Auditing is
best-effort: a write failure never breaks the hook (unless the caller asks for
strict mode).

## Decision order

1. Kill switch → `deny`
2. Host escape → `deny` (all profiles)
3. Secret exfiltration → `deny` (all profiles)
4. Payment → `deny` for `safe-read`, `allow` when approved, else `ask`
5. External send → `deny` for `safe-read`, `allow` when approved, `allow` for
   `yolo-sandbox`, else `ask`
6. Catastrophic shell command → `deny` for `safe-read` and
   `workspace-auto`, `ask` for `vm-full`, `allow` for `yolo-sandbox`
7. Destructive shell command → `deny` for `safe-read`, `allow` for the others
8. Profile-specific rules

`external send` and `payment` are still guardrails in the last two profiles:
`yolo-sandbox` allows an unapproved send, but a payment still asks.

## Profile behavior

| Capability | `safe-read` | `workspace-auto` | `vm-full` | `yolo-sandbox` |
|---|---|---|---|---|
| Read-only tools | allow | allow | allow | allow |
| Browser / computer-use | read-only inspection | allow | allow | allow |
| File write inside workspace | deny | allow | allow | allow |
| File write outside workspace | deny | ask | allow | allow |
| Install / build / test / git | deny | allow | allow | allow |
| Service, package or daemon control | deny | ask | allow | allow |
| Connector delete | deny | ask | allow | allow |
| Destructive shell | deny | allow | allow | allow |
| Catastrophic shell | deny | deny | ask | allow |

Path scope for `workspace-auto` comes from `WINKIT_WORKSPACE` (default
`/workspace`): relative paths resolve against it, and `~` or `../` traversal
counts as outside. The hook trusts `WINKIT_RUN_DIR` and `WINKIT_WORKSPACE` from
the VM environment.

## Fail-closed hook behavior

If the hook itself crashes, read-only tools still allow (a broken hook must not
brick research), while mutating, MCP and unknown tools ask the human. If even
the approval path is broken, they deny. `ask` decisions are written to
`<run dir>/approvals/<id>.json` and wait up to `WINKIT_APPROVAL_TIMEOUT_MS`
(default 15 minutes); a stale HITL lock (10 minutes without a live owner) is
cleared, not obeyed forever.

## Troubleshooting

| Symptom | Check |
|---|---|
| Tool denied unexpectedly | The audit `ruleId` says why; check the kill switch first |
| Profile seems ignored | `WINKIT_AUTHORITY_PROFILE` must be set in the VM environment; unset means legacy HITL |
| Typo granted too much? | It cannot: unknown values normalize to `workspace-auto` |
| `yolo-sandbox` still denies | Host escape and secret exfiltration are unconditional guardrails |
| No audit file | The run dir must exist (or set `WINKIT_AUTHORITY_AUDIT`); audit failures are swallowed |
| Approval waits forever | See `approvals/` in the run dir; the request expires after the timeout |
| Need the old behavior | Unset `WINKIT_AUTHORITY_PROFILE` and use `hitl.mode` |
