/**
 * Teach Winkit — locally stored procedures (library + plan preview).
 *
 * Capture a demonstrated workflow into reviewable semantic steps and keep
 * them on this machine. Live replay is NOT wired into the panel or the
 * send path yet: `replayProcedure` is a fail-closed core API a host must
 * explicitly drive with grounding/executor hooks, and the panel only
 * previews plans.
 *
 * A procedure is NOT a recording. It is a small, versioned, locally stored
 * program made of semantic steps: an intention, a description of the target
 * to act on, the postcondition that proves the step worked, an approval
 * boundary, and a human-only flag. There are deliberately no fields for raw
 * keystrokes, pointer positions, or typed secrets anywhere in the format:
 * normalization rebuilds every object from a whitelist, so unknown fields
 * cannot survive a round trip.
 *
 * Lifecycle:
 *  1. capture  — a completed run's trajectory entries plus any takeover
 *     segments are distilled into candidate steps (`captureProcedure`).
 *     Observation-only entries (screenshots, waits) never become actions;
 *     typed values become required parameters (never stored defaults);
 *     login/credential material becomes human-only steps, secret discarded.
 *  2. review   — the user edits intentions/targets, toggles human-only,
 *     removes or reorders steps, then saves (`updateProcedureStep` & co).
 *  3. replay   — (core API only; no host wiring yet) every computer/browser
 *     step must be re-grounded against the live screen, acted on only
 *     through the caller's existing computer tools, and verified against
 *     its postcondition before the next step runs. Replay is fail-closed:
 *     it pauses before human-only and unapproved steps, requires capability
 *     and precondition attestation, binds approvals to the procedure and
 *     parameter hashes, executes each step at most once, and stops honestly
 *     with evidence when grounding or verification fails.
 *
 * Everything here is deterministic and dependency-light so the core is unit
 * tested with fixtures; live execution is injected by the host app.
 */

import { artifactHash, validatePackInput, type InputSchema } from "./skillPacks/sdk";
import type { InvariantCheckResult } from "./verifyGate";

/* ───────────────────────────── format ───────────────────────────── */

export const PROCEDURE_FORMAT = "winkit-procedure";
export const PROCEDURE_VERSION = 1;
export const PROCEDURE_LIBRARY_FORMAT = "winkit-procedure-library";
export const PROCEDURES_STORAGE_KEY = "winkit.procedures.v1";
/** Import caps: an oversized document is rejected, never silently truncated into the library. */
export const MAX_IMPORT_CHARS = 1_000_000;
export const MAX_PROCEDURE_STEPS = 200;
export const MAX_PROCEDURE_PARAMETERS = 64;
export const MAX_PROCEDURE_PRECONDITIONS = 64;
export const MAX_LIBRARY_PROCEDURES = 200;

export type StepAction =
  | "open"
  | "click"
  | "enter-value"
  | "select"
  | "navigate"
  | "scroll"
  | "key-press"
  | "file-operation"
  | "command"
  | "verify"
  | "human-task"
  | "generic";

export const STEP_ACTIONS: readonly StepAction[] = [
  "open", "click", "enter-value", "select", "navigate", "scroll",
  "key-press", "file-operation", "command", "verify", "human-task", "generic",
];

export type ApprovalBoundary = "none" | "required";

export type EvidenceKind = "scene" | "text" | "file" | "verify" | "tool-result" | "manual";

export const EVIDENCE_KINDS: readonly EvidenceKind[] = ["scene", "text", "file", "verify", "tool-result", "manual"];

export type Postcondition = {
  description: string;
  /** Evidence kind that can prove this postcondition ("any" = caller's evidence counts). */
  evidenceKind: EvidenceKind | "any";
  /** Optional literal-or-{{param}} text the evidence must contain. */
  expectIncludes?: string;
};

export type ProcedureStep = {
  id: string;
  /** What this step achieves, in the user's words ("Click the Export button"). */
  intention: string;
  action: StepAction;
  /** Semantic description of the target; re-grounded on every replay. */
  targetDescription: string;
  postcondition: Postcondition;
  approvalBoundary: ApprovalBoundary;
  /** The machine must never perform this step; a human does it, then replay resumes. */
  humanOnly: boolean;
  /** Capabilities this step needs (e.g. "computer-use"). */
  capabilities: string[];
  /** Where the step was distilled from (provenance, never replay data). */
  evidence: { sourceEntryId: number | null; sourceKind: string };
  notes?: string;
  /** Capture was unsure about the target/postcondition wording; the user should review it. */
  needsReview?: boolean;
};

export type ProcedureParameter = {
  key: string;
  label: string;
  type: "string" | "number" | "boolean";
  required: boolean;
  default?: string | number | boolean;
  description?: string;
};

export type Precondition = {
  id: string;
  description: string;
  kind: EvidenceKind | "capability" | "manual";
};

export type ProcedureProvenance = {
  sourceRunId: string | null;
  capturedAt: string;
  /** Trajectory entry ids the candidate steps were distilled from. */
  sourceEntryIds: number[];
  takeoverSegments: number;
};

export type ProcedureStatus = "candidate" | "ready";

export type Procedure = {
  format: typeof PROCEDURE_FORMAT;
  version: typeof PROCEDURE_VERSION;
  id: string;
  title: string;
  description: string;
  status: ProcedureStatus;
  steps: ProcedureStep[];
  parameters: ProcedureParameter[];
  requiredCapabilities: string[];
  preconditions: Precondition[];
  provenance: ProcedureProvenance;
  createdAt: string;
  updatedAt: string;
};

export type ProcedureIssue = { path: string; code: string; message: string; severity: "error" | "warning" };

const issue = (path: string, code: string, message: string, severity: ProcedureIssue["severity"] = "error"): ProcedureIssue =>
  ({ path, code, message, severity });

/* ───────────────────────────── text safety ───────────────────────────── */

/** Login / credential / factor material: always human-only, never learned or replayed. */
export const SENSITIVE_TEXT_RE =
  /\b(password|passwd|credential|credentials|passcode|pin|ssn|social security|credit card|debit card|card number|cvv|cvc|private key|seed phrase|mnemonic|bearer|cookie|session cookie|api[-_ ]?key|access[-_ ]?token|secret|two[- ]factor|2fa|otp|one[- ]time code|captcha|recaptcha|hcaptcha|turnstile)\b|log ?in|sign ?in/i;

export const isSensitiveText = (...texts: Array<string | null | undefined>): boolean =>
  texts.some((t) => typeof t === "string" && SENSITIVE_TEXT_RE.test(t));

/**
 * Irreversible / external-effect wording: never auto-run. Such steps (and
 * every command / file-operation step) sit behind an approval boundary and
 * are flagged for review at capture/import time.
 */
export const IRREVERSIBLE_TEXT_RE =
  /\b(delete|pay|payment|send|submit|transfer|purchase|buy|checkout|charge|withdraw|destroy|erase|wipe|irreversible|permanently|drop table|drop database)\b/i;

export const isIrreversibleText = (...texts: Array<string | null | undefined>): boolean =>
  texts.some((t) => typeof t === "string" && IRREVERSIBLE_TEXT_RE.test(t));

