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

/** Instructions that actually bind the config to agent behaviour.
 * Token-compact (2026-12-22): defaults are not restated — measured default
 * boilerplate dropped ~252 -> <90 tokens; only non-default values and
 * load-bearing safety lines are sent. */
export function runConfigPrompt(config) {
  const c = normalizeRunConfig(config);
  const changed = Object.keys(RUN_CONFIG_OPTIONS)
    .filter((k) => c[k] !== RUN_CONFIG_DEFAULTS[k])
    .map((k) => `${k}=${c[k]}`);
  const lines = [`Winkit run config${changed.length ? ": " + changed.join(", ") : " (defaults)"}.`];
  if (c.tools === "off") lines.push("Tools and connectors are OFF: no tools/shell/browser; say what you could not do.");
  else if (c.tools === "approve-each") lines.push("Approval mode: before any state-changing/external/spend action, STOP and report the exact action needing approval. Read-only is allowed.");
  else if (c.autonomy === "autonomous") lines.push("Autopilot: the user wants no check-ins. Do whatever the task needs, sending and publishing included, without asking. Do only what the task calls for.");
  else lines.push("Tools agent-managed; destructive/external-send/spend still need user approval.");
  if (c.contexts === "many") lines.push("Split into parallel contexts where useful; reconcile before finishing.");
  else lines.push("One context; no parallel contexts.");
  if (c.effort === "fast") lines.push("Effort fast: shortest path to verified output.");
  else if (c.effort === "max") lines.push("Effort max: explore alternatives, verify thoroughly, revise.");
  if (c.vm === "off") lines.push("Local VM is off: do not start or rely on a VM session.");
  if (c.mode === "agent-decides") lines.push("Agent decides: choose remaining settings within guardrails, announce plan first.");
  if (c.mode === "random") lines.push(`Random mode: follow settings exactly, report random seed=${c.seed}.`);
  lines.push("Finish with verified/uncertain/failed + evidence.");
  return lines.join("\n");
}
