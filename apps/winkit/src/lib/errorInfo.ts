/**
 * 41-errorInfo.ts — WINKIT canonical error taxonomy, TypeScript port
 * (ERROR PORT BUILDER-41). Faithful port of sprint/30-errors.mjs: same 12
 * kinds, tones, actions, redaction rules and never-throws contract.
 * `classifyError` below returns EXACTLY the .mjs shape
 * ({kind,tone,headline,detail,actions}) — sprint/41-errorInfo.parity.mjs
 * proves deep-equality against the original over the 30-errors matrix.
 * Merge target: src/lib/errorInfo.ts (see sprint/41-errorpatch.md).
 *
 * ── Public-surface mapping: existing src surface → this port ─────────────
 * Existing call sites (Workspace.tsx, VmScreen.tsx, tests/ux-polish.test.mjs)
 * imported: `ErrorKind`, `RecoveryAction`, `ErrorInfo`, `classifyError`,
 * `linkErrorInfo`. Every name is still exported here:
 *
 *   old export        → here
 *   ──────────────────────────────────────────────────────────────────────
 *   ErrorKind (7)     → ErrorKind (12, widened — see table below);
 *                       old union still available as LegacyErrorKind
 *   RecoveryAction    → kept verbatim as the legacy union; new canonical
 *                       action ids are ErrorActionId
 *   ErrorInfo         → canonical {kind,tone,headline,detail,actions};
 *                       old shape available as LegacyErrorInfo
 *   classifyError     → canonical (input widened string → unknown);
 *                       old-shape adapter: classifyErrorLegacy /
 *                       toLegacyErrorInfo
 *   linkErrorInfo     → same name + signature, canonical return;
 *                       old-shape adapter: legacyLinkErrorInfo
 *
 *   kind mapping (old → new): auth→auth-expired|auth-required,
 *   docker→docker-unavailable, vm-boot→vm-boot-failed|vm-not-running,
 *   provider→rate-limited|validation, network→network-timeout|
 *   daemon-unreachable|daemon-stale, + server-5xx (no old equivalent).
 *
 * Canonical contract: pure, no DOM/I/O, NEVER throws, headline never empty
 * and never interpolated from raw input; detail is a sanitized single line;
 * exactly ONE primary action per kind.
 *
 * Unknown-input boundary (the only place `unknown` is narrowed): helpers
 * `isRecord` / `safeString` / `extractStatus` / `extractMessage` below.
 * No `any` is used anywhere in this file.
 */

export type ErrorKind =
  | "daemon-unreachable"
  | "daemon-stale"
  | "auth-expired"
  | "auth-required"
  | "vm-boot-failed"
  | "vm-not-running"
  | "docker-unavailable"
  | "network-timeout"
  | "validation"
  | "rate-limited"
  | "server-5xx"
  | "unknown";

export type ErrorTone = "danger" | "warn";

export type ErrorActionId = "retry" | "re-pair" | "open-settings" | "start-vm" | "dismiss";

export type ErrorAction = {
  id: ErrorActionId;
  label: string;
  kind: "primary" | "secondary";
};

/** Canonical result — identical shape to sprint/30-errors.mjs output. */
export type ErrorInfo = {
  kind: ErrorKind;
  tone: ErrorTone;
  headline: string;
  detail: string;
  actions: ErrorAction[];
};

/* ── legacy surface (pre-41 src/lib/errorInfo.ts), kept working ─────────── */

export type LegacyErrorKind =
  | "daemon-unreachable"
  | "auth"
  | "docker"
  | "vm-boot"
  | "provider"
  | "network"
  | "unknown";

export type RecoveryAction = "retry" | "reconnect" | "open-compute" | "open-model" | "dismiss";

export type LegacyErrorInfo = {
  kind: LegacyErrorKind;
  title: string;
  cause: string;
  action: RecoveryAction;
  actionLabel: string;
  detail: string;
};

