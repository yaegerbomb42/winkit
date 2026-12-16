import { deleteSession, getSession, isDatabaseConfigured, updateSession } from "@/lib/server/persistence";
import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";


type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, ctx: Ctx) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  if (!isDatabaseConfigured) return jsonResponse(503, { mode: "offline" });
  const { id } = await ctx.params;
  try {
    const data = await getSession(o.owner, id);
    if (!data) return jsonResponse(404, { error: "session not found" });
    return jsonResponse(200, { mode: "postgres", ...data });
  } catch {
    return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  }
}

export async function PATCH(req: Request, ctx: Ctx) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  if (!isDatabaseConfigured) return jsonResponse(503, { mode: "offline" });
  const { id } = await ctx.params;
  const body = await readJson(req, 64 * 1024).catch(() => ({}) as Record<string, unknown>);
  try {
    const session = await updateSession(o.owner, id, {
      title: typeof body.title === "string" ? body.title.slice(0, 200) : undefined,
      claudeSessionId: body.claudeSessionId === undefined ? undefined : body.claudeSessionId === null ? null : String(body.claudeSessionId),
      providerProfileId: body.providerProfileId === undefined ? undefined : body.providerProfileId === null ? null : String(body.providerProfileId),
      archived: typeof body.archived === "boolean" ? body.archived : undefined,
      pinned: typeof body.pinned === "boolean" ? body.pinned : undefined,
    });
    if (!session) return jsonResponse(404, { error: "session not found" });
    return jsonResponse(200, { session });
  } catch {
    return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  }
}

/** DELETE /api/sessions/<id> — removes the session and its runs, events, contexts and checkpoints. */
export async function DELETE(req: Request, ctx: Ctx) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  if (!isDatabaseConfigured) return jsonResponse(503, { mode: "offline" });
  const { id } = await ctx.params;
  try {
    const deleted = await deleteSession(o.owner, id);
    if (!deleted) return jsonResponse(404, { error: "session not found" });
    return jsonResponse(200, { deleted: true, id });
  } catch {
    return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  }
}
