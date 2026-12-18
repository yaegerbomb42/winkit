# 12 — Pluggable app adapters (last TODO item): status + scoped design

Status 2026-12-16: **frame partially shipped; general adapter registry open.**
This note is the honest scope, not a completion claim.

## What already exists (daemon source, server/winkit)
- Routing priority Plugin > Code > DOM > Vision (`routeTier()`), escalation on
  file pickers / canvas / selector misses.
- `winkit-plugins` meta-MCP (`vm/plugins-mcp.cjs`): workspace JSON plugins,
  `plugin_list_active/describe/invoke`, argv-safe shell actions.
- Verified computer-use runtime: SceneV1 perception (AX/DOM/OCR merge,
  `shared/computer-scene.mjs`), desktop broker + transport
  (`daemon/computer/`), postcondition verification, recovery matrix
  (never blind-repeat uncertain mutation), human takeover ≠ approval.
- Any-model compatibility: capability descriptor, text-only models get zero
  image payloads (asserted), JSON decision adapter for non-function-calling.

## What "pluggable user/company app adapters" still needs
1. Adapter manifest schema (name, surfaces: gui|dom|code, capabilities,
   auth scope, risk tier) + loader validating manifests fail-closed.
2. Registry merging workspace plugins + company adapters with provenance
   (who installed, version, signature/hash) shown in UI.
3. Surface-switching policy as data (per-app preference + measured success
   from route-outcomes), not only the global Plugin>Code>DOM>Vision order.
4. Adapter sandboxing: network/filesystem scope per adapter, approval gates
   by risk tier (reuse tool-risk), audit events in trajectory.
5. Tests: manifest rejection, surface fallback, provenance display,
   uncertain-effect reconcile per surface.

Estimate: manifest+loader+registry 1–2 days; policy-as-data 1 day;
sandboxing/audit 2–3 days. Do not mark TODO done until 1+2+5 land.
