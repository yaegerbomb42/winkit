import { apiPath } from "./apiBase";
/**
 * WinkitPersistenceClient (docs/notes/05).
 * Writes to /api/sessions/* when Postgres is configured and transparently mirrors to the
 * IndexedDB database "winkit_local_v1" otherwise (or when the server is unreachable).
 * CHRONOS time travel works in both modes: getTimeline/getStepDiff/forkFromStep
 * build the timeline from whichever store actually holds the session.
 */

import { planFork, forkEventPayload, type ForkOptions, type ForkPlan } from "./checkpointFork";
import { branchPlan, searchBundle, sortSessions } from "./sessionHistory";
import {
  computeStepDiff,
  forkStepForRun,
  getSessionTimeline,
  type ForkRecord,
  type StepDiff as TimelineStepDiff,
  type TimelineSource,
} from "./timeline";

export type StoredSession = {
  id: string;
  title: string;
  workspaceId: string;
  claudeSessionId: string | null;
  providerProfileId: string | null;
  /** Fork lineage (CHRONOS): set when this session was forked from a parent's timeline step. */
  parentSessionId?: string | null;
  forkedFromStep?: number | null;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  /** Pinned sessions sort first in the history drawer. */
  pinned?: boolean;
  /** Populated by list/search results (never stored). */
  runCount?: number;
};

export type StoredRun = {
  id: string;
  sessionId: string;
  status: "running" | "paused" | "completed" | "error" | "stopped";
  prompt: string;
  configSnapshot: unknown;
  stats: unknown;
  lastSeq: number;
  startedAt: string;
  endedAt: string | null;
};

export type StoredEvent = {
  runId: string;
  seq: number;
  kind: string;
  payload: unknown;
  /** Provenance when copied into a branch/fork run (original daemon identity). */
  origin?: { runId: string; seq: number };
  createdAt?: string | null;
};
export type StoredContext = { id: string; sessionId: string; kind: "repo" | "file" | "image"; label: string; source: "attached" | "agent" };
export type StoredCheckpoint = { id: string; sessionId: string; runId: string | null; label: string; gitRef: string | null; createdAt: string; seq?: number | null };

export type SessionBundle = {
  session: StoredSession;
  runs: StoredRun[];
  activeRun: StoredRun | null;
  events: StoredEvent[];
  contexts: StoredContext[];
  checkpoints: StoredCheckpoint[];
};

const DB_NAME = "winkit_local_v1";
const STORES = ["sessions", "runs", "events", "contexts", "checkpoints"] as const;

let dbPromise: Promise<IDBDatabase> | null = null;

/** One IndexedDB connection per page, reopened only after an upgrade elsewhere or an explicit close. */
function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("IndexedDB unavailable"));
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("sessions")) db.createObjectStore("sessions", { keyPath: "id" });
      if (!db.objectStoreNames.contains("runs")) db.createObjectStore("runs", { keyPath: "id" }).createIndex("sessionId", "sessionId");
      if (!db.objectStoreNames.contains("events")) db.createObjectStore("events", { keyPath: ["runId", "seq"] }).createIndex("runId", "runId");
      if (!db.objectStoreNames.contains("contexts")) db.createObjectStore("contexts", { keyPath: "id" }).createIndex("sessionId", "sessionId");
      if (!db.objectStoreNames.contains("checkpoints")) db.createObjectStore("checkpoints", { keyPath: "id" }).createIndex("sessionId", "sessionId");
    };
    req.onsuccess = () => {
      const db = req.result;
      const owner = dbPromise;
      const drop = () => {
        if (dbPromise === owner) dbPromise = null;
      };
      // Another tab is upgrading the schema: close so it is not blocked; the next call reopens.
      db.onversionchange = () => {
        db.close();
        drop();
      };
      db.onclose = drop;
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error("IndexedDB open failed"));
    };
  });
  return dbPromise;
}

/** Releases the shared connection (page hide / tests). */
export async function closeLocalDb(): Promise<void> {
  const p = dbPromise;
  dbPromise = null;
  if (!p) return;
  try {
    (await p).close();
  } catch {}
}

