import { jsonResponse } from "@/lib/server/http";
import { computeStepDiff } from "@/lib/timeline";
import { gate, timelineSource } from "../../_shared";

type Ctx = { params: Promise<{ sessionId: string }> };

/**
 * GET /api/timeline/<sessionId>/diff?from=A&to=B — structured diff between two
 * steps. Shadow-git snapshots live in the daemon, so (like /api/checkpoints
 * diff) the response carries the authorized snapshot range + recorded summary
 * and `daemonDiffPath` for the browser to fetch per-file hunks from the daemon.
 */
export async function GET(req: Request, ctx: Ctx) {
  const g = await gate(req);
  if ("response" in g) return g.response;
  const url = new URL(req.url);
  const from = Number(url.searchParams.get("from"));
  const to = Number(url.searchParams.get("to"));
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0) {
    return jsonResponse(400, { error: "from and to step indexes are required" });
  }
  const { sessionId } = await ctx.params;
  try {
    const diff = await computeStepDiff(sessionId, from, to, timelineSource(g.owner));
    if (!diff) return jsonResponse(404, { error: "session or step not found" });
    return jsonResponse(200, { mode: "postgres", sessionId, diff });
  } catch {
    return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  }
}
