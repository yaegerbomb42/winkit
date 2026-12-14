import { previewHistoricalState } from "@/lib/checkpointFork";
import { jsonResponse } from "@/lib/server/http";
import { buildFrames } from "@/lib/timeline";
import { gate, loadTimelineBundle } from "../../_shared";

type Ctx = { params: Promise<{ sessionId: string }> };

/** GET /api/timeline/<sessionId>/preview?step=N — non-destructive historical state. */
export async function GET(req: Request, ctx: Ctx) {
  const g = await gate(req);
  if ("response" in g) return g.response;
  const step = Number(new URL(req.url).searchParams.get("step"));
  if (!Number.isInteger(step) || step < 0) return jsonResponse(400, { error: "step index is required" });
  const { sessionId } = await ctx.params;
  try {
    const bundle = await loadTimelineBundle(g.owner, sessionId);
    if (!bundle) return jsonResponse(404, { error: "session not found" });
    const preview = await previewHistoricalState(buildFrames(bundle.runs, bundle.events), step);
    if (!preview) return jsonResponse(404, { error: "step not found" });
    return jsonResponse(200, { mode: "postgres", sessionId, preview });
  } catch {
    return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  }
}