async function tx<T>(store: (typeof STORES)[number], mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const r = fn(t.objectStore(store));
    t.oncomplete = () => resolve(r ? r.result : undefined);
    t.onerror = () => reject(t.error ?? new Error("IndexedDB transaction failed"));
    t.onabort = () => reject(t.error ?? new Error("IndexedDB transaction aborted"));
  });
}

const byIndex = <T,>(store: (typeof STORES)[number], index: string, key: IDBValidKey) => tx<T[]>(store, "readonly", (s) => s.index(index).getAll(key) as IDBRequest<T[]>);

export const localStore = {
  async listSessions(opts: { includeArchived?: boolean } = {}): Promise<StoredSession[]> {
    const all = (await tx<StoredSession[]>("sessions", "readonly", (s) => s.getAll() as IDBRequest<StoredSession[]>)) ?? [];
    const visible = opts.includeArchived ? all : all.filter((s) => !s.archivedAt);
    const withCounts = await Promise.all(
      visible.map(async (s) => ({ ...s, runCount: ((await byIndex<StoredRun>("runs", "sessionId", s.id)) ?? []).length })),
    );
    return sortSessions(withCounts);
  },
  async putSession(s: StoredSession) {
    await tx("sessions", "readwrite", (o) => o.put(s));
  },
  async getSession(id: string) {
    return (await tx<StoredSession>("sessions", "readonly", (s) => s.get(id) as IDBRequest<StoredSession>)) ?? null;
  },
  /** Deletes a session and everything that belongs to it (mirrors the FK cascade). */
  async deleteSession(id: string) {
    const db = await openDb();
    const runs = ((await byIndex<StoredRun>("runs", "sessionId", id)) ?? []).map((r) => r.id);
    for (const runId of runs) {
      const events = (await byIndex<StoredEvent>("events", "runId", runId)) ?? [];
      await new Promise<void>((resolve, reject) => {
        const t = db.transaction(["sessions", "runs", "events", "contexts", "checkpoints"], "readwrite");
        t.objectStore("sessions").delete(id);
        t.objectStore("runs").delete(runId);
        const es = t.objectStore("events");
        for (const e of events) es.delete([e.runId, e.seq]);
        t.oncomplete = () => resolve();
        t.onerror = () => reject(t.error);
      });
    }
    await new Promise<void>((resolve, reject) => {
      const t = db.transaction(["sessions", "contexts", "checkpoints"], "readwrite");
      t.objectStore("sessions").delete(id);
      for (const store of ["contexts", "checkpoints"] as const) {
        const idx = t.objectStore(store).index("sessionId");
        const req = idx.openKeyCursor(IDBKeyRange.only(id));
        req.onsuccess = () => {
          const c = req.result;
          if (!c) return;
          t.objectStore(store).delete(c.primaryKey);
          c.continue();
        };
      }
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });
  },
  /** Local full-text search over titles, prompts and activity events. */
  async searchSessions(query: string): Promise<StoredSession[]> {
    const all = (await tx<StoredSession[]>("sessions", "readonly", (s) => s.getAll() as IDBRequest<StoredSession[]>)) ?? [];
    const hits: StoredSession[] = [];
    for (const s of all) {
      const b = await this.bundle(s.id);
      if (!b) continue;
      const hit = searchBundle(b, query);
      if (hit) hits.push({ ...s, runCount: hit.runCount });
    }
    return sortSessions(hits);
  },
  async putRun(r: StoredRun) {
    await tx("runs", "readwrite", (o) => o.put(r));
  },
  async getRun(id: string) {
    return (await tx<StoredRun>("runs", "readonly", (s) => s.get(id) as IDBRequest<StoredRun>)) ?? null;
  },
  async putEvents(events: StoredEvent[]) {
    if (!events.length) return;
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const t = db.transaction("events", "readwrite");
      const s = t.objectStore("events");
      for (const e of events) s.put(e);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });
  },
  async putContexts(sessionId: string, items: StoredContext[]) {
    for (const c of items) await tx("contexts", "readwrite", (o) => o.put({ ...c, id: sessionId + ":" + c.kind + ":" + c.label }));
  },
  async putCheckpoint(c: StoredCheckpoint) {
    await tx("checkpoints", "readwrite", (o) => o.put(c));
  },
  async bundle(id: string): Promise<SessionBundle | null> {
    const session = await this.getSession(id);
    if (!session) return null;
    const runs = ((await byIndex<StoredRun>("runs", "sessionId", id)) ?? []).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    const events: StoredEvent[] = [];
    for (const r of runs) events.push(...(((await byIndex<StoredEvent>("events", "runId", r.id)) ?? []).sort((a, b) => a.seq - b.seq)));
    const contexts = (await byIndex<StoredContext>("contexts", "sessionId", id)) ?? [];
    const checkpoints = ((await byIndex<StoredCheckpoint>("checkpoints", "sessionId", id)) ?? []).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const activeRun = [...runs].reverse().find((r) => r.status === "running" || r.status === "paused") ?? null;
    return { session, runs, activeRun, events, contexts, checkpoints };
  },
};

