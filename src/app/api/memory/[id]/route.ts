import { isMemoryBucket } from "@/lib/memory";
import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";
import { deleteMemory, isDatabaseConfigured, updateMemory } from "../store";

type Ctx = { params: Promise<{ id: string }> };

const offline = () => jsonResponse(503, { mode: "offline", error: "DATABASE_URL is not configured; using local storage" });

/** PATCH /api/memory/<id> — edit text/bucket or pin/unpin an owned memory. */
export async function PATCH(req: Request, ctx: Ctx) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  if (!isDatabaseConfigured) return offline();
  const { id } = await ctx.params;
  const body = await readJson(req, 64 * 1024).catch(() => ({}) as Record<string, unknown>);
  if (body.text !== undefined && typeof body.text !== "string") return jsonResponse(400, { error: "text must be a string" });
  if (body.bucket !== undefined && !isMemoryBucket(body.bucket)) return jsonResponse(400, { error: "unknown bucket" });
  if (body.pinned !== undefined && typeof body.pinned !== "boolean") return jsonResponse(400, { error: "pinned must be a boolean" });
  if (body.text === undefined && body.bucket === undefined && body.pinned === undefined) return jsonResponse(400, { error: "nothing to update" });
  try {
    const memory = await updateMemory(o.owner, id, {
      text: typeof body.text === "string" ? body.text : undefined,
      bucket: isMemoryBucket(body.bucket) ? body.bucket : undefined,
      pinned: typeof body.pinned === "boolean" ? body.pinned : undefined,
    });
    if (!memory) return jsonResponse(404, { error: "memory not found" });
    return jsonResponse(200, { mode: "postgres", memory });
  } catch (e) {
    if ((e as { code?: string }).code === "23505") return jsonResponse(409, { error: "duplicate memory" });
    return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  }
}

/** DELETE /api/memory/<id> — forget an owned memory. */
export async function DELETE(req: Request, ctx: Ctx) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  if (!isDatabaseConfigured) return offline();
  const { id } = await ctx.params;
  try {
    const deleted = await deleteMemory(o.owner, id);
    if (!deleted) return jsonResponse(404, { error: "memory not found" });
    return jsonResponse(200, { deleted: true, id });
  } catch {
    return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  }
}
