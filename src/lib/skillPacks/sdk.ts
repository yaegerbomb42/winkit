/**
 * Verified Skill Pack SDK.
 *
 * A Skill Pack is a small, declarative program: a typed input schema, an
 * ordered sequence of execution stages that build a structured artifact, a set
 * of deterministic invariant validators, and targeted repairs that run in an
 * iterative refine-until-verified loop.
 *
 * The loop is deliberately paranoid:
 *  - invariants are pure and must return at least one check result (an empty
 *    result is a failure, never a silent pass);
 *  - a thrown validator is a failure, not an escape hatch;
 *  - a hard max-iteration cap and a repeated-artifact hash breaker stop
 *    oscillating repairs;
 *  - a pack only returns its artifact when the gate has passed. Unverified
 *    drafts are returned as telemetry, never as a plan.
 *
 * Everything here is dependency-free and provider-agnostic so packs can run in
 * a route handler, a daemon, or a unit test with the same determinism.
 */

import {
  invariantGateDecision,
  runInvariantChecks,
  type InvariantCheckResult,
} from "../verifyGate";

/** Pack authors consume the gate's structured result type from here. */
export type { InvariantCheckResult } from "../verifyGate";

/* ───────────────────────────── input schema ───────────────────────────── */

export type FieldType = "string" | "number" | "integer" | "boolean" | "date" | "time" | "enum" | "string[]" | "object";

export type FieldSpec = {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  description?: string;
  placeholder?: string;
  default?: unknown;
  enumValues?: readonly string[];
  /** Numeric bounds (number/integer). */
  min?: number;
  max?: number;
  /** String length bounds and optional pattern. */
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  /** Array bounds (string[]). */
  minItems?: number;
  maxItems?: number;
  itemMaxLength?: number;
  /** Nested fields (object). */
  fields?: readonly FieldSpec[];
};

export type InputSchema = {
  title: string;
  description?: string;
  fields: readonly FieldSpec[];
};

export type ValidationIssue = {
  path: string;
  code: string;
  message: string;
  severity: "error" | "warning";
};

export type InputValidation = {
  ok: boolean;
  /** Sanitized value: defaults applied, unknown keys dropped. */
  value: Record<string, unknown>;
  issues: ValidationIssue[];
};

const issue = (path: string, code: string, message: string, severity: ValidationIssue["severity"] = "error"): ValidationIssue => ({ path, code, message, severity });

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/** Strict ISO calendar date (YYYY-MM-DD) that round-trips through UTC. */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const DAY_MS = 86_400_000;

export function addDaysIso(date: string, days: number): string {
  if (!isIsoDate(date)) return date;
  return new Date(Date.parse(date + "T00:00:00Z") + Math.trunc(days) * DAY_MS).toISOString().slice(0, 10);
}

/** Whole days from `a` to `b` (b - a). Returns NaN when either date is invalid. */
export function diffDaysIso(a: string, b: string): number {
  if (!isIsoDate(a) || !isIsoDate(b)) return NaN;
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / DAY_MS);
}

export const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const CLOCK_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Minutes since midnight for a strict HH:MM clock value (NaN when invalid). */
export function minutesFromTime(value: unknown): number {
  if (typeof value !== "string" || !CLOCK_RE.test(value)) return Number.NaN;
  const [h, m] = value.split(":").map(Number);
  return h * 60 + m;
}

/** HH:MM for minutes since midnight, wrapping safely across days. */
export function formatTime(minutes: number): string {
  const total = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return String(Math.floor(total / 60)).padStart(2, "0") + ":" + String(total % 60).padStart(2, "0");
}

export const clampNumber = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

