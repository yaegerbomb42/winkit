import { createHash } from "node:crypto";
import { getSession, persistenceQuery } from "@/lib/server/persistence";

let ready: Promise<unknown> | null = null;
export function ensureGraveyard() {
  return ready ??= persistenceQuery(`create table if not exists compass_graveyard (
    owner_id text not null, session_id text not null references sessions(id) on delete cascade, fingerprint text not null,
    approach text not null, reason text not null, alternative text not null,
    created_at timestamptz not null default now(), primary key (owner_id, session_id, fingerprint))`)
    .catch((error) => { ready = null; throw error; });
}
export async function ownedSession(owner: string, sessionId: string) {
  return sessionId.length <= 160 && !!(await getSession(owner, sessionId));
}
export async function listGraveyard(owner: string, sessionId: string) {
  await ensureGraveyard();
  const result = await persistenceQuery(`select approach, reason, alternative, created_at from compass_graveyard
    where owner_id = $1 and session_id = $2 order by created_at desc limit 100`, [owner, sessionId]);
  // Unified GraveyardEntry shape: legacy reason/alternative plus core whyKilled alias.
  return result.rows.map((r: Record<string, unknown>) => ({
    approach: String(r.approach),
    reason: String(r.reason),
    whyKilled: String(r.reason),
    alternative: String(r.alternative),
    sessionId,
    at: new Date(r.created_at as string).toISOString(),
  }));
}
export async function buryApproach(owner: string, sessionId: string, approach: string, reason: string, alternative: string) {
  await ensureGraveyard();
  const key = createHash("sha256").update(approach.toLowerCase()).digest("hex");
  await persistenceQuery(`insert into compass_graveyard (owner_id, session_id, fingerprint, approach, reason, alternative)
    values ($1,$2,$3,$4,$5,$6) on conflict do nothing`, [owner, sessionId, key, approach, reason, alternative]);
}