/* ── canonical tables (transcribed from 30-errors.mjs) ───────────────────── */

export const ERROR_KINDS: readonly ErrorKind[] = [
  "daemon-unreachable", "daemon-stale", "auth-expired", "auth-required",
  "vm-boot-failed", "vm-not-running", "docker-unavailable",
  "network-timeout", "validation", "rate-limited", "server-5xx", "unknown",
];

const TONE_BY_KIND: Record<ErrorKind, ErrorTone> = {
  "daemon-unreachable": "danger",
  "daemon-stale": "warn",
  "auth-expired": "danger",
  "auth-required": "warn",
  "vm-boot-failed": "danger",
  "vm-not-running": "warn",
  "docker-unavailable": "danger",
  "network-timeout": "warn",
  "validation": "warn",
  "rate-limited": "warn",
  "server-5xx": "danger",
  "unknown": "danger",
};

const HEADLINE_BY_KIND: Record<ErrorKind, string> = {
  "daemon-unreachable": "Can't reach the compute daemon",
  "daemon-stale": "Daemon is stale — showing last known state",
  "auth-expired": "Your daemon session expired",
  "auth-required": "Sign-in required",
  "vm-boot-failed": "VM couldn't start",
  "vm-not-running": "VM isn't running",
  "docker-unavailable": "Docker isn't available",
  "network-timeout": "Connection timed out or dropped",
  "validation": "Check that input",
  "rate-limited": "Rate limited — slow down a moment",
  "server-5xx": "Server error",
  "unknown": "Something went wrong",
};

/* Exactly one primary per kind — asserted in parity tests for every kind. */
const ACTIONS_BY_KIND: Record<ErrorKind, readonly ErrorAction[]> = {
  "daemon-unreachable": [
    { id: "retry", label: "Retry connection", kind: "primary" },
    { id: "open-settings", label: "Compute settings", kind: "secondary" },
    { id: "dismiss", label: "Dismiss", kind: "secondary" },
  ],
  "daemon-stale": [
    { id: "retry", label: "Retry now", kind: "primary" },
    { id: "open-settings", label: "Compute settings", kind: "secondary" },
    { id: "dismiss", label: "Dismiss", kind: "secondary" },
  ],
  "auth-expired": [
    { id: "re-pair", label: "Re-pair daemon", kind: "primary" },
    { id: "open-settings", label: "Compute settings", kind: "secondary" },
    { id: "dismiss", label: "Dismiss", kind: "secondary" },
  ],
  "auth-required": [
    { id: "re-pair", label: "Sign in", kind: "primary" },
    { id: "dismiss", label: "Dismiss", kind: "secondary" },
  ],
  "vm-boot-failed": [
    { id: "start-vm", label: "Retry VM start", kind: "primary" },
    { id: "open-settings", label: "Compute settings", kind: "secondary" },
    { id: "dismiss", label: "Dismiss", kind: "secondary" },
  ],
  "vm-not-running": [
    { id: "start-vm", label: "Start VM", kind: "primary" },
    { id: "dismiss", label: "Dismiss", kind: "secondary" },
  ],
  "docker-unavailable": [
    { id: "open-settings", label: "Open compute settings", kind: "primary" },
    { id: "retry", label: "Retry", kind: "secondary" },
    { id: "dismiss", label: "Dismiss", kind: "secondary" },
  ],
  "network-timeout": [
    { id: "retry", label: "Retry", kind: "primary" },
    { id: "dismiss", label: "Dismiss", kind: "secondary" },
  ],
  "validation": [
    { id: "open-settings", label: "Open settings", kind: "primary" },
    { id: "dismiss", label: "Dismiss", kind: "secondary" },
  ],
  "rate-limited": [
    { id: "retry", label: "Retry", kind: "primary" },
    { id: "dismiss", label: "Dismiss", kind: "secondary" },
  ],
  "server-5xx": [
    { id: "retry", label: "Retry", kind: "primary" },
    { id: "open-settings", label: "Open settings", kind: "secondary" },
    { id: "dismiss", label: "Dismiss", kind: "secondary" },
  ],
  "unknown": [
    { id: "dismiss", label: "Dismiss", kind: "primary" },
    { id: "retry", label: "Retry", kind: "secondary" },
  ],
};