function validateField(field: FieldSpec, raw: unknown, path: string, out: Record<string, unknown>, issues: ValidationIssue[]): void {
  if (raw === undefined || raw === null || raw === "") {
    if (field.default !== undefined) out[field.key] = structuredClone(field.default);
    else if (field.required) issues.push(issue(path, "required", `${field.label} is required`));
    return;
  }
  switch (field.type) {
    case "string": {
      if (typeof raw !== "string") {
        issues.push(issue(path, "type", `${field.label} must be a string`));
        return;
      }
      const value = raw.trim();
      if (!value && field.required) {
        issues.push(issue(path, "required", `${field.label} is required`));
        return;
      }
      if (field.minLength !== undefined && value.length < field.minLength) issues.push(issue(path, "min-length", `${field.label} must be at least ${field.minLength} characters`));
      if (field.maxLength !== undefined && value.length > field.maxLength) issues.push(issue(path, "max-length", `${field.label} must be at most ${field.maxLength} characters`));
      if (field.pattern && value) {
        let valid = true;
        try {
          valid = new RegExp(field.pattern).test(value);
        } catch {
          valid = true; // a broken schema pattern must not reject user input
        }
        if (!valid) issues.push(issue(path, "pattern", `${field.label} has an invalid format`));
      }
      out[field.key] = value;
      return;
    }
    case "number":
    case "integer": {
      const value = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : Number.NaN;
      if (!Number.isFinite(value)) {
        issues.push(issue(path, "type", `${field.label} must be a number`));
        return;
      }
      if (field.type === "integer" && !Number.isInteger(value)) {
        issues.push(issue(path, "type", `${field.label} must be a whole number`));
        return;
      }
      if (field.min !== undefined && value < field.min) issues.push(issue(path, "min", `${field.label} must be at least ${field.min}`));
      if (field.max !== undefined && value > field.max) issues.push(issue(path, "max", `${field.label} must be at most ${field.max}`));
      out[field.key] = value;
      return;
    }
    case "boolean": {
      if (typeof raw === "boolean") out[field.key] = raw;
      else if (raw === "true" || raw === "false") out[field.key] = raw === "true";
      else issues.push(issue(path, "type", `${field.label} must be true or false`));
      return;
    }
    case "date": {
      if (!isIsoDate(raw)) {
        issues.push(issue(path, "date", `${field.label} must be a valid YYYY-MM-DD date`));
        return;
      }
      out[field.key] = raw;
      return;
    }
    case "time": {
      if (typeof raw !== "string" || !CLOCK_RE.test(raw)) {
        issues.push(issue(path, "time", `${field.label} must be a valid HH:MM time`));
        return;
      }
      out[field.key] = raw;
      return;
    }
    case "enum": {
      if (typeof raw !== "string" || !(field.enumValues ?? []).includes(raw)) {
        issues.push(issue(path, "enum", `${field.label} must be one of: ${(field.enumValues ?? []).join(", ")}`));
        return;
      }
      out[field.key] = raw;
      return;
    }
    case "string[]": {
      const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : null;
      if (!list) {
        issues.push(issue(path, "type", `${field.label} must be a list of strings`));
        return;
      }
      const values: string[] = [];
      list.forEach((item, i) => {
        if (typeof item !== "string") {
          issues.push(issue(`${path}[${i}]`, "type", `${field.label} entries must be strings`));
          return;
        }
        const value = item.trim();
        if (!value) return;
        if (field.itemMaxLength !== undefined && value.length > field.itemMaxLength) {
          issues.push(issue(`${path}[${i}]`, "max-length", `${field.label} entries must be at most ${field.itemMaxLength} characters`));
          return;
        }
        if (!values.includes(value)) values.push(value);
      });
      if (field.minItems !== undefined && values.length < field.minItems) issues.push(issue(path, "min-items", `${field.label} needs at least ${field.minItems} item(s)`));
      if (field.maxItems !== undefined && values.length > field.maxItems) issues.push(issue(path, "max-items", `${field.label} allows at most ${field.maxItems} items`));
      out[field.key] = values;
      return;
    }
    case "object": {
      if (!isPlainObject(raw)) {
        issues.push(issue(path, "type", `${field.label} must be an object`));
        return;
      }
      const nested: Record<string, unknown> = {};
      for (const child of field.fields ?? []) validateField(child, raw[child.key], path + "." + child.key, nested, issues);
      out[field.key] = nested;
      return;
    }
  }
}

