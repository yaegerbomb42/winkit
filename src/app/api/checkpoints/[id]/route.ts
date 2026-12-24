import { getCheckpoint } from "@/lib/server/checkpoints";
import { jsonResponse, resolveOwner } from "@/lib/server/http";
import { isDatabaseConfigured, persistenceQuery } from "@/lib/server/persistence";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/checkpoints/<id>?sessionId=<id> — one checkpoint in an owned session. */
export async function GET(req: Request, ctx: Ctx) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  if (!isDatabaseConfigured) return jsonResponse(503, { mode: "offline" });
  const sessionId = new URL(req.url).searchParams.get("sessionId") ?? "";
  if (!sessionId) return jsonResponse(400, { error: "sessionId is required" });
  const { id } = await ctx.params;
  try {
    const checkpoint = await getCheckpoint(persistenceQuery, o.owner, sessionId, id);
    if (!checkpoint) return jsonResponse(404, { error: "checkpoint not found" });
    return jsonResponse(200, { mode: "postgres", checkpoint });
  } catch {
    return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  }
}
