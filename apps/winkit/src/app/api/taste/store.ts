/**
 * Server-side Compass store: taste rules/signals, watchdog graveyard and
 * alerts. Mirrors the memory store contract exactly — Postgres when
 * DATABASE_URL is configured (owner + workspace scoped, idempotent DDL),
 * 503 { mode: "offline" } otherwise so the browser IndexedDB mirror in
 * src/lib/tasteLedger.ts takes over. Distillation planning is pure and
 * lives in src/lib/tasteLedger.ts; this module only persists its output.
 */
import crypto from "node:crypto";
import { cleanMemoryText } from "@/lib/memory";
import {
  distillTasteRules,
  isTasteSignalKind,
  tasteTopicKey,
  MAX_TASTE_RULE_TEXT,
  type TasteRule,
  type TasteSignal,
} from "@/lib/tasteLedger";
import type { GraveyardEntry, WatchdogAlert, WatchdogVerdictKind } from "@/lib/focusWatchdog";
import { isDatabaseConfigured, persistenceQuery } from "@/lib/server/persistence";

export { isDatabaseConfigured };

let ready: Promise<void> | null = null;

/** Idempotent DDL for the Compass tables. */
export async function ensureTasteTables(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await persistenceQuery(`create table if not exists taste_rules (
        id text primary key,
        owner_id text not null default 'local',
        workspace_id text not null default 'default',
        text text not null,
        topic text not null default 'general',
        kind text not null default 'manual',
        evidence integer not null default 0,
        weight double precision not null default 0,
        boost double precision not null default 1,
        pinned boolean not null default false,
        source text not null default 'distilled',
        superseded_at timestamptz,
        superseded_by text,
        last_signal_at timestamptz,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now())`);
      await persistenceQuery(`create table if not exists taste_signals (
        id text primary key,
        owner_id text not null default 'local',
        workspace_id text not null default 'default',
        kind text not null,
        topic text not null default '',
        detail text,
        strength double precision,
        session_id text,
        created_at timestamptz not null default now())`);
      await persistenceQuery(`create table if not exists watchdog_graveyard (
        id text primary key,
        owner_id text not null default 'local',
        workspace_id text not null default 'default',
        approach_fingerprint text not null,
        approach text not null default '',
        why_killed text not null default '',
        verdict text not null default 'PIVOT',
        session_id text,
        created_at timestamptz not null default now())`);
      await persistenceQuery(`create table if not exists watchdog_alerts (
        id text primary key,
        owner_id text not null default 'local',
        workspace_id text not null default 'default',
        verdict text not null,
        reason text not null default '',
        alternative text,
        signals jsonb not null default '[]'::jsonb,
        digest text not null default '',
        session_id text,
        created_at timestamptz not null default now())`);
      await persistenceQuery("create index if not exists taste_rules_owner_ws_idx on taste_rules (owner_id, workspace_id, updated_at desc)");
      await persistenceQuery("create index if not exists taste_signals_owner_ws_idx on taste_signals (owner_id, workspace_id, created_at desc)");
      await persistenceQuery("create index if not exists watchdog_graveyard_owner_ws_idx on watchdog_graveyard (owner_id, workspace_id, created_at desc)");
      await persistenceQuery("create index if not exists watchdog_alerts_owner_ws_idx on watchdog_alerts (owner_id, workspace_id, created_at desc)");
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}

const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);
const ws = (v: unknown): string => (typeof v === "string" && v.trim() ? v.trim().slice(0, 120) : "default");

export function mapTasteRuleRow(row: Record<string, unknown>): TasteRule {
  return {
    id: String(row.id),
    text: String(row.text ?? ""),
    topic: String(row.topic ?? "general"),
    kind: isTasteSignalKind(row.kind) ? row.kind : "manual",
    evidence: Number(row.evidence ?? 0),
    weight: Number(row.weight ?? 0),
    boost: Number(row.boost ?? 1),
    pinned: !!row.pinned,
    source: row.source === "manual" ? "manual" : "distilled",
    supersededAt: iso(row.superseded_at),
    supersededBy: (row.superseded_by as string | null) ?? null,
    workspaceId: String(row.workspace_id ?? "default"),
    createdAt: iso(row.created_at) ?? new Date().toISOString(),
    updatedAt: iso(row.updated_at) ?? new Date().toISOString(),
    lastSignalAt: iso(row.last_signal_at),
  };
}

