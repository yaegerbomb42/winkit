import { jsonResponse } from "@/lib/server/http";
import { getSessionTimeline } from "@/lib/timeline";
import { gate, timelineSource } from "../_shared";

type Ctx = { params: Promise<{ sessionId: string }> };

/** GET /api/timeline/<sessionId> — frames, cumulative stats, fork lineage. */
export async function GET(req: Request, ctx: Ctx) {
  const g = await gate(req);
  if ("response" in g) return g.response;
  const { sessionId } = await ctx.params;
  try {
    const timeline = await getSessionTimeline(sessionId, timelineSource(g.owner));
    if (!timeline) return jsonResponse(404, { error: "session not found" });
    return jsonResponse(200, { mode: "postgres", ...timeline });
  } catch {
    return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  }
}
