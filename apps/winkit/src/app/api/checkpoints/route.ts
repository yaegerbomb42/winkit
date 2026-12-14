import { listCheckpoints } from "@/lib/server/checkpoints";
import { jsonResponse, resolveOwner } from "@/lib/server/http";
import { isDatabaseConfigured, persistenceQuery } from "@/lib/server/persistence";

const offline = () => jsonResponse(503, { mode: "offline", error: "DATABASE_URL is not configured; using local storage" });

/** GET /api/checkpoints?sessionId=<id>[&runId=<id>] — turn checkpoints for an owned session. */
export async function GET(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  if (!isDatabaseConfigured) return offline();
  const url = new URL(req.url);
  const sessionId = url.searchParams.get("sessionId") ?? "";
  const runId = url.searchParams.get("runId");
  if (!sessionId) return jsonResponse(400, { error: "sessionId is required" });
  try {
    const checkpoints = await listCheckpoints(persistenceQuery, o.owner, sessionId, runId);
    if (!checkpoints) return jsonResponse(404, { error: "session not found" });
    return jsonResponse(200, { mode: "postgres", sessionId, checkpoints });
  } catch {
    return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  }
}
