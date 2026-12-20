import fs from "node:fs";
import path from "node:path";
import { workspaceMountDir } from "@/lib/catalog-security";
import { createArchive, deserializeArchive, serializeArchive, type EvolutionArchive } from "@/lib/evolutionArchive";
import type { GenomeRuntimePlan } from "@/lib/agentConfigCompiler";

/**
 * Local persistence for the genome archive: <workspace>/.winkit/genomes/archive.json plus
 * active.json (the last activated runtime plan per session). Writes are atomic (tmp + rename)
 * and serialized per workspace so two route handlers can never clobber each other.
 */

const WORKSPACE_ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;

export function safeWorkspaceId(id: unknown): string {
  return typeof id === "string" && WORKSPACE_ID_RE.test(id) ? id : "default";
}

export function genomesDir(workspaceId: string, home?: string): string {
  return path.join(workspaceMountDir(safeWorkspaceId(workspaceId), home), ".winkit", "genomes");
}

export const archivePath = (workspaceId: string, home?: string) => path.join(genomesDir(workspaceId, home), "archive.json");
export const activePath = (workspaceId: string, home?: string) => path.join(genomesDir(workspaceId, home), "active.json");

function readJsonFile(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid + "-" + Math.random().toString(36).slice(2, 8);
  try {
    fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o644 });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (cleanup) {
      if ((cleanup as NodeJS.ErrnoException)?.code !== "ENOENT") {
        console.error("winkit: could not remove temp file " + tmp + ":", cleanup);
      }
    }
    throw e;
  }
}

export function loadArchive(workspaceId: string, home?: string): EvolutionArchive {
  return deserializeArchive(readJsonFile(archivePath(workspaceId, home))) ?? createArchive();
}

export function saveArchive(workspaceId: string, archive: EvolutionArchive, home?: string): EvolutionArchive {
  writeJsonAtomic(archivePath(workspaceId, home), JSON.parse(serializeArchive(archive)));
  return archive;
}

/* ───────────── per-workspace lock ───────────── */

const tails = new Map<string, Promise<unknown>>();

/** Serializes read-modify-write cycles for one workspace within this process. */
export function withWorkspaceLock<T>(lockKey: string, fn: () => Promise<T> | T): Promise<T> {
  const key = String(lockKey);
  const previous = tails.get(key) ?? Promise.resolve();
  const run = previous.catch(() => {}).then(fn);
  const tail = run.catch(() => {});
  tails.set(key, tail);
  tail.finally(() => {
    if (tails.get(key) === tail) tails.delete(key);
  });
  return run;
}

/** Locked read-modify-write: the callback returns the next archive and any result to surface. */
export function updateArchive<T>(workspaceId: string, fn: (archive: EvolutionArchive) => { archive: EvolutionArchive; result: T }, home?: string): Promise<T> {
  return withWorkspaceLock(workspaceId, () => {
    const { archive, result } = fn(loadArchive(workspaceId, home));
    saveArchive(workspaceId, archive, home);
    return result;
  });
}

/* ───────────── active genome per session ───────────── */

export type ActiveGenomeRecord = {
  sessionId: string | null;
  genomeId: string;
  genomeName: string;
  fingerprint: string;
  source: "genome" | "blend";
  contributors?: { id: string; name: string; weight: number; fitness: number; cell: string; distance: number; steppingStone: boolean }[];
  activatedAt: string;
  planFingerprint: string;
  runtimeConfig: GenomeRuntimePlan;
};

export type ActiveGenomeFile = Record<string, ActiveGenomeRecord>;

export function loadActive(workspaceId: string, home?: string): ActiveGenomeFile {
  const raw = readJsonFile(activePath(workspaceId, home));
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: ActiveGenomeFile = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const record = value as Partial<ActiveGenomeRecord>;
    if (typeof record.genomeId !== "string" || !record.runtimeConfig) continue;
    out[key] = record as ActiveGenomeRecord;
  }
  return out;
}

export function saveActive(workspaceId: string, record: ActiveGenomeRecord, home?: string): Promise<ActiveGenomeRecord> {
  return withWorkspaceLock("active:" + safeWorkspaceId(workspaceId), () => {
    const file = loadActive(workspaceId, home);
    const key = record.sessionId || "latest";
    file[key] = record;
    file.latest = record;
    writeJsonAtomic(activePath(workspaceId, home), file);
    return record;
  });
}
