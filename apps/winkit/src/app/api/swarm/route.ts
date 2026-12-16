import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";
import {
  SwarmCoordinator,
  SwarmError,
  normalizeLanePlans,
  normalizeSwarmModel,
  planSwarmGoal,
  swarmWorkspaceRoot,
  type SwarmModel,
} from "@/lib/swarm";
import { findScopeOverlaps } from "@/lib/verifyGate";
import { userNamespace, workspaceInNamespace, WORKSPACE_ID_RE } from "@/lib/vps-proxy";
import { formatErrorForLog } from "@/lib/errorInfo";

/**
 * Swarm coordinator API. The coordinator operates on the workspace repo on
 * this host (same filesystem assumption as the skills store): local/BYO and
 * admin-hosted deployments. Authenticated non-admin accounts may only address
 * their own namespaced workspace; run state is additionally owner-checked.
 */

type OwnerCtx = { owner: string; user: { id: string; role: string } | null };

function workspaceGate(o: OwnerCtx, workspaceId: unknown): { workspaceId: string } | { response: Response } {
  const id = typeof workspaceId === "string" && workspaceId ? workspaceId : "default";
  if (!WORKSPACE_ID_RE.test(id)) return { response: jsonResponse(400, { error: "invalid workspace id" }) };
  if (o.user && o.user.role !== "admin" && !workspaceInNamespace(id, userNamespace(o.user.id))) {
    return {
      response: jsonResponse(403, {
        error: "swarm worktrees run on the app host; this workspace is not part of your account namespace",
      }),
    };
  }
  return { workspaceId: id };
}

const coordinatorFor = (workspaceId: string) => new SwarmCoordinator(swarmWorkspaceRoot(workspaceId));

function fail(e: unknown): Response {
  if (e instanceof SwarmError) return jsonResponse(e.status, { error: e.message });
  return jsonResponse(500, { error: "swarm coordinator failed" });
}

const DEFAULT_IMPLEMENTATION: SwarmModel = { profileId: null, providerLabel: "Configured provider", model: "" };
const DEFAULT_REVIEW: SwarmModel = { profileId: null, providerLabel: "Configured provider", model: "" };

export async function GET(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const gate = workspaceGate(o, new URL(req.url).searchParams.get("workspaceId"));
  if ("response" in gate) return gate.response;
  try {
    return jsonResponse(200, { workspaceId: gate.workspaceId, runs: coordinatorFor(gate.workspaceId).list(o.owner) });
  } catch (e) {
    return fail(e);
  }
}

export async function POST(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const body = await readJson(req, 256 * 1024).catch((e) => { console.warn("[b3:POST]", formatErrorForLog(e)); return null; });
  if (!body) return jsonResponse(400, { error: "invalid JSON body" });
  const gate = workspaceGate(o, body.workspaceId);
  if ("response" in gate) return gate.response;
  const action = typeof body.action === "string" ? body.action : "";
  const goal = typeof body.goal === "string" ? body.goal : "";
  const implementation = normalizeSwarmModel(body.implementationModel, DEFAULT_IMPLEMENTATION);
  const review = normalizeSwarmModel(body.reviewModel, DEFAULT_REVIEW);
  try {
    if (action === "plan") {
      const lanes = Array.isArray(body.lanes)
        ? normalizeLanePlans(body.lanes, { implementation, review })
        : planSwarmGoal(goal, {
            laneCount: typeof body.laneCount === "number" ? body.laneCount : undefined,
            implementation,
            review,
          });
      return jsonResponse(200, { lanes, overlaps: findScopeOverlaps(lanes) });
    }
    if (action === "create") {
      if (!goal.trim()) return jsonResponse(400, { error: "a swarm goal is required" });
      const lanes = Array.isArray(body.lanes)
        ? normalizeLanePlans(body.lanes, { implementation, review })
        : planSwarmGoal(goal, {
            laneCount: typeof body.laneCount === "number" ? body.laneCount : undefined,
            implementation,
            review,
          });
      const run = await coordinatorFor(gate.workspaceId).create({
        owner: o.owner,
        workspaceId: gate.workspaceId,
        goal,
        lanes,
        targetBranch: typeof body.targetBranch === "string" ? body.targetBranch : undefined,
        maxVerifyRetries: body.maxVerifyRetries,
      });
      return jsonResponse(201, { run });
    }
    if (action === "verify-workspace") {
      // Autonomous completion gate: run detected checks against the workspace
      // root so a run cannot be accepted complete on a red gate.
      const gateResult = await coordinatorFor(gate.workspaceId).verifyWorkspace(goal || "autonomous run");
      return jsonResponse(200, { gate: gateResult });
    }
    return jsonResponse(400, { error: "unknown swarm action" });
  } catch (e) {
    return fail(e);
  }
}
