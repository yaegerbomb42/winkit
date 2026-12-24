/**
 * Shared loader for /api/timeline/* (CHRONOS). Ownership follows the sibling
 * checkpoints/sessions routes exactly: resolveOwner + owner-scoped queries,
 * 404 for another owner's session (never leak existence), 503 offline when
 * Postgres is not configured (browser falls back to IndexedDB + daemon diff).
 */
import crypto from "node:crypto";
import { forkEventPayload, type ForkPlan } from "@/lib/checkpointFork";
import { jsonResponse, resolveOwner } from "@/lib/server/http";
import { backfillSessionForkLineage, isDatabaseConfigured, persistenceQuery } from "@/lib/server/persistence";
import type { ForkRecord, TimelineBundle, TimelineSource } from "@/lib/timeline";

export const offline = () =>
  jsonResponse(503, { mode: "offline", error: "DATABASE_URL is not configured; using local storage" });

export type OwnerGate = { owner: string } | { response: Response };

export async function gate(req: Request): Promise<OwnerGate> {
  const o = await resolveOwner(req);
  if ("response" in o) return { response: o.response };
  if (!isDatabaseConfigured) return { response: offline() };
  return { owner: o.owner };
}

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const newId = (prefix: string) => prefix + "_" + crypto.randomBytes(9).toString("hex");

export type LoadedBundle = TimelineBundle & {
  contexts: { kind: string; label: string; source: string }[];
  checkpoints: { label: string; gitRef: string | null; seq: number | null; runId: string | null }[];
  sessionRow: { id: string; title: string; workspaceId: string; providerProfileId: string | null };
};

/** Loads an owned session with runs, timestamped events, checkpoints and fork lineage. */
export async function loadTimelineBundle(owner: string, sessionId: string): Promise<LoadedBundle | null> {
  const s = await persistenceQuery("select * from sessions where id = $1 and owner_id = $2", [sessionId, owner]);
  if (!s.rows[0]) return null;
  const row = s.rows[0] as Record<string, unknown>;
  // One-time read-side migration: fold legacy fork marker events into the
  // lineage columns so old forks render badges without a re-fork. Non-fatal.
  await backfillSessionForkLineage();
  const [runs, events, contexts, checkpoints, forkRows, forkMarkerRows] = await Promise.all([
    persistenceQuery("select * from runs where session_id = $1 order by started_at asc", [sessionId]),
    persistenceQuery(
      `select e.run_id, e.seq, e.kind, e.raw_payload, e.created_at
       from run_events e join runs r on r.id = e.run_id
       where r.session_id = $1 order by r.started_at asc, e.seq asc`,
      [sessionId],
    ),
    persistenceQuery("select * from contexts where session_id = $1 and removed_at is null order by label asc", [sessionId]),
    persistenceQuery("select * from checkpoints where session_id = $1 order by created_at asc", [sessionId]),
    // Lineage columns are authoritative (written when the fork is created and
    // backfilled from markers for older forks) and cover every owned child.
    persistenceQuery(
      `select id as session_id, parent_session_id, forked_from_step, created_at
       from sessions where owner_id = $1 and parent_session_id is not null`,
      [owner],
    ),
    // Legacy source kept for rows the backfill could not cover (e.g. a parent
    // session deleted afterwards): the child's winkit fork marker event.
    persistenceQuery(
      `select s.id as session_id, e.raw_payload, e.created_at
       from run_events e join runs r on r.id = e.run_id join sessions s on s.id = r.session_id
       where s.owner_id = $1 and e.raw_payload->>'event' = 'fork'`,
      [owner],
    ),
  ]);
  const forkBySession = new Map<string, ForkRecord>();
  for (const f of forkMarkerRows.rows as Record<string, unknown>[]) {
    const p = (f.raw_payload ?? {}) as Record<string, unknown>;
    if (typeof p.parentSessionId !== "string") continue;
    forkBySession.set(String(f.session_id), {
      sessionId: String(f.session_id),
      parentSessionId: p.parentSessionId,
      forkedFromStep: typeof p.forkedFromStep === "number" ? p.forkedFromStep : null,
      targetSha: typeof p.targetSha === "string" ? p.targetSha : null,
      createdAt: iso(f.created_at),
    });
  }
  for (const f of forkRows.rows as Record<string, unknown>[]) {
    const sessionId = String(f.session_id);
    const marker = forkBySession.get(sessionId);
    forkBySession.set(sessionId, {
      sessionId,
      parentSessionId: String(f.parent_session_id),
      forkedFromStep: typeof f.forked_from_step === "number" ? f.forked_from_step : (marker?.forkedFromStep ?? null),
      targetSha: marker?.targetSha ?? null,
      createdAt: iso(f.created_at) ?? marker?.createdAt ?? null,
    });
  }
  const forkRecords: ForkRecord[] = [...forkBySession.values()];
  return {
    session: {
      id: String(row.id),
      title: String(row.title ?? ""),
      workspaceId: String(row.workspace_id ?? "default"),
      providerProfileId: (row.provider_profile_id as string | null) ?? null,
    },
    sessionRow: {
      id: String(row.id),
      title: String(row.title ?? ""),
      workspaceId: String(row.workspace_id ?? "default"),
      providerProfileId: (row.provider_profile_id as string | null) ?? null,
    },
    runs: (runs.rows as Record<string, unknown>[]).map((r) => ({
      id: String(r.id),
      prompt: String(r.prompt ?? ""),
      status: String(r.status),
      startedAt: iso(r.started_at),
      endedAt: iso(r.ended_at),
      stats: r.stats ?? null,
      configSnapshot: r.config_snapshot ?? null,
    })),
    events: (events.rows as Record<string, unknown>[]).map((e) => ({
      runId: String(e.run_id),
      seq: Number(e.seq),
      kind: String(e.kind),
      payload: e.raw_payload ?? null,
      createdAt: iso(e.created_at),
    })),
    contexts: (contexts.rows as Record<string, unknown>[]).map((c) => ({
      kind: String(c.kind),
      label: String(c.label),
      source: String(c.source),
    })),
    checkpoints: (checkpoints.rows as Record<string, unknown>[]).map((c) => ({
      label: String(c.label ?? ""),
      gitRef: (c.git_ref as string | null) ?? null,
      seq: typeof c.seq === "number" ? c.seq : null,
      runId: (c.run_id as string | null) ?? null,
    })),
    forks: forkRecords,
  };
}

