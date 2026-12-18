import { jsonResponse, resolveOwner } from "@/lib/server/http";
import { isDatabaseConfigured, persistenceQuery } from "@/lib/server/persistence";
import { ensureMemoryTables, mapMemoryRow } from "../../../memory/store";
import { boostTasteRule } from "../../store";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  if (!isDatabaseConfigured) return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  const { id } = await ctx.params;
  try {
    const rule = await boostTasteRule(o.owner, id).catch(() => null);
    if (rule) return jsonResponse(200, { rule });
    await ensureMemoryTables();
    const result = await persistenceQuery("update memories set hits = hits + 1, updated_at = now() where id = $1 and owner_id = $2 and bucket = 'behavior_rules' and superseded_at is null returning *", [id, o.owner]);
    return result.rows[0] ? jsonResponse(200, { memory: mapMemoryRow(result.rows[0]) }) : jsonResponse(404, { error: "rule not found" });
  } catch { return jsonResponse(503, { mode: "offline", error: "database unavailable" }); }
}
