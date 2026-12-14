/**
 * Quality-Diversity (MAP-Elites) archive for agent genomes.
 *
 * The archive keeps one champion per behavioral niche on a 2D grid (pace: rigor <-> speed,
 * independence: token efficiency <-> autonomy) and a bounded pool of high-novelty "stepping
 * stones": genomes that scored lower initially but sit far from everything else, so a lineage
 * can escape a local optimum instead of converging on one champion.
 *
 * Pure and isomorphic: the API routes own on-disk persistence (`<workspace>/.winkit/genomes/`),
 * the tests drive the same functions in memory.
 */

import { genomeToAttributes } from "./agentConfigCompiler";
import { PLANE_ANCHORS } from "./attributePlane";
import {
  blendGenomes,
  cloneGenome,
  createSeedGenome,
  genomeFingerprint,
  numericTrait,
  parseGenome,
  validateGenome,
  type AgentGenome,
  type GenomeContribution,
} from "./genome";

export const ARCHIVE_VERSION = 1 as const;
export const DEFAULT_RESOLUTION = 8;
export const MIN_RESOLUTION = 2;
export const MAX_RESOLUTION = 32;
export const MAX_STEPPING_STONES = 24;
export const MAX_ARCHIVE_HISTORY = 200;
export const NOVELTY_K = 5;

/* ───────────────────────────── behavior space ───────────────────────────── */

/** Behavioral coordinates: two continuous axes plus the four attribute readings they summarize. */
export type BehaviorDescriptor = {
  /** x: rigor (0) <-> speed (1) */
  pace: number;
  /** y: token efficiency (0) <-> autonomy (1) */
  independence: number;
  speed: number;
  rigor: number;
  efficiency: number;
  autonomy: number;
};

export const ARCHIVE_AXES = [
  { id: "pace", label: "Rigor ↔ Speed", low: "Rigor", high: "Speed" },
  { id: "independence", label: "Efficiency ↔ Autonomy", low: "Efficiency", high: "Autonomy" },
] as const;

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Maps a genome's compiled attributes onto the archive's behavioral axes. */
export function describeGenomeBehavior(genome: AgentGenome): BehaviorDescriptor {
  const a = genomeToAttributes(genome);
  const speed = clamp01(a.Speed / 100);
  const rigor = clamp01(a.Rigor / 100);
  const efficiency = clamp01(a.Conciseness / 100);
  const autonomy = clamp01(a.Autonomy / 100);
  return {
    pace: clamp01((speed + (1 - rigor)) / 2),
    independence: clamp01((efficiency + autonomy) / 2),
    speed,
    rigor,
    efficiency,
    autonomy,
  };
}

export const cellIndex = (value: number, resolution: number): number => Math.min(resolution - 1, Math.floor(clamp01(value) * resolution));

export function cellKey(x: number, y: number, resolution: number): string {
  return cellIndex(x, resolution) + ":" + cellIndex(y, resolution);
}

export function cellKeyForDescriptor(descriptor: BehaviorDescriptor, resolution: number): string {
  return cellKey(descriptor.pace, descriptor.independence, resolution);
}

/* ───────────────────────────── archive shapes ───────────────────────────── */

export type ArchiveEntry = {
  genome: AgentGenome;
  /** Normalized 0..100. */
  fitness: number;
  descriptor: BehaviorDescriptor;
  cell: string;
  novelty: number;
  evaluations: number;
  steppingStone: boolean;
  metrics: Record<string, number>;
  updatedAt: string;
};

export type ArchiveEventKind = "champion" | "stepping-stone" | "rejected" | "promoted";

export type ArchiveEvent = {
  at: string;
  kind: ArchiveEventKind;
  genomeId: string;
  cell: string;
  fitness: number;
  note?: string;
};

export type ArchiveStats = { evaluations: number; champions: number; steppingStonesKept: number; rejected: number };

export type EvolutionArchive = {
  version: 1;
  resolution: number;
  /** Sparse grid: only occupied niches are stored. */
  cells: Record<string, ArchiveEntry | null>;
  steppingStones: ArchiveEntry[];
  history: ArchiveEvent[];
  stats: ArchiveStats;
};

export type CreateArchiveOptions = { resolution?: number };

