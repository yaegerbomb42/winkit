import { archiveSummary, findArchiveEntry, recordEvaluation, type ArchiveEntry } from "@/lib/evolutionArchive";
import { crossoverGenomes, diffGenomes, mutateGenome, parseGenome, validateGenome, type AgentGenome, type GenomeAllele } from "@/lib/genome";
import { jsonResponse, readJson, resolveOwner, workspaceNamespaceBlocked } from "@/lib/server/http";
import { loadArchive, safeWorkspaceId, updateArchive } from "../store";

/**
 * POST /api/genomes/mutate
 * { mode: "mutate" | "crossover", genomeId? | genome?, partnerId? | partner?, seed?, rate?,
 *   llmTraits?, persist?, fitness? }
 * Produces a child genome, returns its diff against the first parent, and (optionally) records it.
 */

function resolveGenome(archive: ReturnType<typeof loadArchive>, id: unknown, raw: unknown): AgentGenome | null {
  if (raw !== undefined && raw !== null) return parseGenome(raw).genome;
  if (typeof id === "string" && id.trim()) return findArchiveEntry(archive, id.trim())?.genome ?? null;
  return null;
}

export async function POST(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const body = await readJson(req, 512 * 1024).catch(() => null);
  if (!body) return jsonResponse(400, { error: "invalid JSON body" });
  const workspaceId = safeWorkspaceId(body.workspaceId);
  const blocked = workspaceNamespaceBlocked(o.user, workspaceId);
  if (blocked) return blocked;
  const archive = loadArchive(workspaceId);
  const parent = resolveGenome(archive, body.genomeId, body.genome);
  if (!parent) return jsonResponse(404, { error: "parent genome not found (pass genomeId or a valid genome)" });
  const mode = body.mode === "crossover" ? "crossover" : "mutate";
  const seed = typeof body.seed === "string" || typeof body.seed === "number" ? body.seed : undefined;
  const now = new Date().toISOString();

  let child: AgentGenome;
  let secondParent: ArchiveEntry | null = null;
  if (mode === "crossover") {
    const partner = resolveGenome(archive, body.partnerId, body.partner);
    if (!partner) return jsonResponse(404, { error: "crossover needs a partner genome (partnerId or partner)" });
    secondParent = findArchiveEntry(archive, partner.id);
    child = crossoverGenomes(parent, partner, { seed, now: () => now });
  } else {
    const rate = Number(body.rate);
    const llmTraits: Record<string, GenomeAllele> = {};
    if (body.llmTraits && typeof body.llmTraits === "object" && !Array.isArray(body.llmTraits)) {
      for (const [key, allele] of Object.entries(body.llmTraits as Record<string, GenomeAllele>)) llmTraits[key] = allele;
    }
    child = mutateGenome(parent, {
      seed,
      ...(Number.isFinite(rate) ? { rate: Math.min(1, Math.max(0, rate)) } : {}),
      ...(Object.keys(llmTraits).length ? { llmTraits } : {}),
      now: () => now,
    });
  }

  const validation = validateGenome(child);
  const diff = diffGenomes(parent, child);
  let persisted: { outcome: string; archive: ReturnType<typeof archiveSummary> } | null = null;
  const fitness = Number(body.fitness);
  if (body.persist === true && Number.isFinite(fitness)) {
    persisted = await updateArchive(workspaceId, (current) => {
      const outcome = recordEvaluation(current, { genome: child, fitness, now });
      return { archive: outcome.archive, result: { outcome: outcome.outcome, archive: archiveSummary(outcome.archive) } };
    });
  }
  return jsonResponse(200, {
    ok: validation.ok,
    workspaceId,
    mode,
    child,
    validation,
    diff,
    lineage: { parents: child.parents, generation: child.generation },
    secondParent: secondParent?.genome.id ?? null,
    persisted,
  });
}