/** Validates and normalizes a raw pack input against its declared schema. Never throws. */
export function validatePackInput(schema: InputSchema, raw: unknown): InputValidation {
  const issues: ValidationIssue[] = [];
  const value: Record<string, unknown> = {};
  if (raw !== undefined && raw !== null && !isPlainObject(raw)) {
    return { ok: false, value, issues: [issue("input", "type", "input must be an object")] };
  }
  const source = isPlainObject(raw) ? raw : {};
  const known = new Set(schema.fields.map((f) => f.key));
  for (const key of Object.keys(source)) {
    if (!known.has(key)) issues.push(issue(key, "unknown-field", `unknown field "${key}" was ignored`, "warning"));
  }
  for (const field of schema.fields) validateField(field, source[field.key], field.key, value, issues);
  return { ok: !issues.some((i) => i.severity === "error"), value, issues };
}

function fieldJsonSchema(field: FieldSpec): Record<string, unknown> {
  const base: Record<string, unknown> = { title: field.label };
  if (field.description) base.description = field.description;
  if (field.default !== undefined) base.default = field.default;
  switch (field.type) {
    case "string":
      base.type = "string";
      if (field.minLength !== undefined) base.minLength = field.minLength;
      if (field.maxLength !== undefined) base.maxLength = field.maxLength;
      if (field.pattern) base.pattern = field.pattern;
      break;
    case "number":
    case "integer":
      base.type = field.type === "integer" ? "integer" : "number";
      if (field.min !== undefined) base.minimum = field.min;
      if (field.max !== undefined) base.maximum = field.max;
      break;
    case "boolean":
      base.type = "boolean";
      break;
    case "date":
      base.type = "string";
      base.format = "date";
      break;
    case "time":
      base.type = "string";
      base.pattern = CLOCK_RE.source;
      break;
    case "enum":
      base.type = "string";
      base.enum = [...(field.enumValues ?? [])];
      break;
    case "string[]":
      base.type = "array";
      base.items = { type: "string" };
      if (field.minItems !== undefined) base.minItems = field.minItems;
      if (field.maxItems !== undefined) base.maxItems = field.maxItems;
      break;
    case "object": {
      base.type = "object";
      const properties: Record<string, unknown> = {};
      const required: string[] = [];
      for (const child of field.fields ?? []) {
        properties[child.key] = fieldJsonSchema(child);
        if (child.required) required.push(child.key);
      }
      base.properties = properties;
      if (required.length) base.required = required;
      break;
    }
  }
  return base;
}

/** JSON-Schema-shaped description of the pack input, for the API and the UI form. */
export function packInputJsonSchema(schema: InputSchema): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const field of schema.fields) {
    properties[field.key] = fieldJsonSchema(field);
    if (field.required) required.push(field.key);
  }
  return {
    title: schema.title,
    ...(schema.description ? { description: schema.description } : {}),
    type: "object",
    properties,
    ...(required.length ? { required } : {}),
    additionalProperties: false,
  };
}

/* ───────────────────────────── pack definition ───────────────────────────── */

export type PackInput = Record<string, unknown>;

export type InvariantContext<I extends object, O> = { input: Readonly<I>; artifact: O };

export type PackInvariant<I extends object, O> = {
  id: string;
  label: string;
  /** Short user-facing verification label ("Budget verified"). */
  badge?: string;
  description?: string;
  check: (ctx: InvariantContext<I, O>) => InvariantCheckResult[] | InvariantCheckResult | boolean;
};

export type StageContext<I extends object, O> = {
  input: Readonly<I>;
  artifact: O | null;
  attempt: number;
  notes: string[];
  /** Deterministic clock supplied by the runner. */
  now: () => number;
};

export type PackStage<I extends object, O> = {
  id: string;
  label: string;
  description?: string;
  /** Returns a new artifact to replace the draft, or nothing to keep it. */
  run: (ctx: StageContext<I, O>) => O | void | Promise<O | void>;
  skip?: (ctx: StageContext<I, O>) => boolean;
};

export type RepairContext<I extends object, O> = {
  input: Readonly<I>;
  failure: InvariantCheckResult;
  attempt: number;
};

