import { getCheckpoint } from "@/lib/server/checkpoints";
import { jsonResponse, resolveOwner } from "@/lib/server/http";
import { isDatabaseConfigured, persistenceQuery } from "@/lib/server/persistence";

type Ctx = { params: Promise<{ id: string }> };

/**
 * GET /api/checkpoints/<id>/diff?sessionId=<id> — the turn's stored diff
 * summary plus the snapshot range. Per-file diffs live in the daemon's
 * shadow repo, so the browser fetches them from /workspace/diff with this
 * range; the summary here is what was recorded when the checkpoint was taken.
 */
export async function GET(req: Request, ctx: Ctx) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  if (!isDatabaseConfigured) return jsonResponse(503, { mode: "offline" });
  const sessionId = new URL(req.url).searchParams.get("sessionId") ?? "";
  if (!sessionId) return jsonResponse(400, { error: "sessionId is required" });
  const { id } = await ctx.params;
  try {
    const cp = await getCheckpoint(persistenceQuery, o.owner, sessionId, id);
    if (!cp) return jsonResponse(404, { error: "checkpoint not found" });
    return jsonResponse(200, {
      mode: "postgres",
      checkpointId: cp.id,
      range: { from: cp.preSha, to: cp.postSha },
      summary: { filesChanged: cp.filesChanged, insertions: cp.insertions, deletions: cp.deletions },
    });
  } catch {
    return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  }
}
