// Registers the desktop tools with the Claude Code installed here. Only the
// "desk" entry is ours: sign-in, settings and other servers are left alone.
"use strict";
const fs = require("fs");
const path = require("path");
const file = path.join(process.env.CLAUDE_CONFIG_DIR, ".claude.json");
let cfg = {};
if (fs.existsSync(file)) cfg = JSON.parse(fs.readFileSync(file, "utf8")); // unreadable: throw, never overwrite
cfg.hasCompletedOnboarding ??= true;
cfg.mcpServers = { ...cfg.mcpServers, desk: { type: "stdio", command: "node", args: ["/opt/winkit/desk-mcp.cjs"], env: {} } };
const tmp = file + ".tmp";
fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), { mode: 0o600 });
fs.renameSync(tmp, file);
