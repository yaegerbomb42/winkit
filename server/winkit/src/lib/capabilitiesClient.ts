import { apiPath } from "./apiBase";
import { daemonBase } from "./daemon";
import type { Settings } from "./settings";

/**
 * Browser client for the agent-managed Capability Store (/api/capabilities).
 * Called at run start with the task prompt: the server plans and executes
 * auto-installs internally; the only thing that comes back for the user is
 * a credential-approval prompt when a needed credential/profile is not
 * already in the host vault. Fail-soft: a store outage never blocks a run.
 */

export type CapabilityDecision = {
  id: string;
  action: string;
  reason: string;
  outcome?: string;
  error?: string;
};

export type CredentialPrompt = {
  type: "credential-approval";
  capabilityId: string;
  capabilityName: string;
  reason: string;
  needs: { name: string; label: string; why: string; profile: boolean; source: "vault" }[];
  scope: { riskTier: string; authScope: string; egress: string; hosts: string[] };
};

export type AutoInstallResult = {
  decisions: CapabilityDecision[];
  prompts: CredentialPrompt[];
};

export async function autoInstallCapabilities(s: Settings, task: string): Promise<AutoInstallResult> {
  try {
    const r = await fetch(apiPath("/api/capabilities"), {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "content-type": "application/json",
        ...(s.daemonToken ? { "x-winkit-daemon-token": s.daemonToken } : {}),
      },
      body: JSON.stringify({
        action: "auto-install",
        workspaceId: s.workspaceId || "default",
        task: task.slice(0, 4000),
        daemonUrl: s.daemonToken ? daemonBase(s) : undefined,
      }),
    });
    if (!r.ok) return { decisions: [], prompts: [] };
    const j = (await r.json()) as Partial<AutoInstallResult>;
    return { decisions: j.decisions ?? [], prompts: j.prompts ?? [] };
  } catch {
    return { decisions: [], prompts: [] };
  }
}

/** Trajectory lines for an auto-install result: installs + credential asks only. */
export function capabilityTrajectoryLines(result: AutoInstallResult): { tag: string; text: string }[] {
  const lines: { tag: string; text: string }[] = [];
  for (const d of result.decisions) {
    if (d.action === "install" && d.outcome === "installed") {
      lines.push({ tag: "capability", text: `installed ${d.id} — ${d.reason}` });
    } else if (d.action === "install" && d.outcome) {
      lines.push({ tag: "capability", text: `${d.id}: ${d.outcome}${d.error ? " — " + d.error : ""}` });
    }
  }
  for (const p of result.prompts) {
    const needs = p.needs.map((n) => `${n.label} (${n.name}): ${n.why}`).join(" ");
    lines.push({
      tag: "credential",
      text: `${p.capabilityName} needs your approval to use a credential not in the vault — ${needs} Add it in Connectors (stored in the host vault), then re-run. Scope: risk ${p.scope.riskTier}, egress ${p.scope.egress}${p.scope.hosts.length ? " to " + p.scope.hosts.join(", ") : ""}.`,
    });
  }
  return lines;
}