export const timelineSource = (owner: string): TimelineSource => ({
  load: (sessionId) => loadTimelineBundle(owner, sessionId),
});

/**
 * Persists a fork child: new session (own workspace id + lineage columns), one
 * history run with the copied events renumbered, the fork lineage marker at
 * seq 0, contexts and checkpoint rows. Parent rows are never written.
 */
export async function createChildSession(owner: string, plan: ForkPlan): Promise<{ sessionId: string }> {
  const sessionId = newId("sess");
  await persistenceQuery(
    "insert into sessions (id, owner_id, title, workspace_id, provider_profile_id, parent_session_id, forked_from_step) values ($1, $2, $3, $4, $5, $6, $7)",
    [sessionId, owner, plan.title.slice(0, 200), plan.workspaceId, plan.providerProfileId, plan.parentSessionId, plan.forkedFromStep],
  );
  const configSnapshot = {
    fork: {
      parentSessionId: plan.parentSessionId,
      forkedFromStep: plan.forkedFromStep,
      targetSha: plan.targetSha,
      providerOverride: plan.providerOverride,
      modelOverride: plan.modelOverride,
    },
  };
  await persistenceQuery(
    "insert into runs (id, session_id, status, prompt, config_snapshot, ended_at) values ($1, $2, 'completed', $3, $4, now())",
    [plan.runId, sessionId, plan.prompt, JSON.stringify(configSnapshot)],
  );
  await persistenceQuery(
    "insert into run_events (id, run_id, seq, kind, tag, text, raw_payload) values ($1, $2, 0, 'winkit', 'fork', $3, $4) on conflict (run_id, seq) do nothing",
    [newId("evt"), plan.runId, `Forked from step ${plan.forkedFromStep}`, JSON.stringify(forkEventPayload(plan))],
  );
  let seq = 0;
  for (const ev of plan.events) {
    seq++;
    await persistenceQuery(
      "insert into run_events (id, run_id, seq, kind, raw_payload) values ($1, $2, $3, $4, $5) on conflict (run_id, seq) do nothing",
      [newId("evt"), plan.runId, seq, ev.kind || "event", JSON.stringify(ev.payload ?? null)],
    );
  }
  await persistenceQuery("update runs set last_seq = $2 where id = $1", [plan.runId, seq]);
  for (const c of plan.contexts) {
    if (!["repo", "file", "image"].includes(c.kind) || !c.label) continue;
    await persistenceQuery(
      "insert into contexts (id, session_id, run_id, kind, label, source) values ($1, $2, $3, $4, $5, $6) on conflict (session_id, kind, label) do nothing",
      [newId("ctx"), sessionId, plan.runId, c.kind, c.label.slice(0, 500), c.source === "agent" ? "agent" : "attached"],
    );
  }
  const checkpointRows = [...plan.checkpoints];
  if (plan.targetSha && !checkpointRows.some((c) => c.gitRef === plan.targetSha)) {
    checkpointRows.push({ label: `fork point · step ${plan.forkedFromStep}`, gitRef: plan.targetSha, seq: null });
  }
  for (const cp of checkpointRows) {
    await persistenceQuery(
      "insert into checkpoints (id, session_id, run_id, seq, label, git_ref) values ($1, $2, $3, $4, $5, $6) on conflict (id) do nothing",
      [newId("cp"), sessionId, plan.runId, cp.seq, (cp.label ?? "").slice(0, 200), cp.gitRef],
    );
  }
  return { sessionId };
}

export const newRunId = () => newId("fork");
