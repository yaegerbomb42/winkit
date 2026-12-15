import { jsonResponse } from "@/lib/server/http";
import { exportReplayTrace } from "@/lib/timeline";
import { gate, timelineSource } from "../../_shared";

type Ctx = { params: Promise<{ sessionId: string }> };

/** GET /api/timeline/<sessionId>/export?format=json|md — redacted replay trace download. */
export async function GET(req: Request, ctx: Ctx) {
  const g = await gate(req);
  if ("response" in g) return g.response;
  const format = new URL(req.url).searchParams.get("format") === "md" ? "markdown" : "json";
  const { sessionId } = await ctx.params;
  try {
    const out = await exportReplayTrace(sessionId, timelineSource(g.owner), { format });
    if (!out) return jsonResponse(404, { error: "session not found" });
    const ext = format === "markdown" ? "md" : "json";
    return new Response(out.body, {
      status: 200,
      headers: {
        "content-type": out.contentType,
        "cache-control": "no-store",
        "content-disposition": `attachment; filename="winkit-replay-${sessionId}.${ext}"`,
      },
    });
  } catch {
    return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  }
}
