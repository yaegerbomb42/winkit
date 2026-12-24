/**
 * Server-side cross-session memory store.
 *
 * Memories live in Postgres when DATABASE_URL is configured; the browser
 * mirrors them to IndexedDB through `MemoryClient` (src/lib/memory.ts) so the
 * feature keeps working offline. Dedupe/supersede planning lives in
 * src/lib/memory.ts (planMemorySave); a unique (owner_id, fingerprint) index
 * backstops exact duplicates, and superseded rows are retired with
 * superseded_at/superseded_by instead of being deleted.
 */
import crypto from "node:crypto";
import {
  cleanMemoryText,
  isMemoryBucket,
  isMemoryEvidenceClass,
  memoryFingerprint,
  memoryKeywords,
  memoryPaths,
  normalizeMemoryProvenance,
  planMemorySave,
  type MemoryBucket,
  type MemoryCandidate,
  type MemoryEvidenceClass,
  type MemoryRecord,
  type MemorySaveAction,
} from "@/lib/memory";
import { isDatabaseConfigured, likePattern, persistenceQuery } from "@/lib/server/persistence";

export { isDatabaseConfigured };

let ready: Promise<void> | null = null;

/** Idempotent DDL for the memories table (runs after the base persistence tables). */
export async function ensureMemoryTables(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await persistenceQuery(`create table if not exists memories (
        id text primary key,
        owner_id text not null default 'local',
        bucket text not null,
        text text not null,
        fingerprint text not null,
        source text not null default 'manual',
        session_id text,
        paths jsonb not null default '[]'::jsonb,
        keywords jsonb not null default '[]'::jsonb,
        pinned boolean not null default false,
        hits integer not null default 0,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now())`);
      await persistenceQuery("alter table memories add column if not exists superseded_at timestamptz");
      await persistenceQuery("alter table memories add column if not exists superseded_by text");
      await persistenceQuery("alter table memories add column if not exists evidence_class text");
      await persistenceQuery("alter table memories add column if not exists provenance jsonb");
      await persistenceQuery("create unique index if not exists memories_owner_fingerprint_idx on memories (owner_id, fingerprint)");
      await persistenceQuery("create index if not exists memories_owner_bucket_idx on memories (owner_id, bucket, updated_at desc)");
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}

const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);

