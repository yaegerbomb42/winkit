# Your VM + Claude Code engine (2026-12-20 direction)
Custom Winkit UI/telemetry, Claude Code does the work.
- Visible VM first-class: Workspace computer pane is the wide column (first on mobile), live screen via existing noVNC ticket flow, takeover pause/resume/stop.
- Engine: daemon spawns local `claude -p --output-format stream-json` in the user's persistent workspace (`daemon/runs/claude-code.mjs`), normalizes events to telemetry (tool/file/command/message/usage/result: tokens, cost USD, elapsed), journaled per user.
- Persistence: per-user session record (workspace, Claude session id for --resume, capped journal) under daemon HOME `claude-sessions/`; VPS relays/persists metadata+journal only. Honest isolation: VPS has no nested KVM — VM/container runs on user hardware (local-powered, can do anything the user can); never label VPS containers as VMs.
- Routes (auth, userId from session): GET /claude/state, POST /claude/run, POST /claude/takeover {pause|resume|stop}, GET /claude/replay.
- Unavailable CLI is reported honestly; no fake success/screen.

## Local-first runtime v1 (Gemini architecture adopted)
- Ollama v0.14+ native Anthropic `/v1/messages`: set `WINKIT_OLLAMA_MODEL` (+ optional host/version) and Claude Code points directly at Ollama, `OLLAMA_CONTEXT_LENGTH=65536`, `OLLAMA_NO_CLOUD=1`. User's claude-merc (#341) remains optional bridge for OpenAI-compatible models; distinct from krystianslowik/merc opencode plugin.
- `daemon/runs/local-first.mjs`: hardware model tiers, container bootstrap plan (Podman/Docker Linux, apple/container+Colima mac, Podman/WSL2 Windows; OrbStack/Docker Desktop license traps never auto-install), HITL T0/T1/T2 + Ed25519 approval tokens, egress default-deny, MCP 2026-07-28 stateless with 2025-11-25 fallback + Origin guard, SQLite/WAL checkpoints idempotent resume, CDP+AX rule (untrusted DOM never host plane), control plane contract 127.0.0.1:43110.
- Live-unverified: real Ollama/Claude/container run on user hardware.
