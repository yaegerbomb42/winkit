import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";
import { executeRegisteredPack, packRunOptionsFrom, skillPackDescriptors } from "@/lib/skillPacks/registry";

/**
 * Verified Skill Pack collection.
 *
 * GET  /api/skill-packs            → descriptors (schema, stages, invariants)
 * POST /api/skill-packs            → { packId, input, maxIterations? } → run + telemetry
 *
 * Execution is pure compute: no credentials, no storage, no provider calls.
 */

const BODY_LIMIT = 256 * 1024;

export async function GET(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const url = new URL(req.url);
  const category = url.searchParams.get("category");
  const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
  const all = skillPackDescriptors();
  let packs = all;
  if (category) packs = packs.filter((p) => p.category === category);
  if (q) packs = packs.filter((p) => `${p.id} ${p.name} ${p.description} ${p.tags.join(" ")}`.toLowerCase().includes(q));
  return jsonResponse(200, { packs, categories: [...new Set(all.map((p) => p.category))] });
}

export async function POST(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const body = await readJson(req, BODY_LIMIT).catch(() => null);
  if (!body) return jsonResponse(400, { error: "invalid JSON body" });
  const packId = typeof body.packId === "string" ? body.packId.trim() : "";
  if (!packId) return jsonResponse(400, { error: "packId is required" });
  const result = await executeRegisteredPack(packId, body.input ?? {}, packRunOptionsFrom(body));
  if (!result) return jsonResponse(404, { error: `unknown skill pack "${packId}"` });
  if (result.ok) return jsonResponse(200, result);
  return jsonResponse(result.status === "invalid-input" ? 400 : 422, result);
}
