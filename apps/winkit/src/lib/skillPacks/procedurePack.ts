/**
 * Skill Pack: Teach Winkit procedures (validated plan preview).
 *
 * Turns a saved procedure (see ../procedures) into a regular pack: the
 * stages parse/normalize the procedure document and build a replay PLAN
 * PREVIEW. This pack never executes replay; live replay is not wired into
 * the send path (skillPackCandidates has no production caller yet).
 * with parameters bound; the invariants are the procedure invariants
 * themselves (format, steps, no raw input or secrets stored, human-only
 * boundaries, safe parameters, declared capabilities, postconditions).
 * Repairs harden human boundaries and declare missing capabilities — a
 * procedure that still fails the gate is never returned as verified.
 */

import {
  bindProcedureParameters,
  checkProcedureInvariants,
  hardenProcedure,
  normalizeProcedure,
  planProcedureReplay,
  PROCEDURE_INVARIANT_LABELS,
  sanitizeSemanticText,
  type Procedure,
  type PlannedStep,
} from "../procedures";
import { defineSkillPack, type InvariantCheckResult } from "./sdk";

export type ProcedurePackArtifact = {
  procedure: Procedure;
  title: string;
  plannedSteps: PlannedStep[];
  boundParameters: Record<string, unknown>;
  parameterIssues: string[];
  requiredCapabilities: string[];
  notes: string[];
};

const parseJsonObject = (text: string | undefined, fallback: Record<string, unknown>): Record<string, unknown> => {
  if (!text?.trim()) return fallback;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : fallback;
  } catch {
    return fallback;
  }
};

const procedureInvariant = (group: string) => ({
  id: group,
  label: PROCEDURE_INVARIANT_LABELS[group] ?? group,
  badge: `${PROCEDURE_INVARIANT_LABELS[group] ?? group} verified`,
  check: (ctx: { artifact: ProcedurePackArtifact }): InvariantCheckResult[] => {
    const mine = checkProcedureInvariants(ctx.artifact.procedure).filter((r) => r.id === group);
    return mine.length ? mine : [{ id: group, label: PROCEDURE_INVARIANT_LABELS[group] ?? group, ok: false, code: "empty-check", detail: "invariant produced no check results" }];
  },
});

