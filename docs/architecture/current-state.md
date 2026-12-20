# Current state (verify SHA/live at cycle start)
Base a2f92e2 (#342 local-first). Existing: old Workspace VM UI root + /apps/winkit full UI (#340), Claude Code adapter + telemetry/persistence, Ollama direct /v1/messages 64K tiers, HITL/egress/MCP/WAL checkpoints (#342), providers/routing/entitlements library-level.
Gaps vs decisions: one-OS vertical slice unproven live, deterministic repo recipes, event envelope unification, requested/effective toggle enforcement, famous-job corpus results, stranger/ST7 proof, redeploy live==main.
Do not rewrite platform; adapt existing boundaries.
