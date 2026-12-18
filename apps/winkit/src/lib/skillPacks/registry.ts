/**
 * Skill Pack registry.
 *
 * The registry is the single place new vertical packs are declared. It feeds
 * three consumers without any of them knowing about concrete packs:
 *  - the HTTP API (`/api/skill-packs`) for listing and execution;
 *  - `skillRouter` just-in-time mounting via `skillPackCandidates()`;
 *  - the catalog seed via `skillPackCatalogGroups()`.
 *
 * Packs are stored with erased generics at the boundary; `runSkillPack` is
 * re-exported here with its original generic signature so callers keep full
 * type inference while the registry itself stays homogeneous.
 */

import { describeSkillPack, runSkillPack, type PackRunOptions, type PackRunResult, type SkillPackDefinition, type SkillPackDescriptor } from "./sdk";
import { vacationPlannerPack } from "./vacationPlanner";
import { teachWinkitProcedurePack } from "./procedurePack";

/** A pack with its input/output generics erased for homogeneous storage. */
export type RegisteredSkillPack = SkillPackDefinition<object, unknown>;

const packs = new Map<string, RegisteredSkillPack>();

export function registerSkillPack<I extends object, O>(pack: SkillPackDefinition<I, O>): void {
  if (packs.has(pack.id)) throw new Error(`skill pack "${pack.id}" is already registered`);
  packs.set(pack.id, pack as unknown as RegisteredSkillPack);
}

export function unregisterSkillPack(id: string): boolean {
  return packs.delete(id);
}

export function getSkillPack(id: string): RegisteredSkillPack | null {
  return packs.get(String(id ?? "").trim()) ?? null;
}

/** Registration order is declaration order; callers that need stable UI sort alphabetize. */
export function listSkillPacks(): RegisteredSkillPack[] {
  return [...packs.values()];
}

export function skillPackDescriptors(): SkillPackDescriptor[] {
  return listSkillPacks()
    .map((pack) => describeSkillPack(pack))
    .sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
}

export function getSkillPackDescriptor(id: string): SkillPackDescriptor | null {
  const pack = getSkillPack(id);
  return pack ? describeSkillPack(pack) : null;
}

export function skillPackCategories(): string[] {
  return [...new Set(listSkillPacks().map((p) => p.category))].sort();
}

/** Catalog groups shaped like catalog.ts's Group<T> (label + items). */
export function skillPackCatalogGroups(): Array<{ label: string; items: Array<{ id: string; label: string; description: string }> }> {
  const byCategory = new Map<string, Array<{ id: string; label: string; description: string }>>();
  for (const pack of listSkillPacks()) {
    const list = byCategory.get(pack.category) ?? [];
    list.push({ id: "skillpack:" + pack.id, label: pack.name, description: pack.description });
    byCategory.set(pack.category, list);
  }
  return [...byCategory.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([label, items]) => ({ label: label.charAt(0).toUpperCase() + label.slice(1), items: items.sort((a, b) => a.label.localeCompare(b.label)) }));
}

/** JIT candidates structurally compatible with skillRouter's SkillCandidate. */
export function skillPackCandidates(): Array<{
  id: string;
  name: string;
  description: string;
  tags: string[];
  triggers: { keywords: string[]; globs: string[]; always: boolean };
  body: string;
  source: string;
}> {
  return listSkillPacks().map((pack) => ({
    id: "skillpack:" + pack.id,
    name: pack.name,
    description: pack.description,
    tags: [...pack.tags, "skill-pack", pack.category],
    triggers: {
      keywords: [...(pack.triggers?.keywords ?? [])],
      globs: [...(pack.triggers?.globs ?? [])],
      always: pack.triggers?.always === true,
    },
    body:
      `Verified Skill Pack "${pack.name}" (${pack.id}): run it through the skill-packs API. ` +
      `It executes structured stages and a refine-until-verified loop; only return an artifact when every invariant passes, ` +
      `and surface the verification telemetry (${pack.invariants.map((i) => i.badge ?? i.label).join(", ")}).`,
    source: "skill-pack",
  }));
}

/* ── the built-in vertical packs ── */

registerSkillPack(vacationPlannerPack);
registerSkillPack(teachWinkitProcedurePack);

export { runSkillPack };

/** Executes a registered pack by id; null means "unknown pack". */
export async function executeRegisteredPack(id: string, input: unknown, options: PackRunOptions = {}): Promise<PackRunResult<unknown> | null> {
  const pack = getSkillPack(id);
  return pack ? runSkillPack(pack, input, options) : null;
}

/** Extracts safe run options from an API body (never trusts extra fields). */
export function packRunOptionsFrom(body: Record<string, unknown>): { maxIterations?: number; initialArtifact?: unknown } {
  const options: { maxIterations?: number; initialArtifact?: unknown } = {};
  if (typeof body.maxIterations === "number") options.maxIterations = body.maxIterations;
  if (body.initialArtifact !== undefined) options.initialArtifact = body.initialArtifact;
  return options;
}