export type PackRepair<I extends object, O> = {
  id: string;
  label: string;
  /** Failure codes (preferred) or invariant ids this repair can fix. */
  handles: readonly string[];
  /** Mutates the draft and reports whether anything changed. */
  apply: (artifact: O, ctx: RepairContext<I, O>) => boolean | Promise<boolean>;
};

export type ExportMeta = { packId: string; packName: string; version: string; exportedAt: string };
export type PackExportFormat = "json" | "markdown";

export type PackExporter<O> = {
  json?: (artifact: O, meta: ExportMeta) => unknown;
  markdown?: (artifact: O, meta: ExportMeta) => string;
};

export type RefinePolicy = {
  /** Maximum repair rounds. Hard-capped at MAX_REFINE_ITERATIONS. */
  maxIterations?: number;
};

export type SkillPackDefinition<I extends object = PackInput, O = unknown> = {
  id: string;
  name: string;
  version: string;
  description: string;
  category: string;
  tags: readonly string[];
  /** Prompt keywords/globs for just-in-time mounting through skillRouter. */
  triggers?: { keywords?: readonly string[]; globs?: readonly string[]; always?: boolean };
  inputSchema: InputSchema;
  /** Cross-field normalization after schema validation. */
  normalize?: (value: PackInput) => { value: PackInput; issues?: readonly ValidationIssue[] };
  stages: readonly PackStage<I, O>[];
  invariants: readonly PackInvariant<I, O>[];
  repairs?: readonly PackRepair<I, O>[];
  refine?: RefinePolicy;
  output?: { kind: string; description?: string };
  export?: PackExporter<O>;
};

export const MAX_REFINE_ITERATIONS = 8;
export const DEFAULT_REFINE_ITERATIONS = 3;
/** A single round can never apply more repairs than this. */
export const MAX_REPAIRS_PER_ROUND = 12;

export function clampIterations(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_REFINE_ITERATIONS;
  return Math.min(MAX_REFINE_ITERATIONS, Math.max(1, Math.floor(n)));
}

const PACK_ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;

/** Identity + shape checks for a pack declaration. Throws on programming errors. */
export function defineSkillPack<I extends object, O>(pack: SkillPackDefinition<I, O>): SkillPackDefinition<I, O> {
  if (!PACK_ID_RE.test(pack.id)) throw new Error(`invalid skill pack id "${pack.id}"`);
  if (!pack.name.trim()) throw new Error(`skill pack ${pack.id} needs a name`);
  if (!pack.stages.length) throw new Error(`skill pack ${pack.id} needs at least one stage`);
  if (!pack.invariants.length) throw new Error(`skill pack ${pack.id} needs at least one invariant`);
  const ids = new Set<string>();
  for (const [kind, list] of [
    ["stage", pack.stages],
    ["invariant", pack.invariants],
    ["repair", pack.repairs ?? []],
  ] as const) {
    for (const item of list) {
      const key = kind + ":" + item.id;
      if (ids.has(key)) throw new Error(`duplicate ${kind} id "${item.id}" in skill pack ${pack.id}`);
      ids.add(key);
    }
  }
  return pack;
}

/* ───────────────────────────── run engine ───────────────────────────── */

export type PackRunStatus = "verified" | "invalid-input" | "unverified";

export type CircuitBreaker = "none" | "max-iterations" | "no-progress" | "no-repair" | "no-artifact";

export type StageTelemetry = { id: string; label: string; skipped: boolean; durationMs: number; notes: string[] };

export type RepairRecord = {
  iteration: number;
  invariantId: string;
  code: string;
  path?: string;
  repairId: string;
  action: string;
  applied: boolean;
};

export type VerificationBadge = { id: string; label: string; ok: boolean; detail?: string };

export type VerificationTelemetry = {
  passed: boolean;
  badges: VerificationBadge[];
  checks: InvariantCheckResult[];
  failed: InvariantCheckResult[];
  passedCount: number;
  failedCount: number;
  iterations: number;
  maxIterations: number;
  repairs: RepairRecord[];
  circuitBreaker: CircuitBreaker;
  decision: { canComplete: boolean; reason: string };
};

