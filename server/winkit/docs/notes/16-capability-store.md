# Capability Store (agent-managed)

Owner model (2026-12-18): capabilities are **agent-managed, not shopped**.
The agent auto-installs MCP servers / skills / workflows / personas / memory /
knowledge / security / evaluation packs / bundles as a task needs them —
signed + exact-versioned manifests, declared sandbox scope, internal risk
gates — and prompts the user **only** when a credential or profile access is
required and not already in the host vault. Decisions are journaled with
their reason; the user surface is a read-only installed-capabilities
provenance view (Settings → Adapters section, above App adapters).

## Source audit (Astra capability-marketplace)

Integrated, adapted: curated catalog shape/kinds, workshop markdown packs
(CC0), publish secret-scan (widened), agent-card route shape.

Dropped after audit:

- Shopping UI (`shop.tsx`/`views.tsx`), bearer-key workspace model and its
  Postgres tables — wrong owner model, and the operator key lived in
  `localStorage`.
- Live registry proxy fetch and the 688-entry `registry.json` snapshot
  (name/description/version only — no package or endpoint, so nothing in it
  could install honestly; Winkit's catalog aggregator already covers the
  live MCP registry with installable metadata).
- Extra deps (`@fontsource-variable/inter`, `simple-icons`, `yaml`) — not
  needed; no new dependencies were added. No `postinstall`, no
  `eval`/`Function`/`child_process`/`dangerouslySetInnerHTML` in the source;
  the only server network call was the dropped registry proxy. Secret grep
  was clean except the scanner's own regex.

## How it works

- `shared/capability-store.mjs` — pure contract: listing schema (fail-closed
  validation), catalog, secret scan, auto-install planner, context install
  records + journal, provenance, publish, agent card. Sandbox/risk semantics
  reuse `shared/app-adapters.mjs` (`validateAdapterSandbox`,
  `adapterApprovalGate`) so capabilities and app adapters share one gate.
  Union point: if the DeepSeek sandbox PR (#110) changes that contract, only
  the imports and `capabilityGate()` move.
- Signature is `sha256:<canonical manifest hash>` (the app-adapters scheme):
  an integrity/version pin, not publisher PKI. Installable listings must be
  exact-versioned, signed, and sandbox-declared; reference-only listings must
  state why they cannot install (no fake installs).
- Risk gate is internal: elevated gate (destructive/external, open egress,
  unsigned credential reach) **blocks** auto-install and journals why — it
  never becomes a user prompt. The only prompt is `credential-approval`,
  naming each missing credential, why it is needed, and the declared scope;
  vault-first means a credential already in the vault never prompts.
- `src/lib/server/capabilities-store.ts` — executor. Markdown kinds install
  as real workspace skills (`.winkit/skills/<slug>/SKILL.md`, daemon-discovered);
  MCP kinds delegate to the existing pinned in-VM install pipeline and are
  recorded installed only when it reports `installed` (daemon-less `planned`
  is reported, not recorded). State: `<workspace>/.winkit/capabilities.json`.
- `POST /api/capabilities` actions: `plan`, `auto-install`, `publish`
  (secret-scan blocks, version must increase), `uninstall`.
  `GET /api/capabilities` = installed provenance + journal + honest catalog.
  `GET /.well-known/agent-card.json` describes that endpoint.
- Run wiring: `send()` in `src/lib/agent.ts` calls auto-install with the task
  prompt before JIT skill loading (fail-soft), and journals installs /
  credential asks as trajectory status entries.

## Honest limits

- Trigger matching is keyword-based over declared triggers; it does not yet
  infer needs semantically.
- Credential prompts surface in the trajectory and API response; adding the
  credential happens in Connectors/vault, then re-running installs. A daemon
  approval-card union (HITL) is future work.
- Notion/Linear/Figma/Supabase/Playwright etc. are reference-only until a
  pinned catalog entry or profile flow exists; they say so in the catalog.
