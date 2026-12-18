/**
 * Agent session persistence (docs/notes/05). PostgreSQL-backed; routes answer
 * 503 { mode: "offline" } when DATABASE_URL is absent and the browser mirrors to IndexedDB.
 */
import crypto from "node:crypto";
import { isDatabaseConfigured, pool } from "@/db";

export { isDatabaseConfigured };

let activePool = pool;

/** Test seam: point persistence at a fake pool (resets the cached DDL promise). */
export function setPersistencePoolForTests(p: unknown) {
  activePool = p as typeof pool;
  ready = null;
}

export const RUN_STATUSES = ["running", "paused", "completed", "error", "stopped"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

let ready: Promise<void> | null = null;

/** Idempotent DDL matching src/db/schema.ts so a fresh database works without drizzle-kit. */
export async function ensurePersistenceTables() {
  if (!activePool) throw new Error("database not configured");
  if (!ready) {
    const p = activePool;
    ready = (async () => {
      await p.query(`create table if not exists sessions (
        id text primary key, owner_id text not null default 'local', title text not null default 'New session',
        workspace_id text not null default 'default', claude_session_id text, provider_profile_id text,
        created_at timestamptz not null default now(), updated_at timestamptz not null default now(), archived_at timestamptz,
        pinned boolean not null default false)`);
      // Existing databases predate pinning; keep the DDL idempotent.
      await p.query("alter table sessions add column if not exists pinned boolean not null default false");
      // Fork lineage columns (CHRONOS): sessions predates forking; keep the DDL idempotent.
      await p.query("alter table sessions add column if not exists parent_session_id text");
      await p.query("alter table sessions add column if not exists forked_from_step integer");
      await p.query("create index if not exists sessions_parent_idx on sessions (parent_session_id)");
      // Legacy fork markers are backfilled by backfillSessionForkLineage() on the
      // timeline read path (once per process), not here: table-ensure runs on
      // every persistence touch and must stay to pure DDL.
      await p.query(`create table if not exists runs (
        id text primary key, session_id text not null references sessions(id) on delete cascade,
        status text not null default 'running', prompt text not null default '', config_snapshot jsonb, stats jsonb,
        last_seq integer not null default 0, started_at timestamptz not null default now(), ended_at timestamptz)`);
      await p.query(`create table if not exists run_events (
        id text primary key, run_id text not null references runs(id) on delete cascade, seq integer not null,
        kind text not null default 'event', tag text, text text, detail text, err boolean not null default false,
        raw_payload jsonb, created_at timestamptz not null default now())`);
      await p.query("create unique index if not exists run_events_run_seq_idx on run_events (run_id, seq)");
      await p.query(`create table if not exists contexts (
        id text primary key, session_id text not null references sessions(id) on delete cascade, run_id text,
        kind text not null, label text not null, source text not null default 'attached', uri text, metadata jsonb,
        pinned boolean not null default false, removed_at timestamptz)`);
      await p.query("create unique index if not exists contexts_session_kind_label_idx on contexts (session_id, kind, label)");
      await p.query(`create table if not exists checkpoints (
        id text primary key, session_id text not null references sessions(id) on delete cascade, run_id text, seq integer,
        label text not null default '', claude_session_id text, git_ref text, context_snapshot jsonb, stats_snapshot jsonb,
        created_at timestamptz not null default now())`);
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  await ready;
}

const newId = (prefix: string) => prefix + "_" + crypto.randomBytes(9).toString("hex");
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

let forkLineageBackfilled = false;
/**
 * One-time migration (CHRONOS): backfills the fork lineage columns from the
 * legacy fork marker events (a child's seq-0 winkit "fork" event naming its
 * parent). Only markers whose parent session exists under the same owner are
 * trusted, so a forged marker cannot point at (or leak) another owner's
 * session. Runs once per process from the timeline read path; a failure is
 * non-fatal because loadTimelineBundle merges legacy markers at read time.
 */
export async function backfillSessionForkLineage(): Promise<void> {
  if (forkLineageBackfilled || !activePool) return;
  forkLineageBackfilled = true;
  try {
    await q(`update sessions s set parent_session_id = f.parent_session_id, forked_from_step = f.forked_from_step
      from (
        select r.session_id as session_id, e.raw_payload->>'parentSessionId' as parent_session_id,
          case when e.raw_payload->>'forkedFromStep' ~ '^[0-9]+$' then (e.raw_payload->>'forkedFromStep')::int else null end as forked_from_step
        from run_events e join runs r on r.id = e.run_id
        where e.raw_payload->>'event' = 'fork' and e.raw_payload->>'parentSessionId' is not null
      ) f
      where s.id = f.session_id and s.parent_session_id is null
        and exists (select 1 from sessions ps where ps.id = f.parent_session_id and ps.owner_id = s.owner_id)`);
  } catch {
    // Read-side marker merge keeps legacy forks resolving; never break a load.
  }
}

export type SessionRow = {
  id: string;
  title: string;
  workspaceId: string;
  claudeSessionId: string | null;
  providerProfileId: string | null;
  /** Fork lineage: parent session and the timeline step this session forked from. */
  parentSessionId: string | null;
  forkedFromStep: number | null;
  createdAt: string | null;
  updatedAt: string | null;
  archivedAt: string | null;
  pinned: boolean;
  /** Number of runs (list/search results only). */
  runCount?: number;
};

const mapSession = (r: Record<string, unknown>): SessionRow => ({
  id: String(r.id),
  title: String(r.title ?? ""),
  workspaceId: String(r.workspace_id ?? "default"),
  claudeSessionId: (r.claude_session_id as string | null) ?? null,
  providerProfileId: (r.provider_profile_id as string | null) ?? null,
  parentSessionId: (r.parent_session_id as string | null) ?? null,
  forkedFromStep: typeof r.forked_from_step === "number" ? r.forked_from_step : null,
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
  archivedAt: iso(r.archived_at),
  pinned: !!r.pinned,
  ...(r.run_count !== undefined ? { runCount: Number(r.run_count) } : {}),
});

async function q(sql: string, params: unknown[] = []) {
  if (!activePool) throw new Error("database not configured");
  await ensurePersistenceTables();
  return activePool.query(sql, params);
}

/** Shared query seam for sibling server stores (e.g. checkpoints) on the same pool. */
export const persistenceQuery = (sql: string, params: unknown[] = []) => q(sql, params);

const RUN_COUNT = "(select count(*)::int from runs r where r.session_id = s.id) as run_count";

export async function listSessions(owner: string, limit = 100, opts: { includeArchived?: boolean } = {}) {
  const r = await q(
    `select s.*, ${RUN_COUNT} from sessions s where s.owner_id = $1${opts.includeArchived ? "" : " and s.archived_at is null"} order by s.pinned desc, s.updated_at desc limit $2`,
    [owner, limit],
  );
  return r.rows.map(mapSession);
}

/** Escapes LIKE wildcards so a literal search for "50%" cannot match everything. */
export const likePattern = (query: string) => "%" + query.replace(/[\\%_]/g, "\\$&") + "%";

/** Full-text search over session titles, run prompts and activity event text. */
export async function searchSessions(owner: string, query: string, limit = 100) {
  const pat = likePattern(query);
  const r = await q(
    `select s.*, ${RUN_COUNT}, coalesce(
       (select left(r.prompt, 160) from runs r where r.session_id = s.id and r.prompt ilike $2 order by r.started_at limit 1),
       (select left(e.text, 160) from runs r join run_events e on e.run_id = r.id where r.session_id = s.id and (e.text ilike $2 or e.detail ilike $2) order by r.started_at, e.seq limit 1)
     ) as match_snippet
     from sessions s
     where s.owner_id = $1 and (
       s.title ilike $2
       or exists (select 1 from runs r where r.session_id = s.id and r.prompt ilike $2)
       or exists (select 1 from runs r join run_events e on e.run_id = r.id where r.session_id = s.id and (e.text ilike $2 or e.detail ilike $2))
     )
     order by s.pinned desc, s.updated_at desc limit $3`,
    [owner, pat, limit],
  );
  return r.rows.map((row: Record<string, unknown>) => ({ ...mapSession(row), matchSnippet: String(row.match_snippet ?? "") }));
}

export async function createSession(
  owner: string,
  input: { id?: string; title?: string; workspaceId?: string; providerProfileId?: string | null; parentSessionId?: string | null; forkedFromStep?: number | null },
) {
  const id = input.id && /^[\w-]{1,80}$/.test(input.id) ? input.id : newId("sess");
  // Fork lineage is only recorded when the parent session exists under the same
  // owner; anything else is dropped so one owner cannot claim another's sessions.
  let parentSessionId: string | null = null;
  let forkedFromStep: number | null = null;
  if (input.parentSessionId) {
    const p = await q("select id from sessions where id = $1 and owner_id = $2", [input.parentSessionId, owner]);
    if (p.rows[0]) {
      parentSessionId = input.parentSessionId;
      forkedFromStep =
        typeof input.forkedFromStep === "number" && Number.isInteger(input.forkedFromStep) && input.forkedFromStep >= 0
          ? input.forkedFromStep
          : null;
    }
  }
  const r = await q(
    `insert into sessions (id, owner_id, title, workspace_id, provider_profile_id, parent_session_id, forked_from_step) values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (id) do update set updated_at = now() where sessions.owner_id = $2 returning *`,
    [id, owner, (input.title || "New session").slice(0, 200), input.workspaceId || "default", input.providerProfileId ?? null, parentSessionId, forkedFromStep],
  );
  return r.rows[0] ? mapSession(r.rows[0]) : null;
}

export async function getSession(owner: string, id: string) {
  const s = await q("select * from sessions where id = $1 and owner_id = $2", [id, owner]);
  if (!s.rows[0]) return null;
  const [runs, contexts, checkpoints] = await Promise.all([
    q("select * from runs where session_id = $1 order by started_at asc, id asc", [id]),
    q("select * from contexts where session_id = $1 and removed_at is null order by label asc", [id]),
    q("select * from checkpoints where session_id = $1 order by created_at asc", [id]),
  ]);
  const runRows = runs.rows.map((r: Record<string, unknown>) => ({
    id: String(r.id),
    status: String(r.status),
    prompt: String(r.prompt ?? ""),
    configSnapshot: r.config_snapshot ?? null,
    stats: r.stats ?? null,
    lastSeq: Number(r.last_seq ?? 0),
    startedAt: iso(r.started_at),
    endedAt: iso(r.ended_at),
  }));
  const runIds = runRows.map((r) => r.id);
  const events = runIds.length
    ? await q(
        `select e.run_id, e.seq, e.kind, e.raw_payload, e.created_at from run_events e join runs r on r.id = e.run_id
         where e.run_id = any($1) order by r.started_at asc, r.id asc, e.seq asc`,
        [runIds],
      )
    : { rows: [] };
  const activeRun = [...runRows].reverse().find((r) => r.status === "running" || r.status === "paused") ?? null;
  return {
    session: mapSession(s.rows[0]),
    runs: runRows,
    activeRun,
    events: events.rows.map((e: Record<string, unknown>) => {
      const payload = (e.raw_payload ?? null) as Record<string, unknown> | null;
      const origin = payload && typeof payload === "object" ? (payload._origin as { runId: string; seq: number } | undefined) : undefined;
      return {
        runId: String(e.run_id),
        seq: Number(e.seq),
        kind: String(e.kind),
        payload,
        createdAt: iso(e.created_at),
        ...(origin && typeof origin.runId === "string" && typeof origin.seq === "number" ? { origin } : {}),
      };
    }),
    contexts: contexts.rows.map((c: Record<string, unknown>) => ({ id: String(c.id), kind: String(c.kind), label: String(c.label), source: String(c.source), uri: c.uri ?? null, pinned: !!c.pinned })),
    checkpoints: checkpoints.rows.map((c: Record<string, unknown>) => ({ id: String(c.id), runId: c.run_id ?? null, seq: c.seq ?? null, label: c.label, gitRef: c.git_ref ?? null, createdAt: iso(c.created_at) })),
  };
}

export async function updateSession(owner: string, id: string, patch: { title?: string; claudeSessionId?: string | null; providerProfileId?: string | null; archived?: boolean; pinned?: boolean }) {
  const r = await q(
    `update sessions set
       title = coalesce($3, title),
       claude_session_id = case when $4::boolean then $5 else claude_session_id end,
       provider_profile_id = case when $6::boolean then $7 else provider_profile_id end,
       archived_at = case when $8::boolean then case when $9::boolean then now() else null end else archived_at end,
       pinned = case when $10::boolean then $11::boolean else pinned end,
       updated_at = now()
     where id = $1 and owner_id = $2 returning *`,
    [id, owner, patch.title ?? null, patch.claudeSessionId !== undefined, patch.claudeSessionId ?? null, patch.providerProfileId !== undefined, patch.providerProfileId ?? null, patch.archived !== undefined, !!patch.archived, patch.pinned !== undefined, !!patch.pinned],
  );
  return r.rows[0] ? mapSession(r.rows[0]) : null;
}

/** Deletes a session; runs, events, contexts and checkpoints cascade. */
export async function deleteSession(owner: string, id: string) {
  const r = await q("delete from sessions where id = $1 and owner_id = $2", [id, owner]);
  return (r.rowCount ?? 0) > 0;
}

export type IncomingEvent = { seq: number; kind?: string; tag?: string; text?: string; detail?: string; err?: boolean; payload?: unknown };

/** Sequence numbers are stored in a Postgres integer; anything outside it is ignored. */
export const MAX_EVENT_SEQ = 2_147_483_647;

/** Deterministic checkpoint id makes retried/duplicated ingestion idempotent. */
export function checkpointId(sessionId: string, runId: string, cp: { seq?: number | null; label?: string; gitRef?: string | null; claudeSessionId?: string | null }): string {
  const h = crypto.createHash("sha256").update([sessionId, runId, cp.seq ?? "", cp.label ?? "", cp.gitRef ?? "", cp.claudeSessionId ?? ""].join("\u0000")).digest("hex").slice(0, 18);
  return "cp_" + h;
}

export type IngestInput = {
  runId: string;
  events: IncomingEvent[];
  run?: { status?: string; prompt?: string; configSnapshot?: unknown; stats?: unknown };
  contexts?: { kind: string; label: string; source?: string; uri?: string | null }[];
  checkpoints?: { label?: string; gitRef?: string | null; seq?: number | null; claudeSessionId?: string | null }[];
  claudeSessionId?: string | null;
};

/** Idempotent ingestion: duplicate (run_id, seq) rows are ignored and last_seq only moves forward. */
export async function ingestEvents(owner: string, sessionId: string, input: IngestInput) {
  if (!activePool) throw new Error("database not configured");
  await ensurePersistenceTables();
  const owns = await activePool.query("select id from sessions where id = $1 and owner_id = $2", [sessionId, owner]);
  if (!owns.rows[0]) return null;
  if (!/^[\w-]{1,80}$/.test(input.runId)) throw new Error("invalid runId");
  const client = await activePool.connect();
  try {
    await client.query("begin");
    // A run id is globally unique: never let another session append events to it.
    const owned = await client.query("select session_id from runs where id = $1", [input.runId]);
    if (owned.rows[0] && String(owned.rows[0].session_id) !== sessionId) {
      await client.query("rollback");
      return null;
    }
    const run = input.run ?? {};
    const status = RUN_STATUSES.includes(run.status as RunStatus) ? run.status : null;
    await client.query(
      `insert into runs (id, session_id, status, prompt, config_snapshot, stats) values ($1, $2, coalesce($3, 'running'), coalesce($4, ''), $5, $6)
       on conflict (id) do update set
         status = coalesce($3, runs.status),
         stats = coalesce($6, runs.stats),
         config_snapshot = coalesce($5, runs.config_snapshot),
         ended_at = case when $3 in ('completed', 'error', 'stopped') then now() else runs.ended_at end
       where runs.session_id = $2`,
      [input.runId, sessionId, status, run.prompt ?? null, run.configSnapshot === undefined ? null : JSON.stringify(run.configSnapshot), run.stats === undefined ? null : JSON.stringify(run.stats)],
    );
    let inserted = 0;
    let maxSeq = 0;
    for (const ev of input.events) {
      const seq = Number(ev.seq);
      if (!Number.isInteger(seq) || seq < 0 || seq > MAX_EVENT_SEQ) continue;
      maxSeq = Math.max(maxSeq, seq);
      const r = await client.query(
        `insert into run_events (id, run_id, seq, kind, tag, text, detail, err, raw_payload) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         on conflict (run_id, seq) do nothing`,
        [newId("evt"), input.runId, seq, ev.kind ?? "event", ev.tag ?? null, ev.text ?? null, ev.detail ?? null, !!ev.err, JSON.stringify(ev.payload ?? ev)],
      );
      inserted += r.rowCount ?? 0;
    }
    const upd = await client.query("update runs set last_seq = greatest(last_seq, $2) where id = $1 and session_id = $3 returning last_seq", [input.runId, maxSeq, sessionId]);
    for (const c of input.contexts ?? []) {
      if (!["repo", "file", "image"].includes(c.kind) || !c.label) continue;
      await client.query(
        `insert into contexts (id, session_id, run_id, kind, label, source, uri) values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (session_id, kind, label) do update set removed_at = null, source = excluded.source`,
        [newId("ctx"), sessionId, input.runId, c.kind, c.label.slice(0, 500), c.source === "agent" ? "agent" : "attached", c.uri ?? null],
      );
    }
    for (const cp of input.checkpoints ?? []) {
      const row = {
        seq: cp.seq ?? null,
        label: (cp.label ?? "").slice(0, 200),
        gitRef: cp.gitRef ?? null,
        claudeSessionId: cp.claudeSessionId ?? null,
      };
      await client.query(
        `insert into checkpoints (id, session_id, run_id, seq, label, claude_session_id, git_ref) values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (id) do nothing`,
        [checkpointId(sessionId, input.runId, row), sessionId, input.runId, row.seq, row.label, row.claudeSessionId, row.gitRef],
      );
    }
    if (input.claudeSessionId) await client.query("update sessions set claude_session_id = $2, updated_at = now() where id = $1", [sessionId, input.claudeSessionId]);
    else await client.query("update sessions set updated_at = now() where id = $1", [sessionId]);
    await client.query("commit");
    return { inserted, lastSeq: Number(upd.rows[0]?.last_seq ?? maxSeq) };
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export async function setRunStatus(owner: string, sessionId: string, runId: string, status: RunStatus) {
  const r = await q(
    `update runs set status = $4, ended_at = case when $4 in ('completed','error','stopped') then now() else ended_at end
     where id = $3 and session_id = $1 and exists (select 1 from sessions where id = $1 and owner_id = $2) returning id, status`,
    [sessionId, owner, runId, status],
  );
  return r.rows[0] ?? null;
}
