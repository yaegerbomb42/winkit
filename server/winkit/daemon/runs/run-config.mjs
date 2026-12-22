// Control-your-agent run config: six essentials + organized deep options.
// Hundreds of combinations via presets, Random, or Agent-decides.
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
  mode: ["manual", "agent-decides", "random"],
  shipping: ["answer", "report", "app", "repo-pr", "files", "campaign", "plan", "artifact"],
  autonomy: ["supervised", "balanced", "autonomous", "overnight"],
  verification: ["basic", "tests", "evidence", "adversarial"],
  budget: ["free", "capped", "flexible", "max-quality"],
  notifications: ["silent", "milestones", "approvals", "frequent"],
  style: ["concise", "detailed", "visual", "technical"],
  research: ["none", "light", "deep", "exhaustive"],
  risk: ["safe", "balanced", "bold"],
  memory: ["task", "project", "persistent", "private"],
  checkins: ["end", "milestones", "hourly", "frequent"],
  creativity: ["precise", "balanced", "inventive", "wild"],
  privacy: ["local", "balanced", "cloud-ok"],
  output: ["summary", "artifact", "both", "raw"],
};
export const RUN_CONFIG_DEFAULTS = {
  power: "free", vm: "off", contexts: "many", oversight: "1h",
  tools: "agent-managed", effort: "balanced", fallback: "auto",
  mode: "manual", shipping: "artifact", autonomy: "balanced", verification: "evidence",
  budget: "free", notifications: "milestones", style: "detailed", research: "light",
  risk: "safe", memory: "project", checkins: "milestones", creativity: "balanced",
  privacy: "local", output: "both", seed: "",
};
export const RUN_CONFIG_PRESETS = {
  "ship-app": { shipping:"app", effort:"max", verification:"tests", autonomy:"autonomous", research:"light", output:"both" },
  "deep-research": { shipping:"report", effort:"max", verification:"evidence", research:"exhaustive", contexts:"many", style:"detailed" },
  "overnight-builder": { shipping:"repo-pr", oversight:"overnight", autonomy:"overnight", effort:"max", verification:"tests", notifications:"milestones" },
  "safe-assistant": { autonomy:"supervised", tools:"approve-each", risk:"safe", verification:"evidence", privacy:"local" },
  "wild-explorer": { creativity:"wild", research:"deep", contexts:"many", risk:"bold", style:"visual" },
  "agent-decides": { mode:"agent-decides" },
};
export const OVERSIGHT_MS = { "10m": 600_000, "1h": 3_600_000, overnight: 43_200_000, "until-done": null };

export function normalizeRunConfig(raw = {}) {
  const out = { ...RUN_CONFIG_DEFAULTS };
  if (!raw || typeof raw !== "object") return out;
  for (const [key, options] of Object.entries(RUN_CONFIG_OPTIONS)) {
    if (options.includes(raw[key])) out[key] = raw[key];
  }
  if (typeof raw.seed === "string" && /^[A-Za-z0-9_-]{0,32}$/.test(raw.seed)) out.seed = raw.seed;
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
  lines.push(`Control contract (no surprises): mode=${c.mode}, shipping=${c.shipping}, autonomy=${c.autonomy}, verification=${c.verification}, budget=${c.budget}, notifications=${c.notifications}, style=${c.style}, research=${c.research}, risk=${c.risk}, memory=${c.memory}, check-ins=${c.checkins}, creativity=${c.creativity}, privacy=${c.privacy}, output=${c.output}${c.seed ? ", random seed=" + c.seed : ""}.`);
  if (c.mode === "agent-decides") lines.push("Agent decides: choose the remaining settings yourself within these guardrails, announce the chosen plan before acting, and do not exceed budget/risk/privacy limits.");
  if (c.mode === "random") lines.push("Random mode: the shown settings were randomly selected; follow them exactly and report the seed so the run is reproducible.");
  lines.push("Before consequential action, state what will happen, cost/risk, and expected artifact. Finish with verified/uncertain/failed status and evidence.");
  return lines.join("\n");
}