export type PackRunEvent =
  | { type: "stage"; stageId: string; label: string; attempt: number; skipped: boolean }
  | { type: "checks"; iteration: number; passed: boolean; failed: string[] }
  | { type: "repair"; iteration: number; code: string; repairId: string; applied: boolean }
  | { type: "blocked"; circuitBreaker: CircuitBreaker; reason: string };

export type PackRunOptions = {
  /** Repair rounds; clamped to [1, MAX_REFINE_ITERATIONS]. */
  maxIterations?: number;
  /** Resume/refine an existing draft instead of running the build stages. */
  initialArtifact?: unknown;
  /** Deterministic clock for tests and reproducible exports. */
  now?: () => number;
  onEvent?: (event: PackRunEvent) => void;
};

export type PackRunResult<O> = {
  ok: boolean;
  status: PackRunStatus;
  pack: { id: string; name: string; version: string };
  artifact: O | null;
  input: PackInput | null;
  issues: ValidationIssue[];
  stages: StageTelemetry[];
  verification: VerificationTelemetry;
  durationMs: number;
};

const emptyVerification = (maxIterations: number, reason: string): VerificationTelemetry => ({
  passed: false,
  badges: [],
  checks: [],
  failed: [],
  passedCount: 0,
  failedCount: 0,
  iterations: 0,
  maxIterations,
  repairs: [],
  circuitBreaker: "none",
  decision: { canComplete: false, reason },
});

