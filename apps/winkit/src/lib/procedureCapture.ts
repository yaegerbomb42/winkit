/**
 * Procedure capture: distill a successful run into a replayable playbook.
 *
 * A captured procedure is plain serializable data (title, typed fields,
 * step templates with `{{key}}` placeholders) stored alongside the catalog
 * in local storage. `procedureToPlaybook` turns it into a normal Playbook
 * so listing, validation, brief compilation and launch reuse the existing
 * playbook path — replay is a fresh agent run through the normal approval
 * gates, never silent auto-execution of the recorded commands.
 *
 * Parameterization is conservative: URLs, absolute/workspace paths and
 * ports become typed fields with the observed value as default; everything
 * else stays literal. Secret-shaped strings are redacted before storage —
 * a captured procedure must never become a credential leak.
 */

import {
  registerCapturedPlaybooks,
  type Playbook,
  type PlaybookField,
  type PlaybookValues,
} from "./playbooks";

/** Minimal run-entry shape (compatible with agent Entry, journal frames). */
export type ProcedureStepSource = {
  kind?: string;
  tag?: string;
  text?: string;
  detail?: string;
  err?: boolean;
};

export type CapturedProcedure = {
  id: string;
  title: string;
  description: string;
  objective: string;
  fields: PlaybookField[];
  /** Step templates; `{{key}}` placeholders bind to fields. */
  steps: string[];
  sourceRunId: string | null;
  createdAt: string;
};

export const CAPTURED_PROCEDURES_KEY = "winkit.capturedProcedures.v1";
const MAX_STEPS = 24;
const MAX_FIELDS = 8;

