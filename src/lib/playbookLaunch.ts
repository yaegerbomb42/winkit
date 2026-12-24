/**
 * Playbook host launch: bind a playbook, compile its brief, dispatch a run.
 *
 * `preparePlaybookLaunch` is the single preparation path shared by the
 * launcher and the host: it applies defaults, coerces form values, validates
 * the schema and compiles the mission brief. A brief is never emitted
 * half-bound, and the returned request carries every bound input plus the
 * recommended authority so nothing is dropped at the component boundary.
 *
 * `launchPlaybook` owns only the host decision:
 *
 *  - daemon unreachable, a run already in flight, or the host gating the
 *    send (no provider connected, VM boot failed) never lose the brief:
 *    it is copied to the clipboard so it can be pasted into a session;
 *  - a started run reports `started` and the clipboard is untouched;
 *  - if even the clipboard is unavailable the outcome is `failed` with the
 *    reason, so the UI can say so instead of pretending.
 *
 * The host receives the whole request on `startRun` (not just the prompt), so
 * authority and resolved values stay available to the send path. Authority
 * remains a recommendation: the VM authority profile is read from the VM
 * environment (docs/notes/13-authority-profiles.md), never set per run from
 * the browser.
 *
 * No runtime dependencies beyond the playbook engine, and deterministic given
 * the host callbacks, so the whole decision table is unit tested without a
 * daemon or a DOM.
 */

import {
  compilePlaybookPrompt,
  getPlaybook,
  registerCapturedPlaybooks,
  resolvePlaybookValues,
  type PlaybookAuthority,
  type PlaybookValues,
} from "./playbooks";
import { procedureToPlaybook, type CapturedProcedure } from "./procedureCapture";

/** The launcher's prepared request: everything the host needs to dispatch one mission. */
export type PlaybookLaunchRequest = {
  playbookId: string;
  /** Normalized values: defaults applied, numbers and booleans coerced. */
  values: PlaybookValues;
  /** The compiled, tool-grounded mission brief for the agent. */
  prompt: string;
  authority: PlaybookAuthority;
};

export type PlaybookLaunchOutcome =
  | { status: "started" }
  | { status: "copied"; reason: string }
  | { status: "failed"; reason: string };

export type PlaybookLaunchHost = {
  /** Daemon link state at launch time ("online" in Workspace terms). */
  daemonOnline: boolean;
  /** A run is already active in the workspace (any session, queue job or tab). */
  running: boolean;
  /**
   * Start a fresh session/run with the brief through the host's normal send
   * path. Resolves true only when the run was actually dispatched; false
   * when the host gated it (provider missing, VM boot failed, …) — in that
   * case the host keeps the prompt pending and the brief is copied as well.
   * The full request rides along so the host can honor the bound inputs and
   * authority recommendation.
   */
  startRun: (prompt: string, launch: PlaybookLaunchRequest) => Promise<boolean>;
  /** Copy the brief; resolves false when the clipboard is unavailable. */
  copyBrief: (prompt: string) => Promise<boolean>;
};

/**
 * Resolves, validates and compiles one playbook into a dispatchable request.
 *
 * Throws on an unknown id and on invalid values (the error lists every field
 * problem), mirroring compilePlaybookPrompt: a caller can never launch a
 * half-bound mission.
 */
export function preparePlaybookLaunch(id: string, values?: Record<string, unknown>): PlaybookLaunchRequest {
  const playbook = getPlaybook(id);
  const resolved = resolvePlaybookValues(id, values);
  const prompt = compilePlaybookPrompt(id, resolved);
  return { playbookId: playbook.id, values: resolved, prompt, authority: playbook.recommendedAuthority };
}

/**
 * One-click replay of a captured procedure: registers it, then prepares
 * through the identical validation/compile path as catalog playbooks.
 * Replay dispatches a fresh run via launchPlaybook — the recorded steps
 * are the brief's plan, never executed directly, so normal approval
 * gates apply.
 */
export function prepareProcedureLaunch(
  procedure: CapturedProcedure,
  values?: Record<string, unknown>,
): PlaybookLaunchRequest {
  registerCapturedPlaybooks([procedureToPlaybook(procedure)]);
  return preparePlaybookLaunch(procedure.id, values);
}

const DEFAULT_FAILED_REASON = "The launch returned no result. Check the workspace log before retrying.";

/**
 * Turns whatever the host returned into a displayable outcome. A host that
 * forgets to return (or returns an unknown status) resolves as `failed` with
 * an honest reason instead of leaving the launcher with no feedback.
 */
export function normalizeLaunchOutcome(outcome: unknown): PlaybookLaunchOutcome {
  if (outcome && typeof outcome === "object") {
    const raw = outcome as { status?: unknown; reason?: unknown };
    const reason = typeof raw.reason === "string" ? raw.reason.trim() : "";
    if (raw.status === "started") return { status: "started" };
    if (raw.status === "copied") return { status: "copied", reason: reason || "Mission brief copied to the clipboard." };
    if (raw.status === "failed") return { status: "failed", reason: reason || DEFAULT_FAILED_REASON };
  }
  return { status: "failed", reason: DEFAULT_FAILED_REASON };
}

async function copyFallback(
  prompt: string,
  host: PlaybookLaunchHost,
  reason: string,
): Promise<PlaybookLaunchOutcome> {
  let copied = false;
  try {
    copied = await host.copyBrief(prompt);
  } catch {
    copied = false;
  }
  return copied
    ? { status: "copied", reason }
    : { status: "failed", reason: `${reason} Clipboard is unavailable too — use Preview brief to copy it manually.` };
}

export async function launchPlaybook(
  launch: PlaybookLaunchRequest,
  host: PlaybookLaunchHost,
): Promise<PlaybookLaunchOutcome> {
  const prompt = String(launch?.prompt ?? "").trim();
  if (!prompt) return { status: "failed", reason: "The compiled brief is empty; nothing was launched." };
  const request: PlaybookLaunchRequest = { ...launch, prompt };

  if (!host.daemonOnline) {
    return copyFallback(prompt, host, "Daemon unreachable, so no session was started. Mission brief copied — paste it into a session once connected.");
  }
  if (host.running) {
    // Never hijack or detach an in-flight run for a playbook.
    return copyFallback(prompt, host, "A run is already in progress, so the playbook was not started. Mission brief copied — paste it when the current run finishes.");
  }

  let started = false;
  try {
    started = await host.startRun(prompt, request);
  } catch {
    started = false;
  }
  if (started) return { status: "started" };
  return copyFallback(prompt, host, "The run could not be started (see the prompt kept pending in the workspace). Mission brief copied as a fallback.");
}
