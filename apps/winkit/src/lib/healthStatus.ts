/**
 * Health/status at a glance: runner, VM, provider, queue.
 *
 * Pure derivation only — every row comes from a live signal the caller
 * already holds (the daemon poll in useDaemon, browser provider settings).
 * A signal the caller cannot vouch for renders as "unknown", never as a
 * green check: offline means we do not know the VM/queue state, an older
 * daemon without runner status means the queue is unavailable, and no
 * active profile means no provider — each stated plainly.
 */

export type HealthTone = "ok" | "warn" | "bad" | "idle" | "unknown";

export type HealthRowId = "runner" | "vm" | "provider" | "queue";

export type HealthRow = {
  id: HealthRowId;
  label: string;
  /** Short state, e.g. "Online", "Running", "Not configured". */
  value: string;
  /** One calm supporting line, when there is something real to add. */
  detail: string | null;
  tone: HealthTone;
};

/** Daemon link state, mirroring useDaemon's Link. */
export type HealthLink = "unpaired" | "offline" | "auth" | "online";

export type HealthInput = {
  link: HealthLink;
  /** Daemon state slice; null when unpaired/offline/not yet polled. */
  daemon: {
    vm: "off" | "building" | "starting" | "running" | "paused";
    docker: boolean;
    image: boolean;
    version?: string;
    hostModel?: string;
    hostPlatform?: string;
    cores?: number;
    /** Runner status; absent on older daemons. */
    runner?: {
      mode: "runner" | "vm";
      runnerEnabled: boolean;
      pausedAll: boolean;
      queueDepth: number;
      activeJobs: number;
      maxConcurrentJobs?: number;
      capsExceeded?: string | null;
    } | null;
  } | null;
  /**
   * Provider as configured in this browser: active profile (or legacy key),
   * or null when none is configured. `enabled: false` = profile switched off.
   */
  provider: { label: string; model: string; enabled?: boolean } | null;
};

const row = (id: HealthRowId, label: string, value: string, detail: string | null, tone: HealthTone): HealthRow => ({
  id,
  label,
  value,
  detail,
  tone,
});

function runnerRow(input: HealthInput): HealthRow {
  const { link, daemon } = input;
  if (link === "unpaired") return row("runner", "Runner", "Not paired", "Pair a machine to run tasks", "idle");
  if (link === "auth") return row("runner", "Runner", "Token rejected", "Re-pair this browser with the daemon", "bad");
  if (link === "offline") return row("runner", "Runner", "Offline", "Daemon unreachable — state below may be stale", "bad");
  const host = daemon?.hostModel || daemon?.hostPlatform;
  const bits = [host, daemon?.cores ? `${daemon.cores} cores` : null, daemon?.version ? `daemon ${daemon.version}` : null].filter(Boolean);
  const mode = daemon?.runner ? (daemon.runner.mode === "runner" ? "runner mode" : "VM mode") : null;
  return row("runner", "Runner", "Online", [...bits, mode].filter(Boolean).join(" · ") || null, "ok");
}

function vmRow(input: HealthInput): HealthRow {
  const { link, daemon } = input;
  if (link !== "online" || !daemon) {
    return row("vm", "VM", "Unknown", link === "unpaired" ? "No machine paired" : "Waiting for the daemon", "unknown");
  }
  switch (daemon.vm) {
    case "running":
      return row("vm", "VM", "Running", daemon.docker ? "Container runtime up" : "Running without Docker", daemon.docker ? "ok" : "warn");
    case "starting":
      return row("vm", "VM", "Starting", "Booting the workspace", "warn");
    case "building":
      return row("vm", "VM", "Building image", "First boot takes a few minutes", "warn");
    case "paused":
      return row("vm", "VM", "Paused", "Resume it from the workspace", "warn");
    case "off":
      if (!daemon.docker) return row("vm", "VM", "Off", "Docker is not running on the host", "warn");
      if (!daemon.image) return row("vm", "VM", "Off", "Image not built yet — starts on first task", "idle");
      return row("vm", "VM", "Off", "Starts on the first task", "idle");
  }
}

function providerRow(input: HealthInput): HealthRow {
  const p = input.provider;
  if (!p) return row("provider", "Provider", "Not configured", "Connect a model in Providers", "warn");
  if (p.enabled === false) return row("provider", "Provider", "Switched off", `${p.label} · ${p.model}`, "warn");
  return row("provider", "Provider", p.label, p.model || null, "ok");
}

function queueRow(input: HealthInput): HealthRow {
  const { link, daemon } = input;
  if (link !== "online" || !daemon) {
    return row("queue", "Queue", "Unknown", link === "unpaired" ? "No machine paired" : "Waiting for the daemon", "unknown");
  }
  const r = daemon.runner;
  if (!r) return row("queue", "Queue", "Unavailable", "This daemon does not report queue state", "unknown");
  if (r.capsExceeded) {
    return row("queue", "Queue", "Capped", r.capsExceeded, "warn");
  }
  const cap = r.maxConcurrentJobs ? ` of ${r.maxConcurrentJobs}` : "";
  const detail = `${r.activeJobs} running${cap} · ${r.queueDepth} queued`;
  if (r.pausedAll) return row("queue", "Queue", "Paused", detail, "warn");
  if (!r.runnerEnabled) return row("queue", "Queue", "Runner off", detail, "idle");
  if (r.activeJobs > 0) return row("queue", "Queue", "Working", detail, "ok");
  if (r.queueDepth > 0) return row("queue", "Queue", "Queued", detail, "warn");
  return row("queue", "Queue", "Idle", detail, "idle");
}

/** The four rows, in glance order: runner, VM, provider, queue. */
export function deriveHealth(input: HealthInput): HealthRow[] {
  return [runnerRow(input), vmRow(input), providerRow(input), queueRow(input)];
}

const TONE_RANK: Record<HealthTone, number> = { bad: 4, warn: 3, unknown: 2, idle: 1, ok: 0 };

/**
 * One-line summary for the section header. "Ready" is claimed only when the
 * runner is online and a provider is configured; anything less names the
 * first thing that needs attention instead of a generic warning.
 */
export function healthSummary(rows: HealthRow[]): string {
  const byId = (id: HealthRowId) => rows.find((r) => r.id === id);
  const runner = byId("runner");
  const provider = byId("provider");
  if (runner?.tone === "bad") return runner.value === "Token rejected" ? "Pairing needs attention" : "Daemon offline";
  if (runner?.value === "Not paired") return "Not set up yet";
  if (provider && provider.tone !== "ok") return "No model connected";
  const worst = rows.reduce<HealthTone>((acc, r) => (TONE_RANK[r.tone] > TONE_RANK[acc] ? r.tone : acc), "ok");
  if (worst === "warn") {
    const flagged = rows.find((r) => r.tone === "warn");
    return flagged ? `${flagged.label}: ${flagged.value.toLowerCase()}` : "Needs attention";
  }
  if (worst === "unknown") return "Checking…";
  return "Ready";
}

/**
 * "Last checked" label from the daemon state's own timestamp. Clock skew
 * between daemon and browser clamps to "just now" rather than going
 * negative; no timestamp means no claim.
 */
export function formatCheckedAgo(nowMs: number, checkedAtMs: number | null | undefined): string | null {
  if (!checkedAtMs || !Number.isFinite(checkedAtMs)) return null;
  const secs = Math.max(0, Math.floor((nowMs - checkedAtMs) / 1000));
  if (secs < 5) return "just now";
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ago`;
}