const STATUS_TEXT: Record<number, string> = {
  400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found",
  408: "Request Timeout", 409: "Conflict", 422: "Unprocessable Entity",
  429: "Too Many Requests", 500: "Internal Server Error",
  502: "Bad Gateway", 503: "Service Unavailable", 504: "Gateway Timeout",
};

/* ── redaction (identical rules/regexes to 30-errors.mjs) ────────────────── */

export function redactSecrets(text: unknown): string {
  let s = String(text ?? "");
  // URL userinfo: https://user:pass@host → https://[redacted]@host
  s = s.replace(/:\/\/[^/\s:@]+:[^/\s@]+@/g, "://[redacted]@");
  // sensitive query params: ?token=…&pair=… → [redacted]
  s = s.replace(/([?&](?:token|pair|pairing|code|key|secret|password|auth|api[_-]?key)=)[^&\s]+/gi, "$1[redacted]");
  // pairing links/codes: #pair=…, pair=…, "pairing code: XYZ", "pairing code XYZ"
  s = s.replace(/#?pair=[A-Za-z0-9._~-]+/gi, "pair=[redacted]");
  s = s.replace(/\bpairing code\b\s*[:=]?\s*[A-Za-z0-9._~-]+/gi, "pairing code [redacted]");
  // JWTs (eyJ….….… shape — checked before the generic long-token rule)
  s = s.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[redacted-jwt]");
  // Authorization / Bearer values
  s = s.replace(/\bBearer\s+\S+/gi, "Bearer [redacted]");
  s = s.replace(/\bAuthorization\b\s*[:=]\s*\S+/gi, "Authorization=[redacted]");
  // key=value secrets (token=…, apiKey: …, "password":"…" keeps quotes simple)
  s = s.replace(/\b(api[_-]?key|x-api-key|token|secret|password|passwd|daemonToken)\b(\s*[:=]\s*)"[^"]*"|\b(api[_-]?key|x-api-key|token|secret|password|passwd|daemonToken)\b(\s*[:=]\s*)\S+/gi,
    (_m: string, k1: string | undefined, sep1: string | undefined, k2: string | undefined, sep2: string | undefined) => `${k1 ?? k2}${sep1 ?? sep2}[redacted]`);
  // known key prefixes
  s = s.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[redacted-key]");
  s = s.replace(/\bgh[pousr]_[A-Za-z0-9]{8,}\b/g, "[redacted-key]");
  s = s.replace(/\bgithub_pat_\S+/g, "[redacted-key]");
  s = s.replace(/\bAKIA[0-9A-Z]{12,}\b/g, "[redacted-key]");
  s = s.replace(/\bxox[bpars]-\S+/g, "[redacted-key]");
  // long opaque token-like runs (>=40 chars, must mix letters+digits so plain
  // long words and prose survive; git SHAs will be caught too — acceptable
  // for an error detail line, which is exactly where they leak from)
  s = s.replace(/\b(?=[A-Za-z0-9_-]{40,}\b)(?=.*[A-Za-z])(?=.*\d)[A-Za-z0-9_-]{40,}\b/g, "[redacted-token]");
  // home paths: /Users/yaeger/… and /home/yaeger/… → ~/
  s = s.replace(/\/(?:Users|home)\/[^/\s]+\//g, "~/");
  return s;
}

/** Multi-line message → one sanitized detail line. Stack frames dropped. */
export function sanitizeDetail(raw: unknown): string {
  const kept = String(raw ?? "")
    .split(/\r?\n/)
    .map((line) => redactSecrets(line).trim())
    .filter((line) =>
      line.length > 0 &&
      !/^at\s+/.test(line) &&                 // JS stack frames: "at fn (…)"
      !/^File\s+"/.test(line) &&              // Python-style frames
      !/\S+\.\w+:\d+(:\d+)?\)?$/.test(line)); // bare "file.mjs:12:34" frame lines
  const joined = kept.join(" · ").replace(/\s+/g, " ").trim();
  if (!joined) return "";
  return joined.length > 360 ? joined.slice(0, 357).trimEnd() + "…" : joined;
}

