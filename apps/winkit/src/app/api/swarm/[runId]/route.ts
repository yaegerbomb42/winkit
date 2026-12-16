import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";
import { SwarmCoordinator, SwarmError, isSwarmRunId, swarmWorkspaceRoot } from "@/lib/swarm";
import { userNamespace, workspaceInNamespace, WORKSPACE_ID_RE } from "@/lib/vps-proxy";
import { formatErrorForLog } from "@/lib/errorInfo";

type Ctx = { params: Promise<{ runId: string }> };

function workspaceGate(
  o: { owner: string; user: { id: string; role: string } | null },
  workspaceId: unknown,
): { workspaceId: string } | { response: Response } {
  const id = typeof workspaceId === "string" && workspaceId ? workspaceId : "default";
  if (!WORKSPACE_ID_RE.test(id)) return { response: jsonResponse(400, { error: "invalid workspace id" }) };
  if (o.user && o.user.role !== "admin" && !workspaceInNamespace(id, userNamespace(o.user.id))) {
    return { response: jsonResponse(403, { error: "workspace is not part of your account namespace" }) };
  }
  return { workspaceId: id };
}

function fail(e: unknown): Response {
  if (e instanceof SwarmError) return jsonResponse(e.status, { error: e.message });
  return jsonResponse(500, { error: "swarm coordinator failed" });
}

export async function GET(req: Request, ctx: Ctx) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const { runId } = await ctx.params;
  if (!isSwarmRunId(runId)) return jsonResponse(400, { error: "invalid swarm run id" });
  const gate = workspaceGate(o, new URL(req.url).searchParams.get("workspaceId"));
  if ("response" in gate) return gate.response;
  try {
    const coordinator = new SwarmCoordinator(swarmWorkspaceRoot(gate.workspaceId));
    const run = await coordinator.refresh(runId, o.owner);
    if (run.workspaceId !== gate.workspaceId) return jsonResponse(404, { error: "swarm run not found" });
    return jsonResponse(200, { run });
  } catch (e) {
    return fail(e);
  }
}

export async function POST(req: Request, ctx: Ctx) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const { runId } = await ctx.params;
  if (!isSwarmRunId(runId)) return jsonResponse(400, { error: "invalid swarm run id" });
  const body = await readJson(req, 64 * 1024).catch((e) => { console.warn("[b3:POST]", formatErrorForLog(e)); return null; });
  if (!body) return jsonResponse(400, { error: "invalid JSON body" });
  const gate = workspaceGate(o, body.workspaceId);
  if ("response" in gate) return gate.response;
  const action = typeof body.action === "string" ? body.action : "";
  const laneId = typeof body.laneId === "string" ? body.laneId : "";
  try {
    const coordinator = new SwarmCoordinator(swarmWorkspaceRoot(gate.workspaceId));
    const existing = coordinator.load(runId, o.owner);
    if (existing.workspaceId !== gate.workspaceId) return jsonResponse(404, { error: "swarm run not found" });
    switch (action) {
      case "refresh":
        return jsonResponse(200, { run: await coordinator.refresh(runId, o.owner) });
      case "dispatch":
        return jsonResponse(200, {
          run: await coordinator.recordDispatch(
            runId,
            o.owner,
            laneId,
            typeof body.daemonRunId === "string" ? body.daemonRunId.slice(0, 128) : null,
            body.repair === true,
          ),
        });
      case "pause":
        return jsonResponse(200, { run: await coordinator.setLaneState(runId, o.owner, laneId, "paused") });
      case "cancel":
        return jsonResponse(200, { run: await coordinator.setLaneState(runId, o.owner, laneId, "cancelled") });
      case "resume":
        return jsonResponse(200, { run: await coordinator.setLaneState(runId, o.owner, laneId, "queued") });
      case "fail":
        return jsonResponse(200, {
          run: await coordinator.setLaneState(runId, o.owner, laneId, "failed", typeof body.error === "string" ? body.error : undefined),
        });
      case "complete":
        return jsonResponse(200, { run: await coordinator.completeLane(runId, o.owner, laneId) });
      case "merge":
        return jsonResponse(200, { run: await coordinator.merge(runId, o.owner) });
      default:
        return jsonResponse(400, { error: "unknown swarm action" });
    }
  } catch (e) {
    return fail(e);
  }
}
