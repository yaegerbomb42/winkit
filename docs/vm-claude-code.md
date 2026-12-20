# Your VM + Claude Code engine (2026-12-20 direction)
Custom Winkit UI/telemetry, Claude Code does the work.
- Visible VM first-class: Workspace computer pane is the wide column (first on mobile), live screen via existing noVNC ticket flow, takeover pause/resume/stop.
- Engine: daemon spawns local `claude -p --output-format stream-json` in the user's persistent workspace (`daemon/runs/claude-code.mjs`), normalizes events to telemetry (tool/file/command/message/usage/result: tokens, cost USD, elapsed), journaled per user.
- Persistence: per-user session record (workspace, Claude session id for --resume, capped journal) under daemon HOME `claude-sessions/`; VPS relays/persists metadata+journal only. Honest isolation: VPS has no nested KVM — VM/container runs on user hardware (local-powered, can do anything the user can); never label VPS containers as VMs.
- Routes (auth, userId from session): GET /claude/state, POST /claude/run, POST /claude/takeover {pause|resume|stop}, GET /claude/replay.
- Unavailable CLI is reported honestly; no fake success/screen.
