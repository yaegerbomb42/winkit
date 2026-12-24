/**
 * Human surface for failed runs: raw daemon/router internals
 * (error_during_execution, router telemetry, Claude resume masked, …)
 * never render by default. Plain what/next first; raw stays one
 * expandable "Technical details" away. Pure, unit-tested.
 */
import { redactErrorDetail } from "./errorInfo";

export type HumanRunError = { title: string; next: string; raw: string };

const INTERNAL = /error_during_execution|router telemetry|telemetry|resume masked|masked resume|route:outcome|routing_health|multi_context|prefixhash|attemptid|subtype|stderr|exit code|agent exited|terminated before/i;

export function humanizeRunError(rawText: string, tag = ""): HumanRunError {
  const raw = redactErrorDetail(String(rawText ?? "").trim());
  const s = `${tag} ${raw}`.toLowerCase();
  if (/rate limit|429|overloaded|quota/.test(s))
    return { title: "The model is busy right now", next: "Wait a moment, then Retry — or switch model in Settings.", raw };
  if (/api key|unauthorized|401|403|authentication|invalid.*key|model not found|provider/.test(s))
    return { title: "The model provider rejected the run", next: "Check your key and model in Settings → Providers, then Retry.", raw };
  if (/daemon unreachable|failed to fetch|network|connection|socket|stream|timeout|timed out|reconnect/.test(s))
    return { title: "Lost connection during the run", next: "Your workspace is intact. Retry to run it again.", raw };
  if (/journal gap|not recorded|incomplete/.test(s))
    return { title: "Part of this run wasn't recorded", next: "The result may be incomplete. Retry if you need a full record.", raw };
  if (INTERNAL.test(s) || !raw)
    return { title: "The run stopped before finishing", next: "Nothing was sent on your behalf. Retry to run it again.", raw };
  // Already-human short message: keep it, still offer Retry.
  return { title: raw.length > 140 ? "The run stopped before finishing" : raw, next: "Retry to run it again.", raw };
}

/** Status entries that are machinery, not user-facing progress. */
export function isInternalEntry(e: { kind: string; tag: string; text: string }): boolean {
  if (e.kind !== "status") return false;
  const t = `${e.tag} ${e.text}`.toLowerCase();
  return /^(router|telemetry|focus|loop guard)\b/.test(t) || /telemetry|resume masked|route:outcome|routing_health|prefixhash|attemptid|error_during_execution/.test(t);
}

/** Routing shown to humans: who serves the task, never scores/telemetry. */
export function humanRoutingLine(text: string): string {
  const model = String(text ?? "").match(/[\w.-]+\/[\w.:-]+/)?.[0];
  return model ? `Using ${model} for this task` : "Chose a model for this task";
}
