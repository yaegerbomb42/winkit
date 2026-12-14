/**
 * Pure readout derivation for the main-page Agent Attributes card and the
 * ActivityLog time detail (unit-tested in tests/workspace-readout.test.mjs).
 * Every helper is honest about unknowns: missing inputs render as an explicit
 * unknown/not-connected label, never a fabricated value.
 */

/** Tabular duration: `m:ss` under an hour, `h:mm:ss` beyond. Negative/NaN clamp to 0:00. */
export function fmtDuration(ms: number): string {
  const total = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export type TimeEntry = { at?: number; kind?: string };

export type TimeBreakdown = {
  /** Total session agent time, including the in-flight run. */
  sessionMs: number;
  /** Current turn duration while running; null when idle or unknowable. */
  turnMs: number | null;
  /** When the current/last run started (epoch ms); null when never run / untimestamped. */
  lastRunAt: number | null;
  running: boolean;
};

/**
 * Session/turn timing from agent stats + entry timestamps. The current turn
 * starts at the most recent user entry (falling back to the run start); the
 * last-run timestamp is the run start while running, else the newest
 * timestamped entry. Hydrated entries without `at` contribute nothing.
 */
export function timeBreakdown(input: {
  elapsedMs: number;
  runStartedAt: number | null;
  running: boolean;
  entries: TimeEntry[];
  now: number;
}): TimeBreakdown {
  const { elapsedMs, runStartedAt, running, entries, now } = input;
  const sessionMs = Math.max(0, elapsedMs) + (running && runStartedAt ? Math.max(0, now - runStartedAt) : 0);
  let lastUserAt: number | null = null;
  let lastAt: number | null = null;
  for (const e of entries) {
    if (typeof e.at !== "number" || !Number.isFinite(e.at)) continue;
    if (lastAt === null || e.at > lastAt) lastAt = e.at;
    if (e.kind === "user" && (lastUserAt === null || e.at > lastUserAt)) lastUserAt = e.at;
  }
  const turnStart = running ? (lastUserAt ?? runStartedAt) : null;
  return {
    sessionMs,
    turnMs: turnStart !== null ? Math.max(0, now - turnStart) : null,
    lastRunAt: running ? runStartedAt : lastAt,
    running,
  };
}

/** Model readout: the actually-served model wins; configured is the fallback; neither → unknown. */
export function modelReadout(input: {
  servedProvider?: string | null;
  servedModel?: string | null;
  configuredProviderLabel?: string | null;
  configuredModel?: string | null;
}): { value: string; detail: string } {
  if (input.servedModel) {
    const served =
      input.servedProvider && !input.servedModel.toLowerCase().startsWith(input.servedProvider.toLowerCase() + "/")
        ? `${input.servedProvider}/${input.servedModel}`
        : input.servedModel;
    return { value: served, detail: "served last turn" };
  }
  if (input.configuredModel) {
    return {
      value: input.configuredProviderLabel ? `${input.configuredProviderLabel} · ${input.configuredModel}` : input.configuredModel,
      detail: "configured",
    };
  }
  return { value: "Not configured", detail: "add a provider in Settings" };
}

/** Compute readout: route + applied VM specs when the daemon reports them. */
export function computeReadout(input: {
  route: "local" | "vps";
  vm?: string | null;
  applied?: { cpus: number; memGb: number } | null;
  diskGb?: number | null;
  adminWorkspace?: boolean;
}): { value: string; detail: string } {
  const value = input.route === "vps" ? (input.adminWorkspace ? "Admin VPS" : "Hosted VPS") : "Local";
  const specs: string[] = [];
  if (input.applied) specs.push(`${input.applied.cpus} vCPU`, `${input.applied.memGb} GB RAM`);
  if (input.diskGb) specs.push(`${input.diskGb} GB disk`);
  const vm = input.vm ? `VM ${input.vm}` : "VM unknown";
  return { value, detail: specs.length ? `${specs.join(" · ")} · ${vm}` : vm };
}

/** Autonomy/approval readout from the compiled runtime plan's HITL policy. */
export function autonomyReadout(mode: string | null | undefined, approvalRequiredFor: string[] | null | undefined): { value: string; detail: string } {
  if (!mode) return { value: "Unknown", detail: "no runtime plan yet" };
  const label = mode.charAt(0).toUpperCase() + mode.slice(1);
  const gates = (approvalRequiredFor ?? []).map((r) => r.replace(/_/g, " "));
  return {
    value: label,
    detail: gates.length ? `approval: ${gates.join(", ")}` : "no approval gates",
  };
}

/** Connected services / MCP readout; a null service count means the host state hasn't loaded. */
export function servicesReadout(connectedServices: number | null, mcpEnabled: number): { value: string; detail: string } {
  if (connectedServices === null) {
    return { value: `${mcpEnabled} MCP enabled`, detail: "services unknown — daemon not reached" };
  }
  return {
    value: `${connectedServices} connected`,
    detail: `${mcpEnabled} MCP enabled`,
  };
}
