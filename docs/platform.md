# Platform lane: telemetry, connectors, approvals, persistence

Every agent action becomes a typed telemetry event the user can toggle, replay
and share; connectors the agent may use go through an approval queue with
exactly-once external delivery; per-user session/workspace/snapshot metadata
persists through the VPS relay so a user can resume anywhere while compute
stays local.

## Telemetry

- Schema (`shared/telemetry-events.mjs`): `{ id, ts, type, actor, title, detail,
  tokens, cost, files, route, status }`. `makeTelemetryEvent` validates strictly
  and redacts secret-shaped strings (API keys, bearer tokens, `password=…`,
  `sk-…`, `ghp_…`, `xoxb-…`, etc.) before anything is written.
- Journal (`daemon/platform/telemetry-journal.mjs`): append-only NDJSON per user
  under `~/.winkit/platform/telemetry/`, capped (events + bytes) and erasable.
  A per-user toggle stops accepting new events (honest: returns `appended: 0`).
- `GET /platform/telemetry` — events + summary + enabled flag.
- `POST /platform/telemetry` — append one event or `{ events: [...] }`.
- `POST /platform/telemetry/toggle` `{ enabled }` — user opt-out.
- `DELETE /platform/telemetry` — erase the journal.
- `GET /platform/telemetry/replay` — deterministic reconstruction:
  `reconstructReplay(events)` groups steps back from the events alone.
- `POST /platform/telemetry/share` — mint a read-only public replay link
  (`wkt_…` token, stored hashed at rest); `GET /platform/telemetry/shares` lists;
  `DELETE /platform/telemetry/shares/:id` revokes. Public read is
  `GET /platform/shared/<token>` (rate-limited, redacted, read-only, `no-store`).
- Run streaming and Claude Code routes record into the same journal:
  `daemon/platform/telemetry-bridge.mjs` maps Claude stream records and daemon
  stream events (`run:started`, `exit`, `checkpoint`, `connector-action`,
  `approval:*`) to typed events.

## Connectors

- Registry (`shared/connector-registry.mjs`): GitHub, Gmail, Calendar, Drive,
  Slack, search (Brave), media. Each has scopes, a connect plan, and per-action
  risk (`read` / `approval` / `blocked`).
- `GET /platform/connectors`, `GET /platform/connectors/:id`,
  `GET /platform/connectors/:id/connect-plan`, `POST /platform/connectors/:id/risk`,
  `POST /platform/connectors/:id/connect` (validates required fields, stores
  credentials in the user's workspace connector vault via
  `daemon/platform/executor.mjs` — secrets are never returned or logged).

## Extensions registry (connectors / MCP / skills)

- Catalog (`daemon/platform/extensions.mjs`): the connector registry and the
  capability catalog (MCP, markdown skills, bundles, reference-only entries)
  normalized into one entry shape with `version`, permission `scopes`
  (connector scopes verbatim; capability scopes derived from declared
  auth/risk/sandbox facts), credential **names** only, and honest `health`.
  Skill bodies never leave the daemon in catalog responses.
- `GET /platform/extensions?q=…` — searchable catalog + per-user state +
  health (`available|needs-credential|planned|disabled|ready|unavailable|
  blocked`). `ready` means installed+enabled here, never "probed live";
  live connector probing stays with the daemon's `/connectors/test` verify.
- `POST /platform/extensions/:id/install|enable|disable|uninstall` — gates in
  order: invalid/elevated manifests blocked; approval-required scopes need
  `{approveScopes:true}` (428 `approval_required`); missing credentials
  refuse (409 `needs_credential`, names + why only — presence derives from
  connectors connected via the connect route above, never from secret
  values); reference-only entries refuse with their reason. Markdown skills
  install as real workspace skill files via the injected executor; MCP
  entries without an installer are recorded `planned` (202), never installed.
  `POST /platform/extensions/plan {task}` runs the capability auto-install
  planner (agent self-managed; prompts only for missing credentials).
  State persists per user under `platform/extensions/` with a capped journal;
  credential entry itself stays in the connect flow/vault above.

## Approvals

- Queue (`daemon/platform/approvals.mjs`): per-user store keyed by
  `sha256(userId)`; entries carry an `idempotencyKey` that is unique per user.
- `POST /platform/approvals` — enqueue; a duplicate `idempotencyKey` returns
  `{ duplicate: true }` with the original entry and never creates a second one.
- `GET /platform/approvals`, `GET /platform/approvals/:id`.
- `POST /platform/approvals/:id/resolve` `{ decision: "approve" | "deny" }` —
  only pending entries; resolving twice is a 409. Cross-user ids are 404.
- `POST /platform/approvals/:id/dispatch` — only approved entries; persists
  `dispatching` before calling the external action, so a crash mid-call leaves
  the entry `uncertain`. Duplicate dispatch is a 409.
- Ambiguous failures (network errors, 5xx, ledger `LEDGER_UNCERTAIN`) mark the
  entry `uncertain` and it is **never auto-resent**. Retrying requires
  `POST /platform/approvals/:id/reauthorize { confirm: true }` (428 without
  `confirm`), which records the operator's note; the next dispatch runs once.
- Resolved requests, dispatch outcomes and connect events emit telemetry and
  notifications (`approval-pending`, `approval-resolved`, `approval-failed`,
  `approval-uncertain`).

## VPS relay + persistence

- Relay (`daemon/platform/relay.mjs`): per-user bearer tokens (`wkr_…`, hashed
  at rest). Sessions store `{ sessionId, workspaceId, machineId, workspacePath,
  snapshot, status }` with `compute: "local"`. Every read/update/delete is scoped
  to the authenticated user; another user's session id is a uniform 404.
- `POST /platform/relay/users { email }` — mint a user + token. **Opt-in**:
  requires `WINKIT_RELAY_MINT=on` and the daemon operator/admin bearer token;
  otherwise 403. Default off.
- `GET|POST /platform/relay/sessions`, `GET|DELETE /platform/relay/sessions/:id`,
  `GET /platform/relay/sessions/:id/resume`.
- Browser proxy (`src/lib/vps-proxy.ts`): `/platform/telemetry…`,
  `/platform/approvals…`, `/platform/connectors…` are forwarded through the
  hosted VPS proxy with the operator token and the account-namespaced
  `x-winkit-workspace`. Relay routes and public share links are deliberately
  **not** reachable through the browser proxy.

## Identity

- `platformUserId(auth, headers)` in `daemon/platform/routes.mjs`: paired
  sessions use their workspace namespace; the VPS proxy's scoped
  `x-winkit-workspace` (`u<id>-…`) yields that namespace; everything else is
  `"operator"`.
- `platformUserForWorkspace(workspaceId)` maps run-stream workspace ids to the
  same owner key so live runs land in the owner's journal.

## Retention / privacy

- Share tokens are hashed at rest and can be revoked by the owner; public
  reads are rate-limited and `no-store`.
- Telemetry erasure (`DELETE /platform/telemetry`) removes the user's journal.
- No secrets are stored in the relay, the telemetry journal, or share payloads;
  connector credentials live only in the workspace connector vault.