function jsonList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === "string") {
    try {
      const parsed = JSON.parse(v);
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function jsonObject(v: unknown): Record<string, unknown> | null {
  if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  if (typeof v === "string") {
    try {
      const parsed = JSON.parse(v);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function mapMemoryRow(row: Record<string, unknown>): MemoryRecord {
  const evidenceClass = isMemoryEvidenceClass(row.evidence_class) ? (row.evidence_class as MemoryEvidenceClass) : null;
  const provenance = normalizeMemoryProvenance(jsonObject(row.provenance));
  return {
    id: String(row.id),
    bucket: isMemoryBucket(row.bucket) ? row.bucket : "project_facts",
    text: String(row.text ?? ""),
    fingerprint: String(row.fingerprint ?? ""),
    source: String(row.source ?? "manual"),
    sessionId: (row.session_id as string | null) ?? null,
    paths: jsonList(row.paths),
    keywords: jsonList(row.keywords),
    pinned: !!row.pinned,
    hits: Number(row.hits ?? 0),
    supersededAt: iso(row.superseded_at),
    supersededBy: (row.superseded_by as string | null) ?? null,
    ...(evidenceClass ? { evidenceClass } : {}),
    ...(provenance ? { provenance } : {}),
    createdAt: iso(row.created_at) ?? new Date().toISOString(),
    updatedAt: iso(row.updated_at) ?? new Date().toISOString(),
  };
}

/** Validates and normalizes an API payload into a candidate. */
export function parseMemoryInput(raw: Record<string, unknown>): MemoryCandidate | null {
  const bucket = isMemoryBucket(raw.bucket) ? raw.bucket : null;
  const text = cleanMemoryText(String(raw.text ?? ""));
  if (!bucket || !text) return null;
  const evidenceClass = isMemoryEvidenceClass(raw.evidenceClass) ? raw.evidenceClass : undefined;
  const provenance = normalizeMemoryProvenance(raw.provenance);
  return {
    bucket,
    text,
    source: typeof raw.source === "string" ? raw.source.slice(0, 80) : "manual",
    sessionId: typeof raw.sessionId === "string" ? raw.sessionId.slice(0, 120) : null,
    paths: Array.isArray(raw.paths) ? raw.paths.map(String).filter(Boolean).slice(0, 12) : memoryPaths(text),
    pinned: raw.pinned === true,
    ...(evidenceClass ? { evidenceClass } : {}),
    ...(provenance ? { provenance } : {}),
  };
}

export async function listMemories(
  owner: string,
  opts: { q?: string; bucket?: string; pinned?: boolean; limit?: number; includeSuperseded?: boolean } = {},
): Promise<MemoryRecord[]> {
  await ensureMemoryTables();
  const params: unknown[] = [owner];
  const where = ["owner_id = $1"];
  if (!opts.includeSuperseded) where.push("superseded_at is null");
  if (opts.bucket && isMemoryBucket(opts.bucket)) {
    params.push(opts.bucket);
    where.push(`bucket = $${params.length}`);
  }
  if (opts.pinned) where.push("pinned = true");
  const q = String(opts.q ?? "").trim();
  if (q) {
    params.push(likePattern(q));
    where.push(`(text ilike $${params.length} or source ilike $${params.length})`);
  }
  params.push(Math.max(1, Math.min(500, Number(opts.limit) || 200)));
  const r = await persistenceQuery(`select * from memories where ${where.join(" and ")} order by pinned desc, updated_at desc limit $${params.length}`, params);
  return r.rows.map(mapMemoryRow);
}

export type CreateMemoryResult = {
  memory: MemoryRecord | null;
  action: MemorySaveAction;
  superseded: MemoryRecord[];
  reason: string;
};

/**
 * Saves one memory through the dedupe/supersede planner: exact/near
 * duplicates reinforce the existing row, a newer same-topic fact retires the
 * stale row (superseded_at/by, kept for traceability), and a candidate that
 * conflicts with a pinned or user-authored memory is blocked, never applied.
 */
export async function createMemoryDetailed(owner: string, input: MemoryCandidate): Promise<CreateMemoryResult> {
  if (!isMemoryBucket(input.bucket)) return { memory: null, action: "blocked", superseded: [], reason: "unknown bucket" };
  const text = cleanMemoryText(input.text);
  if (!text) return { memory: null, action: "blocked", superseded: [], reason: "empty memory" };
  await ensureMemoryTables();
  const candidate: MemoryCandidate = { ...input, text };
  const existing = await listMemories(owner, { limit: 500 });
  const plan = planMemorySave(candidate, existing);

  if (plan.action === "blocked" && plan.target) {
    return { memory: plan.target, action: "blocked", superseded: [], reason: plan.reason };
  }
  if (plan.action === "duplicate" && plan.target) {
    const r = await persistenceQuery(
      `update memories set hits = hits + 1, pinned = pinned or $3, updated_at = now()
       where id = $1 and owner_id = $2 returning *`,
      [plan.target.id, owner, !!candidate.pinned],
    );
    return { memory: r.rows[0] ? mapMemoryRow(r.rows[0]) : plan.target, action: "duplicate", superseded: [], reason: plan.reason };
  }

  const id = "mem_" + crypto.randomBytes(9).toString("hex");
  const paths = candidate.paths?.length ? candidate.paths : memoryPaths(text);
  const evidenceClass = candidate.evidenceClass && isMemoryEvidenceClass(candidate.evidenceClass) ? candidate.evidenceClass : null;
  const provenance = candidate.provenance ? normalizeMemoryProvenance(candidate.provenance) : null;
  const r = await persistenceQuery(
    `insert into memories (id, owner_id, bucket, text, fingerprint, source, session_id, paths, keywords, pinned, evidence_class, provenance)
     values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11, $12::jsonb)
     on conflict (owner_id, fingerprint) do update set
       updated_at = now(),
       pinned = memories.pinned or excluded.pinned,
       hits = memories.hits + 1,
       superseded_at = null,
       superseded_by = null,
       evidence_class = coalesce(excluded.evidence_class, memories.evidence_class),
       provenance = coalesce(excluded.provenance, memories.provenance)
     returning *`,
    [id, owner, candidate.bucket, text, memoryFingerprint(text), candidate.source ?? "manual", candidate.sessionId ?? null, JSON.stringify(paths), JSON.stringify(memoryKeywords(text)), !!candidate.pinned, evidenceClass, provenance ? JSON.stringify(provenance) : null],
  );
  const memory = r.rows[0] ? mapMemoryRow(r.rows[0]) : null;
  const superseded: MemoryRecord[] = [];
  if (memory && plan.action === "supersede" && plan.target && plan.target.id !== memory.id) {
    const retired = await persistenceQuery(
      `update memories set superseded_at = now(), superseded_by = $3, updated_at = now()
       where id = $1 and owner_id = $2 and superseded_at is null returning *`,
      [plan.target.id, owner, memory.id],
    );
    if (retired.rows[0]) superseded.push(mapMemoryRow(retired.rows[0]));
  }
  return { memory, action: plan.action, superseded, reason: plan.reason };
}

/** Upserts one memory; an exact duplicate is reinforced instead of duplicated. */
export async function createMemory(owner: string, input: MemoryCandidate): Promise<MemoryRecord | null> {
  return (await createMemoryDetailed(owner, input)).memory;
}

/** Bulk create used by end-of-run extraction. Reports new vs reinforced vs superseded. */
export async function createMemories(
  owner: string,
  inputs: MemoryCandidate[],
): Promise<{ memories: MemoryRecord[]; added: number; skipped: number; superseded: MemoryRecord[] }> {
  const memories: MemoryRecord[] = [];
  const superseded: MemoryRecord[] = [];
  let added = 0;
  let skipped = 0;
  for (const input of inputs.slice(0, 50)) {
    const text = cleanMemoryText(input.text);
    if (!isMemoryBucket(input.bucket) || !text) continue;
    const result = await createMemoryDetailed(owner, { ...input, text });
    if (!result.memory) continue;
    memories.push(result.memory);
    superseded.push(...result.superseded);
    if (result.action === "create" || result.action === "supersede") added++;
    else skipped++;
  }
  return { memories, added, skipped, superseded };
}

export async function updateMemory(
  owner: string,
  id: string,
  patch: { text?: string; bucket?: MemoryBucket; pinned?: boolean },
): Promise<MemoryRecord | null> {
  await ensureMemoryTables();
  const text = patch.text !== undefined ? cleanMemoryText(patch.text) : null;
  if (patch.text !== undefined && !text) return null;
  const bucket = patch.bucket !== undefined && isMemoryBucket(patch.bucket) ? patch.bucket : null;
  const r = await persistenceQuery(
    `update memories set
       text = coalesce($3, text),
       source = case when $3::text is not null and source = 'auto:taste' then 'manual' else source end,
       bucket = coalesce($4, bucket),
       fingerprint = coalesce($5, fingerprint),
       paths = coalesce($6::jsonb, paths),
       keywords = coalesce($7::jsonb, keywords),
       pinned = case when $8::boolean then $9::boolean else pinned end,
       superseded_at = null,
       superseded_by = null,
       updated_at = now()
     where id = $1 and owner_id = $2
     returning *`,
    [
      id,
      owner,
      text,
      bucket,
      text ? memoryFingerprint(text) : null,
      text ? JSON.stringify(memoryPaths(text)) : null,
      text ? JSON.stringify(memoryKeywords(text)) : null,
      patch.pinned !== undefined,
      !!patch.pinned,
    ],
  );
  return r.rows[0] ? mapMemoryRow(r.rows[0]) : null;
}

export async function deleteMemory(owner: string, id: string): Promise<boolean> {
  await ensureMemoryTables();
  const r = await persistenceQuery("delete from memories where id = $1 and owner_id = $2", [id, owner]);
  return (r.rowCount ?? 0) > 0;
}
