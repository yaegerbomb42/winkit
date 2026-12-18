import { compileGenomeToRuntimeConfig } from "@/lib/agentConfigCompiler";
import { blendChampionsAtPoint, findArchiveEntry, type BlendContributor } from "@/lib/evolutionArchive";
import { parseGenome, type AgentGenome } from "@/lib/genome";
import { jsonResponse, readJson, resolveOwner, workspaceNamespaceBlocked } from "@/lib/server/http";
import { loadActive, loadArchive, safeWorkspaceId, saveActive } from "../store";

/**
 * POST /api/genomes/activate
 * { workspaceId, sessionId?, genomeId? | genome? | point?: {x,y} }
 * Compiles a genome (or the blend of top archive champions at a 2D coordinate) into the active
 * runtime plan and records it for the session.
 * GET /api/genomes/activate?workspaceId=…&sessionId=… returns the last activated plan.
 */

export async function GET(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const url = new URL(req.url);
  const workspaceId = safeWorkspaceId(url.searchParams.get("workspaceId"));
  const blocked = workspaceNamespaceBlocked(o.user, workspaceId);
  if (blocked) return blocked;
  const sessionId = url.searchParams.get("sessionId");
  const active = loadActive(workspaceId);
  const record = sessionId ? active[sessionId] : active.latest;
  if (!record) return jsonResponse(404, { error: "no genome activated yet", workspaceId });
  return jsonResponse(200, { workspaceId, record });
}

export async function POST(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const body = await readJson(req, 256 * 1024).catch(() => null);
  if (!body) return jsonResponse(400, { error: "invalid JSON body" });
  const workspaceId = safeWorkspaceId(body.workspaceId);
  const blocked = workspaceNamespaceBlocked(o.user, workspaceId);
  if (blocked) return blocked;
  const archive = loadArchive(workspaceId);
  const now = new Date().toISOString();

  let genome: AgentGenome | null = null;
  let source: "genome" | "blend" = "genome";
  let contributors: BlendContributor[] | undefined;

  const point = body.point && typeof body.point === "object" && !Array.isArray(body.point) ? (body.point as { x?: unknown; y?: unknown }) : null;
  if (point && Number.isFinite(Number(point.x)) && Number.isFinite(Number(point.y))) {
    const blend = blendChampionsAtPoint(archive, { x: Number(point.x), y: Number(point.y) }, { now, name: "Topographic blend" });
    if (!blend) return jsonResponse(404, { error: "archive is empty; seed or record a genome first" });
    genome = blend.genome;
    source = "blend";
    contributors = blend.contributors;
  } else if (body.genome) {
    const parsed = parseGenome(body.genome);
    if (!parsed.genome) return jsonResponse(422, { error: "invalid genome", validation: parsed.validation });
    genome = parsed.genome;
  } else if (typeof body.genomeId === "string") {
    const entry = findArchiveEntry(archive, body.genomeId);
    if (!entry) return jsonResponse(404, { error: "genome not found in archive", genomeId: body.genomeId });
    genome = entry.genome;
  }
  if (!genome) return jsonResponse(400, { error: "pass genomeId, genome or point" });

  const plan = compileGenomeToRuntimeConfig(genome);
  const sessionId = typeof body.sessionId === "string" && body.sessionId.trim() ? body.sessionId.trim().slice(0, 120) : null;
  const record = await saveActive(workspaceId, {
    sessionId,
    genomeId: genome.id,
    genomeName: genome.name,
    fingerprint: plan.genome.fingerprint,
    source,
    ...(contributors ? { contributors } : {}),
    activatedAt: now,
    planFingerprint: plan.fingerprint,
    runtimeConfig: plan,
  });
  return jsonResponse(200, {
    ok: true,
    workspaceId,
    genomeId: genome.id,
    genomeName: genome.name,
    source,
    ...(contributors ? { contributors } : {}),
    sessionId: record.sessionId,
    plan,
  });
}
