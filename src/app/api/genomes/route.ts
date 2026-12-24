import {
  archiveEntries,
  archiveSummary,
  promoteChampion,
  recordEvaluation,
  seedArchiveFromAnchors,
  type EvolutionArchive,
} from "@/lib/evolutionArchive";
import { parseGenome, type AgentGenome } from "@/lib/genome";
import { jsonResponse, readJson, resolveOwner, workspaceNamespaceBlocked } from "@/lib/server/http";
import { loadArchive, safeWorkspaceId, updateArchive } from "./store";

/**
 * Genome archive API.
 *   GET  /api/genomes?workspaceId=…            archive summary (champions, stepping stones, history)
 *   POST { action: "record" | "promote" | "seed", … }
 * The archive lives at <workspace>/.winkit/genomes/archive.json.
 */

export async function GET(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const workspaceId = safeWorkspaceId(new URL(req.url).searchParams.get("workspaceId"));
  const blocked = workspaceNamespaceBlocked(o.user, workspaceId);
  if (blocked) return blocked;
  const archive = loadArchive(workspaceId);
  return jsonResponse(200, { workspaceId, archive: archiveSummary(archive) });
}

export async function POST(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const body = await readJson(req, 512 * 1024).catch(() => null);
  if (!body) return jsonResponse(400, { error: "invalid JSON body" });
  const workspaceId = safeWorkspaceId(body.workspaceId);
  const blocked = workspaceNamespaceBlocked(o.user, workspaceId);
  if (blocked) return blocked;
  const now = new Date().toISOString();

  if (body.action === "seed") {
    type SeedResult = { seeded: boolean; reason?: string; archive?: ReturnType<typeof archiveSummary> };
    const result = await updateArchive<SeedResult>(workspaceId, (archive): { archive: EvolutionArchive; result: SeedResult } => {
      if (archiveEntries(archive).length && body.force !== true) {
        return { archive, result: { seeded: false, reason: "archive already has entries (pass force: true to reseed)" } };
      }
      const seeded = seedArchiveFromAnchors({ now, resolution: archive.resolution });
      return { archive: seeded, result: { seeded: true, archive: archiveSummary(seeded) } };
    });
    return jsonResponse(200, { ok: true, workspaceId, ...result });
  }

  if (body.action === "record") {
    const { genome, validation } = parseGenome(body.genome);
    if (!genome) return jsonResponse(422, { error: "invalid genome", validation });
    const fitness = Number(body.fitness);
    if (!Number.isFinite(fitness)) return jsonResponse(400, { error: "fitness must be a finite number (0..100)" });
    const metrics = body.metrics && typeof body.metrics === "object" && !Array.isArray(body.metrics) ? (body.metrics as Record<string, number>) : {};
    const noveltyThreshold = Number(body.noveltyThreshold);
    const steppingStoneFloor = Number(body.steppingStoneFloor);
    const result = await updateArchive(workspaceId, (archive) => {
      const outcome = recordEvaluation(archive, {
        genome,
        fitness,
        metrics,
        now,
        ...(Number.isFinite(noveltyThreshold) ? { noveltyThreshold } : {}),
        ...(Number.isFinite(steppingStoneFloor) ? { steppingStoneFloor } : {}),
      });
      return {
        archive: outcome.archive,
        result: {
          outcome: outcome.outcome,
          genomeId: outcome.entry.genome.id,
          cell: outcome.entry.cell,
          fitness: outcome.entry.fitness,
          novelty: outcome.entry.novelty,
          replaced: outcome.replaced?.genome.id ?? null,
          archive: archiveSummary(outcome.archive),
        },
      };
    });
    return jsonResponse(200, { ok: true, workspaceId, ...result });
  }

  if (body.action === "promote") {
    let target: string | AgentGenome;
    if (typeof body.genomeId === "string") target = body.genomeId;
    else {
      const parsed = parseGenome(body.genome);
      if (!parsed.genome) return jsonResponse(422, { error: "genomeId or a valid genome is required", validation: parsed.validation });
      target = parsed.genome;
    }
    const result = await updateArchive(workspaceId, (archive) => {
      const promoted = promoteChampion(archive, target, { now });
      return { archive: promoted, result: { promoted: promoted !== archive, archive: archiveSummary(promoted) } };
    });
    return jsonResponse(200, { ok: true, workspaceId, ...result });
  }

  return jsonResponse(400, { error: "unknown action; expected record, promote or seed" });
}
