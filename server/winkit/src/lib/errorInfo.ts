/**
 * Error classification for recovery banners: turns raw error strings from the
 * daemon / VM boot / provider paths into a clear title, a likely cause, and
 * the one recovery action that makes sense. Pure and unit-tested; the
 * ErrorBanner component renders the result.
 */

export type ErrorKind = "daemon-unreachable" | "auth" | "docker" | "vm-boot" | "provider" | "network" | "unknown";
export type RecoveryAction = "retry" | "reconnect" | "open-compute" | "open-model" | "dismiss";

export type ErrorInfo = {
  kind: ErrorKind;
  title: string;
  cause: string;
  action: RecoveryAction;
  actionLabel: string;
  /** The original message, kept for the detail line. */
  detail: string;
};

const has = (s: string, ...needles: string[]) => needles.some((n) => s.includes(n));

/** Key-shaped strings never reach the banner, even inside raw provider bodies. */
const SECRET_PATTERNS: RegExp[] = [
  /\b(?:sk-ant-|sk-or-v1-|sk-proj-|sk-)[A-Za-z0-9_-]{8,}/g,
  /\bAIza[A-Za-z0-9_-]{10,}/g,
  /\b(?:gsk_|xai-|nvapi-|fw_|vck_|csk-|ghp_|gho_|github_pat_)[A-Za-z0-9_-]{8,}/g,
  /\bAKIA[A-Z0-9]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /((?:api[_-]?key|access[_-]?token|secret|password|authorization)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi,
];

export function redactErrorDetail(message: string): string {
  let out = String(message ?? "");
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (m, prefix) => (typeof prefix === "string" && prefix ? prefix + "[redacted]" : "[redacted]"));
  }
  return out.slice(0, 500);
}

/**
 * Classify a raw error message. `context` names where it surfaced
 * ("vm-boot" | "run" | "viewer" | …) and breaks ties for generic messages.
 */
export function classifyError(message: string, context?: string): ErrorInfo {
  const detail = redactErrorDetail((message || "").trim());
  const s = detail.toLowerCase();

  if (has(s, "daemon unreachable", "hosted vps unreachable", "econnrefused", "connection refused", "failed to fetch", "networkerror", "load failed")) {
    return {
      kind: "daemon-unreachable",
      title: "Compute daemon unreachable",
      cause: "The Winkit daemon isn't answering — it may not be running, or the machine hosting it is offline.",
      action: "reconnect",
      actionLabel: "Reconnect",
      detail,
    };
  }
  if (has(s, "unauthorized", "401", "pairing", "re-pair", "invalid token", "token expired", "forbidden", "403")) {
    return {
      kind: "auth",
      title: "Compute needs re-pairing",
      cause: "The daemon rejected this browser's session token. Re-pair to issue a fresh one.",
      action: "open-compute",
      actionLabel: "Open compute settings",
      detail,
    };
  }
  if (has(s, "docker", "colima", "container runtime")) {
    return {
      kind: "docker",
      title: "Docker isn't available",
      cause: "The VM needs a running Docker/Colima runtime on the compute machine.",
      action: "open-compute",
      actionLabel: "Open compute settings",
      detail,
    };
  }
  if (has(s, "402", "insufficient credits", "insufficient balance", "insufficient funds", "billing", "payment required")) {
    return {
      kind: "provider",
      title: "Provider billing problem",
      cause: "The provider account is out of credits or hit its billing limit. Top up or switch provider, then retry — retrying alone won't fix this.",
      action: "open-model",
      actionLabel: "Open model settings",
      detail,
    };
  }
  if (has(s, "429", "rate limit", "rate_limit", "too many requests", "overloaded", "quota exceeded")) {
    return {
      kind: "provider",
      title: "Provider rate limit",
      cause: "The provider is rate limiting requests. Wait for the limit window to reset (or switch model/provider), then retry.",
      action: "retry",
      actionLabel: "Retry",
      detail,
    };
  }
  if (has(s, "api key", "api_key", "invalid x-api-key", "authentication_error", "model not found", "provider")) {
    return {
      kind: "provider",
      title: "Model provider error",
      cause: "The provider rejected the request — check the API key and model name.",
      action: "open-model",
      actionLabel: "Open model settings",
      detail,
    };
  }
  if (context === "vm-boot" || has(s, "vm", "boot", "image build", "disk quota", "no space")) {
    return {
      kind: "vm-boot",
      title: "VM failed to start",
      cause: "The desktop container didn't come up. Retrying usually clears transient build and disk issues.",
      action: "retry",
      actionLabel: "Retry start",
      detail,
    };
  }
  if (has(s, "timeout", "timed out", "aborted", "socket", "stream")) {
    return {
      kind: "network",
      title: "Connection interrupted",
      cause: "The stream to the daemon dropped mid-request. Your session and workspace are intact.",
      action: "retry",
      actionLabel: "Retry",
      detail,
    };
  }
  return {
    kind: "unknown",
    title: "Something went wrong",
    cause: detail || "An unexpected error occurred.",
    action: "dismiss",
    actionLabel: "Dismiss",
    detail,
  };
}

/**
 * Banner for the daemon link state itself (offline / unpaired / auth), or
 * null when online. `dockerError` surfaces when paired but Docker is down.
 */
export function linkErrorInfo(link: string, dockerError?: string): ErrorInfo | null {
  if (link === "offline") return classifyError("Daemon unreachable");
  if (link === "unpaired")
    return {
      kind: "auth",
      title: "Compute not connected",
      cause: "Pair this browser with a Winkit daemon (local or hosted VPS) to start a computer.",
      action: "open-compute",
      actionLabel: "Connect compute",
      detail: "",
    };
  if (link === "auth") return classifyError("unauthorized");
  if (link === "online" && dockerError) return classifyError(dockerError);
  return null;
}