/** Destructive shell: human-only, and the raw command is never stored. */
export const DESTRUCTIVE_SHELL_RE =
  /\brm\s+(?:-[a-z]*[rf][a-z]*\s+)+|\brm\s+[^|;&]*\s-[a-z]*r[a-z]*f\b|\b(?:curl|wget)\b[^|]*\|\s*(?:sh|bash|zsh)\b|\bdd\s+if=|\bmkfs\b|\bshred\b|\bchmod\s+-R\b|\bchown\s+-R\b|\bsudo\b|\b(?:shutdown|reboot|halt|poweroff)\b|>\s*\/dev\/(?:sd|nvme|hd)|\bgit\s+push\b[^|;&]*--force|\bdrop\s+(?:table|database)\b|:\(\)\s*\{/i;

export const isDestructiveShellText = (...texts: Array<string | null | undefined>): boolean =>
  texts.some((t) => typeof t === "string" && DESTRUCTIVE_SHELL_RE.test(t));

// NOTE: no /g flag on any regex used with .test() — a global regex is
// stateful (lastIndex) and alternates true/false on repeated tests.
const CREDENTIAL_ASSIGNMENT_RE =
  /\b(password|passwd|pwd|credential|api[_-]?key|secret|token|pin|cvv|cvc|ssn|private key|seed phrase|mnemonic|bearer|cookie|session)\s*[:=]\s*\S+/i;
const COORDINATE_PAIR_RE = /\b\d{2,4}\s*,\s*\d{2,4}\b/;
const AXIS_ASSIGNMENT_RE = /\b[xy]\s*=\s*-?\d+(\.\d+)?\b/i;
const BEARER_VALUE_RE = /\bbearer\s+[A-Za-z0-9._~+/-]{8,}=*/i;
const PRIVATE_KEY_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const SSN_VALUE_RE = /\b\d{3}-\d{2}-\d{4}\b/;
const API_KEY_VALUE_RE = /\bsk-[A-Za-z0-9_-]{8,}\b/;
const PIN_VALUE_RE = /\b(?:pin|cvv|cvc)\b\s*[:=#]?\s*\d{3,8}\b/i;
const CARD_CANDIDATE_RE = /\b(?:\d[ -]?){12,18}\d\b/g;

const luhnOk = (digits: string): boolean => {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    double = !double;
  }
  return digits.length >= 13 && digits.length <= 19 && sum % 10 === 0;
};

/** True when the text carries an actual secret value (not just the word). */
export function containsSecretValue(text: string): boolean {
  if (CREDENTIAL_ASSIGNMENT_RE.test(text) || BEARER_VALUE_RE.test(text) || PRIVATE_KEY_RE.test(text)
    || SSN_VALUE_RE.test(text) || API_KEY_VALUE_RE.test(text) || PIN_VALUE_RE.test(text)) return true;
  for (const m of text.matchAll(CARD_CANDIDATE_RE)) {
    if (luhnOk(m[0].replace(/[ -]/g, ""))) return true;
  }
  return false;
}

const CREDENTIAL_ASSIGNMENT_RE_G = new RegExp(CREDENTIAL_ASSIGNMENT_RE.source, "gi");
const COORDINATE_PAIR_RE_G = new RegExp(COORDINATE_PAIR_RE.source, "g");
const AXIS_ASSIGNMENT_RE_G = new RegExp(AXIS_ASSIGNMENT_RE.source, "gi");
const VERB_QUOTED_RE = /\b(type|typed|typing|enter|entered|write|writes)\s+(["“])[^"”]*["”]/gi;
const SENSITIVE_QUOTED_RE =
  /\b(password|credential|secret|api[-_ ]?key|token|pin|ssn|seed phrase|mnemonic|private key|bearer|cookie)\b[^"“]*["“][^"”]*["”]/gi;

export function sanitizeSemanticText(raw: unknown, max = 180): string {
  let text = typeof raw === "string" ? raw : "";
  text = text.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[redacted]");
  text = text.replace(CREDENTIAL_ASSIGNMENT_RE_G, "$1 [redacted]");
  text = text.replace(/\bbearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi, "bearer [redacted]");
  text = text.replace(/\b(?:pin|cvv|cvc)\b(\s*[:=#]?\s*)\d{3,8}\b/gi, "pin [redacted]");
  text = text.replace(/\b\d{3}-\d{2}-\d{4}\b/g, "[redacted]");
  text = text.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[redacted]");
  text = text.replace(CARD_CANDIDATE_RE, (m) => (luhnOk(m.replace(/[ -]/g, "")) ? "[redacted]" : m));
  text = text.replace(VERB_QUOTED_RE, "$1 a value");
  text = text.replace(SENSITIVE_QUOTED_RE, "$1 [redacted]");
  text = text.replace(COORDINATE_PAIR_RE_G, " ");
  text = text.replace(AXIS_ASSIGNMENT_RE_G, " ");
  text = text.replace(/\s+/g, " ").trim();
  if (text.length > max) text = text.slice(0, max - 1).trimEnd() + "…";
  return text;
}

/** True when a string still carries a raw pointer pair or a secret value. Repeatable (no stateful regexes). */
export function hasForbiddenPayload(text: string): boolean {
  return COORDINATE_PAIR_RE.test(text) || AXIS_ASSIGNMENT_RE.test(text) || containsSecretValue(text);
}

const PARAM_REF_RE = /\{\{\s*([A-Za-z0-9_-]+)\s*\}\}/g;

export function parameterRefs(template: string): string[] {
  return [...template.matchAll(PARAM_REF_RE)].map((m) => m[1]);
}

/** Substitutes {{param}} references; unknown references become empty strings (binding already failed loudly). */
export function substituteParameters(template: string, values: Record<string, unknown>): string {
  return template.replace(PARAM_REF_RE, (_m, key: string) => {
    const v = values[key];
    return v === undefined || v === null ? "" : String(v);
  });
}

/* ───────────────────────────── normalization ───────────────────────────── */

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

const asString = (v: unknown, max = 500): string => (typeof v === "string" ? v.slice(0, max) : "");

const stringList = (v: unknown, maxItems = 32, maxLen = 120): string[] => {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const item of v) {
    if (typeof item !== "string") continue;
    const s = item.trim().slice(0, maxLen);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
};

const slugify = (text: string): string =>
  text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "procedure";

export function isSensitiveStep(
  step: Pick<ProcedureStep, "intention" | "targetDescription" | "action"> & Partial<Pick<ProcedureStep, "notes" | "postcondition">>,
): boolean {
  return isSensitiveText(
    step.intention, step.targetDescription, step.notes ?? "",
    step.postcondition?.description ?? "", step.postcondition?.expectIncludes ?? "",
    step.action === "human-task" ? "login" : "",
  );
}

/**
 * Steps that must never run without an explicit approval pause:
 * irreversible/external wording, and ALL command / file-operation steps.
 */
export function isApprovalForcingStep(
  step: Pick<ProcedureStep, "intention" | "targetDescription" | "action"> & Partial<Pick<ProcedureStep, "notes" | "postcondition">>,
): boolean {
  if (step.action === "command" || step.action === "file-operation") return true;
  return isIrreversibleText(
    step.intention, step.targetDescription, step.notes ?? "", step.postcondition?.description ?? "",
  );
}

/** Destructive shell steps are human-only, full stop. */
export function isDestructiveCommandStep(
  step: Pick<ProcedureStep, "intention" | "targetDescription" | "action"> & Partial<Pick<ProcedureStep, "notes">>,
): boolean {
  return step.action === "command"
    && isDestructiveShellText(step.intention, step.targetDescription, step.notes ?? "");
}

const normalizeStep = (raw: unknown, index: number): ProcedureStep => {
  const o = isRecord(raw) ? raw : {};
  const pc = isRecord(o.postcondition) ? o.postcondition : {};
  const ev = isRecord(o.evidence) ? o.evidence : {};
  const action = STEP_ACTIONS.includes(o.action as StepAction) ? (o.action as StepAction) : "generic";
  const kind = typeof pc.evidenceKind === "string" && (EVIDENCE_KINDS as readonly string[]).includes(pc.evidenceKind)
    ? (pc.evidenceKind as EvidenceKind)
    : pc.evidenceKind === "any" ? "any" : "any";
  const expectIncludesRaw = typeof pc.expectIncludes === "string" && pc.expectIncludes.trim()
    ? sanitizeSemanticText(pc.expectIncludes, 200) : "";
  const expectIncludes = expectIncludesRaw || undefined;
  const step: ProcedureStep = {
    id: asString(o.id, 64).trim() || `step-${index + 1}`,
    intention: sanitizeSemanticText(asString(o.intention, 300), 300),
    action,
    targetDescription: sanitizeSemanticText(asString(o.targetDescription, 300), 300),
    postcondition: {
      description: sanitizeSemanticText(asString(pc.description, 300), 300),
      evidenceKind: kind,
      ...(expectIncludes ? { expectIncludes } : {}),
    },
    approvalBoundary: o.approvalBoundary === "required" ? "required" : "none",
    humanOnly: o.humanOnly === true,
    capabilities: stringList(o.capabilities, 16, 64),
    evidence: {
      sourceEntryId: typeof ev.sourceEntryId === "number" && Number.isFinite(ev.sourceEntryId) ? Math.round(ev.sourceEntryId) : null,
      sourceKind: asString(ev.sourceKind, 64),
    },
  };
  if (typeof o.notes === "string" && o.notes.trim()) {
    const notes = sanitizeSemanticText(o.notes, 300);
    if (notes) step.notes = notes;
  }
  if (o.needsReview === true) step.needsReview = true;
  return step;
};

const normalizeParameter = (raw: unknown): ProcedureParameter | null => {
  if (!isRecord(raw)) return null;
  const key = asString(raw.key, 64).trim();
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(key)) return null;
  const type = raw.type === "number" || raw.type === "boolean" ? raw.type : "string";
  const descriptionRaw = typeof raw.description === "string" && raw.description.trim()
    ? sanitizeSemanticText(raw.description, 300) : "";
  // A credential-flavored parameter description is dropped, not carried.
  const description = isSensitiveText(descriptionRaw) ? "" : descriptionRaw;
  const param: ProcedureParameter = {
    key,
    label: sanitizeSemanticText(asString(raw.label, 120), 120) || key,
    type,
    required: raw.required === true,
  };
  if (typeof raw.default === "string" || typeof raw.default === "number" || typeof raw.default === "boolean") {
    // A sensitive-looking parameter never carries a default out of
    // normalization, and neither does a default whose VALUE is a secret
    // (card/SSN/PIN/credential assignment/…) whatever the label says.
    const defaultText = typeof raw.default === "string" ? raw.default : String(raw.default);
    if (!isSensitiveText(key, param.label, description) && !hasForbiddenPayload(defaultText)) {
      param.default = typeof raw.default === "string" ? sanitizeSemanticText(raw.default, 300) : raw.default;
    }
  }
  if (description) param.description = description;
  return param;
};

const normalizePrecondition = (raw: unknown, index: number): Precondition => {
  const o = isRecord(raw) ? raw : {};
  const kindRaw = asString(o.kind, 32);
  const kind: Precondition["kind"] = kindRaw === "capability" || kindRaw === "manual" || (EVIDENCE_KINDS as readonly string[]).includes(kindRaw)
    ? (kindRaw as Precondition["kind"]) : "manual";
  return {
    id: asString(o.id, 64).trim() || `precondition-${index + 1}`,
    description: sanitizeSemanticText(asString(o.description, 300), 300),
    kind,
  };
};

/**
 * Whitelist rebuild of an untrusted procedure object. Only known fields survive,
 * so coordinate/keystroke/secret fields cannot enter the format through import,
 * storage, or capture. Never forces human-only flags — that is `hardenProcedure`,
 * so validation (and the skill-pack refine loop) can surface the defect first.
 */
export function normalizeProcedure(raw: unknown): Procedure {
  const o = isRecord(raw) ? raw : {};
  const prov = isRecord(o.provenance) ? o.provenance : {};
  const steps = Array.isArray(o.steps) ? o.steps.map(normalizeStep) : [];
  const parameters = (Array.isArray(o.parameters) ? o.parameters : [])
    .map(normalizeParameter)
    .filter((p): p is ProcedureParameter => p !== null);
  const stamp = asString(o.updatedAt, 64) || asString(o.createdAt, 64);
  return {
    format: PROCEDURE_FORMAT,
    version: typeof o.version === "number" && Number.isFinite(o.version) ? (o.version as typeof PROCEDURE_VERSION) : PROCEDURE_VERSION,
    id: asString(o.id, 96).trim(),
    title: sanitizeSemanticText(asString(o.title, 200), 200),
    description: sanitizeSemanticText(asString(o.description, 600), 600),
    status: o.status === "ready" ? "ready" : "candidate",
    steps,
    parameters,
    requiredCapabilities: stringList(o.requiredCapabilities, 32, 64),
    preconditions: (Array.isArray(o.preconditions) ? o.preconditions : []).map(normalizePrecondition),
    provenance: {
      sourceRunId: typeof prov.sourceRunId === "string" && prov.sourceRunId ? prov.sourceRunId.slice(0, 120) : null,
      capturedAt: asString(prov.capturedAt, 64),
      sourceEntryIds: Array.isArray(prov.sourceEntryIds)
        ? [...new Set(prov.sourceEntryIds.filter((n): n is number => typeof n === "number" && Number.isFinite(n)).map(Math.round))].slice(0, 500)
        : [],
      takeoverSegments: typeof prov.takeoverSegments === "number" && Number.isFinite(prov.takeoverSegments) ? Math.max(0, Math.round(prov.takeoverSegments)) : 0,
    },
    createdAt: asString(o.createdAt, 64) || stamp,
    updatedAt: stamp,
  };
}

/**
 * Forces the safety invariants presentation cannot bypass: sensitive and
 * destructive-command steps are human-only; irreversible/external, command,
 * and file-operation steps sit behind an approval boundary and are flagged
 * for review. Secret-valued parameter defaults are dropped.
 */
export function hardenProcedure(proc: Procedure, options: { flagReview?: boolean } = {}): Procedure {
  const flagReview = options.flagReview !== false;
  const next = structuredClone(proc);
  for (const step of next.steps) {
    if (isSensitiveStep(step) || isDestructiveCommandStep(step)) {
      step.humanOnly = true;
      step.approvalBoundary = "required";
      if (flagReview) step.needsReview = true;
    } else if (isApprovalForcingStep(step)) {
      step.approvalBoundary = "required";
      if (flagReview) step.needsReview = true;
    }
  }
  for (const param of next.parameters) {
    if (param.default !== undefined
      && (isSensitiveText(param.key, param.label, param.description ?? "")
        || hasForbiddenPayload(String(param.default)))) {
      delete param.default;
    }
  }
  return next;
}

/* ───────────────────────────── validation & invariants ───────────────────────────── */

const FORBIDDEN_KEYS = new Set([
  "coordinates", "coordinate", "tox", "toy", "rawkeystrokes", "keystrokes",
  "typedtext", "rawkeys", "apikey", "passwordvalue", "secretvalue", "clientsecret",
]);

function scanForbiddenKeys(value: unknown, path: string, issues: ProcedureIssue[]): void {
  if (Array.isArray(value)) {
    value.forEach((item, i) => scanForbiddenKeys(item, `${path}[${i}]`, issues));
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, val] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key.toLowerCase().replace(/[^a-z]/g, ""))) {
      issues.push(issue(`${path}.${key}`, "forbidden-field", `field "${key}" cannot appear in a procedure (no raw input or secrets are stored)`));
    }
    scanForbiddenKeys(val, `${path}.${key}`, issues);
  }
}

export function validateProcedure(proc: Procedure): ProcedureIssue[] {
  const issues: ProcedureIssue[] = [];
  const p = (isRecord(proc) ? proc : {}) as unknown as Procedure;
  if (p.format !== PROCEDURE_FORMAT) issues.push(issue("format", "format-version", `format must be "${PROCEDURE_FORMAT}"`));
  if (p.version !== PROCEDURE_VERSION) issues.push(issue("version", "unsupported-version", `unsupported procedure version ${String(p.version)} (expected ${PROCEDURE_VERSION})`));
  if (!p.id?.trim()) issues.push(issue("id", "missing-id", "procedure needs an id"));
  if (!p.title?.trim()) issues.push(issue("title", "missing-title", "procedure needs a title"));

  const steps = Array.isArray(p.steps) ? p.steps : [];
  if (!steps.length) issues.push(issue("steps", "no-steps", "procedure needs at least one step"));
  if (steps.length > MAX_PROCEDURE_STEPS) {
    issues.push(issue("steps", "too-many-steps", `procedure has ${steps.length} steps (cap ${MAX_PROCEDURE_STEPS})`));
  }
  if ((p.parameters ?? []).length > MAX_PROCEDURE_PARAMETERS) {
    issues.push(issue("parameters", "too-many-parameters", `procedure has too many parameters (cap ${MAX_PROCEDURE_PARAMETERS})`));
  }
  if ((p.preconditions ?? []).length > MAX_PROCEDURE_PRECONDITIONS) {
    issues.push(issue("preconditions", "too-many-preconditions", `procedure has too many preconditions (cap ${MAX_PROCEDURE_PRECONDITIONS})`));
  }
  // Forbidden-payload scan covers EVERY text field, not just intention/target.
  const scanField = (path: string, text: unknown) => {
    if (typeof text !== "string" || !text) return;
    if (hasForbiddenPayload(text)) {
      const code = containsSecretValue(text) ? "credential-in-step" : "coordinate-in-step";
      issues.push(issue(path, code, `${path} must be semantic — no pointer pairs or secret values`));
    }
  };
  scanField("title", p.title);
  scanField("description", p.description);
  (p.preconditions ?? []).forEach((pre, i) => scanField(`preconditions[${i}].description`, pre?.description));
  const seenSteps = new Set<string>();
  steps.forEach((step, i) => {
    const base = `steps[${i}]`;
    if (!step?.id?.trim()) issues.push(issue(`${base}.id`, "missing-step-id", "step needs an id"));
    else if (seenSteps.has(step.id)) issues.push(issue(`${base}.id`, "duplicate-step-id", `duplicate step id "${step.id}"`));
    else seenSteps.add(step.id);
    if (!step?.intention?.trim()) issues.push(issue(`${base}.intention`, "empty-intention", "step needs an intention"));
    if (!step?.targetDescription?.trim()) issues.push(issue(`${base}.targetDescription`, "empty-target", "step needs a target description"));
    if (!step?.postcondition?.description?.trim()) issues.push(issue(`${base}.postcondition.description`, "empty-postcondition", "step needs an expected postcondition"));
    if (isSensitiveStep(step) && !step.humanOnly) {
      issues.push(issue(`${base}.humanOnly`, "sensitive-step-not-human", "login/credential steps are always human-only"));
    }
    if (isDestructiveCommandStep(step) && !step.humanOnly) {
      issues.push(issue(`${base}.humanOnly`, "destructive-command-not-human", "destructive shell steps are always human-only"));
    }
    if (step.humanOnly && step.approvalBoundary !== "required") {
      issues.push(issue(`${base}.approvalBoundary`, "human-step-approval", "human-only steps must sit behind an approval boundary"));
    }
    if (!step.humanOnly && isApprovalForcingStep(step) && step.approvalBoundary !== "required") {
      issues.push(issue(
        `${base}.approvalBoundary`, "approval-required-step",
        "irreversible/external, command, and file-operation steps must sit behind an approval boundary",
      ));
    }
    scanField(`${base}.intention`, step.intention);
    scanField(`${base}.targetDescription`, step.targetDescription);
    scanField(`${base}.notes`, step.notes);
    scanField(`${base}.postcondition.description`, step.postcondition?.description);
    scanField(`${base}.postcondition.expectIncludes`, step.postcondition?.expectIncludes);
    for (const cap of step.capabilities ?? []) {
      if (!(p.requiredCapabilities ?? []).includes(cap)) {
        issues.push(issue(`${base}.capabilities`, "undeclared-capability", `capability "${cap}" is used by a step but not declared by the procedure`));
      }
    }
  });

  const paramKeys = new Set<string>();
  (p.parameters ?? []).forEach((param, i) => {
    if (paramKeys.has(param.key)) issues.push(issue(`parameters[${i}].key`, "duplicate-parameter", `duplicate parameter "${param.key}"`));
    paramKeys.add(param.key);
    if (isSensitiveText(param.key, param.label, param.description ?? "")) {
      issues.push(issue(`parameters[${i}]`, "sensitive-parameter", "parameters cannot collect credentials — login stays human-only"));
    }
    if (param.default !== undefined && isSensitiveText(param.key, param.label, param.description ?? "")) {
      issues.push(issue(`parameters[${i}].default`, "sensitive-parameter", "a sensitive-looking parameter cannot carry a default value"));
    }
    // The default VALUE itself is scanned, whatever the label claims.
    if (param.default !== undefined && hasForbiddenPayload(String(param.default))) {
      issues.push(issue(`parameters[${i}].default`, "credential-in-step", "a parameter default cannot carry a secret value or pointer pair"));
    }
    scanField(`parameters[${i}].label`, param.label);
    scanField(`parameters[${i}].description`, param.description);
  });

  steps.forEach((step, i) => {
    const refs = [
      ...parameterRefs(step.intention ?? ""),
      ...parameterRefs(step.targetDescription ?? ""),
      ...parameterRefs(step.postcondition?.expectIncludes ?? ""),
      ...parameterRefs(step.postcondition?.description ?? ""),
    ];
    for (const ref of [...new Set(refs)]) {
      if (!paramKeys.has(ref)) issues.push(issue(`steps[${i}]`, "unresolved-parameter", `step references unknown parameter "${ref}"`));
    }
  });

  scanForbiddenKeys(p, "procedure", issues);
  return issues;
}

export const procedureIsRunnable = (proc: Procedure): boolean =>
  validateProcedure(proc).every((i) => i.severity !== "error");

export const PROCEDURE_INVARIANT_LABELS: Record<string, string> = {
  format: "Format & version",
  steps: "Steps present",
  "no-forbidden-payload": "No raw input or secrets stored",
  "human-only-boundaries": "Human-only boundaries",
  parameters: "Parameters safe & resolvable",
  capabilities: "Capabilities declared",
  postconditions: "Postconditions present",
};

const INVARIANT_GROUPS: Record<string, readonly string[]> = {
  format: ["format-version", "unsupported-version", "missing-id", "missing-title"],
  steps: ["no-steps", "too-many-steps", "duplicate-step-id", "missing-step-id", "empty-intention", "empty-target"],
  "no-forbidden-payload": ["forbidden-field", "coordinate-in-step", "credential-in-step"],
  "human-only-boundaries": ["sensitive-step-not-human", "destructive-command-not-human", "human-step-approval", "approval-required-step"],
  parameters: ["duplicate-parameter", "unresolved-parameter", "sensitive-parameter", "too-many-parameters"],
  capabilities: ["undeclared-capability"],
  postconditions: ["empty-postcondition", "too-many-preconditions"],
};

/** The procedure invariants as skill-pack gate results — at least one result per group, never an empty pass. */
export function checkProcedureInvariants(proc: Procedure): InvariantCheckResult[] {
  const issues = validateProcedure(proc);
  const out: InvariantCheckResult[] = [];
  for (const [group, codes] of Object.entries(INVARIANT_GROUPS)) {
    const mine = issues.filter((i) => codes.includes(i.code));
    if (!mine.length) {
      out.push({ id: group, label: PROCEDURE_INVARIANT_LABELS[group], ok: true });
    } else {
      for (const i of mine) {
        out.push({ id: group, label: PROCEDURE_INVARIANT_LABELS[group], ok: false, code: i.code, path: i.path, detail: i.message });
      }
    }
  }
  return out;
}

/* ───────────────────────────── capture ───────────────────────────── */

/** Structural slice of a completed run's action-log entry (mirrors the trajectory log shape). */
export type CaptureEntryLike = {
  id?: number;
  kind?: string;
  tag?: string;
  text?: string;
  detail?: string;
  err?: boolean;
  at?: number;
};

/** A human takeover interval from the run, in HITL terms. Times may be epoch ms or ISO strings. */
export type TakeoverSegmentInput = {
  type?: string;
  startedAt?: string | number | null;
  endedAt?: string | number | null;
  reason?: string | null;
  note?: string | null;
  beforeText?: string | null;
  afterText?: string | null;
};

export type ProcedureCaptureInput = {
  title?: string;
  description?: string;
  entries: readonly CaptureEntryLike[];
  takeoverSegments?: readonly TakeoverSegmentInput[];
  sourceRunId?: string | null;
  /** ISO timestamp for deterministic capture/tests. */
  capturedAt?: string;
};

const ACTIONABLE_KINDS = new Set(["computer", "browser", "bash", "file", "tool"]);
const OBSERVE_ONLY_RE = /\b(screenshot|observe|wait|sleep|pause)\b/i;

const segmentTime = (v: string | number | null | undefined): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v) {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return null;
};

function deriveAction(entry: CaptureEntryLike): StepAction {
  const kind = (entry.kind ?? "").toLowerCase();
  const hay = `${entry.tag ?? ""} ${entry.text ?? ""}`.toLowerCase();
  if (kind === "bash") return "command";
  if (kind === "file") return "file-operation";
  if (/\b(left_click|right_click|double_click|click)\b/.test(hay)) return "click";
  if (/\b(type|typing|typed|enter_text|write_text|type_text)\b/.test(hay)) return "enter-value";
  if (/\b(scroll)\b/.test(hay)) return "scroll";
  if (/\b(hotkey|key|press)\b/.test(hay)) return "key-press";
  if (/\b(open|launch)\b/.test(hay)) return kind === "browser" ? "navigate" : "open";
  if (/\b(select|choose|pick)\b/.test(hay)) return "select";
  if (/\b(navigate|visit|go to)\b/.test(hay)) return "navigate";
  if (/\b(verify|check)\b/.test(hay)) return "verify";
  return "generic";
}

const CAPS_BY_KIND: Record<string, string[]> = {
  computer: ["computer-use"],
  browser: ["browser"],
  bash: ["shell"],
  file: ["workspace"],
  tool: [],
};

const POST_KIND_BY_ACTION: Record<StepAction, EvidenceKind> = {
  open: "scene",
  click: "scene",
  "enter-value": "text",
  select: "scene",
  navigate: "scene",
  scroll: "scene",
  "key-press": "scene",
  "file-operation": "file",
  command: "verify",
  verify: "verify",
  "human-task": "manual",
  generic: "tool-result",
};

const ACTION_VERB: Record<StepAction, string> = {
  open: "Open",
  click: "Click",
  "enter-value": "Enter the value in",
  select: "Select in",
  navigate: "Navigate to",
  scroll: "Scroll",
  "key-press": "Use the demonstrated key on",
  "file-operation": "Update",
  command: "Run the demonstrated command",
  verify: "Verify",
  "human-task": "Handle",
  generic: "Act on",
};

function quotedValue(text: string): string | null {
  const m = text.match(/["“]([^"”]{1,200})["”]/);
  return m ? m[1] : null;
}

/**
 * Distills a completed run (+ takeover segments) into a candidate procedure.
 * The result is a draft for human review: placeholder targets are flagged
 * `needsReview`, sensitive steps are hardened human-only, and no typed
 * secret or pointer pair from the source entries is copied across.
 */
export function captureProcedure(input: ProcedureCaptureInput): Procedure {
  const capturedAt = input.capturedAt ?? new Date().toISOString();
  const title = sanitizeSemanticText(input.title ?? "", 120) || "Demonstrated workflow";
  const segments = (input.takeoverSegments ?? []).filter(Boolean);

  type Draft = { step: ProcedureStep; at: number | null; order: number };
  const drafts: Draft[] = [];
  const parameters: ProcedureParameter[] = [];
  const sourceEntryIds: number[] = [];
  let order = 0;
  let valueCounter = 0;

  const addSegmentStep = (seg: TakeoverSegmentInput) => {
    const reason = sanitizeSemanticText(seg.reason ?? "manual takeover", 80) || "manual takeover";
    const sensitive = isSensitiveText(reason, seg.note ?? "");
    const after = sensitive ? "" : sanitizeSemanticText(seg.afterText ?? "", 80);
    drafts.push({
      at: segmentTime(seg.startedAt),
      order: order++,
      step: {
        id: `step-${order}`,
        intention: `Handle the takeover (${reason}) yourself on the live screen`,
        action: "human-task",
        targetDescription: sanitizeSemanticText(seg.note ?? "", 200) || "the screen shown during the takeover",
        postcondition: {
          description: "After the takeover, the screen shows the result you handled",
          evidenceKind: "manual",
          ...(after ? { expectIncludes: after } : {}),
        },
        approvalBoundary: "required",
        humanOnly: true,
        capabilities: [],
        evidence: { sourceEntryId: null, sourceKind: "takeover" },
        needsReview: !seg.note,
      },
    });
  };

  const pendingSegments = [...segments];
  const flushSegmentsBefore = (at: number | null) => {
    if (at === null) return;
    for (let i = pendingSegments.length - 1; i >= 0; i--) {
      const t = segmentTime(pendingSegments[i].startedAt);
      if (t !== null && t <= at) {
        addSegmentStep(pendingSegments[i]);
        pendingSegments.splice(i, 1);
      }
    }
  };

  for (const entry of input.entries ?? []) {
    const kind = (entry.kind ?? "").toLowerCase();
    if (!ACTIONABLE_KINDS.has(kind) || entry.err) continue;
    const rawText = entry.text ?? "";
    const rawDetail = entry.detail ?? "";
    if (OBSERVE_ONLY_RE.test(`${entry.tag ?? ""} ${rawText}`) && !/click|type|open|command/i.test(rawText)) continue;
    if (!rawText.trim() && !rawDetail.trim()) continue;
    flushSegmentsBefore(typeof entry.at === "number" && Number.isFinite(entry.at) ? entry.at : null);
    if (typeof entry.id === "number" && Number.isFinite(entry.id)) sourceEntryIds.push(Math.round(entry.id));

    const action = deriveAction(entry);
    const sensitive = isSensitiveText(rawText, rawDetail, entry.tag ?? "");
    const cleanText = sanitizeSemanticText(rawText);
    const cleanDetail = sanitizeSemanticText(rawDetail);
    const caps = [...(CAPS_BY_KIND[kind] ?? [])];

    let target = cleanDetail || "";
    let intention = "";
    let needsReview = false;
    let expectIncludes: string | undefined;

    // Prompt-injection guard: text distilled from tool/browser entries (and
    // generic/command/file steps) is untrusted wording, never silently
    // promoted to an instruction — it is flagged for human review.
    if (kind === "tool" || kind === "browser" || action === "generic"
      || action === "command" || action === "file-operation") {
      needsReview = true;
    }
    let destructiveCommand = false;

    if (action === "enter-value") {
      valueCounter += 1;
      const typed = quotedValue(rawText);
      // A typed value that IS a secret (card/SSN/PIN/…) is sensitive even
      // when the field label looks innocuous.
      const typedSecret = typed !== null && (containsSecretValue(typed) || hasForbiddenPayload(typed));
      if (sensitive || typedSecret) {
        intention = "Enter the credential yourself (login is always human-only)";
        target = cleanDetail.replace(/["“][^"”]*["”]/g, "").trim() || "the demonstrated credential field";
        needsReview = true;
      } else {
        const key = `value${valueCounter}`;
        // Typed values are NEVER stored as defaults: the parameter is
        // required and supplied fresh at plan/replay time.
        parameters.push({ key, label: `Value ${valueCounter}`, type: "string", required: true });
        intention = `Enter {{${key}}} in the demonstrated field`;
        expectIncludes = `{{${key}}}`;
        if (!target) target = "the demonstrated field";
        target = target.replace(/["“][^"”]*["”]/g, "").trim() || "the demonstrated field";
      }
    } else if (action === "command") {
      destructiveCommand = isDestructiveShellText(rawText, rawDetail);
      if (destructiveCommand || sensitive) {
        // Raw destructive/credential shell is never embedded in a procedure.
        intention = "Run the demonstrated command yourself (destructive or credential-touching shell is human-only and is not stored)";
        target = "the workspace terminal (command not stored; you run it yourself)";
      } else {
        const cmd = sanitizeSemanticText(rawText, 160);
        intention = `Run the demonstrated command: ${cmd || "the command from the demonstration"}`;
        target = `the workspace terminal running: ${cmd || "the demonstrated command"}`;
      }
      needsReview = true;
    } else if (action === "file-operation") {
      intention = cleanText ? `Update ${cleanText}` : "Update the demonstrated file";
      target = cleanDetail || cleanText || "the demonstrated file";
      needsReview = true;
    } else if (action === "click" || action === "select" || action === "scroll" || action === "key-press") {
      if (!target) {
        const named = quotedValue(rawText);
        target = named && !sensitive ? sanitizeSemanticText(named) : "";
      }
      if (!target) {
        target = "the target from the demonstration";
        needsReview = true;
      }
      intention = sensitive
        ? "Handle the login-related target yourself (always human-only)"
        : `${ACTION_VERB[action]} ${target}`;
    } else {
      intention = sensitive
        ? "Handle this login/credential step yourself (always human-only)"
        : cleanText || `${ACTION_VERB[action]} the demonstrated target`;
      if (!target) {
        needsReview = true;
        target = "the target from the demonstration";
      }
    }
    if (sensitive && action !== "enter-value" && action !== "command") {
      intention = "Handle this login/credential step yourself (always human-only)";
      needsReview = true;
    }

    const humanOnly = sensitive || destructiveCommand || action === "human-task"
      || (action === "enter-value" && intention.startsWith("Enter the credential"));
    const approvalForcing = humanOnly || action === "command" || action === "file-operation"
      || isIrreversibleText(intention, target);
    if (approvalForcing) needsReview = true;
    drafts.push({
      at: typeof entry.at === "number" && Number.isFinite(entry.at) ? entry.at : null,
      order: order++,
      step: {
        id: `step-${order}`,
        intention: sanitizeSemanticText(intention, 300),
        action,
        targetDescription: sanitizeSemanticText(target, 300) || "the target from the demonstration",
        postcondition: {
          description: humanOnly
            ? "After you handle it, the screen shows the signed-in/result state"
            : `${sanitizeSemanticText(intention, 120)} — completed and visible`,
          evidenceKind: humanOnly ? "manual" : POST_KIND_BY_ACTION[action],
          ...(expectIncludes && !humanOnly ? { expectIncludes } : {}),
        },
        approvalBoundary: approvalForcing ? "required" : "none",
        humanOnly,
        capabilities: caps,
        evidence: {
          sourceEntryId: typeof entry.id === "number" && Number.isFinite(entry.id) ? Math.round(entry.id) : null,
          sourceKind: kind,
        },
        ...(needsReview ? { needsReview: true } : {}),
      },
    });
  }
  for (const seg of pendingSegments) addSegmentStep(seg);

  drafts.sort((a, b) => {
    if (a.at !== null && b.at !== null) return a.at - b.at || a.order - b.order;
    if (a.at !== null) return -1;
    if (b.at !== null) return 1;
    return a.order - b.order;
  });
  const steps = drafts.map((d, i) => ({ ...d.step, id: `step-${i + 1}` }));

  const requiredCapabilities: string[] = [];
  for (const s of steps) for (const c of s.capabilities) if (!requiredCapabilities.includes(c)) requiredCapabilities.push(c);

  const preconditions: Precondition[] = requiredCapabilities.map((cap) => ({
    id: `cap-${slugify(cap)}`,
    description: `Capability available: ${cap}`,
    kind: "capability",
  }));
  if (steps.some((s) => s.capabilities.length || s.action === "human-task")) {
    preconditions.push({
      id: "pre-demonstrated-context",
      description: "The application or page from the demonstration is open (sign-in itself remains human-only)",
      kind: "manual",
    });
  }

  const proc: Procedure = {
    format: PROCEDURE_FORMAT,
    version: PROCEDURE_VERSION,
    id: `${slugify(title)}-${artifactHash({ title, sourceEntryIds, segments: segments.length, capturedAt }).slice(0, 6)}`,
    title,
    description: sanitizeSemanticText(input.description ?? "", 600),
    status: "candidate",
    steps,
    parameters,
    requiredCapabilities,
    preconditions,
    provenance: {
      sourceRunId: input.sourceRunId ?? null,
      capturedAt,
      sourceEntryIds,
      takeoverSegments: segments.length,
    },
    createdAt: capturedAt,
    updatedAt: capturedAt,
  };
  return hardenProcedure(proc);
}

/* ───────────────────────────── parameters & planning ───────────────────────────── */

export function procedureParameterSchema(proc: Procedure): InputSchema {
  return {
    title: proc.title || "Procedure parameters",
    fields: proc.parameters.map((p) => ({
      key: p.key,
      label: p.label,
      type: p.type,
      required: p.required,
      ...(p.default !== undefined ? { default: p.default } : {}),
      ...(p.description ? { description: p.description } : {}),
    })),
  };
}

export function bindProcedureParameters(
  proc: Procedure,
  supplied: unknown,
): { ok: boolean; values: Record<string, unknown>; issues: ProcedureIssue[] } {
  const result = validatePackInput(procedureParameterSchema(proc), supplied ?? {});
  return {
    ok: result.ok,
    values: result.value,
    issues: result.issues.map((i) => issue(i.path, i.code, i.message, i.severity)),
  };
}

/**
 * Content hash approvals bind to: everything that changes what replay would
 * do (steps' execution fields, parameters, capabilities, preconditions),
 * excluding timestamps/provenance/review flags.
 */
export function procedureHash(proc: Procedure): string {
  return artifactHash({
    id: proc.id,
    title: proc.title,
    description: proc.description,
    steps: proc.steps.map((s) => ({
      id: s.id, intention: s.intention, action: s.action,
      targetDescription: s.targetDescription, postcondition: s.postcondition,
      approvalBoundary: s.approvalBoundary, humanOnly: s.humanOnly,
      capabilities: s.capabilities, notes: s.notes ?? null,
    })),
    parameters: proc.parameters,
    requiredCapabilities: proc.requiredCapabilities,
    preconditions: proc.preconditions,
  });
}

export const boundParamsHash = (values: Record<string, unknown>): string => artifactHash(values);

/** An approval/completion bound to exact procedure content + bound params. */
export type StepApproval = { stepId: string; procedureHash: string; paramsHash: string };

export function createStepApproval(proc: Procedure, suppliedParams: unknown, stepId: string): StepApproval {
  const bound = bindProcedureParameters(proc, suppliedParams ?? {});
  return { stepId, procedureHash: procedureHash(proc), paramsHash: boundParamsHash(bound.values) };
}

/**
 * Re-scans parameter-substituted step text: a supplied value must not smuggle
 * a secret/coordinate payload in, nor escalate a step into sensitive,
 * irreversible, or destructive-shell territory its gates don't cover.
 */
export function substitutedStepIssues(proc: Procedure, values: Record<string, unknown>): ProcedureIssue[] {
  const issues: ProcedureIssue[] = [];
  for (const [key, value] of Object.entries(values)) {
    if (typeof value === "string" && (hasForbiddenPayload(value) || isDestructiveShellText(value))) {
      issues.push(issue(`parameters.${key}`, "forbidden-parameter-value",
        `parameter "${key}" value carries a secret, pointer pair, or destructive shell payload`));
    }
  }
  proc.steps.forEach((step, i) => {
    const intention = substituteParameters(step.intention, values);
    const target = substituteParameters(step.targetDescription, values);
    const post = substituteParameters(step.postcondition.description, values);
    const expect = substituteParameters(step.postcondition.expectIncludes ?? "", values);
    for (const [field, text] of [["intention", intention], ["targetDescription", target],
      ["postcondition.description", post], ["postcondition.expectIncludes", expect]] as const) {
      if (text && hasForbiddenPayload(text)) {
        issues.push(issue(`steps[${i}].${field}`, "forbidden-parameter-substitution",
          `substituted step ${field} carries a secret value or pointer pair`));
      }
    }
    if (!step.humanOnly && isSensitiveText(intention, target)) {
      issues.push(issue(`steps[${i}]`, "parameter-escalates-step",
        "substituted parameters turn this step into a credential step, which is human-only"));
    }
    if (!step.humanOnly && step.approvalBoundary !== "required" && isIrreversibleText(intention, target, post)) {
      issues.push(issue(`steps[${i}]`, "parameter-escalates-step",
        "substituted parameters turn this step irreversible/external without an approval boundary"));
    }
    if (!step.humanOnly && step.action === "command" && isDestructiveShellText(intention, target)) {
      issues.push(issue(`steps[${i}]`, "parameter-escalates-step",
        "substituted parameters turn this command destructive, which is human-only"));
    }
  });
  return issues;
}

export type PlannedStep = {
  index: number;
  stepId: string;
  action: StepAction;
  intention: string;
  targetDescription: string;
  humanOnly: boolean;
  approvalBoundary: ApprovalBoundary;
  capabilities: string[];
  postconditionDescription: string;
};

/** Deterministic dry-run: what replay would attempt, with parameters substituted. Executes nothing. */
export function planProcedureReplay(
  proc: Procedure,
  supplied: unknown = {},
): { ok: boolean; issues: ProcedureIssue[]; values: Record<string, unknown>; planned: PlannedStep[] } {
  const issues = validateProcedure(proc);
  const bound = bindProcedureParameters(proc, supplied);
  const all = [...issues, ...bound.issues, ...(bound.ok ? substitutedStepIssues(proc, bound.values) : [])];
  const planned: PlannedStep[] = proc.steps.map((step, index) => ({
    index,
    stepId: step.id,
    action: step.action,
    intention: substituteParameters(step.intention, bound.values),
    targetDescription: substituteParameters(step.targetDescription, bound.values),
    humanOnly: step.humanOnly,
    approvalBoundary: step.approvalBoundary,
    capabilities: [...step.capabilities],
    postconditionDescription: substituteParameters(step.postcondition.description, bound.values),
  }));
  return { ok: all.every((i) => i.severity !== "error"), issues: all, values: bound.values, planned };
}

/* ───────────────────────────── replay ───────────────────────────── */

export type Evidence = {
  kind: EvidenceKind;
  /** Scene/frame reference the evidence came from, when available. */
  ref?: string;
  text?: string;
  observed?: string;
  detail?: string;
  at?: number;
};

/** A live grounding result (SceneV1-shaped refs are accepted; refs stay scoped to their scene). */
export type GroundedRef = { ref: string; sceneId?: string; label?: string };

export type ReplayStepContext = {
  step: ProcedureStep;
  index: number;
  intention: string;
  targetDescription: string;
  params: Record<string, unknown>;
  grounded: GroundedRef | null;
};

export type ReplayHooks = {
  /** Re-ground the step's target on the current scene. Return null when it cannot be found. */
  ground?: (ctx: ReplayStepContext) => GroundedRef | string | null | Promise<GroundedRef | string | null>;
  /**
   * Perform the step through the host's existing computer tools and return
   * post-step evidence. The core never synthesizes raw input itself.
   */
  execute: (
    ctx: ReplayStepContext,
  ) => Promise<Evidence | { evidence: Evidence | null; detail?: string } | null> | Evidence | { evidence: Evidence | null; detail?: string } | null;
};

export type ReplayOptions = {
  /**
   * Capabilities the host attests are available now. REQUIRED whenever the
   * procedure declares required capabilities — omitting it stops replay
   * (fail-closed), it is not a warning.
   */
  availableCapabilities?: readonly string[];
  /** Approvals bound to procedureHash + bound-params hash (see createStepApproval). */
  approvals?: readonly StepApproval[];
  /** Human completions, bound the same way as approvals. */
  humanCompletions?: readonly StepApproval[];
  /** @deprecated Unbound step ids are ignored (fail-closed); use `approvals`. */
  approvedStepIds?: Iterable<string>;
  /** @deprecated Unbound step ids are ignored (fail-closed); use `humanCompletions`. */
  completedHumanStepIds?: Iterable<string>;
  humanEvidence?: Record<string, Evidence>;
  /** Explicit precondition verdicts by id; every precondition must be attested true. */
  preconditionEvidence?: Record<string, boolean>;
  /**
   * Explicit opt-out from re-grounding computer/browser steps. Without a
   * ground hook and without this flag, such steps refuse to execute.
   */
  allowUngroundedSteps?: boolean;
  startAtIndex?: number;
  priorResults?: readonly StepResult[];
  now?: () => number;
};

export type StepResultStatus = "verified" | "human-completed" | "failed" | "unverified" | "paused";

export type StepResult = {
  stepId: string;
  index: number;
  status: StepResultStatus;
  detail: string;
  groundedRef: string | null;
  sceneId: string | null;
  evidence: Evidence | null;
  postcondition: { ok: boolean; code?: string; detail: string };
  /** Binding stamps: a resume only trusts prior results for this exact content+params. */
  procedureHash?: string;
  paramsHash?: string;
};

export type ReplayStatus = "completed" | "paused" | "failed" | "invalid";

export type ReplayResult = {
  status: ReplayStatus;
  procedureId: string;
  procedureHash: string;
  paramsHash: string;
  params: Record<string, unknown>;
  stepResults: StepResult[];
  /** Index replay stopped at (the paused/failed step), or null when completed. */
  stoppedAtIndex: number | null;
  stopReason: { code: string; stepId?: string; detail: string } | null;
  warnings: string[];
  executedSteps: number;
  durationMs: number;
};

export function verifyPostcondition(
  step: ProcedureStep,
  evidence: Evidence | null,
  params: Record<string, unknown>,
): { ok: boolean; code?: string; detail: string } {
  if (!evidence) return { ok: false, code: "no-evidence", detail: "no evidence was returned for this step" };
  const expected = step.postcondition.evidenceKind;
  if (expected !== "any" && evidence.kind !== expected) {
    return { ok: false, code: "evidence-kind-mismatch", detail: `expected ${expected} evidence, got ${evidence.kind}` };
  }
  const needleRaw = step.postcondition.expectIncludes;
  if (needleRaw) {
    const needle = substituteParameters(needleRaw, params).trim();
    if (needle) {
      const hay = `${evidence.text ?? ""} ${evidence.observed ?? ""}`;
      if (!hay.includes(needle)) {
        return { ok: false, code: "postcondition-text-mismatch", detail: `evidence does not contain "${needle}"` };
      }
    }
  }
  return { ok: true, detail: "postcondition verified" };
}

const normalizeGrounded = (v: GroundedRef | string | null | undefined): GroundedRef | null => {
  if (!v) return null;
  if (typeof v === "string") return v.trim() ? { ref: v } : null;
  const ref = typeof v.ref === "string" ? v.ref.trim() : "";
  return ref ? { ref, ...(v.sceneId ? { sceneId: String(v.sceneId) } : {}), ...(v.label ? { label: String(v.label) } : {}) } : null;
};

const normalizeExecution = (
  v: Evidence | { evidence: Evidence | null; detail?: string } | null,
): { evidence: Evidence | null; detail?: string } => {
  if (!v) return { evidence: null };
  if ((EVIDENCE_KINDS as readonly string[]).includes((v as Evidence).kind)) return { evidence: v as Evidence };
  const wrapped = v as { evidence?: Evidence | null; detail?: string };
  return { evidence: wrapped.evidence ?? null, ...(wrapped.detail ? { detail: wrapped.detail } : {}) };
};

/**
 * Replays a procedure step by step. Each step: pause gates first (human-only,
 * approval), then re-ground, then act once through the injected executor,
 * then verify the postcondition. Any failure stops the run with the evidence
 * trail intact — later steps never run on top of an unverified step.
 */
export async function replayProcedure(
  proc: Procedure,
  suppliedParams: unknown,
  hooks: ReplayHooks,
  options: ReplayOptions = {},
): Promise<ReplayResult> {
  const now = options.now ?? Date.now;
  const started = now();
  const procHash = proc && Array.isArray(proc.steps) ? procedureHash(proc) : "";
  const base: Omit<ReplayResult, "status" | "stepResults" | "stoppedAtIndex" | "stopReason" | "executedSteps" | "durationMs" | "paramsHash"> = {
    procedureId: proc?.id ?? "",
    procedureHash: procHash,
    params: {},
    warnings: [],
  };
  const finish = (
    status: ReplayStatus,
    stepResults: StepResult[],
    stoppedAtIndex: number | null,
    stopReason: ReplayResult["stopReason"],
    params: Record<string, unknown>,
    warnings: string[],
  ): ReplayResult => ({
    ...base,
    status,
    paramsHash: boundParamsHash(params),
    params,
    warnings,
    stepResults,
    stoppedAtIndex,
    stopReason,
    executedSteps: stepResults.filter((r) => r.status === "verified").length,
    durationMs: Math.max(0, now() - started),
  });

  const issues = validateProcedure(proc);
  const errors = issues.filter((i) => i.severity === "error");
  if (errors.length) {
    return finish("invalid", [], null, { code: "invalid-procedure", detail: errors.map((i) => i.code).join(", ") }, {}, base.warnings);
  }
  if (!hooks || typeof hooks.execute !== "function") {
    return finish("invalid", [], null, { code: "no-executor", detail: "replay needs the host's existing computer tools via hooks.execute" }, {}, base.warnings);
  }

  const bound = bindProcedureParameters(proc, suppliedParams);
  if (!bound.ok) {
    return finish("invalid", [], null, { code: "invalid-parameters", detail: bound.issues.filter((i) => i.severity === "error").map((i) => `${i.path}: ${i.message}`).join("; ") }, bound.values, base.warnings);
  }
  const params = bound.values;
  const warnings: string[] = [];
  const paramsHash = boundParamsHash(params);

  const substituted = substitutedStepIssues(proc, params);
  if (substituted.length) {
    return finish("invalid", [], null, {
      code: "forbidden-parameter-substitution",
      detail: substituted.map((i) => `${i.path}: ${i.message}`).join("; "),
    }, params, warnings);
  }

  if (options.availableCapabilities === undefined) {
    if (proc.requiredCapabilities.length) {
      return finish("failed", [], null, {
        code: "capabilities-not-attested",
        detail: `host must attest available capabilities (${proc.requiredCapabilities.join(", ")}); replay refuses to assume them`,
      }, params, warnings);
    }
  } else {
    const available = new Set(options.availableCapabilities);
    const missing = proc.requiredCapabilities.filter((c) => !available.has(c));
    if (missing.length) {
      return finish("failed", [], null, { code: "missing-capability", detail: `missing capabilit${missing.length === 1 ? "y" : "ies"}: ${missing.join(", ")}` }, params, warnings);
    }
  }

  for (const pre of proc.preconditions) {
    if (options.preconditionEvidence?.[pre.id] === false) {
      return finish("failed", [], null, { code: "precondition-failed", detail: `precondition not met: ${pre.id} — ${pre.description}` }, params, warnings);
    }
    if (options.preconditionEvidence?.[pre.id] !== true) {
      return finish("failed", [], null, {
        code: "precondition-not-attested",
        detail: `precondition not attested: ${pre.id} — ${pre.description}; replay refuses to assume it`,
      }, params, warnings);
    }
  }

  // Approvals/completions count only when bound to this exact procedure
  // content and these exact bound parameter values. Legacy unbound id lists
  // are ignored, never honored.
  const boundIds = (list: readonly StepApproval[] | undefined, label: string): Set<string> => {
    const out = new Set<string>();
    for (const a of list ?? []) {
      if (a && a.procedureHash === procHash && a.paramsHash === paramsHash && typeof a.stepId === "string") {
        out.add(a.stepId);
      } else if (a) {
        warnings.push(`${label} for step "${String(a.stepId)}" is not bound to the current procedure/parameters; ignoring it`);
      }
    }
    return out;
  };
  const approved = boundIds(options.approvals, "approval");
  const humanDone = boundIds(options.humanCompletions, "human completion");
  if (options.approvedStepIds && [...options.approvedStepIds].length) {
    warnings.push("approvedStepIds are unbound and ignored; use approvals bound via createStepApproval");
  }
  if (options.completedHumanStepIds && [...options.completedHumanStepIds].length) {
    warnings.push("completedHumanStepIds are unbound and ignored; use humanCompletions bound via createStepApproval");
  }

  const startAt = Math.min(Math.max(0, Math.floor(options.startAtIndex ?? 0)), proc.steps.length);
  // startAtIndex may not skip steps — human/approval steps least of all —
  // without hash-bound prior results proving they already ran for this
  // exact procedure content and parameter values.
  if (startAt > 0) {
    const prior = options.priorResults ?? [];
    for (let i = 0; i < startAt; i++) {
      const step = proc.steps[i];
      const ok = prior.some((r) => r.index === i && r.stepId === step.id
        && (r.status === "verified" || r.status === "human-completed")
        && r.procedureHash === procHash && r.paramsHash === paramsHash);
      if (!ok) {
        return finish("failed", [], i, {
          code: "unverified-skip",
          stepId: step.id,
          detail: `startAtIndex ${startAt} would skip step "${step.id}" without a hash-bound prior result; refusing`,
        }, params, warnings);
      }
    }
  }
  // A resumed run re-decides the paused step; drop its stale "paused" record so the trail stays honest.
  const results: StepResult[] = (options.priorResults ?? []).filter(
    (r) => !(r.status === "paused" && r.index === startAt),
  );

  const stamp = { procedureHash: procHash, paramsHash };
  const pausedResult = (step: ProcedureStep, index: number, code: string, detail: string): StepResult => ({
    stepId: step.id,
    index,
    status: "paused",
    detail,
    groundedRef: null,
    sceneId: null,
    evidence: null,
    postcondition: { ok: false, code, detail },
    ...stamp,
  });

  for (let index = startAt; index < proc.steps.length; index++) {
    const step = proc.steps[index];
    const intention = substituteParameters(step.intention, params);
    const targetDescription = substituteParameters(step.targetDescription, params);

    if (step.humanOnly) {
      if (!humanDone.has(step.id)) {
        const detail = `paused before human-only step "${step.id}": ${intention}`;
        results.push(pausedResult(step, index, "human-only", detail));
        return finish("paused", results, index, { code: "human-only", stepId: step.id, detail }, params, warnings);
      }
      const evidence: Evidence = options.humanEvidence?.[step.id] ?? { kind: "manual", detail: "marked completed by the user after handling this step" };
      const verdict = verifyPostcondition(step, evidence, params);
      const ok = verdict.ok;
      results.push({
        stepId: step.id,
        index,
        status: ok ? "human-completed" : "failed",
        detail: ok ? "handled by the user; replay resuming" : `human-completed step failed verification: ${verdict.detail}`,
        groundedRef: evidence.ref ?? null,
        sceneId: null,
        evidence,
        postcondition: verdict,
        ...stamp,
      });
      if (!ok) {
        return finish("failed", results, index, { code: "postcondition-failed", stepId: step.id, detail: verdict.detail }, params, warnings);
      }
      continue;
    }

    if (step.approvalBoundary === "required" && !approved.has(step.id)) {
      const detail = `paused before approval-gated step "${step.id}": ${intention}`;
      results.push(pausedResult(step, index, "approval-required", detail));
      return finish("paused", results, index, { code: "approval-required", stepId: step.id, detail }, params, warnings);
    }

    const ctxBase: ReplayStepContext = { step, index, intention, targetDescription, params, grounded: null };
    let grounded: GroundedRef | null = null;
    const needsGrounding = step.capabilities.includes("computer-use") || step.capabilities.includes("browser")
      || ["click", "enter-value", "select", "navigate", "open", "scroll", "key-press"].includes(step.action);
    if (needsGrounding && !hooks.ground && options.allowUngroundedSteps !== true) {
      const detail = `step "${step.id}" needs live grounding but no ground hook was supplied; refusing to act ungrounded (pass hooks.ground, or allowUngroundedSteps: true to explicitly opt out)`;
      results.push({ stepId: step.id, index, status: "failed", detail, groundedRef: null, sceneId: null, evidence: null, postcondition: { ok: false, code: "grounding-required", detail }, ...stamp });
      return finish("failed", results, index, { code: "grounding-required", stepId: step.id, detail }, params, warnings);
    }
    if (hooks.ground) {
      try {
        grounded = normalizeGrounded(await hooks.ground(ctxBase));
      } catch (e) {
        grounded = null;
        const detail = `grounding threw for step "${step.id}": ${e instanceof Error ? e.message.slice(0, 300) : String(e).slice(0, 300)}`;
        results.push({ stepId: step.id, index, status: "failed", detail, groundedRef: null, sceneId: null, evidence: null, postcondition: { ok: false, code: "grounding-failed", detail }, ...stamp });
        return finish("failed", results, index, { code: "grounding-failed", stepId: step.id, detail }, params, warnings);
      }
      if (!grounded) {
        const detail = `could not re-ground target for step "${step.id}" (${targetDescription}); refusing to guess`;
        results.push({ stepId: step.id, index, status: "failed", detail, groundedRef: null, sceneId: null, evidence: null, postcondition: { ok: false, code: "grounding-failed", detail }, ...stamp });
        return finish("failed", results, index, { code: "grounding-failed", stepId: step.id, detail }, params, warnings);
      }
    }

    let execution: { evidence: Evidence | null; detail?: string };
    try {
      execution = normalizeExecution(await hooks.execute({ ...ctxBase, grounded }));
    } catch (e) {
      const detail = `executor threw at step "${step.id}": ${e instanceof Error ? e.message.slice(0, 300) : String(e).slice(0, 300)}`;
      results.push({ stepId: step.id, index, status: "failed", detail, groundedRef: grounded?.ref ?? null, sceneId: grounded?.sceneId ?? null, evidence: null, postcondition: { ok: false, code: "executor-threw", detail }, ...stamp });
      return finish("failed", results, index, { code: "executor-threw", stepId: step.id, detail }, params, warnings);
    }

    const verdict = verifyPostcondition(step, execution.evidence, params);
    if (!verdict.ok) {
      const unverified = verdict.code === "no-evidence";
      results.push({
        stepId: step.id,
        index,
        status: unverified ? "unverified" : "failed",
        detail: execution.detail ?? verdict.detail,
        groundedRef: grounded?.ref ?? execution.evidence?.ref ?? null,
        sceneId: grounded?.sceneId ?? null,
        evidence: execution.evidence,
        postcondition: verdict,
        ...stamp,
      });
      return finish("failed", results, index, {
        code: unverified ? "postcondition-unverified" : "postcondition-failed",
        stepId: step.id,
        detail: verdict.detail,
      }, params, warnings);
    }

    results.push({
      stepId: step.id,
      index,
      status: "verified",
      detail: execution.detail ?? "step verified",
      groundedRef: grounded?.ref ?? execution.evidence?.ref ?? null,
      sceneId: grounded?.sceneId ?? null,
      evidence: execution.evidence,
      postcondition: verdict,
      ...stamp,
    });
  }

  return finish("completed", results, null, null, params, warnings);
}

/* ───────────────────────────── review edits ───────────────────────────── */

export type ProcedureEditResult = { procedure: Procedure; issues: ProcedureIssue[] };

const editResult = (proc: Procedure): ProcedureEditResult => ({ procedure: proc, issues: validateProcedure(proc) });

export function updateProcedureStep(
  proc: Procedure,
  stepId: string,
  patch: Partial<Pick<ProcedureStep, "intention" | "targetDescription" | "action" | "approvalBoundary" | "humanOnly" | "postcondition" | "notes">>,
  now: () => string = () => new Date().toISOString(),
): ProcedureEditResult {
  const next = structuredClone(proc);
  const step = next.steps.find((s) => s.id === stepId);
  if (!step) return { procedure: proc, issues: [issue("steps", "unknown-step", `unknown step "${stepId}"`)] };
  if (patch.intention !== undefined) step.intention = patch.intention.slice(0, 300);
  if (patch.targetDescription !== undefined) step.targetDescription = patch.targetDescription.slice(0, 300);
  if (patch.action !== undefined && STEP_ACTIONS.includes(patch.action)) step.action = patch.action;
  if (patch.approvalBoundary !== undefined) step.approvalBoundary = patch.approvalBoundary === "required" ? "required" : "none";
  if (patch.humanOnly !== undefined) step.humanOnly = patch.humanOnly === true;
  if (patch.notes !== undefined) step.notes = patch.notes ? patch.notes.slice(0, 300) : undefined;
  if (patch.postcondition) {
    step.postcondition = {
      description: (patch.postcondition.description ?? step.postcondition.description).slice(0, 300),
      evidenceKind: patch.postcondition.evidenceKind === "any" || (EVIDENCE_KINDS as readonly string[]).includes(patch.postcondition.evidenceKind ?? "")
        ? (patch.postcondition.evidenceKind as EvidenceKind | "any") : step.postcondition.evidenceKind,
      ...(patch.postcondition.expectIncludes !== undefined && patch.postcondition.expectIncludes.trim()
        ? { expectIncludes: patch.postcondition.expectIncludes.slice(0, 200) } : {}),
    };
  }
  const hardened = hardenProcedure(next);
  hardened.updatedAt = now();
  return editResult(hardened);
}

export function setStepHumanOnly(
  proc: Procedure,
  stepId: string,
  humanOnly: boolean,
  now: () => string = () => new Date().toISOString(),
): ProcedureEditResult {
  const step = proc.steps.find((s) => s.id === stepId);
  if (!step) return { procedure: proc, issues: [issue("steps", "unknown-step", `unknown step "${stepId}"`)] };
  if (!humanOnly && isSensitiveStep(step)) {
    return { procedure: proc, issues: [issue(`steps.${stepId}.humanOnly`, "sensitive-step-not-human", "login/credential steps cannot be made automatic")] };
  }
  if (!humanOnly && isDestructiveCommandStep(step)) {
    return { procedure: proc, issues: [issue(`steps.${stepId}.humanOnly`, "destructive-command-not-human", "destructive shell steps cannot be made automatic")] };
  }
  return updateProcedureStep(proc, stepId, { humanOnly, approvalBoundary: humanOnly ? "required" : step.approvalBoundary }, now);
}

export function removeProcedureStep(
  proc: Procedure,
  stepId: string,
  now: () => string = () => new Date().toISOString(),
): ProcedureEditResult {
  if (!proc.steps.some((s) => s.id === stepId)) return { procedure: proc, issues: [issue("steps", "unknown-step", `unknown step "${stepId}"`)] };
  const next = structuredClone(proc);
  next.steps = next.steps.filter((s) => s.id !== stepId);
  next.updatedAt = now();
  return editResult(next);
}

export function moveProcedureStep(
  proc: Procedure,
  stepId: string,
  direction: "up" | "down",
  now: () => string = () => new Date().toISOString(),
): ProcedureEditResult {
  const next = structuredClone(proc);
  const i = next.steps.findIndex((s) => s.id === stepId);
  if (i < 0) return { procedure: proc, issues: [issue("steps", "unknown-step", `unknown step "${stepId}"`)] };
  const j = direction === "up" ? i - 1 : i + 1;
  if (j < 0 || j >= next.steps.length) return editResult(proc);
  const [moved] = next.steps.splice(i, 1);
  next.steps.splice(j, 0, moved);
  next.updatedAt = now();
  return editResult(next);
}

/**
 * Inserts a blank, review-flagged step (after `afterStepId`, else at the end)
 * for hand-authoring during review/edit. The blank step deliberately fails
 * validation (empty intention/target/postcondition) until the user fills it
 * in, so it can never be saved ready by accident. Step ids never collide
 * with existing ones, even after deletions left gaps in the numbering.
 */
export function addProcedureStep(
  proc: Procedure,
  afterStepId?: string,
  now: () => string = () => new Date().toISOString(),
): ProcedureEditResult {
  if (proc.steps.length >= MAX_PROCEDURE_STEPS) {
    return { procedure: proc, issues: [issue("steps", "too-many-steps", `procedure already has ${MAX_PROCEDURE_STEPS} steps (cap)`)] };
  }
  const next = structuredClone(proc);
  const taken = new Set(next.steps.map((s) => s.id));
  let n = next.steps.length + 1;
  while (taken.has(`step-${n}`)) n += 1;
  const step: ProcedureStep = {
    id: `step-${n}`,
    intention: "",
    action: "generic",
    targetDescription: "",
    postcondition: { description: "", evidenceKind: "any" },
    approvalBoundary: "none",
    humanOnly: false,
    capabilities: [],
    evidence: { sourceEntryId: null, sourceKind: "manual" },
    needsReview: true,
  };
  const at = afterStepId ? next.steps.findIndex((s) => s.id === afterStepId) : -1;
  if (at >= 0) next.steps.splice(at + 1, 0, step);
  else next.steps.push(step);
  next.updatedAt = now();
  return editResult(next);
}

export function updateProcedureMeta(
  proc: Procedure,
  meta: { title?: string; description?: string },
  now: () => string = () => new Date().toISOString(),
): ProcedureEditResult {
  const next = structuredClone(proc);
  if (meta.title !== undefined) next.title = meta.title.slice(0, 200);
  if (meta.description !== undefined) next.description = meta.description.slice(0, 600);
  next.updatedAt = now();
  return editResult(next);
}

/** Marks a reviewed candidate ready; refuses (issues attached, status unchanged) when validation fails. */
export function markProcedureReady(
  proc: Procedure,
  now: () => string = () => new Date().toISOString(),
): ProcedureEditResult {
  const issues = validateProcedure(proc);
  if (issues.some((i) => i.severity === "error")) return { procedure: proc, issues };
  const next = structuredClone(proc);
  next.status = "ready";
  next.updatedAt = now();
  for (const step of next.steps) delete step.needsReview;
  return { procedure: next, issues: [] };
}

/* ───────────────────────────── export / import ───────────────────────────── */

export function exportProcedure(proc: Procedure, exportedAt: string = new Date().toISOString()): string {
  // Export goes through normalize+harden so a secret typed into a field in
  // memory can never leave the machine in an export file.
  const safe = hardenProcedure(normalizeProcedure(proc), { flagReview: false });
  return JSON.stringify({ format: PROCEDURE_FORMAT, version: PROCEDURE_VERSION, exportedAt, procedure: safe }, null, 2) + "\n";
}

const importSizeIssue = (raw: unknown): ProcedureIssue | null => {
  if (typeof raw === "string" && raw.length > MAX_IMPORT_CHARS) {
    return issue("import", "import-too-large", `import is ${raw.length} chars (cap ${MAX_IMPORT_CHARS})`);
  }
  return null;
};

const importCapIssues = (envelope: unknown): ProcedureIssue[] => {
  if (!isRecord(envelope)) return [];
  const out: ProcedureIssue[] = [];
  const check = (field: string, cap: number) => {
    const v = envelope[field];
    if (Array.isArray(v) && v.length > cap) {
      out.push(issue(field, "import-too-large", `import has ${v.length} ${field} (cap ${cap})`));
    }
  };
  check("steps", MAX_PROCEDURE_STEPS);
  check("parameters", MAX_PROCEDURE_PARAMETERS);
  check("preconditions", MAX_PROCEDURE_PRECONDITIONS);
  return out;
};

/**
 * Import is untrusted input: it is size/step capped, sanitized field by
 * field (normalize), ALWAYS hardened (approval/human boundaries forced),
 * and ALWAYS forced back to candidate with every step flagged for review —
 * an imported "ready" status is never honored. The legacy `harden` option
 * is accepted for compatibility and ignored: hardening is not optional.
 */
export function parseProcedureImport(
  raw: unknown,
  _options: { harden?: boolean } = {},
): { ok: boolean; procedure: Procedure | null; issues: ProcedureIssue[] } {
  const size = importSizeIssue(raw);
  if (size) return { ok: false, procedure: null, issues: [size] };
  let data: unknown = raw;
  if (typeof raw === "string") {
    try {
      data = JSON.parse(raw);
    } catch {
      return { ok: false, procedure: null, issues: [issue("import", "invalid-json", "import is not valid JSON")] };
    }
  }
  const envelope = isRecord(data) && isRecord(data.procedure) ? data.procedure : data;
  const issues: ProcedureIssue[] = [...importCapIssues(envelope)];
  if (isRecord(data) && data.format !== undefined && data.format !== PROCEDURE_FORMAT && isRecord(data.procedure)) {
    issues.push(issue("format", "format-version", `expected a "${PROCEDURE_FORMAT}" export`));
  }
  const proc = hardenProcedure(normalizeProcedure(envelope));
  proc.status = "candidate";
  for (const step of proc.steps) step.needsReview = true;
  issues.push(issue("status", "import-forced-candidate",
    "imported procedures always enter as candidates needing review; any imported ready status was discarded", "warning"));
  issues.push(...validateProcedure(proc));
  const ok = !issues.some((i) => i.severity === "error");
  return { ok, procedure: ok ? proc : null, issues };
}

export function exportProcedureLibrary(lib: ProcedureLibrary, exportedAt: string = new Date().toISOString()): string {
  return JSON.stringify({
    format: PROCEDURE_LIBRARY_FORMAT, version: 1, exportedAt,
    procedures: normalizeProcedureLibrary(lib).procedures,
  }, null, 2) + "\n";
}

export function parseProcedureLibraryImport(
  raw: unknown,
  options: { harden?: boolean } = {},
): { ok: boolean; library: ProcedureLibrary | null; issues: ProcedureIssue[] } {
  const size = importSizeIssue(raw);
  if (size) return { ok: false, library: null, issues: [size] };
  let data: unknown = raw;
  if (typeof raw === "string") {
    try {
      data = JSON.parse(raw);
    } catch {
      return { ok: false, library: null, issues: [issue("import", "invalid-json", "import is not valid JSON")] };
    }
  }
  const list = isRecord(data) && Array.isArray(data.procedures) ? data.procedures
    : Array.isArray(data) ? data : null;
  if (!list) return { ok: false, library: null, issues: [issue("import", "invalid-library", "expected a procedure library export")] };
  if (list.length > MAX_LIBRARY_PROCEDURES) {
    return { ok: false, library: null, issues: [issue("import", "import-too-large", `library import has ${list.length} procedures (cap ${MAX_LIBRARY_PROCEDURES})`)] };
  }
  const issues: ProcedureIssue[] = [];
  const procedures: Procedure[] = [];
  list.forEach((item, i) => {
    const parsed = parseProcedureImport(item, options);
    if (parsed.ok && parsed.procedure) {
      procedures.push(parsed.procedure);
      for (const iss of parsed.issues) issues.push({ ...iss, path: `procedures[${i}].${iss.path}` });
    } else for (const iss of parsed.issues) issues.push({ ...iss, path: `procedures[${i}].${iss.path}` });
  });
  const ok = !issues.some((iss) => iss.severity === "error");
  return { ok, library: ok ? normalizeProcedureLibrary({ version: 1, procedures }) : null, issues };
}

/* ───────────────────────────── local library ───────────────────────────── */

export type ProcedureLibrary = { version: 1; procedures: Procedure[]; updatedAt: string };

export const emptyProcedureLibrary = (now: string = new Date().toISOString()): ProcedureLibrary =>
  ({ version: 1, procedures: [], updatedAt: now });

export function normalizeProcedureLibrary(raw: unknown, now: string = new Date().toISOString()): ProcedureLibrary {
  const o = isRecord(raw) ? raw : {};
  const list = Array.isArray(o.procedures) ? o.procedures : [];
  const seen = new Set<string>();
  const procedures: Procedure[] = [];
  for (const item of list) {
    // Local storage path (not import): sanitize + harden, but preserve the
    // reviewed status/review flags the user already saved on this machine.
    const proc = hardenProcedure(normalizeProcedure(item), { flagReview: false });
    if (!proc.id || seen.has(proc.id)) continue;
    if (validateProcedure(proc).some((i) => i.severity === "error")) continue;
    seen.add(proc.id);
    procedures.push(proc);
    if (procedures.length >= MAX_LIBRARY_PROCEDURES) break;
  }
  return { version: 1, procedures, updatedAt: typeof o.updatedAt === "string" && o.updatedAt ? o.updatedAt : now };
}

export function upsertProcedure(lib: ProcedureLibrary, proc: Procedure, now: string = new Date().toISOString()): ProcedureLibrary {
  const normalized = hardenProcedure(normalizeProcedure(proc), { flagReview: false });
  const procedures = [...lib.procedures.filter((p) => p.id !== normalized.id), normalized];
  return { version: 1, procedures, updatedAt: now };
}

export function removeProcedure(lib: ProcedureLibrary, id: string, now: string = new Date().toISOString()): ProcedureLibrary {
  return { version: 1, procedures: lib.procedures.filter((p) => p.id !== id), updatedAt: now };
}

export function getProcedure(lib: ProcedureLibrary, id: string): Procedure | null {
  return lib.procedures.find((p) => p.id === id) ?? null;
}

/** Newest first; title breaks ties so ordering is deterministic. */
export function listProcedures(lib: ProcedureLibrary): Procedure[] {
  return [...lib.procedures].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}

export type StorageLike = { getItem(key: string): string | null; setItem(key: string, value: string): void };

function defaultStorage(): StorageLike | null {
  try {
    const s = (globalThis as { localStorage?: StorageLike }).localStorage;
    return s ?? null;
  } catch {
    return null;
  }
}

/** Local mirror only: procedures never leave the machine unless the user exports them. */
export function loadProcedureLibrary(storage: StorageLike | null = defaultStorage()): ProcedureLibrary {
  if (!storage) return emptyProcedureLibrary();
  try {
    const raw = storage.getItem(PROCEDURES_STORAGE_KEY);
    if (!raw) return emptyProcedureLibrary();
    return normalizeProcedureLibrary(JSON.parse(raw));
  } catch {
    return emptyProcedureLibrary();
  }
}

export function saveProcedureLibrary(lib: ProcedureLibrary, storage: StorageLike | null = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(PROCEDURES_STORAGE_KEY, JSON.stringify(normalizeProcedureLibrary(lib)));
    return true;
  } catch {
    return false;
  }
}

export const procedureFilename = (proc: Procedure): string => `${proc.id || "procedure"}.procedure.json`;