const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

/** Minimal surface of the IndexedDB store used by the client (injectable for tests). */
export type LocalStoreLike = Pick<typeof localStore, "putSession" | "getSession" | "listSessions" | "searchSessions" | "bundle" | "deleteSession" | "putRun" | "getRun" | "putEvents" | "putContexts" | "putCheckpoint">;

export class WinkitPersistenceClient {
  mode: "unknown" | "postgres" | "indexeddb" = "unknown";
  private local: LocalStoreLike;

  /** `local` is the IndexedDB fallback; tests inject an in-memory stand-in. */
  constructor(local: LocalStoreLike = localStore) {
    this.local = local;
  }

  private adopting = new Map<string, Promise<boolean>>();

  /**
   * A session begun before signing in exists only in this browser, so the server
   * answers 404 to every later save. Create it there under the same id, once, and
   * send the save again; otherwise that task would be missing from history. Saves
   * that fail together wait for the same creation, so none of them is lost.
   */
  private async api(path: string, init?: RequestInit): Promise<{ status: number; body: Record<string, unknown> } | null> {
    const r = await this.request(path, init);
    const id = r?.status === 404 && init?.method && init.method !== "DELETE" ? path.match(/^\/api\/sessions\/([^/?]+)/)?.[1] : undefined;
    if (!id) return r;
    let adoption = this.adopting.get(id);
    if (!adoption) this.adopting.set(id, (adoption = this.adopt(decodeURIComponent(id))));
    return (await adoption) ? this.request(path, init) : r;
  }

  private async adopt(id: string): Promise<boolean> {
    let mine: StoredSession | null;
    try {
      mine = await this.local.getSession(id);
    } catch (e) {
      console.warn("history: this browser's copy of the task could not be read, so it was not saved to the account", e);
      return false;
    }
    if (!mine) return false;
    const made = await this.request("/api/sessions", { method: "POST", body: JSON.stringify({ id: mine.id, title: mine.title, workspaceId: mine.workspaceId, providerProfileId: mine.providerProfileId }) });
    return made?.status === 201;
  }