/* ── unknown-input boundary: narrowing helpers (no `any` beyond this) ────── */

type UnknownRecord = Record<string, unknown>;

function isRecord(v: unknown): v is UnknownRecord {
  return typeof v === "object" && v !== null;
}

function safeString(v: unknown): string {
  try { return typeof v === "string" ? v : String(v); } catch { return ""; }
}

function extractStatus(err: unknown): number | null {
  if (typeof err === "number") return Number.isInteger(err) && err >= 100 && err <= 599 ? err : null;
  if (isRecord(err)) {
    for (const k of ["status", "statusCode", "status_code", "httpStatus"]) {
      const v = err[k];
      const n = typeof v === "number" ? v : typeof v === "string" && /^\d{3}$/.test(v.trim()) ? Number(v) : NaN;
      if (Number.isInteger(n) && n >= 100 && n <= 599) return n;
    }
  }
  return null;
}

function extractMessage(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message ?? "";
  if (isRecord(err)) {
    if (typeof err["message"] === "string") return err["message"];
    if (typeof err["error"] === "string") return err["error"];
    const sub = err["error"];
    if (isRecord(sub) && typeof sub["message"] === "string") return sub["message"];
    if (typeof err["detail"] === "string") return err["detail"];
    if (typeof err["reason"] === "string") return err["reason"];
  }
  return "";
}

function extractNameCode(err: unknown): { name: string; code: string } {
  if (!isRecord(err)) return { name: "", code: "" };
  const nameRaw: unknown = err["name"];
  const codeRaw: unknown = err["code"];
  return {
    name: nameRaw === null || nameRaw === undefined ? "" : safeString(nameRaw),
    code: codeRaw === null || codeRaw === undefined ? "" : safeString(codeRaw),
  };
}

function build(kind: ErrorKind, rawDetail: unknown): ErrorInfo {
  const detail = sanitizeDetail(rawDetail) || "No error details provided.";
  return {
    kind,
    tone: TONE_BY_KIND[kind],
    headline: HEADLINE_BY_KIND[kind],
    detail,
    actions: ACTIONS_BY_KIND[kind].map((a) => ({ ...a })),
  };
}

const has = (s: string, ...needles: string[]): boolean => needles.some((n) => s.includes(n));

/**
 * classifyError(err, context?) — canonical taxonomy. Never throws, never
 * returns an empty headline. Input may be anything (string call sites from
 * the old API keep working unchanged).
 */
export function classifyError(err: unknown, context?: string): ErrorInfo {
  try {
    return classifyInner(err, context);
  } catch {
    return build("unknown", "Unrecognised error value");
  }
}