export function mapTasteSignalRow(row: Record<string, unknown>): TasteSignal {
  return {
    id: String(row.id),
    kind: isTasteSignalKind(row.kind) ? row.kind : "manual",
    topic: String(row.topic ?? ""),
    ...(row.detail ? { detail: String(row.detail) } : {}),
    ...(row.strength !== null && row.strength !== undefined ? { strength: Number(row.strength) } : {}),
    sessionId: (row.session_id as string | null) ?? null,
    workspaceId: String(row.workspace_id ?? "default"),
    at: iso(row.created_at) ?? new Date().toISOString(),
  };
}

export function mapGraveyardRow(row: Record<string, unknown>): GraveyardEntry {
  return {
    id: String(row.id),
    approachFingerprint: String(row.approach_fingerprint ?? ""),
    approach: String(row.approach ?? ""),
    whyKilled: String(row.why_killed ?? ""),
    reason: String(row.why_killed ?? ""),
    verdict: (["CONTINUE", "PIVOT", "ESCALATE_TO_USER"].includes(String(row.verdict)) ? row.verdict : "PIVOT") as WatchdogVerdictKind,
    sessionId: (row.session_id as string | null) ?? null,
    workspaceId: String(row.workspace_id ?? "default"),
    at: iso(row.created_at) ?? new Date().toISOString(),
  };
}

export function mapAlertRow(row: Record<string, unknown>): WatchdogAlert {
  let signals: WatchdogAlert["signals"] = [];
  try {
    const raw = typeof row.signals === "string" ? JSON.parse(row.signals) : row.signals;
    if (Array.isArray(raw)) signals = raw as WatchdogAlert["signals"];
  } catch {}
  return {
    id: String(row.id),
    verdict: (["CONTINUE", "PIVOT", "ESCALATE_TO_USER"].includes(String(row.verdict)) ? row.verdict : "CONTINUE") as WatchdogVerdictKind,
    reason: String(row.reason ?? ""),
    ...(row.alternative ? { alternative: String(row.alternative) } : {}),
    signals,
    digest: String(row.digest ?? ""),
    sessionId: (row.session_id as string | null) ?? null,
    workspaceId: String(row.workspace_id ?? "default"),
    at: iso(row.created_at) ?? new Date().toISOString(),
  };
}

/** Validates a signal payload; null when unusable. */
export function parseTasteSignal(raw: Record<string, unknown>): TasteSignal | null {
  if (!isTasteSignalKind(raw.kind)) return null;
  const topic = cleanMemoryText(String(raw.topic ?? raw.detail ?? "")).slice(0, 200);
  if (!topic) return null;
  return {
    id: typeof raw.id === "string" && raw.id ? raw.id.slice(0, 80) : "sig_" + crypto.randomBytes(9).toString("hex"),
    kind: raw.kind,
    topic,
    ...(typeof raw.detail === "string" ? { detail: cleanMemoryText(raw.detail).slice(0, 300) } : {}),
    ...(Number.isFinite(Number(raw.strength)) && raw.strength !== undefined ? { strength: Math.min(5, Math.max(0.1, Number(raw.strength))) } : {}),
    sessionId: typeof raw.sessionId === "string" ? raw.sessionId.slice(0, 120) : null,
    workspaceId: ws(raw.workspaceId),
    at: typeof raw.at === "string" && Number.isFinite(Date.parse(raw.at)) ? raw.at : new Date().toISOString(),
  };
}

/** Validates a manual rule payload; null when unusable. */
export function parseTasteRule(raw: Record<string, unknown>): TasteRule | null {
  const text = cleanMemoryText(String(raw.text ?? "")).slice(0, MAX_TASTE_RULE_TEXT);
  if (!text) return null;
  const now = new Date().toISOString();
  return {
    id: typeof raw.id === "string" && raw.id ? raw.id.slice(0, 80) : "taste_" + crypto.randomBytes(9).toString("hex"),
    text,
    topic: typeof raw.topic === "string" && raw.topic ? raw.topic.slice(0, 120) : tasteTopicKey(text),
    kind: "manual",
    evidence: 2,
    weight: 1.5,
    boost: 1,
    pinned: raw.pinned === true,
    source: "manual",
    supersededAt: null,
    supersededBy: null,
    workspaceId: ws(raw.workspaceId),
    createdAt: now,
    updatedAt: now,
    lastSignalAt: now,
  };
}