  private async request(path: string, init?: RequestInit): Promise<{ status: number; body: Record<string, unknown> } | null> {
    try {
      const r = await fetch(apiPath(path), { ...init, credentials: "same-origin", headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
      const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      if (r.status === 503 && body.mode === "offline") this.mode = "indexeddb";
      else if (r.ok) this.mode = "postgres";
      return { status: r.status, body };
    } catch {
      return null;
    }
  }

  async createSession(
    input: { title?: string; workspaceId?: string; providerProfileId?: string | null; parentSessionId?: string | null; forkedFromStep?: number | null } = {},
  ): Promise<StoredSession> {
    if (this.mode !== "indexeddb") {
      const r = await this.api("/api/sessions", { method: "POST", body: JSON.stringify(input) });
      if (r && r.status === 201) {
        const s = r.body.session as StoredSession;
        // Mirror to IndexedDB so the fallback store is complete if the server goes away.
        await this.local.putSession(s).catch(() => {});
        return s;
      }
    }
    const now = new Date().toISOString();
    const s: StoredSession = {
      id: "sess_" + rid(),
      title: input.title || "New session",
      workspaceId: input.workspaceId || "default",
      claudeSessionId: null,
      providerProfileId: input.providerProfileId ?? null,
      parentSessionId: input.parentSessionId ?? null,
      forkedFromStep: typeof input.forkedFromStep === "number" ? input.forkedFromStep : null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      pinned: false,
    };
    await this.local.putSession(s).catch(() => {});
    return s;
  }

  async listSessions(opts: { includeArchived?: boolean } = {}): Promise<StoredSession[]> {
    if (this.mode !== "indexeddb") {
      const r = await this.api("/api/sessions" + (opts.includeArchived ? "?includeArchived=1" : ""));
      if (r && r.status === 200) return (r.body.sessions as StoredSession[]) ?? [];
    }
    return this.local.listSessions(opts).catch(() => []);
  }

  /** Full-text search across titles, prompts and activity events (server or IndexedDB). */
  async searchSessions(query: string): Promise<StoredSession[]> {
    const q = String(query ?? "").trim();
    if (!q) return this.listSessions({ includeArchived: true });
    if (this.mode !== "indexeddb") {
      const r = await this.api("/api/sessions?q=" + encodeURIComponent(q) + "&includeArchived=1");
      if (r && r.status === 200) return (r.body.sessions as StoredSession[]) ?? [];
    }
    return this.local.searchSessions(q).catch(() => []);
  }

  async loadSession(id: string): Promise<SessionBundle | null> {
    if (this.mode !== "indexeddb") {
      const r = await this.api("/api/sessions/" + encodeURIComponent(id));
      if (r && r.status === 200) return r.body as unknown as SessionBundle;
      if (r && r.status === 404) return null;
    }
    return this.local.bundle(id).catch(() => null);
  }

  async updateSession(
    id: string,
    patch: Partial<Pick<StoredSession, "title" | "claudeSessionId" | "providerProfileId" | "pinned">> & { archived?: boolean },
  ) {
    if (this.mode !== "indexeddb") await this.api("/api/sessions/" + encodeURIComponent(id), { method: "PATCH", body: JSON.stringify(patch) });
    // Always mirror: the local store is the fallback when the server is unreachable.
    const s = await this.local.getSession(id).catch(() => null);
    if (s) {
      const next: StoredSession = {
        ...s,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.claudeSessionId !== undefined ? { claudeSessionId: patch.claudeSessionId } : {}),
        ...(patch.providerProfileId !== undefined ? { providerProfileId: patch.providerProfileId } : {}),
        ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
        archivedAt: patch.archived === undefined ? s.archivedAt : patch.archived ? new Date().toISOString() : null,
        updatedAt: new Date().toISOString(),
      };
      await this.local.putSession(next).catch(() => {});
    }
  }

  async deleteSession(id: string): Promise<boolean> {
    let ok = true;
    if (this.mode !== "indexeddb") {
      const r = await this.api("/api/sessions/" + encodeURIComponent(id), { method: "DELETE" });
      ok = !!r && r.status === 200;
    }
    await this.local.deleteSession(id).catch(() => {});
    return ok;
  }

  /**
   * Forks a session from a checkpoint/turn: copies the visible history up to the
   * cut into a new session with a fresh Claude context. Works in Postgres and
   * IndexedDB mode through the same primitives. The child records its parent and
   * the timeline step it forked from, so lineage badges render in both modes.
   */
  async branchSession(sourceId: string, opts: { fromRunId?: string | null; fromSeq?: number | null } = {}): Promise<StoredSession | null> {
    const bundle = await this.loadSession(sourceId);
    if (!bundle) return null;
    const plan = branchPlan(bundle, { ...opts, newRunId: "br_" + rid() });
    const forkedFromStep = forkStepForRun(bundle.runs, bundle.events, opts.fromRunId ?? null, opts.fromSeq ?? null);
    const s = await this.createSession({
      title: plan.title,
      workspaceId: plan.workspaceId,
      providerProfileId: plan.providerProfileId,
      parentSessionId: bundle.session.id,
      forkedFromStep,
    });
    await this.startRun(s.id, { id: plan.run.id, prompt: plan.run.prompt });
    if (plan.events.length || plan.contexts.length || plan.checkpoints.length) {
      await this.appendEvents(s.id, plan.run.id, plan.events, { contexts: plan.contexts, checkpoints: plan.checkpoints });
    }
    await this.setRunStatus(s.id, plan.run.id, "completed");
    return s;
  }

  /* ── CHRONOS: local-mode time travel ── */

  /** Fork records known locally: lineage columns, plus legacy marker events in the bundle. */
  private async localForkRecords(bundle: SessionBundle): Promise<ForkRecord[]> {
    const sessions = await this.local.listSessions({ includeArchived: true }).catch(() => [] as StoredSession[]);
    const records: ForkRecord[] = [];
    for (const s of sessions) {
      if (s.parentSessionId) {
        records.push({
          sessionId: s.id,
          parentSessionId: s.parentSessionId,
          forkedFromStep: typeof s.forkedFromStep === "number" ? s.forkedFromStep : null,
          targetSha: null,
          createdAt: s.createdAt ?? null,
        });
      }
    }
    // Forks persisted before the columns existed carry only the winkit marker
    // event inside the child session's own history. Scan every local session
    // without columns (reads are IndexedDB-only, never extra API traffic) so a
    // parent's tree still lists its legacy forks as children.
    for (const s of sessions) {
      if (s.parentSessionId) continue; // already recorded from the columns
      const sb = s.id === bundle.session.id ? bundle : await this.local.bundle(s.id).catch(() => null);
      if (!sb) continue;
      for (const e of sb.events) {
        const p = (e.payload ?? {}) as Record<string, unknown>;
        if (p.event !== "fork" || typeof p.parentSessionId !== "string") continue;
        records.push({
          sessionId: s.id,
          parentSessionId: p.parentSessionId,
          forkedFromStep: typeof p.forkedFromStep === "number" ? p.forkedFromStep : null,
          targetSha: typeof p.targetSha === "string" ? p.targetSha : null,
          createdAt: null,
        });
        break; // one lineage record per session
      }
    }
    return records;
  }

  /** Timeline source over the persistence client: server bundle or the IndexedDB mirror. */
  private timelineSource(): TimelineSource {
    return {
      load: async (sessionId) => {
        const bundle = await this.loadSession(sessionId);
        if (!bundle) return null;
        return {
          session: {
            id: bundle.session.id,
            title: bundle.session.title,
            workspaceId: bundle.session.workspaceId,
            providerProfileId: bundle.session.providerProfileId,
          },
          runs: bundle.runs,
          events: bundle.events,
          forks: await this.localForkRecords(bundle),
        };
      },
    };
  }

  /**
   * Builds the session timeline (frames, stats, lineage tree with children) from
   * the store that actually holds the session — Postgres when reachable, the
   * IndexedDB mirror otherwise. Never fabricates frames: fields the local store
   * does not record (event timestamps, latency, token usage) stay null.
   */
  async getTimeline(sessionId: string) {
    return getSessionTimeline(sessionId, this.timelineSource());
  }

  /**
   * Step diff from locally stored data. Without a shadow repo in the browser this
   * carries only what was recorded (checkpoint refs + recorded turn summary);
   * file bodies are never invented.
   */
  async getStepDiff(sessionId: string, fromStep: number, toStep: number): Promise<TimelineStepDiff | null> {
    return computeStepDiff(sessionId, fromStep, toStep, this.timelineSource());
  }

  /**
   * Forks the session at a timeline step through the persistence primitives, so
   * it works offline: copied history up to the step (renumbered after the seq-0
   * fork marker), lineage columns on the child, its own workspace id. Parent
   * rows are never modified.
   */
  async forkFromStep(sessionId: string, stepIndex: number, opts: ForkOptions = {}): Promise<StoredSession | null> {
    const bundle = await this.loadSession(sessionId);
    if (!bundle) return null;
    const plan: ForkPlan | null = planFork(bundle, stepIndex, { ...opts, newRunId: "fork_" + rid(), workspaceNonce: rid() });
    if (!plan) return null;
    const child = await this.createSession({
      title: plan.title,
      workspaceId: plan.workspaceId,
      providerProfileId: plan.providerProfileId,
      parentSessionId: plan.parentSessionId,
      forkedFromStep: plan.forkedFromStep,
    });
    await this.startRun(child.id, {
      id: plan.runId,
      prompt: plan.prompt,
      configSnapshot: {
        fork: {
          parentSessionId: plan.parentSessionId,
          forkedFromStep: plan.forkedFromStep,
          targetSha: plan.targetSha,
          providerOverride: plan.providerOverride,
          modelOverride: plan.modelOverride,
        },
      },
    });
    const marker: StoredEvent = { runId: plan.runId, seq: 0, kind: "winkit", payload: forkEventPayload(plan) };
    const copied: StoredEvent[] = plan.events.map((e, i) => ({ runId: plan.runId, seq: i + 1, kind: e.kind || "event", payload: e.payload ?? null, ...(e.origin ? { origin: e.origin } : {}) }));
    await this.appendEvents(child.id, plan.runId, [marker, ...copied], { contexts: plan.contexts, checkpoints: plan.checkpoints });
    await this.setRunStatus(child.id, plan.runId, "completed");
    return child;
  }

  async startRun(sessionId: string, run: { id: string; prompt: string; configSnapshot?: unknown }) {
    const row: StoredRun = { id: run.id, sessionId, status: "running", prompt: run.prompt, configSnapshot: run.configSnapshot ?? null, stats: null, lastSeq: 0, startedAt: new Date().toISOString(), endedAt: null };
    await this.local.putRun(row).catch(() => {});
    if (this.mode !== "indexeddb") await this.api("/api/sessions/" + encodeURIComponent(sessionId) + "/events", { method: "POST", body: JSON.stringify({ runId: run.id, events: [], run: { status: "running", prompt: run.prompt, configSnapshot: run.configSnapshot } }) });
  }

  /**
   * Appends events; resolves { ok, ackedSeqs } — ok only when a durable store
   * positively acknowledged (server 200, or IndexedDB write in local mode).
   * Callers with an outbox retain the batch when ok is false.
   */
  async appendEvents(sessionId: string, runId: string, events: StoredEvent[], extra: { run?: Partial<StoredRun>; contexts?: Omit<StoredContext, "id" | "sessionId">[]; checkpoints?: { label?: string; gitRef?: string | null; seq?: number | null }[]; claudeSessionId?: string | null } = {}): Promise<{ ok: boolean; ackedSeqs: number[] }> {
    let localOk = false;
    try {
      await this.local.putEvents(events);
      localOk = true;
    } catch {}
    const local = await this.local.getRun(runId).catch(() => null);
    if (local) {
      const maxSeq = events.reduce((m, e) => Math.max(m, e.seq), local.lastSeq);
      await this.local
        .putRun({ ...local, ...extra.run, lastSeq: maxSeq, endedAt: extra.run?.status && extra.run.status !== "running" ? new Date().toISOString() : local.endedAt } as StoredRun)
        .catch(() => {});
    }
    if (extra.contexts?.length) await this.local.putContexts(sessionId, extra.contexts.map((c) => ({ ...c, id: "", sessionId }))).catch(() => {});
    for (const cp of extra.checkpoints ?? []) await this.local.putCheckpoint({ id: "cp_" + rid(), sessionId, runId, label: cp.label ?? "", gitRef: cp.gitRef ?? null, createdAt: new Date().toISOString() }).catch(() => {});
    const ackedSeqs = events.map((e) => e.seq);
    if (this.mode === "indexeddb") return { ok: localOk, ackedSeqs: localOk ? ackedSeqs : [] };
    const r = await this.api("/api/sessions/" + encodeURIComponent(sessionId) + "/events", {
      method: "POST",
      body: JSON.stringify({
        runId,
        events: events.map((e) => ({
          seq: e.seq,
          kind: e.kind,
          // Provenance rides inside the payload so Postgres and IndexedDB agree.
          payload: e.origin && e.payload && typeof e.payload === "object" ? { ...(e.payload as Record<string, unknown>), _origin: e.origin } : e.payload,
        })),
        ...extra,
      }),
    });
    const serverOk = !!r && r.status >= 200 && r.status < 300;
    return { ok: serverOk || localOk, ackedSeqs: serverOk || localOk ? ackedSeqs : [] };
  }

  async setRunStatus(sessionId: string, runId: string, status: StoredRun["status"]) {
    const local = await this.local.getRun(runId).catch(() => null);
    if (local) await this.local.putRun({ ...local, status, endedAt: status === "running" ? null : new Date().toISOString() }).catch(() => {});
    if (this.mode !== "indexeddb") await this.api("/api/sessions/" + encodeURIComponent(sessionId) + "/events", { method: "PATCH", body: JSON.stringify({ runId, status }) });
  }

  /** Best-effort flush on page hide. */
  beacon(sessionId: string, body: unknown) {
    if (this.mode === "indexeddb" || typeof navigator === "undefined" || !navigator.sendBeacon) return;
    try {
      navigator.sendBeacon(apiPath("/api/sessions/" + encodeURIComponent(sessionId) + "/events"), new Blob([JSON.stringify(body)], { type: "application/json" }));
    } catch {}
  }
}

/**
 * Bounded, serialized persistence outbox (Worker 06).
 * - Batches are keyed by (sessionId, runId): a previous run's events can never
 *   flush into a newly selected session.
 * - Events are deduped by (runId, seq) while pending and retained until the
 *   sender positively acknowledges them; a failed append stays recoverable
 *   and is retried on the next flush.
 * - Flushes serialize on one chain; pending size is bounded (oldest batches
 *   are kept, new events beyond the cap are reported, never silently dropped).
 */
export type OutboxSend = (sessionId: string, runId: string, events: StoredEvent[]) => Promise<{ ok: boolean; ackedSeqs: number[] }>;

export class EventOutbox {
  private queues = new Map<string, Map<number, StoredEvent>>();
  private chain: Promise<void> = Promise.resolve();
  private maxPending: number;
  private maxBatch: number;
  private send: OutboxSend;
  constructor(send: OutboxSend, opts: { maxPending?: number; maxBatch?: number } = {}) {
    this.send = send;
    this.maxPending = opts.maxPending ?? 5000;
    this.maxBatch = opts.maxBatch ?? 200;
  }
  get pendingCount(): number {
    let n = 0;
    for (const q of this.queues.values()) n += q.size;
    return n;
  }
  /** Returns events rejected by the bound (caller decides; nothing vanishes silently). */
  enqueue(sessionId: string, runId: string, events: StoredEvent[]): StoredEvent[] {
    const key = sessionId + "\u0000" + runId;
    let q = this.queues.get(key);
    if (!q) { q = new Map(); this.queues.set(key, q); }
    const rejected: StoredEvent[] = [];
    for (const e of events) {
      if (q.has(e.seq)) continue; // duplicate identity already pending
      if (this.pendingCount >= this.maxPending) { rejected.push(e); continue; }
      q.set(e.seq, e);
    }
    return rejected;
  }
  /** Serialized flush; resolves acked seqs per run. Failures retain their batch. */
  flush(): Promise<Map<string, number[]>> {
    const run = async (): Promise<Map<string, number[]>> => {
      const acked = new Map<string, number[]>();
      for (const [key, q] of [...this.queues.entries()]) {
        const [sessionId, runId] = key.split("\u0000");
        while (q.size) {
          const batch = [...q.values()].sort((a, b) => a.seq - b.seq).slice(0, this.maxBatch);
          let result: { ok: boolean; ackedSeqs: number[] };
          try {
            result = await this.send(sessionId, runId, batch);
          } catch {
            result = { ok: false, ackedSeqs: [] };
          }
          if (!result.ok || !result.ackedSeqs.length) break; // retain, retry next flush
          for (const seq of result.ackedSeqs) q.delete(seq);
          acked.set(runId, [...(acked.get(runId) ?? []), ...result.ackedSeqs]);
          if (result.ackedSeqs.length < batch.length) break; // partial ack: keep the rest
        }
        if (!q.size) this.queues.delete(key);
      }
      return acked;
    };
    const result = this.chain.then(run, run);
    this.chain = result.then(() => {}, () => {});
    return result;
  }
  /** Pending events for one run (page-hide beacon / inspection). */
  pendingFor(sessionId: string, runId: string): StoredEvent[] {
    const q = this.queues.get(sessionId + "\u0000" + runId);
    return q ? [...q.values()].sort((a, b) => a.seq - b.seq) : [];
  }
}
