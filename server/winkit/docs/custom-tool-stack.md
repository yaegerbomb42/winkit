# Winkit custom tool stack

Yes: build everything custom. Quota spent writing our own tools compounds —
every tool is a typed contract the controller can price, route, verify and
show in the trajectory. Third-party tools become adapters behind the same
contract, never the architecture.

## Audit of what existed (2026-12-19)
Capability store (signed manifests, sandbox, journaled installs), tool-risk
classification, SSRF-safe web fetch + Brave search, Context OS tools,
computer broker/executor (hardened containers, egress, quota), run journal,
recurring pump, verifier society. Missing: one typed registry unifying
permissions/cost/latency/reliability/verification across all tools. That is
`daemon/tools/` now.

## Contract (every tool, no exceptions)
`id, category, description, status(implemented|adapter|planned), permissions,
input/output schema, costCredits, latencyP50/P95, reliability prior,
verification method, version`. Registry enforces: permission subset gate,
destructive/external approval (tool-risk), schema validation in/out, timeout,
journal event per invocation (trajectory-visible), settlement of actual
latency/cost, Beta reliability posterior. Selection = cheapest tool whose
reliability LCB clears the floor (Astra routing rule). Planned tools refuse
invocation — honest, never fake. Tools export as signed capability-store
listings, so the agent-managed store (signed/sandboxed/journaled, prompt only
for credentials) covers builtin and installed tools identically.

## The stacks
- **Coding (minimal Claude Code):** `code.symbols` → `code.ast_slice`
  (symbol slice + measured token reduction per call) → `code.patch`
  (unique-anchor, atomic, jailed) → `code.test`/`code.lint_typecheck` →
  `code.git`. Efficiency claim is measured per slice, not asserted.
  Next: call-graph slice, diff-scoped test selection, LSP diagnostics.
- **Computer use:** screenshot → `computer.ground` (accessibility/DOM bbox
  first, vision candidates with confidence; ambiguity refused) →
  `computer.act` → `computer.verify_action` (state diff; no diff =
  UNCERTAIN). Next: live session wiring proof, element-tree streaming.
- **Ultimate search:** `search.multi` fans out to configured sources
  (Brave/docs/memory), canonical-URL + title dedupe, freshness decay by
  intent half-life, corroboration across sources, numbered citations,
  `verify.citations` gate. Next: fetch-and-extract top-k, claim-level
  entailment check, source quality priors.
- **Browser/files/docs/data/terminal/media/comms/calendar/scheduling/
  monitoring/memory/verification:** catalogued with contracts; adapter where
  a Winkit subsystem already executes (web-tools, computer executor,
  recurring pump, Context OS, verifier society), planned where not yet
  built (media, comms, calendar). docs.extract/generate, data.query/chart/
  reconcile, and terminal.sandbox are implemented in daemon/tools.
  Next: calendar/comms (credential-gated) → media.

## Rules
Reserve-before-dispatch and verification reserve apply to tools too.
No tool spends outside the controller. No raw secrets in journal events
(input keys only). Sandbox scope declared per tool; egress allowlist only.