export async function listTasteRules(owner: string, workspaceId = "default", includeSuperseded = false): Promise<TasteRule[]> {
  await ensureTasteTables();
  const r = await persistenceQuery(
    `select * from taste_rules where owner_id = $1 and workspace_id = $2 ${includeSuperseded ? "" : "and superseded_at is null"}
     order by pinned desc, weight desc, updated_at desc limit 200`,
    [owner, ws(workspaceId)],
  );
  return r.rows.map(mapTasteRuleRow);
}

export async function listTasteSignals(owner: string, workspaceId = "default", limit = 500): Promise<TasteSignal[]> {
  await ensureTasteTables();
  const r = await persistenceQuery(
    "select * from taste_signals where owner_id = $1 and workspace_id = $2 order by created_at desc limit $3",
    [owner, ws(workspaceId), Math.max(1, Math.min(1000, limit))],
  );
  return r.rows.map(mapTasteSignalRow);
}

export async function listGraveyard(owner: string, workspaceId = "default", limit = 100): Promise<GraveyardEntry[]> {
  await ensureTasteTables();
  const r = await persistenceQuery(
    "select * from watchdog_graveyard where owner_id = $1 and workspace_id = $2 order by created_at desc limit $3",
    [owner, ws(workspaceId), Math.max(1, Math.min(500, limit))],
  );
  return r.rows.map(mapGraveyardRow);
}

export async function listAlerts(owner: string, workspaceId = "default", limit = 50): Promise<WatchdogAlert[]> {
  await ensureTasteTables();
  const r = await persistenceQuery(
    "select * from watchdog_alerts where owner_id = $1 and workspace_id = $2 order by created_at desc limit $3",
    [owner, ws(workspaceId), Math.max(1, Math.min(200, limit))],
  );
  return r.rows.map(mapAlertRow);
}

async function upsertRule(owner: string, rule: TasteRule): Promise<TasteRule> {
  const r = await persistenceQuery(
    `insert into taste_rules (id, owner_id, workspace_id, text, topic, kind, evidence, weight, boost, pinned, source, last_signal_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     on conflict (id) do update set
       text = excluded.text, topic = excluded.topic, kind = excluded.kind,
       evidence = greatest(taste_rules.evidence, excluded.evidence),
       weight = greatest(taste_rules.weight, excluded.weight),
       last_signal_at = excluded.last_signal_at, updated_at = now()
     where taste_rules.owner_id = $2
     returning *`,
    [rule.id, owner, ws(rule.workspaceId), rule.text, rule.topic, rule.kind, rule.evidence, rule.weight, rule.boost, rule.pinned, rule.source, rule.lastSignalAt],
  );
  return r.rows[0] ? mapTasteRuleRow(r.rows[0]) : rule;
}

/** Records a signal, then re-distills rules from the workspace signal set. */
export async function recordTasteSignal(
  owner: string,
  signal: TasteSignal,
): Promise<{ signal: TasteSignal; rules: TasteRule[]; pending: number }> {
  await ensureTasteTables();
  const workspaceId = ws(signal.workspaceId);
  await persistenceQuery(
    `insert into taste_signals (id, owner_id, workspace_id, kind, topic, detail, strength, session_id, created_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (id) do nothing`,
    [signal.id, owner, workspaceId, signal.kind, signal.topic, signal.detail ?? null, signal.strength ?? null, signal.sessionId ?? null, signal.at],
  );
  const [signals, existing] = await Promise.all([
    listTasteSignals(owner, workspaceId, 1000),
    listTasteRules(owner, workspaceId, true),
  ]);
  const { upserts, superseded, pending } = distillTasteRules(signals, existing, { workspaceId });
  const rules: TasteRule[] = [];
  for (const rule of upserts) rules.push(await upsertRule(owner, rule));
  for (const s of superseded) {
    await persistenceQuery(
      "update taste_rules set superseded_at = now(), superseded_by = $3, updated_at = now() where id = $1 and owner_id = $2 and pinned = false and source != 'manual'",
      [s.id, owner, s.byText.slice(0, 200)],
    );
  }
  return { signal, rules: await listTasteRules(owner, workspaceId), pending: pending.length };
}

