// Dead-simple run config: one task bar + six choices (owner spec).
// Single source of truth for daemon-side validation; index.html mirrors
// these enums/defaults (single-file client) and tests assert the mirror.
export const RUN_CONFIG_OPTIONS = {
  power: ["free", "ollama", "paid", "claude-sub"],
  vm: ["on", "off"],
  contexts: ["one", "many"],
  oversight: ["10m", "1h", "overnight", "until-done"],
  tools: ["agent-managed", "approve-each", "off"],
  effort: ["fast", "balanced", "max"],
  fallback: ["auto", "primary-only", "free-only"],
};
export const RUN_CONFIG_DEFAULTS = {
  power: "free", vm: "on", contexts: "one", oversight: "1h",
  tools: "agent-managed", effort: "balanced", fallback: "auto",
};
export const OVERSIGHT_MS = { "10m": 600_000, "1h": 3_600_000, overnight: 43_200_000, "until-done": null };

export function normalizeRunConfig(raw = {}) {
  const out = { ...RUN_CONFIG_DEFAULTS };
  if (!raw || typeof raw !== "object") return out;
  for (const [key, options] of Object.entries(RUN_CONFIG_OPTIONS)) {
    if (options.includes(raw[key])) out[key] = raw[key];
  }
  return out;
}

/** Instructions that actually bind the config to agent behaviour. */
export function runConfigPrompt(config) {
  const c = normalizeRunConfig(config);
  const lines = [
    `Winkit run config: power=${c.power}, local VM ${c.vm}, contexts=${c.contexts}, ` +
    `oversight=${c.oversight}, tools/connectors=${c.tools}, effort=${c.effort}, model fallback=${c.fallback}.`,
  ];
  if (c.tools === "off") lines.push("Tools and connectors are OFF for this run: do not use tools, shell, browser, or connectors; reason and write only, and say plainly what you could not do without them.");
  else if (c.tools === "approve-each") lines.push("Approval mode: before any tool/connector action that changes state, sends anything, spends, or leaves this workspace, STOP and report the exact action needing approval instead of doing it. Read-only inspection is allowed.");
  else lines.push("Tools/connectors are agent-managed: choose and use the tools/connectors the task needs, except destructive, external-send, or spend actions, which still need user approval.");
  lines.push(c.contexts === "many"
    ? "Many contexts: split the work into parallel contexts/subagents where useful and reconcile their results before finishing."
    : "One context: keep a single thread of work; do not spawn parallel contexts.");
  lines.push(c.effort === "fast" ? "Effort fast: shortest path to a good-enough verified output."
    : c.effort === "max" ? "Effort max: explore alternatives, verify thoroughly, and revise before finishing."
    : "Effort balanced: solid work with a verification pass before finishing.");
  if (c.vm === "off") lines.push("Local VM is off: do not start or rely on a VM/computer session for this run.");
  return lines.join("\n");
}
