import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";
import { deleteTasteRule, isDatabaseConfigured, updateTasteRule } from "../store";
import { deleteMemory, ensureMemoryTables, updateMemory } from "../../memory/store";
import { persistenceQuery } from "@/lib/server/persistence";

/**
 * Legacy fallback: pre-Compass taste rules are behavior_rules memories.
 * Core taste_rules ids resolve first; legacy ids keep working through the
 * memory store so old panels/clients never 404 on their own rules.
 */
async function isLegacyRule(owner: string, id: string) {
  await ensureMemoryTables();
  const result = await persistenceQuery(
    "select id from memories where id = $1 and owner_id = $2 and bucket = 'behavior_rules' and superseded_at is null",
    [id, owner],
  );
  return !!result.rows[0];
}

type Ctx = { params: Promise<{ id: string }> };

const offline = () => jsonResponse(503, { mode: "offline", error: "DATABASE_URL is not configured; using local storage" });

/** PATCH /api/taste/<id> — pin/unpin, edit, or boost an owned taste rule. */
export async function PATCH(req: Request, ctx: Ctx) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  if (!isDatabaseConfigured) return offline();
  const { id } = await ctx.params;
  const body = await readJson(req, 64 * 1024).catch(() => ({}) as Record<string, unknown>);
  if (body.text !== undefined && typeof body.text !== "string") return jsonResponse(400, { error: "text must be a string" });
  if (body.pinned !== undefined && typeof body.pinned !== "boolean") return jsonResponse(400, { error: "pinned must be a boolean" });
  if (body.boost !== undefined && !Number.isFinite(Number(body.boost))) return jsonResponse(400, { error: "boost must be a number" });
  if (body.text === undefined && body.pinned === undefined && body.boost === undefined) return jsonResponse(400, { error: "nothing to update" });
  try {
    const rule = await updateTasteRule(o.owner, id, {
      text: typeof body.text === "string" ? body.text : undefined,
      pinned: typeof body.pinned === "boolean" ? body.pinned : undefined,
      boost: body.boost !== undefined ? Number(body.boost) : undefined,
    });
    if (rule) return jsonResponse(200, { mode: "postgres", rule });
    if (await isLegacyRule(o.owner, id)) {
      const memory = await updateMemory(o.owner, id, {
        text: typeof body.text === "string" ? body.text : undefined,
        pinned: typeof body.pinned === "boolean" ? body.pinned : undefined,
      });
      if (memory) return jsonResponse(200, { mode: "postgres", memory });
    }
    return jsonResponse(404, { error: "taste rule not found" });
  } catch {
    return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  }
}

/** DELETE /api/taste/<id> — forget an owned taste rule. */
export async function DELETE(req: Request, ctx: Ctx) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  if (!isDatabaseConfigured) return offline();
  const { id } = await ctx.params;
  try {
    const deleted = (await deleteTasteRule(o.owner, id)) || ((await isLegacyRule(o.owner, id)) && (await deleteMemory(o.owner, id)));
    if (!deleted) return jsonResponse(404, { error: "taste rule not found" });
    return jsonResponse(200, { deleted: true, id });
  } catch {
    return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  }
}