export async function createTasteRule(owner: string, rule: TasteRule): Promise<TasteRule> {
  await ensureTasteTables();
  return upsertRule(owner, rule);
}

export async function updateTasteRule(
  owner: string,
  id: string,
  patch: { text?: string; pinned?: boolean; boost?: number },
): Promise<TasteRule | null> {
  await ensureTasteTables();
  const text = patch.text !== undefined ? cleanMemoryText(patch.text).slice(0, MAX_TASTE_RULE_TEXT) : null;
  if (patch.text !== undefined && !text) return null;
  const boost = patch.boost !== undefined ? Math.min(4, Math.max(0.25, patch.boost)) : null;
  const r = await persistenceQuery(
    `update taste_rules set
       text = coalesce($3, text),
       pinned = case when $4::boolean then $5::boolean else pinned end,
       boost = coalesce($6, boost),
       superseded_at = null, superseded_by = null, updated_at = now()
     where id = $1 and owner_id = $2 returning *`,
    [id, owner, text, patch.pinned !== undefined, !!patch.pinned, boost],
  );
  return r.rows[0] ? mapTasteRuleRow(r.rows[0]) : null;
}

export async function deleteTasteRule(owner: string, id: string): Promise<boolean> {
  await ensureTasteTables();
  const r = await persistenceQuery("delete from taste_rules where id = $1 and owner_id = $2", [id, owner]);
  return (r.rowCount ?? 0) > 0;
}

export async function addGraveyardEntry(owner: string, entry: GraveyardEntry): Promise<GraveyardEntry> {
  await ensureTasteTables();
  const r = await persistenceQuery(
    `insert into watchdog_graveyard (id, owner_id, workspace_id, approach_fingerprint, approach, why_killed, verdict, session_id, created_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (id) do nothing returning *`,
    [
      String(entry.id ?? "grave_" + crypto.randomBytes(9).toString("hex")).slice(0, 80),
      owner,
      ws(entry.workspaceId),
      String(entry.approachFingerprint ?? "").slice(0, 80),
      cleanMemoryText(entry.approach).slice(0, 300),
      cleanMemoryText(entry.whyKilled ?? entry.reason ?? "").slice(0, 300),
      entry.verdict ?? "PIVOT",
      entry.sessionId ?? null,
      entry.at,
    ],
  );
  return r.rows[0] ? mapGraveyardRow(r.rows[0]) : entry;
}

export async function addWatchdogAlert(owner: string, alert: WatchdogAlert): Promise<WatchdogAlert> {
  await ensureTasteTables();
  const r = await persistenceQuery(
    `insert into watchdog_alerts (id, owner_id, workspace_id, verdict, reason, alternative, signals, digest, session_id, created_at)
     values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10) on conflict (id) do nothing returning *`,
    [
      alert.id.slice(0, 80),
      owner,
      ws(alert.workspaceId),
      alert.verdict,
      cleanMemoryText(alert.reason).slice(0, 300),
      alert.alternative ? cleanMemoryText(alert.alternative).slice(0, 300) : null,
      JSON.stringify((alert.signals ?? []).slice(0, 8)),
      String(alert.digest ?? "").slice(0, 2000),
      alert.sessionId ?? null,
      alert.at,
    ],
  );
  return r.rows[0] ? mapAlertRow(r.rows[0]) : alert;
}

/** Explicit endorsement: multiplies a core rule's boost (capped), any workspace. */
export async function boostTasteRule(owner: string, id: string): Promise<TasteRule | null> {
  await ensureTasteTables();
  const r = await persistenceQuery(
    "update taste_rules set boost = least(4, boost * 1.5), updated_at = now() where id = $1 and owner_id = $2 and superseded_at is null returning *",
    [id, owner],
  );
  return r.rows[0] ? mapTasteRuleRow(r.rows[0]) : null;
}
