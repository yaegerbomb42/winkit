import { detectDevPorts } from "@/lib/preview";
import { jsonResponse, resolveOwner } from "@/lib/server/http";
import { listeningPorts, scopedWorkspaceId } from "../_vm";

/**
 * GET /api/preview/ports?workspaceId=<id>
 * Dev-server ports currently LISTENing inside the caller's workspace VM.
 * Same auth/session rules as neighboring API routes (resolveOwner); the
 * workspace id is owner-scoped before it ever names a container.
 */
export async function GET(req: Request) {
  const owner = await resolveOwner(req);
  if ("response" in owner) return owner.response;
  const url = new URL(req.url);
  const scoped = scopedWorkspaceId(url.searchParams.get("workspaceId") || "default", owner.user?.id ?? null);
  if (!scoped) return jsonResponse(400, { error: "invalid workspace id" });
  const { ports, error } = await listeningPorts(scoped);
  if (error) return jsonResponse(200, { ports: [], unavailable: error });
  return jsonResponse(200, { ports: detectDevPorts(ports) });
}
