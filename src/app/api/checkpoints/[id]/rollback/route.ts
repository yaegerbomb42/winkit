import { authorizeRollback } from "@/lib/server/checkpoints";
import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";
import { isDatabaseConfigured, persistenceQuery } from "@/lib/server/persistence";

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/checkpoints/<id>/rollback { sessionId, confirm: true, target?: "pre" | "post" }
 *
 * Authorizes a destructive rollback: the session must belong to the caller,
 * the checkpoint must exist inside it, and confirm must be literally true.
 * The snapshots live in the daemon/VM, so the response carries the authorized
 * targetSha (taken from the checkpoint record, never the request) for the
 * browser to restore via the daemon's /workspace/rollback, which refuses
 * while a run is active and snapshots a safety backup first.
 */
export async function POST(req: Request, ctx: Ctx) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  if (!isDatabaseConfigured) return jsonResponse(503, { mode: "offline" });
  const body = await readJson(req, 16 * 1024).catch(() => ({}) as Record<string, unknown>);
  const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
  if (!sessionId) return jsonResponse(400, { error: "sessionId is required" });
  const { id } = await ctx.params;
  try {
    const result = await authorizeRollback(persistenceQuery, o.owner, sessionId, id, {
      confirm: body.confirm,
      target: body.target,
    });
    if (!result.ok) return jsonResponse(result.status, { error: result.error });
    return jsonResponse(200, {
      authorized: true,
      checkpointId: result.checkpoint.id,
      target: result.target,
      targetSha: result.targetSha,
    });
  } catch {
    return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  }
}
