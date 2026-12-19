import { planAutoInstall } from "../../../../shared/capability-store.mjs";
import { jsonResponse, readJson, resolveOwner, workspaceNamespaceBlocked } from "@/lib/server/http";
import {
  capabilityCatalogFor,
  capabilityCatalogSummary,
  executeAutoInstall,
  executeCapabilityUninstall,
  loadCapabilityStore,
  publishToStore,
  vaultCredentialNames,
} from "@/lib/server/capabilities-store";
import { capabilityProvenance } from "../../../../shared/capability-store.mjs";
import { safeWorkspaceId } from "@/lib/server/skills-store";

/**
 * Agent-managed Capability Store API. There is no shopping surface: the
 * agent plans/executes auto-installs for a task, the user is prompted only
 * for missing credentials (prompts[]), and GET is the read-only installed
 * provenance + journal view. Publish is contribution with secret-scan.
 */
export async function GET(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const workspaceId = safeWorkspaceId(new URL(req.url).searchParams.get("workspaceId"));
  const blocked = workspaceNamespaceBlocked(o.user, workspaceId);
  if (blocked) return blocked;
  const store = loadCapabilityStore(workspaceId);
  return jsonResponse(200, {
    workspaceId,
    installed: capabilityProvenance(store.context),
    journal: store.context.journal.slice(-50),
    catalog: capabilityCatalogSummary(store),
  });
}

export async function POST(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const body = await readJson(req, 128 * 1024).catch(() => null);
  if (!body) return jsonResponse(400, { error: "invalid JSON body" });
  const workspaceId = safeWorkspaceId(body.workspaceId);
  const blocked = workspaceNamespaceBlocked(o.user, workspaceId);
  if (blocked) return blocked;
  const action = typeof body.action === "string" ? body.action : "";
  const daemonUrl = typeof body.daemonUrl === "string" ? body.daemonUrl : undefined;
  const daemonToken = req.headers.get("x-winkit-daemon-token") || undefined;
  const cookie = req.headers.get("cookie") || undefined;

  if (action === "plan" || action === "auto-install") {
    const task = typeof body.task === "string" ? body.task.slice(0, 4000) : "";
    if (!task.trim()) return jsonResponse(400, { error: "task is required" });
    if (action === "plan") {
      const store = loadCapabilityStore(workspaceId);
      const plan = planAutoInstall(task, {
        catalog: capabilityCatalogFor(store),
        installed: store.context.capabilities,
        vaultNames: vaultCredentialNames(workspaceId, o.owner),
      });
      return jsonResponse(200, { workspaceId, ...plan });
    }
    const result = await executeAutoInstall(workspaceId, task, {
      owner: o.owner,
      daemonUrl,
      daemonToken,
      headers: cookie ? { cookie } : {},
    });
    return jsonResponse(200, { workspaceId, ...result });
  }

  if (action === "publish") {
    const result = publishToStore(workspaceId, body.capability);
    if (!result.ok) {
      return jsonResponse(422, { error: result.error, ...(result.findings ? { findings: result.findings } : {}) });
    }
    const { install, ...listing } = result.listing!;
    return jsonResponse(200, { ok: true, workspaceId, listing: { ...listing, installType: install.type } });
  }

  if (action === "uninstall") {
    const id = typeof body.id === "string" ? body.id : "";
    if (!id) return jsonResponse(400, { error: "id is required" });
    const result = await executeCapabilityUninstall(workspaceId, id, {
      owner: o.owner,
      daemonUrl,
      daemonToken,
      headers: cookie ? { cookie } : {},
    });
    if (!result.ok) return jsonResponse(409, { error: result.error });
    return jsonResponse(200, { ok: true, workspaceId, installed: result.installed });
  }

  return jsonResponse(400, { error: "action must be plan, auto-install, publish or uninstall" });
}
