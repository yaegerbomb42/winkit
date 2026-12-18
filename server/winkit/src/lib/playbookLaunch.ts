/**
 * Playbook host launch: turn a compiled mission brief into a real run.
 *
 * The launcher component stays host-agnostic; the host (Workspace) supplies
 * the session machinery it already uses for every other send — provider and
 * daemon gating, VM boot, fresh-session reset, detached run start — behind
 * `startRun`. This module owns only the launch decision:
 *
 *  - daemon unreachable, a run already in flight, or the host gating the
 *    send (no provider connected, VM boot failed) never lose the brief:
 *    it is copied to the clipboard so it can be pasted into a session;
 *  - a started run reports `started` and the clipboard is untouched;
 *  - if even the clipboard is unavailable the outcome is `failed` with the
 *    reason, so the UI can say so instead of pretending.
 *
 * Dependency-free and deterministic given the host callbacks, so the whole
 * decision table is unit tested without a daemon or a DOM.
 */

import type { PlaybookAuthority } from "./playbooks";

/** Structural subset of the launcher's PlaybookLaunch the host needs. */
export type PlaybookLaunchRequest = {
  playbookId: string;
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
  /** A run is already in flight in the current session. */
  running: boolean;
  /**
   * Start a fresh session/run with the brief through the host's normal send
   * path. Resolves true only when the run was actually dispatched; false
   * when the host gated it (provider missing, VM boot failed, …) — in that
   * case the host keeps the prompt pending and the brief is copied as well.
   */
  startRun: (prompt: string) => Promise<boolean>;
  /** Copy the brief; resolves false when the clipboard is unavailable. */
  copyBrief: (prompt: string) => Promise<boolean>;
};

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
  const prompt = launch.prompt.trim();
  if (!prompt) return { status: "failed", reason: "The compiled brief is empty; nothing was launched." };

  if (!host.daemonOnline) {
    return copyFallback(prompt, host, "Daemon unreachable, so no session was started. Mission brief copied — paste it into a session once connected.");
  }
  if (host.running) {
    // Never hijack or detach the in-flight run for a playbook.
    return copyFallback(prompt, host, "A run is already in progress, so the playbook was not started. Mission brief copied — paste it when the current run finishes.");
  }

  let started = false;
  try {
    started = await host.startRun(prompt);
  } catch {
    started = false;
  }
  if (started) return { status: "started" };
  return copyFallback(prompt, host, "The run could not be started (see the prompt kept pending in the workspace). Mission brief copied as a fallback.");
}
