import { forkRestoreInstruction } from "@/lib/checkpointFork";
import { jsonResponse } from "@/lib/server/http";
import { persistenceQuery } from "@/lib/server/persistence";
import { gate, loadTimelineBundle } from "../../../_shared";

type Ctx = { params: Promise<{ sessionId: string }> };

/**
 * POST /api/timeline/<sessionId>/fork/restore
 *
 * Re-authorizes the workspace restore for an already-created fork child. The
 * target sha, child workspace and parent workspace all come from the
 * server-side record (the persisted fork marker + session rows) — never from
 * the caller. The response is the instruction for the daemon's
 * POST /workspace/fork-restore, which materializes the parent checkpoint into
 * the child's own workspace; the parent workspace is only ever read.
 */
export async function POST(req: Request, ctx: Ctx) {
  const g = await gate(req);
  if ("response" in g) return g.response;
  const { sessionId } = await ctx.params;
  try {
    const bundle = await loadTimelineBundle(g.owner, sessionId);
    if (!bundle) return jsonResponse(404, { error: "session not found" });
    const record = (bundle.forks ?? []).find((f) => f.sessionId === sessionId);
    if (!record || !record.parentSessionId) return jsonResponse(409, { error: "session is not a fork" });
    const parent = await persistenceQuery(
      "select workspace_id from sessions where id = $1 and owner_id = $2",
      [record.parentSessionId, g.owner],
    );
    const parentRow = parent.rows[0] as Record<string, unknown> | undefined;
    if (!parentRow) return jsonResponse(404, { error: "parent session not found" });
    const instruction = forkRestoreInstruction({
      targetSha: record.targetSha,
      workspaceId: bundle.sessionRow.workspaceId,
      parentWorkspaceId: String(parentRow.workspace_id ?? "default"),
    });
    if (!instruction) return jsonResponse(200, { mode: "postgres", restore: { status: "no-checkpoint" } });
    return jsonResponse(200, { mode: "postgres", restore: { status: "pending-daemon", ...instruction } });
  } catch {
    return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  }
}