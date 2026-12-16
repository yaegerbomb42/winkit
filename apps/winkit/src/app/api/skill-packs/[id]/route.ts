import { jsonResponse, readJson } from "@/lib/server/http";
import { executeRegisteredPack, getSkillPackDescriptor, packRunOptionsFrom } from "@/lib/skillPacks/registry";
import { formatErrorForLog } from "@/lib/errorInfo";

/**
 * One Verified Skill Pack.
 *
 * GET  /api/skill-packs/:id   → descriptor
 * POST /api/skill-packs/:id   → { input, maxIterations? } → run + telemetry
 */

type RouteContext = { params: Promise<{ id: string }> };

const BODY_LIMIT = 256 * 1024;

export async function GET(_req: Request, ctx: RouteContext) {
  const { id } = await ctx.params;
  const pack = getSkillPackDescriptor(id);
  if (!pack) return jsonResponse(404, { error: `unknown skill pack "${id}"` });
  return jsonResponse(200, { pack });
}

export async function POST(req: Request, ctx: RouteContext) {
  const { id } = await ctx.params;
  const body = await readJson(req, BODY_LIMIT).catch((e) => { console.warn("[b3:POST]", formatErrorForLog(e)); return null; });
  if (!body) return jsonResponse(400, { error: "invalid JSON body" });
  const result = await executeRegisteredPack(id, body.input ?? {}, packRunOptionsFrom(body));
  if (!result) return jsonResponse(404, { error: `unknown skill pack "${id}"` });
  if (result.ok) return jsonResponse(200, result);
  return jsonResponse(result.status === "invalid-input" ? 400 : 422, result);
}