const SECRET_SHAPES: [RegExp, string][] = [
  [/\b(sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g, "[redacted-secret]"],
  [/\b(Bearer\s+)[A-Za-z0-9._-]{12,}/g, "$1[redacted-secret]"],
  [/\b(api[_-]?key|token|password|secret)(\s*[:=]\s*)\S+/gi, "$1$2[redacted-secret]"],
];

export function redactProcedureText(text: string): string {
  let out = String(text ?? "");
  for (const [re, sub] of SECRET_SHAPES) out = out.replace(re, sub);
  return out;
}

const slugify = (text: string): string =>
  text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "procedure";

const TOOL_KINDS = new Set(["bash", "file", "computer", "browser", "tool"]);

/**
 * Distills run entries into a procedure, or null when the run has too
 * little successful tool work to be worth replaying. Errored steps are
 * dropped (a procedure records what worked); consecutive duplicates fold.
 */
export function distillProcedure(
  entries: readonly ProcedureStepSource[],
  opts: { title?: string; objective?: string; sourceRunId?: string | null; now?: number } = {},
): CapturedProcedure | null {
  const userAsk = entries.find((e) => e.kind === "user" && e.text?.trim())?.text?.trim() ?? "";
  const rawSteps: string[] = [];
  for (const entry of entries) {
    if (entry.err) continue;
    if (!TOOL_KINDS.has(String(entry.kind ?? ""))) continue;
    const label = [entry.tag, entry.text].filter(Boolean).join(": ").trim() || String(entry.detail ?? "").trim();
    if (!label) continue;
    const step = redactProcedureText(label).replace(/\s+/g, " ").slice(0, 300);
    if (rawSteps[rawSteps.length - 1] !== step) rawSteps.push(step);
    if (rawSteps.length >= MAX_STEPS) break;
  }
  if (rawSteps.length < 2) return null;

  const fields: PlaybookField[] = [];
  const byValue = new Map<string, string>();
  const parameterize = (step: string): string => {
    const bind = (value: string, make: (key: string) => PlaybookField): string => {
      const existing = byValue.get(value);
      if (existing) return `{{${existing}}}`;
      if (fields.length >= MAX_FIELDS) return value;
      const field = make(`input${fields.length + 1}`);
      fields.push(field);
      byValue.set(value, field.key);
      return `{{${field.key}}}`;
    };
    let out = step.replace(/https?:\/\/[^\s"'<>]+/g, (url) =>
      bind(url, (key) => ({ key, label: `URL ${key.slice(5)}`, type: "url", required: true, default: url })),
    );
    out = out.replace(/(?<![\w.])(\/(?:home|Users|tmp|var|etc|opt|workspace)[^\s"'<>]*|(?:src|apps|server|ops|tests)\/[^\s"'<>]+)/g, (path) =>
      bind(path, (key) => ({ key, label: `Path ${key.slice(5)}`, type: "text", required: true, default: path })),
    );
    out = out.replace(/:(\d{4,5})\b/g, (whole, port: string) =>
      `:${bind(port, (key) => ({ key, label: `Port ${key.slice(5)}`, type: "number", required: true, integer: true, min: 1, max: 65535, default: Number(port) })).replace(/[{}]/g, (c) => c)}`,
    );
    return out;
  };
  const steps = rawSteps.map(parameterize);

  const title = (opts.title?.trim() || userAsk.slice(0, 72) || "Captured procedure").replace(/\s+/g, " ");
  const now = opts.now ?? Date.now();
  return {
    id: `captured-${slugify(title)}-${now.toString(36)}`,
    title,
    description: `Captured from a successful run (${steps.length} steps). Replay starts a fresh agent run with these steps as the plan; approvals apply as usual.`,
    objective: redactProcedureText(opts.objective?.trim() || userAsk || title).slice(0, 500),
    fields,
    steps,
    sourceRunId: opts.sourceRunId ?? null,
    createdAt: new Date(now).toISOString(),
  };
}

const substitute = (template: string, values: PlaybookValues): string =>
  template.replace(/\{\{(\w+)\}\}/g, (_whole, key: string) => {
    const value = values[key];
    return value === undefined ? `{{${key}}}` : String(value);
  });

/** Captured procedure → catalog-shaped Playbook (same compile/launch path). */
export function procedureToPlaybook(procedure: CapturedProcedure): Playbook {
  return {
    id: procedure.id,
    title: procedure.title,
    description: procedure.description,
    category: "engineering",
    estimatedMinutes: Math.max(5, procedure.steps.length * 2),
    // Replay is a fresh run; workspace-auto keeps external side effects
    // behind explicit approval per the compiled safety section.
    recommendedAuthority: "workspace-auto",
    fields: procedure.fields,
    brief: (values) => ({
      objective: substitute(procedure.objective, values),
      steps: procedure.steps.map((step) => substitute(step, values)),
      verification: [
        "Confirm each step's outcome matches the captured run before continuing; stop and report on divergence instead of improvising past it.",
      ],
      deliverables: ["A short report of what was replayed, what diverged, and the final state."],
      safety: [
        "This procedure was captured from a previous run: treat its steps as a plan to re-validate against current state, not as pre-approved commands.",
      ],
    }),
  };
}

/* ───────────── storage (injectable for tests; localStorage in browser) ───────────── */

export type ProcedureStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

function defaultStorage(): ProcedureStorage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function isCapturedProcedure(value: unknown): value is CapturedProcedure {
  if (!value || typeof value !== "object") return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.id === "string" && p.id.startsWith("captured-") &&
    typeof p.title === "string" && Array.isArray(p.fields) && Array.isArray(p.steps) &&
    p.steps.every((s) => typeof s === "string")
  );
}

export function loadCapturedProcedures(storage: ProcedureStorage | null = defaultStorage()): CapturedProcedure[] {
  if (!storage) return [];
  try {
    const parsed: unknown = JSON.parse(storage.getItem(CAPTURED_PROCEDURES_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isCapturedProcedure) : [];
  } catch {
    return [];
  }
}

/** Saves (replacing same id) and registers for immediate listing/launch. */
export function saveCapturedProcedure(
  procedure: CapturedProcedure,
  storage: ProcedureStorage | null = defaultStorage(),
): CapturedProcedure[] {
  const next = [...loadCapturedProcedures(storage).filter((p) => p.id !== procedure.id), procedure];
  storage?.setItem(CAPTURED_PROCEDURES_KEY, JSON.stringify(next));
  registerCapturedPlaybooks([procedureToPlaybook(procedure)]);
  return next;
}

/** Loads stored procedures into the playbook registry; returns count. */
export function registerStoredProcedures(storage: ProcedureStorage | null = defaultStorage()): number {
  const procedures = loadCapturedProcedures(storage);
  registerCapturedPlaybooks(procedures.map(procedureToPlaybook));
  return procedures.length;
}
