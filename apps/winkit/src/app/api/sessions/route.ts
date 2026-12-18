import { createSession, isDatabaseConfigured, listSessions, searchSessions } from "@/lib/server/persistence";
import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";


const offline = () => jsonResponse(503, { mode: "offline", error: "DATABASE_URL is not configured; using local storage" });

export async function GET(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  if (!isDatabaseConfigured) return offline();
  const url = new URL(req.url);
  const query = (url.searchParams.get("q") ?? "").trim();
  const includeArchived = url.searchParams.get("includeArchived") === "1";
  try {
    const sessions = query ? await searchSessions(o.owner, query) : await listSessions(o.owner, 100, { includeArchived });
    return jsonResponse(200, { mode: "postgres", sessions });
  } catch {
    return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  }
}

export async function POST(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  if (!isDatabaseConfigured) return offline();
  const body = await readJson(req, 64 * 1024).catch(() => ({}) as Record<string, unknown>);
  try {
    const session = await createSession(o.owner, {
      id: typeof body.id === "string" ? body.id : undefined,
      title: typeof body.title === "string" ? body.title : undefined,
      workspaceId: typeof body.workspaceId === "string" ? body.workspaceId : undefined,
      providerProfileId: typeof body.providerProfileId === "string" ? body.providerProfileId : null,
      // Fork lineage: only persisted when the named parent belongs to this owner
      // (validated server-side); anything else is dropped.
      parentSessionId: typeof body.parentSessionId === "string" && body.parentSessionId ? body.parentSessionId : undefined,
      forkedFromStep: typeof body.forkedFromStep === "number" && Number.isInteger(body.forkedFromStep) && body.forkedFromStep >= 0 ? body.forkedFromStep : undefined,
    });
    if (!session) return jsonResponse(409, { error: "session id belongs to another owner" });
    return jsonResponse(201, { session });
  } catch {
    return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  }
}