/** Deterministic 32-bit FNV-1a hash of the serialized artifact. */
export function artifactHash(value: unknown): string {
  const text = JSON.stringify(value) ?? "undefined";
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

function isJsonSerializable(value: unknown): boolean {
  try {
    return JSON.stringify(value) !== undefined;
  } catch {
    return false;
  }
}

function cloneArtifact<T>(value: T): T {
  return structuredClone(value);
}

function badgesFor<I extends object, O>(pack: SkillPackDefinition<I, O>, checks: InvariantCheckResult[]): VerificationBadge[] {
  return pack.invariants.map((invariant) => {
    const own = checks.filter((c) => c.id === invariant.id);
    const failed = own.filter((c) => !c.ok);
    return {
      id: invariant.id,
      label: invariant.badge ?? invariant.label,
      ok: own.length > 0 && failed.length === 0,
      detail: !own.length ? "no checks ran" : failed.length ? failed.map((f) => f.detail ?? f.code ?? f.id).slice(0, 3).join("; ") : undefined,
    };
  });
}

/**
 * Runs a pack end to end. The returned artifact is non-null only when every
 * invariant passed; otherwise the result carries the full failure telemetry.
 */
export async function runSkillPack<I extends object, O>(
  pack: SkillPackDefinition<I, O>,
  rawInput: unknown,
  options: PackRunOptions = {},
): Promise<PackRunResult<O>> {
  const now = options.now ?? Date.now;
  const started = now();
  const emit = (event: PackRunEvent) => options.onEvent?.(event);
  const maxIterations = clampIterations(options.maxIterations ?? pack.refine?.maxIterations);
  const base = { pack: { id: pack.id, name: pack.name, version: pack.version } };

  const validation = validatePackInput(pack.inputSchema, rawInput);
  let sanitized = validation.value;
  const issues = [...validation.issues];
  if (pack.normalize) {
    const normalized = pack.normalize(sanitized);
    sanitized = normalized.value;
    issues.push(...(normalized.issues ?? []));
  }
  const inputErrors = issues.filter((i) => i.severity === "error");
  if (inputErrors.length) {
    return {
      ...base,
      ok: false,
      status: "invalid-input",
      artifact: null,
      input: null,
      issues,
      stages: [],
      verification: emptyVerification(maxIterations, "input validation failed"),
      durationMs: Math.max(0, now() - started),
    };
  }
  const input = sanitized as I;

  let artifact: O | null = null;
  const stages: StageTelemetry[] = [];
  if (options.initialArtifact !== undefined) {
    artifact = cloneArtifact(options.initialArtifact) as O;
  } else {
    for (const stage of pack.stages) {
      const stageStarted = now();
      const ctx: StageContext<I, O> = { input, artifact, attempt: 1, notes: [], now };
      const skipped = stage.skip?.(ctx) ?? false;
      emit({ type: "stage", stageId: stage.id, label: stage.label, attempt: 1, skipped });
      if (!skipped) {
        try {
          const produced = await stage.run(ctx);
          if (produced !== undefined) artifact = produced;
        } catch (e) {
          stages.push({ id: stage.id, label: stage.label, skipped, durationMs: Math.max(0, now() - stageStarted), notes: [...ctx.notes, "stage failed"] });
          return {
            ...base,
            ok: false,
            status: "unverified",
            artifact: null,
            input: sanitized,
            issues: [...issues, { path: stage.id, code: "stage-error", message: e instanceof Error ? e.message.slice(0, 500) : String(e).slice(0, 500), severity: "error" }],
            stages,
            verification: { ...emptyVerification(maxIterations, "a stage threw before producing an artifact"), circuitBreaker: "no-artifact" },
            durationMs: Math.max(0, now() - started),
          };
        }
      }
      stages.push({ id: stage.id, label: stage.label, skipped, durationMs: Math.max(0, now() - stageStarted), notes: ctx.notes });
    }
  }

  if (artifact === null) {
    return {
      ...base,
      ok: false,
      status: "unverified",
      artifact: null,
      input: sanitized,
      issues,
      stages,
      verification: { ...emptyVerification(maxIterations, "no artifact was produced"), circuitBreaker: "no-artifact" },
      durationMs: Math.max(0, now() - started),
    };
  }

  let current: O = artifact;

  const gateChecks = pack.invariants.map((invariant) => ({
    id: invariant.id,
    label: invariant.label,
    check: (ctx: InvariantContext<I, O>) => invariant.check(ctx),
  }));

  const repairs: RepairRecord[] = [];
  const seenHashes = new Set<string>([artifactHash(current)]);
  let checks: InvariantCheckResult[] = [];
  let iterations = 0;
  let circuitBreaker: CircuitBreaker = "none";
  let decision = invariantGateDecision(checks);

  if (!isJsonSerializable(current)) {
    checks = [{ id: "artifact-serializable", label: "Artifact is serializable", ok: false, code: "artifact-not-serializable", detail: "artifact contains non-JSON values" }];
    decision = invariantGateDecision(checks);
    circuitBreaker = "no-repair";
  } else {
    for (;;) {
      checks = runInvariantChecks(gateChecks, { input, artifact: current });
      decision = invariantGateDecision(checks);
      emit({ type: "checks", iteration: iterations, passed: decision.canComplete, failed: decision.failed.map((f) => f.code ?? f.id) });
      if (decision.canComplete) break;
      if (iterations >= maxIterations) {
        circuitBreaker = "max-iterations";
        break;
      }
      const draft: O = cloneArtifact(current);
      let applied = 0;
      for (const failure of decision.failed.slice(0, MAX_REPAIRS_PER_ROUND)) {
        const repair = (pack.repairs ?? []).find((r) => r.handles.includes(failure.code ?? "") || r.handles.includes(failure.id));
        if (!repair) continue;
        let changed = false;
        try {
          changed = await repair.apply(draft, { input, failure, attempt: iterations + 1 });
        } catch {
          changed = false; // a throwing repair is a no-op, and the no-progress breaker stops the loop
        }
        repairs.push({
          iteration: iterations + 1,
          invariantId: failure.id,
          code: failure.code ?? failure.id,
          path: failure.path,
          repairId: repair.id,
          action: repair.label,
          applied: changed,
        });
        emit({ type: "repair", iteration: iterations + 1, code: failure.code ?? failure.id, repairId: repair.id, applied: changed });
        if (changed) applied++;
      }
      if (!applied) {
        circuitBreaker = (pack.repairs ?? []).length ? "no-progress" : "no-repair";
        break;
      }
      const nextHash = artifactHash(draft);
      if (seenHashes.has(nextHash)) {
        circuitBreaker = "no-progress";
        break;
      }
      seenHashes.add(nextHash);
      current = draft;
      iterations++;
    }
  }

  const failed = checks.filter((c) => !c.ok && c.severity !== "warning");
  const verification: VerificationTelemetry = {
    passed: decision.canComplete,
    badges: badgesFor(pack, checks),
    checks,
    failed,
    passedCount: checks.length - failed.length,
    failedCount: failed.length,
    iterations,
    maxIterations,
    repairs,
    circuitBreaker,
    decision: { canComplete: decision.canComplete, reason: decision.reason },
  };
  if (!decision.canComplete) emit({ type: "blocked", circuitBreaker, reason: decision.reason });

  return {
    ...base,
    ok: decision.canComplete,
    status: decision.canComplete ? "verified" : "unverified",
    artifact: decision.canComplete ? current : null,
    input: sanitized,
    issues,
    stages,
    verification,
    durationMs: Math.max(0, now() - started),
  };
}

/* ───────────────────────────── descriptors & export ───────────────────────────── */

export type SkillPackDescriptor = {
  id: string;
  name: string;
  version: string;
  description: string;
  category: string;
  tags: string[];
  triggers?: { keywords: string[]; globs: string[]; always: boolean };
  inputSchema: InputSchema;
  inputJsonSchema: Record<string, unknown>;
  stages: Array<{ id: string; label: string; description?: string }>;
  invariants: Array<{ id: string; label: string; badge?: string; description?: string }>;
  repairs: Array<{ id: string; label: string; handles: string[] }>;
  maxIterations: number;
  output: { kind: string; description?: string } | null;
};

export function describeSkillPack<I extends object, O>(pack: SkillPackDefinition<I, O>): SkillPackDescriptor {
  return {
    id: pack.id,
    name: pack.name,
    version: pack.version,
    description: pack.description,
    category: pack.category,
    tags: [...pack.tags],
    ...(pack.triggers
      ? {
          triggers: {
            keywords: [...(pack.triggers.keywords ?? [])],
            globs: [...(pack.triggers.globs ?? [])],
            always: pack.triggers.always === true,
          },
        }
      : {}),
    inputSchema: pack.inputSchema,
    inputJsonSchema: packInputJsonSchema(pack.inputSchema),
    stages: pack.stages.map((s) => ({ id: s.id, label: s.label, ...(s.description ? { description: s.description } : {}) })),
    invariants: pack.invariants.map((i) => ({ id: i.id, label: i.label, ...(i.badge ? { badge: i.badge } : {}), ...(i.description ? { description: i.description } : {}) })),
    repairs: (pack.repairs ?? []).map((r) => ({ id: r.id, label: r.label, handles: [...r.handles] })),
    maxIterations: clampIterations(pack.refine?.maxIterations),
    output: pack.output ? { kind: pack.output.kind, ...(pack.output.description ? { description: pack.output.description } : {}) } : null,
  };
}

/** Generic JSON export envelope; a pack can override the artifact shape. */
export function exportJson<I extends object, O>(pack: SkillPackDefinition<I, O>, artifact: O, meta: ExportMeta): string {
  const body = pack.export?.json ? pack.export.json(artifact, meta) : { pack: meta.packId, version: meta.version, exportedAt: meta.exportedAt, artifact };
  return JSON.stringify(body, null, 2) + "\n";
}

export function exportMarkdown<I extends object, O>(pack: SkillPackDefinition<I, O>, artifact: O, meta: ExportMeta): string {
  if (pack.export?.markdown) return pack.export.markdown(artifact, meta);
  return ["# " + meta.packName, "", "Exported " + meta.exportedAt + " · v" + meta.version, "", "```json", JSON.stringify(artifact, null, 2), "```", ""].join("\n");
}

export function exportArtifact<I extends object, O>(pack: SkillPackDefinition<I, O>, artifact: O, format: PackExportFormat, meta: ExportMeta): string {
  return format === "markdown" ? exportMarkdown(pack, artifact, meta) : exportJson(pack, artifact, meta);
}

/** Sortable, filesystem-safe export filename. */
export function artifactFilename(packId: string, format: PackExportFormat, at: number | string = Date.now()): string {
  const stamp = new Date(at).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z").replace("T", "-").slice(0, 15);
  const ext = format === "markdown" ? "md" : "json";
  return `${packId}-${stamp}.${ext}`;
}
