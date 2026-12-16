import { lineageFor } from "@/lib/evolutionArchive";
import { jsonResponse, resolveOwner } from "@/lib/server/http";
import { loadArchive, safeWorkspaceId } from "../store";
import { formatErrorForLog } from "@/lib/errorInfo";

/** GET /api/genomes/:id?workspaceId=… — one genome's lineage: ancestors, descendants and depth. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const { id } = await params;
  const workspaceId = safeWorkspaceId(new URL(req.url).searchParams.get("workspaceId"));
  const archive = loadArchive(workspaceId);
  let genomeId = id;
  try {
    genomeId = decodeURIComponent(id);
  } catch (e) {
    console.warn("[b3:GET]", formatErrorForLog(e));
    /* malformed escape: use the raw segment */
  }
  const lineage = lineageFor(archive, genomeId);
  if (!lineage) return jsonResponse(404, { error: "genome not found in archive", genomeId: id });
  return jsonResponse(200, { workspaceId, lineage });
}
