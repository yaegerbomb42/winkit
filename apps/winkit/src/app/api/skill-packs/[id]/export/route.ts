import { jsonResponse, readJson } from "@/lib/server/http";
import { getSkillPack, packRunOptionsFrom, runSkillPack } from "@/lib/skillPacks/registry";
import { artifactFilename, exportArtifact, type PackExportFormat } from "@/lib/skillPacks/sdk";
import { formatErrorForLog } from "@/lib/errorInfo";

/**
 * POST /api/skill-packs/:id/export
 * Body: { input, format?: "markdown" | "json", maxIterations? }
 *
 * Re-runs the pack and refuses to export anything that did not pass the
 * invariant gate: a failed plan is returned as telemetry (422), never as a
 * downloadable itinerary.
 */

type RouteContext = { params: Promise<{ id: string }> };

const BODY_LIMIT = 256 * 1024;

export async function POST(req: Request, ctx: RouteContext) {
  const { id } = await ctx.params;
  const pack = getSkillPack(id);
  if (!pack) return jsonResponse(404, { error: `unknown skill pack "${id}"` });
  const body = await readJson(req, BODY_LIMIT).catch((e) => { console.warn("[b3:POST]", formatErrorForLog(e)); return null; });
  if (!body) return jsonResponse(400, { error: "invalid JSON body" });
  const format: PackExportFormat = body.format === "json" ? "json" : "markdown";
  const now = Date.now();
  const result = await runSkillPack(pack, body.input ?? {}, { ...packRunOptionsFrom(body), now: () => now });
  if (!result.ok || !result.artifact) {
    return jsonResponse(422, { error: "artifact did not pass verification; refusing to export", result });
  }
  const meta = { packId: pack.id, packName: pack.name, version: pack.version, exportedAt: new Date(now).toISOString() };
  const text = exportArtifact(pack, result.artifact, format, meta);
  return new Response(text, {
    status: 200,
    headers: {
      "content-type": format === "markdown" ? "text/markdown; charset=utf-8" : "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="${artifactFilename(pack.id, format, now)}"`,
      "cache-control": "no-store",
      "x-winkit-verified": "true",
      "x-winkit-pack": pack.id,
      "x-winkit-iterations": String(result.verification.iterations),
    },
  });
}