export function createArchive(opts: CreateArchiveOptions = {}): EvolutionArchive {
  const resolution = opts.resolution === undefined ? DEFAULT_RESOLUTION : Math.round(clamp(opts.resolution, MIN_RESOLUTION, MAX_RESOLUTION));
  return {
    version: ARCHIVE_VERSION,
    resolution,
    cells: {},
    steppingStones: [],
    history: [],
    stats: { evaluations: 0, champions: 0, steppingStonesKept: 0, rejected: 0 },
  };
}

/** Every distinct entry in the pool: niche champions plus stepping stones. */
export function archiveEntries(archive: EvolutionArchive): ArchiveEntry[] {
  const seen = new Set<string>();
  const out: ArchiveEntry[] = [];
  for (const entry of Object.values(archive.cells)) {
    if (!entry) continue;
    const key = genomeFingerprint(entry.genome);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  for (const entry of archive.steppingStones ?? []) {
    const key = genomeFingerprint(entry.genome);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out.sort((a, b) => b.fitness - a.fitness || a.genome.id.localeCompare(b.genome.id));
}

export function archiveChampions(archive: EvolutionArchive): ArchiveEntry[] {
  return Object.values(archive.cells)
    .filter((e): e is ArchiveEntry => !!e)
    .sort((a, b) => b.fitness - a.fitness || a.genome.id.localeCompare(b.genome.id));
}

/** Finds an entry by genome id or phenotype fingerprint. */
export function findArchiveEntry(archive: EvolutionArchive, idOrFingerprint: string): ArchiveEntry | null {
  const key = String(idOrFingerprint ?? "");
  if (!key) return null;
  return archiveEntries(archive).find((e) => e.genome.id === key || genomeFingerprint(e.genome) === key) ?? null;
}

/** Mean distance to the k nearest pool entries, normalized to 0..1 (1 for an empty archive). */
export function noveltyOf(archive: EvolutionArchive, descriptor: BehaviorDescriptor, k = NOVELTY_K): number {
  const entries = archiveEntries(archive);
  if (!entries.length) return 1;
  const distances = entries
    .map((e) => Math.hypot(e.descriptor.pace - descriptor.pace, e.descriptor.independence - descriptor.independence) / Math.SQRT2)
    .sort((a, b) => a - b)
    .slice(0, Math.max(1, k));
  return clamp01(distances.reduce((s, d) => s + d, 0) / distances.length);
}

function recomputeStats(archive: EvolutionArchive): ArchiveStats {
  const champions = Object.values(archive.cells).filter((e): e is ArchiveEntry => !!e).length;
  return {
    evaluations: archive.stats?.evaluations ?? 0,
    champions,
    steppingStonesKept: archive.steppingStones.length,
    rejected: archive.stats?.rejected ?? 0,
  };
}

const pushHistory = (history: ArchiveEvent[], event: ArchiveEvent): ArchiveEvent[] => [...history, event].slice(-MAX_ARCHIVE_HISTORY);

const stoneScore = (entry: ArchiveEntry) => 0.6 * entry.novelty + 0.4 * (entry.fitness / 100);

function keepSteppingStones(stones: ArchiveEntry[], cap = MAX_STEPPING_STONES): ArchiveEntry[] {
  const seen = new Set<string>();
  const unique: ArchiveEntry[] = [];
  for (const stone of stones) {
    const key = genomeFingerprint(stone.genome);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({ ...stone, steppingStone: true });
  }
  return unique.sort((a, b) => stoneScore(b) - stoneScore(a) || a.genome.id.localeCompare(b.genome.id)).slice(0, cap);
}

/* ───────────────────────────── evaluation ───────────────────────────── */

export type EvaluationInput = {
  genome: AgentGenome;
  fitness: number;
  metrics?: Record<string, number>;
  now?: string;
  /** Minimum novelty for a non-champion to be kept as a stepping stone (default 0.3). */
  noveltyThreshold?: number;
  /** Minimum fitness for a stepping stone (default 20). */
  steppingStoneFloor?: number;
};

export type EvaluationOutcomeKind = "champion" | "stepping-stone" | "rejected";

export type EvaluationOutcome = {
  archive: EvolutionArchive;
  outcome: EvaluationOutcomeKind;
  entry: ArchiveEntry;
  replaced: ArchiveEntry | null;
};

/**
 * MAP-Elites insertion: a higher-fitness genome takes its niche; anything else is kept only when
 * it is novel enough (stepping stone). A displaced champion is preserved as a stepping stone when
 * it is still novel, so replacement never silently deletes an escape route.
 */
export function recordEvaluation(archive: EvolutionArchive, input: EvaluationInput): EvaluationOutcome {
  const validation = validateGenome(input.genome);
  if (!validation.ok) throw new Error("recordEvaluation got an invalid genome: " + validation.errors.map((e) => e.path + ": " + e.message).join("; "));
  const now = input.now ?? new Date().toISOString();
  const threshold = input.noveltyThreshold ?? 0.3;
  const floor = input.steppingStoneFloor ?? 20;
  const fitness = clamp(Number(input.fitness) || 0, 0, 100);
  const descriptor = describeGenomeBehavior(input.genome);
  const cell = cellKeyForDescriptor(descriptor, archive.resolution);
  const novelty = noveltyOf(archive, descriptor);
  const fingerprint = genomeFingerprint(input.genome);

  const previous = archive.cells[cell] ?? null;
  const sameAsPrevious = previous && genomeFingerprint(previous.genome) === fingerprint;
  const entry: ArchiveEntry = {
    genome: cloneGenome(input.genome),
    fitness,
    descriptor,
    cell,
    novelty,
    evaluations: (sameAsPrevious ? previous.evaluations : 0) + 1,
    steppingStone: false,
    metrics: Object.fromEntries(Object.entries(input.metrics ?? {}).filter(([, v]) => Number.isFinite(Number(v))).map(([k, v]) => [k.slice(0, 80), Number(v)])),
    updatedAt: now,
  };

  const next: EvolutionArchive = {
    ...archive,
    cells: { ...archive.cells },
    steppingStones: [...archive.steppingStones],
    history: [...archive.history],
    stats: { ...archive.stats },
  };
  next.stats.evaluations += 1;

  let outcome: EvaluationOutcomeKind = "rejected";
  let replaced: ArchiveEntry | null = null;

  if (!previous) {
    next.cells[cell] = entry;
    outcome = "champion";
  } else if (fitness > previous.fitness + 1e-9) {
    replaced = previous;
    next.cells[cell] = entry;
    outcome = "champion";
    // Preserve the displaced champion as a stepping stone when it is still novel enough.
    if (previous.novelty >= threshold && previous.fitness >= floor) next.steppingStones.push({ ...previous, steppingStone: true });
  } else if (sameAsPrevious) {
    next.cells[cell] = { ...previous, fitness: Math.max(previous.fitness, fitness), evaluations: entry.evaluations, updatedAt: now };
    outcome = previous.steppingStone ? "stepping-stone" : "rejected";
  }

  // A new champion supersedes any stepping stone with the same phenotype.
  next.steppingStones = next.steppingStones.filter((s) => genomeFingerprint(s.genome) !== fingerprint);

  const alreadyKept = next.steppingStones.some((s) => genomeFingerprint(s.genome) === fingerprint);
  // Compare phenotypes, not ids: two entries can share an id while differing in traits.
  const isChampion = next.cells[cell] ? genomeFingerprint(next.cells[cell]!.genome) === fingerprint : false;
  if (!isChampion && !alreadyKept && novelty >= threshold && fitness >= floor) {
    next.steppingStones.push({ ...entry, steppingStone: true });
    if (outcome === "rejected") outcome = "stepping-stone";
  }

  next.steppingStones = keepSteppingStones(next.steppingStones);
  if (outcome === "rejected") next.stats.rejected += 1;
  next.history = pushHistory(next.history, {
    at: now,
    kind: outcome,
    genomeId: entry.genome.id,
    cell,
    fitness,
    ...(replaced ? { note: "replaced " + replaced.genome.id } : {}),
  });
  next.stats = recomputeStats(next);
  const stored = next.cells[cell];
  return { archive: next, outcome, entry: stored && genomeFingerprint(stored.genome) === fingerprint ? stored : entry, replaced };
}

/** Forces a genome (usually a stepping stone) into its niche, keeping the displaced champion as a stone. */
export function promoteChampion(archive: EvolutionArchive, target: string | AgentGenome, opts: { now?: string } = {}): EvolutionArchive {
  const now = opts.now ?? new Date().toISOString();
  const key = typeof target === "string" ? target : target.id;
  const fingerprint = typeof target === "string" ? null : genomeFingerprint(target);
  const pool = archiveEntries(archive);
  const found = pool.find((e) => e.genome.id === key || (fingerprint && genomeFingerprint(e.genome) === fingerprint));
  if (!found) return archive;
  const descriptor = found.descriptor;
  const cell = cellKeyForDescriptor(descriptor, archive.resolution);
  const previous = archive.cells[cell] ?? null;
  const stones = archive.steppingStones.filter((s) => genomeFingerprint(s.genome) !== genomeFingerprint(found.genome));
  if (previous && genomeFingerprint(previous.genome) !== genomeFingerprint(found.genome) && previous.novelty >= 0.3 && previous.fitness >= 20) {
    stones.push({ ...previous, steppingStone: true });
  }
  const next: EvolutionArchive = {
    ...archive,
    cells: { ...archive.cells, [cell]: { ...found, steppingStone: false } },
    steppingStones: keepSteppingStones(stones),
    history: pushHistory(archive.history, { at: now, kind: "promoted", genomeId: found.genome.id, cell, fitness: found.fitness, ...(previous ? { note: "replaced " + previous.genome.id } : {}) }),
  };
  next.stats = recomputeStats(next);
  return next;
}

/* ───────────────────────────── parent selection ───────────────────────────── */

export type ParentSelectionOptions = {
  count?: number;
  rng?: () => number;
  noveltyWeight?: number;
  fitnessWeight?: number;
  exclude?: string[];
};

export type ParentSelection = { parents: ArchiveEntry[]; weights: Record<string, number> };

/**
 * Fitness + novelty weighted roulette over champions and stepping stones. Stepping stones carry
 * real selection probability, which is what lets a lineage jump out of a local optimum.
 */
export function selectParents(archive: EvolutionArchive, opts: ParentSelectionOptions = {}): ParentSelection {
  const excluded = new Set(opts.exclude ?? []);
  const pool = archiveEntries(archive).filter((e) => !excluded.has(e.genome.id));
  if (!pool.length) return { parents: [], weights: {} };
  const rng = opts.rng ?? Math.random;
  const noveltyWeight = clamp(opts.noveltyWeight ?? archiveEntries(archive)[0]?.genome.chromosomes.metaMutation.noveltyWeight ?? 0.4, 0, 1);
  const fitnessWeight = clamp(opts.fitnessWeight ?? 1, 0, 1);
  const count = Math.max(1, Math.min(opts.count ?? 2, pool.length));
  const remaining = [...pool].sort((a, b) => a.genome.id.localeCompare(b.genome.id));
  const parents: ArchiveEntry[] = [];
  const weights: Record<string, number> = {};
  for (let i = 0; i < count; i++) {
    const scores = remaining.map((e) => Math.pow(0.25 + e.fitness / 100, fitnessWeight) * Math.pow(0.25 + e.novelty, noveltyWeight));
    const total = scores.reduce((s, v) => s + v, 0);
    let r = rng() * total;
    let index = scores.length - 1;
    for (let j = 0; j < scores.length; j++) {
      r -= scores[j];
      if (r <= 0) {
        index = j;
        break;
      }
    }
    const chosen = remaining[index];
    parents.push(chosen);
    weights[chosen.genome.id] = total > 0 ? scores[index] / total : 0;
    remaining.splice(index, 1);
  }
  return { parents, weights };
}

/* ───────────────────────────── 2D coordinate blending ───────────────────────────── */

export type BlendPoint = { x: number; y: number };

export type BlendContributor = { id: string; name: string; weight: number; fitness: number; cell: string; distance: number; steppingStone: boolean };

export type BlendResult = { genome: AgentGenome; contributors: BlendContributor[]; point: BlendPoint };

/**
 * Blends the archive's champions around a 2D coordinate on the topographic controller. Weights are
 * Gaussian in behavioral space so nearby champions dominate; stepping stones stay eligible, which
 * keeps the frontier explorable instead of snapping to one niche.
 */
export function blendChampionsAtPoint(
  archive: EvolutionArchive,
  point: BlendPoint,
  opts: { k?: number; sigma?: number; seed?: string | number; now?: string; name?: string } = {},
): BlendResult | null {
  const entries = archiveEntries(archive);
  if (!entries.length) return null;
  const x = clamp01(point?.x ?? 0.5);
  const y = clamp01(point?.y ?? 0.5);
  const sigma = opts.sigma && opts.sigma > 0 ? opts.sigma : 0.25;
  const k = Math.max(1, Math.min(opts.k ?? 4, entries.length));
  const scored = entries
    .map((entry) => {
      const distance = Math.hypot(entry.descriptor.pace - x, entry.descriptor.independence - y);
      const kernel = Math.exp(-(distance * distance) / (2 * sigma * sigma));
      return { entry, distance, weight: kernel * (0.35 + entry.fitness / 100) * (entry.steppingStone ? 0.9 : 1) };
    })
    .sort((a, b) => b.weight - a.weight || a.entry.genome.id.localeCompare(b.entry.genome.id));
  let chosen = scored.filter((s) => s.weight > 1e-6).slice(0, k);
  if (!chosen.length) chosen = [scored[0]];
  const total = chosen.reduce((s, c) => s + c.weight, 0) || 1;
  const contributions: GenomeContribution[] = chosen.map((c) => ({ genome: c.entry.genome, weight: c.weight / total }));
  const now = opts.now;
  const genome = blendGenomes(contributions, { seed: opts.seed, now: now ? () => now : undefined, name: opts.name ?? "Topographic blend" });
  return {
    genome,
    point: { x, y },
    contributors: chosen.map((c) => ({
      id: c.entry.genome.id,
      name: c.entry.genome.name,
      weight: c.weight / total,
      fitness: c.entry.fitness,
      cell: c.entry.cell,
      distance: Math.round(c.distance * 1e4) / 1e4,
      steppingStone: c.entry.steppingStone,
    })),
  };
}

/* ───────────────────────────── seeding ───────────────────────────── */

/** Fills a fresh archive from the calibrated topographic anchors (8 niches). */
export function seedArchiveFromAnchors(opts: { now?: string; resolution?: number } = {}): EvolutionArchive {
  let archive = createArchive({ resolution: opts.resolution });
  const now = opts.now ?? new Date().toISOString();
  for (const anchor of PLANE_ANCHORS) {
    const traits: Record<string, ReturnType<typeof numericTrait>> = {};
    anchor.values.forEach((value, i) => {
      const name = ["Quality", "Throughput", "Speed", "Effort", "Creativity", "Rigor", "Conciseness", "Autonomy", "Tool Depth", "Determinism", "Context Breadth", "Verification"][i];
      traits["attr:" + name.replace(/\s+/g, "-")] = numericTrait(value, 0, 100);
    });
    const genome = createSeedGenome({ id: "seed-" + anchor.id, name: anchor.label, createdAt: now, traits });
    const a = genomeToAttributes(genome);
    const fitness = Math.round(0.3 * a.Quality + 0.3 * a.Rigor + 0.2 * a.Verification + 0.2 * a.Autonomy);
    archive = recordEvaluation(archive, { genome, fitness, now, noveltyThreshold: 0.05, steppingStoneFloor: 0 }).archive;
  }
  return archive;
}

/* ───────────────────────────── lineage ───────────────────────────── */

export type LineageNode = {
  id: string;
  name: string;
  generation: number;
  parents: string[];
  cell: string | null;
  fitness: number | null;
  steppingStone: boolean;
  inArchive: boolean;
};

export type LineageResult = { target: LineageNode; ancestors: LineageNode[]; descendants: LineageNode[]; depth: number };

const nodeFor = (entry: ArchiveEntry | undefined, genome: AgentGenome, inArchive: boolean): LineageNode => ({
  id: genome.id,
  name: genome.name,
  generation: genome.generation,
  parents: [...genome.parents],
  cell: entry?.cell ?? null,
  fitness: entry?.fitness ?? null,
  steppingStone: entry?.steppingStone ?? false,
  inArchive,
});

/**
 * Walks the parent chain upward and finds children downward. Genomes referenced by parents but
 * no longer in the archive are reported as stubs so lineage never silently loses a generation.
 */
export function lineageFor(archive: EvolutionArchive, genomeId: string, opts: { genome?: AgentGenome; limit?: number } = {}): LineageResult | null {
  const limit = Math.max(1, Math.min(opts.limit ?? 64, 256));
  const pool = archiveEntries(archive);
  const byId = new Map(pool.map((e) => [e.genome.id, e]));
  const targetEntry = byId.get(genomeId);
  const targetGenome = targetEntry?.genome ?? opts.genome;
  if (!targetGenome || targetGenome.id !== genomeId) return null;
  const target = nodeFor(targetEntry, targetGenome, !!targetEntry);

  const ancestors: LineageNode[] = [];
  const seenUp = new Set([targetGenome.id]);
  let frontier = [...targetGenome.parents];
  let depth = 0;
  while (frontier.length && ancestors.length < limit) {
    const next: string[] = [];
    for (const parentId of frontier) {
      if (seenUp.has(parentId)) continue;
      seenUp.add(parentId);
      const entry = byId.get(parentId);
      ancestors.push({
        id: parentId,
        name: entry?.genome.name ?? "(external parent)",
        generation: entry?.genome.generation ?? Math.max(0, targetGenome.generation - depth - 1),
        parents: entry ? [...entry.genome.parents] : [],
        cell: entry?.cell ?? null,
        fitness: entry?.fitness ?? null,
        steppingStone: entry?.steppingStone ?? false,
        inArchive: !!entry,
      });
      if (entry) next.push(...entry.genome.parents);
    }
    depth++;
    frontier = next;
  }

  const descendants: LineageNode[] = [];
  const seenDown = new Set([targetGenome.id]);
  let children = pool.filter((e) => e.genome.parents.includes(targetGenome.id)).map((e) => e.genome.id);
  while (children.length && descendants.length < limit) {
    const next: string[] = [];
    for (const childId of children) {
      if (seenDown.has(childId)) continue;
      seenDown.add(childId);
      const entry = byId.get(childId);
      if (!entry) continue;
      descendants.push(nodeFor(entry, entry.genome, true));
      next.push(...pool.filter((e) => e.genome.parents.includes(childId)).map((e) => e.genome.id));
    }
    children = [...new Set(next)];
  }

  return { target, ancestors, descendants, depth };
}

/* ───────────────────────────── views & persistence ───────────────────────────── */

export type ArchiveEntryView = {
  id: string;
  name: string;
  generation: number;
  parents: string[];
  cell: string;
  fitness: number;
  novelty: number;
  steppingStone: boolean;
  descriptor: BehaviorDescriptor;
  traitCount: number;
  routes: number;
  updatedAt: string;
  fingerprint: string;
  summary: string;
};

export type ArchiveSummary = {
  version: 1;
  resolution: number;
  axes: typeof ARCHIVE_AXES;
  stats: ArchiveStats;
  champions: ArchiveEntryView[];
  steppingStones: ArchiveEntryView[];
  history: ArchiveEvent[];
};

const entryView = (entry: ArchiveEntry): ArchiveEntryView => ({
  id: entry.genome.id,
  name: entry.genome.name,
  generation: entry.genome.generation,
  parents: [...entry.genome.parents],
  cell: entry.cell,
  fitness: entry.fitness,
  novelty: Math.round(entry.novelty * 1e4) / 1e4,
  steppingStone: entry.steppingStone,
  descriptor: entry.descriptor,
  traitCount: Object.keys(entry.genome.traits).length,
  routes: entry.genome.chromosomes.providerRouting.routes.length,
  updatedAt: entry.updatedAt,
  fingerprint: genomeFingerprint(entry.genome),
  summary: entry.genome.name + " · gen " + entry.genome.generation + " · fit " + entry.fitness.toFixed(1) + " · nov " + entry.novelty.toFixed(2),
});

export function archiveSummary(archive: EvolutionArchive): ArchiveSummary {
  return {
    version: ARCHIVE_VERSION,
    resolution: archive.resolution,
    axes: ARCHIVE_AXES,
    stats: recomputeStats(archive),
    champions: archiveChampions(archive).map(entryView),
    steppingStones: [...archive.steppingStones].sort((a, b) => stoneScore(b) - stoneScore(a)).map(entryView),
    history: archive.history.slice(-40),
  };
}

export function serializeArchive(archive: EvolutionArchive): string {
  return JSON.stringify(archive);
}

function sanitizeEntry(raw: unknown, resolution = DEFAULT_RESOLUTION): ArchiveEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const { genome } = parseGenome(r.genome);
  if (!genome) return null;
  const descriptor = describeGenomeBehavior(genome);
  const fitness = Number(r.fitness);
  const novelty = Number(r.novelty);
  const metrics: Record<string, number> = {};
  if (r.metrics && typeof r.metrics === "object" && !Array.isArray(r.metrics)) {
    for (const [key, value] of Object.entries(r.metrics as Record<string, unknown>)) {
      if (Number.isFinite(Number(value))) metrics[key.slice(0, 80)] = Number(value);
    }
  }
  return {
    genome,
    fitness: Number.isFinite(fitness) ? clamp(fitness, 0, 100) : 0,
    descriptor,
    cell: cellKeyForDescriptor(descriptor, resolution),
    novelty: Number.isFinite(novelty) ? clamp01(novelty) : 0,
    evaluations: Number.isInteger(r.evaluations) && (r.evaluations as number) > 0 ? (r.evaluations as number) : 1,
    steppingStone: r.steppingStone === true,
    metrics,
    updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : "1970-01-01T00:00:00.000Z",
  };
}

/** Rebuilds a trustworthy archive from stored JSON: invalid genomes are dropped, cells recomputed. */
export function deserializeArchive(raw: string | unknown): EvolutionArchive | null {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  if (obj.version !== undefined && obj.version !== ARCHIVE_VERSION) return null;
  const resolution = Math.round(clamp(Number(obj.resolution) || DEFAULT_RESOLUTION, MIN_RESOLUTION, MAX_RESOLUTION));
  const archive = createArchive({ resolution });
  const cells = obj.cells && typeof obj.cells === "object" ? (obj.cells as Record<string, unknown>) : {};
  for (const rawEntry of Object.values(cells)) {
    const entry = sanitizeEntry(rawEntry, resolution);
    if (!entry) continue;
    const current = archive.cells[entry.cell];
    if (!current || entry.fitness > current.fitness) archive.cells[entry.cell] = { ...entry, steppingStone: false };
  }
  const stones = Array.isArray(obj.steppingStones) ? obj.steppingStones : [];
  archive.steppingStones = keepSteppingStones(stones.map((s) => sanitizeEntry(s, resolution)).filter((e): e is ArchiveEntry => !!e));
  const history = Array.isArray(obj.history) ? obj.history : [];
  archive.history = history
    .filter((h): h is ArchiveEvent => !!h && typeof h === "object" && typeof (h as ArchiveEvent).genomeId === "string" && ["champion", "stepping-stone", "rejected", "promoted"].includes(String((h as ArchiveEvent).kind)))
    .map((h) => ({
      at: typeof h.at === "string" ? h.at : "1970-01-01T00:00:00.000Z",
      kind: h.kind,
      genomeId: h.genomeId,
      cell: typeof h.cell === "string" ? h.cell : "",
      fitness: Number.isFinite(Number(h.fitness)) ? Number(h.fitness) : 0,
      ...(typeof h.note === "string" ? { note: h.note.slice(0, 200) } : {}),
    }))
    .slice(-MAX_ARCHIVE_HISTORY);
  const stats = obj.stats && typeof obj.stats === "object" ? (obj.stats as Record<string, unknown>) : {};
  archive.stats = {
    evaluations: Number.isFinite(Number(stats.evaluations)) ? Math.max(0, Math.round(Number(stats.evaluations))) : archive.history.length,
    champions: Object.values(archive.cells).filter(Boolean).length,
    steppingStonesKept: archive.steppingStones.length,
    rejected: Number.isFinite(Number(stats.rejected)) ? Math.max(0, Math.round(Number(stats.rejected))) : 0,
  };
  return archive;
}