export const teachWinkitProcedurePack = defineSkillPack<Record<string, unknown>, ProcedurePackArtifact>({
  id: "teach-winkit-procedure",
  name: "Teach Winkit Procedure",
  version: "1.0.0",
  description:
    "Validates a locally saved Teach Winkit procedure and builds a replay plan preview (does not execute anything): " +
    "semantic steps with postconditions, human-only boundaries, declared capabilities, and bound parameters.",
  category: "procedures",
  tags: ["procedures", "computer-use", "verified", "teach-winkit"],
  triggers: { keywords: ["teach winkit", "verified procedure", "demonstrate once", "show it once"] },
  inputSchema: {
    title: "procedure",
    description: "A winkit-procedure JSON document (as exported by the Procedures panel) plus optional parameter values.",
    fields: [
      { key: "procedureJson", label: "Procedure JSON", type: "string", required: true, description: "Exported procedure document" },
      { key: "parametersJson", label: "Parameters JSON", type: "string", description: "JSON object of parameter values (default {})" },
    ],
  },
  output: { kind: "ProcedureReplayPlan", description: "The validated procedure with a parameter-bound replay plan preview. Nothing is executed." },
  refine: { maxIterations: 3 },
  stages: [
    {
      id: "parse-procedure",
      label: "Parse & normalize procedure",
      run: (ctx) => {
        const notes: string[] = [];
        let parsed: unknown = null;
        const text = typeof ctx.input.procedureJson === "string" ? ctx.input.procedureJson : "";
        try {
          parsed = JSON.parse(text);
        } catch {
          notes.push("procedureJson was not valid JSON");
        }
        const doc = parsed && typeof parsed === "object" && !Array.isArray(parsed) && "procedure" in parsed
          ? (parsed as { procedure: unknown }).procedure
          : parsed;
        const procedure = normalizeProcedure(doc);
        const supplied = parseJsonObject(typeof ctx.input.parametersJson === "string" ? ctx.input.parametersJson : undefined, {});
        const bound = bindProcedureParameters(procedure, supplied);
        if (!bound.ok) notes.push(`parameter binding failed: ${bound.issues.map((i) => i.code).join(", ")}`);
        const plan = planProcedureReplay(procedure, supplied);
        return {
          procedure,
          title: procedure.title || "Untitled procedure",
          plannedSteps: plan.planned,
          boundParameters: bound.values,
          parameterIssues: bound.issues.filter((i) => i.severity === "error").map((i) => `${i.path}: ${i.code}`),
          requiredCapabilities: [...procedure.requiredCapabilities],
          notes,
        } satisfies ProcedurePackArtifact;
      },
    },
    {
      id: "plan-replay",
      label: "Build replay plan preview",
      description: "Re-derives the planned steps from the normalized procedure and bound parameters.",
      run: (ctx) => {
        if (!ctx.artifact) return;
        const bound = bindProcedureParameters(ctx.artifact.procedure, ctx.artifact.boundParameters);
        ctx.artifact.boundParameters = bound.values;
        ctx.artifact.parameterIssues = bound.issues.filter((i) => i.severity === "error").map((i) => `${i.path}: ${i.code}`);
        ctx.artifact.plannedSteps = planProcedureReplay(ctx.artifact.procedure, ctx.artifact.boundParameters).planned;
        ctx.artifact.requiredCapabilities = [...ctx.artifact.procedure.requiredCapabilities];
      },
    },
  ],
  invariants: [
    procedureInvariant("format"),
    procedureInvariant("steps"),
    procedureInvariant("no-forbidden-payload"),
    procedureInvariant("human-only-boundaries"),
    procedureInvariant("parameters"),
    procedureInvariant("capabilities"),
    procedureInvariant("postconditions"),
    {
      id: "parameters-bound",
      label: "Parameters bound",
      badge: "Parameters bound",
      check: (ctx) => ctx.artifact.parameterIssues.length === 0
        ? { id: "parameters-bound", label: "Parameters bound", ok: true }
        : ctx.artifact.parameterIssues.map((detail) => ({ id: "parameters-bound", label: "Parameters bound", ok: false, code: "parameters-unbound", detail })),
    },
  ],
  repairs: [
    {
      id: "mark-sensitive-human",
      label: "Force human-only / approval boundaries",
      handles: ["sensitive-step-not-human", "destructive-command-not-human", "approval-required-step", "human-step-approval"],
      apply: (artifact) => {
        const hardened = hardenProcedure(artifact.procedure);
        const changed = JSON.stringify(hardened.steps) !== JSON.stringify(artifact.procedure.steps);
        artifact.procedure = hardened;
        artifact.plannedSteps = planProcedureReplay(hardened, artifact.boundParameters).planned;
        return changed;
      },
    },
    {
      id: "declare-capabilities",
      label: "Declare capabilities used by steps",
      handles: ["undeclared-capability"],
      apply: (artifact) => {
        const caps = [...artifact.procedure.requiredCapabilities];
        let changed = false;
        for (const step of artifact.procedure.steps) {
          for (const cap of step.capabilities) {
            if (!caps.includes(cap)) { caps.push(cap); changed = true; }
          }
        }
        artifact.procedure.requiredCapabilities = caps;
        artifact.requiredCapabilities = [...caps];
        return changed;
      },
    },
  ],
  export: {
    json: (artifact) => ({
      format: "winkit-procedure-plan",
      version: 1,
      title: artifact.title,
      requiredCapabilities: artifact.requiredCapabilities,
      boundParameters: artifact.boundParameters,
      plannedSteps: artifact.plannedSteps,
      procedure: artifact.procedure,
    }),
    markdown: (artifact) => {
      const lines = [
        `# ${sanitizeSemanticText(artifact.title, 120) || "Procedure"}`,
        "",
        `Capabilities: ${artifact.requiredCapabilities.join(", ") || "none declared"}`,
        "",
        "## Steps",
        "",
        ...artifact.plannedSteps.map((s, i) =>
          `${i + 1}. ${s.intention} — ${s.targetDescription}` +
          `${s.humanOnly ? " **[human-only]**" : ""}${s.approvalBoundary === "required" && !s.humanOnly ? " **[approval required]**" : ""}`),
        "",
        "## Postconditions",
        "",
        ...artifact.plannedSteps.map((s, i) => `${i + 1}. ${s.postconditionDescription}`),
        "",
      ];
      return lines.join("\n");
    },
  },
});