function classifyInner(err: unknown, context: unknown): ErrorInfo {
  const ctx = typeof context === "string" ? context.toLowerCase() : "";
  if (err === null || err === undefined) return build("unknown", "No error details provided.");

  const msg = extractMessage(err);
  const s = msg.toLowerCase();
  const status = extractStatus(err);
  const { name, code } = extractNameCode(err);
  const statusDetail = status ? `HTTP ${status} ${STATUS_TEXT[status] ?? ""}`.trim() : "";
  const detail = msg.trim() ? msg : statusDetail || (typeof err === "number" ? String(err) : "");

  /* Provider api-key failures are settings/validation problems even when the
     provider answered 401 — except rate limits, which stay rate-limited. */
  const isRate = status === 429 || has(s, "rate limit", "rate_limit", "too many requests", "429", "retry-after");
  if (!isRate && ["provider", "model", "llm"].includes(ctx) &&
      has(s, "api key", "api_key", "x-api-key", "authentication_error", "model not found", "overloaded")) {
    return build("validation", detail);
  }

  /* Explicit HTTP status — bare-object rules: 401 = expired/rejected session,
     403 = gate (sign-in/permission required); message words can override. */
  if (status !== null) {
    if (status === 429) return build("rate-limited", detail);
    if (status === 408) return build("network-timeout", detail);
    if (status === 401) {
      return has(s, "sign-in required", "signin required", "login required", "authentication required") && !has(s, "expired", "invalid token", "unauthorized")
        ? build("auth-required", detail) : build("auth-expired", detail);
    }
    if (status === 403) {
      return has(s, "expired", "invalid token", "unauthorized", "token rejected")
        ? build("auth-expired", detail) : build("auth-required", detail);
    }
    if (status >= 500) return build("server-5xx", detail);
    if (status === 400) return build("validation", detail);
    if (status >= 400) return build("unknown", detail);
    // 1xx–3xx with a message: fall through to message rules below.
  }

  /* Caller-flagged stale daemon (poll age known) beats generic network words. */
  if (isRecord(err) && err["stale"] === true) return build("daemon-stale", detail);

  /* Aborts/timeouts (DOMException AbortError, Node ERR_CANCELED, ETIMEDOUT). */
  if (name === "AbortError" || code === "ERR_CANCELED" || code === "ETIMEDOUT" ||
      /\b(operation|request|fetch) (was )?(aborted|timed out)\b/.test(s) || s.includes("timed out") || s.includes("timeout")) {
    return build("network-timeout", detail);
  }

  /* Disk-full during VM work is a boot failure, not a rate limit. */
  if (has(s, "disk quota", "no space left", "no space on device")) return build("vm-boot-failed", detail);

  if (isRate || (has(s, "quota exceeded") && !has(s, "disk"))) return build("rate-limited", detail);

  /* Daemon stale (message-form): "Daemon stale · 3s", "last seen 45s ago". */
  if (has(s, "daemon stale", "stale daemon") ||
      (/stale|last known|last seen/.test(s) && has(s, "daemon", "last seen", "last known"))) {
    return build("daemon-stale", detail);
  }

  /* Auth: required (gate) before expired (rejected session). */
  if (has(s, "sign-in required", "signin required", "login required", "authentication required", "sign in required")) {
    return build("auth-required", detail);
  }
  if (has(s, "session expired", "token expired", "invalid token", "token rejected", "unauthorized",
          "re-pair", "pairing failed", "pairing expired", "401")) {
    return build("auth-expired", detail);
  }
  if (has(s, "403", "forbidden")) return build("auth-required", detail);

  /* Daemon unreachable — incl. browser TypeError "Failed to fetch" and Node
     "fetch failed" (the canonical fetch-failure pair). */
  if (has(s, "daemon unreachable", "hosted vps unreachable", "econnrefused", "connection refused",
          "failed to fetch", "fetch failed", "networkerror", "load failed", "isn't answering", "is not answering") ||
      (ctx === "daemon" && has(s, "failed to fetch", "fetch failed", "network"))) {
    return build("daemon-unreachable", detail);
  }

  /* Docker before generic VM-boot: a missing runtime is the actionable cause. */
  if (has(s, "docker", "colima", "container runtime")) return build("docker-unavailable", detail);

  /* VM exists but isn't up: paused/off/not-running wording. */
  if (/vm[^.]{0,24}\b(not running|isn't running|paused|stopped|offline)\b/.test(s) || s.includes("no running vm")) {
    return build("vm-not-running", detail);
  }

  /* VM boot: explicit contexts, or boot/build/exit wording (multi-line boot
     logs match via "container exited" / "image build" lines). */
  if (["vm-boot", "boot", "vm-start", "vm_start"].includes(ctx) ||
      has(s, "image build", "boot failed", "failed to start", "container exited", "exit code") ||
      (/(vm|image|container|desktop)[^.]{0,32}\b(failed|failure|error|exited|exit)\b/.test(s))) {
    return build("vm-boot-failed", detail);
  }

  /* Remaining network trouble. */
  if (has(s, "socket hang up", "connection interrupted", "connection dropped", "connection reset",
          "econnreset", "network error", "network request failed", "stream")) {
    return build(ctx === "daemon" ? "daemon-unreachable" : "network-timeout", detail);
  }

  /* Server-side wording without a status object. */
  if (has(s, "internal server error", "bad gateway", "service unavailable", "gateway timeout") || /\b50[0-9]\b/.test(s)) {
    return build("server-5xx", detail);
  }

  /* Validation: malformed input the user can fix in a field/settings. */
  if (has(s, "invalid", "validation", "malformed", "must look like", "must be a", "must be an", "is required", "missing field")) {
    return build("validation", detail);
  }

  /* Context fallback — only reached when the message says nothing specific. */
  if (["vm-boot", "boot", "vm-start"].includes(ctx)) return build("vm-boot-failed", detail);
  if (ctx === "viewer") return build("vm-not-running", detail);
  if (ctx === "docker") return build("docker-unavailable", detail);
  if (ctx === "auth") return build("auth-expired", detail);
  if (ctx === "daemon" || ctx === "compute") return build("daemon-unreachable", detail);
  if (["provider", "model", "llm"].includes(ctx)) return build("validation", detail);

  return build("unknown", detail || (isRecord(err) ? "Unrecognised error value" : safeString(err)));
}

/** One-line redacted log string. Never throws, never contains a newline. */
export function formatErrorForLog(err: unknown, context?: string): string {
  try {
    const c = classifyError(err, context);
    const oneLine = (v: string): string => redactSecrets(v).replace(/\s+/g, " ").trim();
    return `[winkit-error] kind=${c.kind} tone=${c.tone} headline=${oneLine(c.headline)} detail=${oneLine(c.detail)}`;
  } catch {
    return "[winkit-error] kind=unknown tone=danger headline=Something went wrong detail=Unrecognised error value";
  }
}

/* ── legacy adapter: canonical → pre-41 ErrorInfo shape ──────────────────── */

const CAUSE_BY_KIND: Record<ErrorKind, string> = {
  "daemon-unreachable": "The Winkit daemon isn't answering — it may not be running, or the machine hosting it is offline.",
  "daemon-stale": "The daemon stopped answering recently — values below are the last known state.",
  "auth-expired": "The daemon rejected this browser's session token. Re-pair to issue a fresh one.",
  "auth-required": "Sign in (or pair this browser) before the daemon will accept requests.",
  "vm-boot-failed": "The desktop container didn't come up. Retrying usually clears transient build and disk issues.",
  "vm-not-running": "The VM exists but isn't running — start it from the stage.",
  "docker-unavailable": "The VM needs a running Docker/Colima runtime on the compute machine.",
  "network-timeout": "The stream to the daemon dropped mid-request. Your session and workspace are intact.",
  "validation": "The provider rejected the request — check the API key, model name, and rate limits.",
  "rate-limited": "The provider rejected the request — check the API key, model name, and rate limits.",
  "server-5xx": "The server hit an internal error — retrying usually clears transient failures.",
  "unknown": "An unexpected error occurred.",
};

const LEGACY_KIND_BY_KIND: Record<ErrorKind, LegacyErrorKind> = {
  "daemon-unreachable": "daemon-unreachable",
  "daemon-stale": "daemon-unreachable",
  "auth-expired": "auth",
  "auth-required": "auth",
  "vm-boot-failed": "vm-boot",
  "vm-not-running": "vm-boot",
  "docker-unavailable": "docker",
  "network-timeout": "network",
  "validation": "provider",
  "rate-limited": "provider",
  "server-5xx": "unknown",
  "unknown": "unknown",
};

/**
 * Map a canonical result back to the pre-41 shape for un-migrated callers.
 * Primary-action mapping: retry→retry (daemon kinds→reconnect, matching the
 * old Workspace handler), re-pair→open-compute, open-settings→open-compute
 * (open-model when context is provider/model), start-vm→retry, dismiss→dismiss.
 */
export function toLegacyErrorInfo(info: ErrorInfo, context?: string): LegacyErrorInfo {
  const primary: ErrorAction =
    info.actions.find((a) => a.kind === "primary") ?? info.actions[0] ??
    { id: "dismiss", label: "Dismiss", kind: "primary" };
  const ctx = typeof context === "string" ? context.toLowerCase() : "";
  let action: RecoveryAction;
  let actionLabel: string;
  switch (primary.id) {
    case "re-pair":
      // "Connect compute" is the unpaired special case (linkErrorInfo) — keep its old label.
      action = "open-compute";
      actionLabel = primary.label === "Connect compute" ? primary.label : "Open compute settings";
      break;
    case "open-settings":
      action = ctx === "provider" || ctx === "model" || ctx === "llm" ? "open-model" : "open-compute";
      actionLabel = action === "open-model" ? "Open model settings" : "Open compute settings";
      break;
    case "start-vm":
      action = "retry"; actionLabel = primary.label; break;
    case "dismiss":
      action = "dismiss"; actionLabel = primary.label; break;
    default: // retry
      if (info.kind === "daemon-unreachable" || info.kind === "daemon-stale") {
        action = "reconnect"; actionLabel = "Reconnect";
      } else {
        action = "retry"; actionLabel = primary.label;
      }
  }
  // validation outside a provider context was "unknown" in the old taxonomy's
  // spirit (no generic input kind) — keep provider only for provider contexts.
  const kind: LegacyErrorKind =
    info.kind === "validation" && ctx !== "provider" && ctx !== "model" && ctx !== "llm"
      ? "unknown"
      : LEGACY_KIND_BY_KIND[info.kind];
  return {
    kind,
    title: info.headline,
    cause: CAUSE_BY_KIND[info.kind],
    action,
    actionLabel,
    detail: info.detail,
  };
}

/** Old-signature classifier (string in, legacy shape out) for un-migrated callers. */
export function classifyErrorLegacy(message: string, context?: string): LegacyErrorInfo {
  return toLegacyErrorInfo(classifyError(message, context), context);
}

/**
 * Banner for the daemon link state itself (offline / unpaired / auth), or
 * null when online. `dockerError` surfaces when paired but Docker is down.
 * Same name/signature as the pre-41 export; return type is now canonical.
 */
export function linkErrorInfo(link: string, dockerError?: string): ErrorInfo | null {
  if (link === "offline") return classifyError("Daemon unreachable");
  if (link === "unpaired") {
    return {
      kind: "auth-required",
      tone: "warn",
      headline: "Compute not connected",
      detail: sanitizeDetail("Pair this browser with a Winkit daemon (local or hosted VPS) to start a VM."),
      actions: [
        { id: "re-pair", label: "Connect compute", kind: "primary" },
        { id: "dismiss", label: "Dismiss", kind: "secondary" },
      ],
    };
  }
  if (link === "auth") return classifyError("unauthorized");
  if (link === "online" && dockerError) return classifyError(dockerError);
  return null;
}

/** Old-shape linkErrorInfo for un-migrated callers/tests. */
export function legacyLinkErrorInfo(link: string, dockerError?: string): LegacyErrorInfo | null {
  const info = linkErrorInfo(link, dockerError);
  return info ? toLegacyErrorInfo(info) : null;
}
