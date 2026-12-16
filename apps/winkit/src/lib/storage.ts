/**
 * WinkitPersistenceClient (docs/notes/05).
 * Writes to /api/sessions/* when Postgres is configured and transparently mirrors to the
 * IndexedDB database "winkit_local_v1" otherwise (or when the server is unreachable).
 */

import { branchPlan, searchBundle, sortSessions } from "./sessionHistory";
import { formatErrorForLog } from "@/lib/errorInfo";

export type StoredSession = {
  id: string;
  title: string;
  workspaceId: string;
  claudeSessionId: string | null;
  providerProfileId: string | null;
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

export type StoredEvent = { runId: string; seq: number; kind: string; payload: unknown };
export type StoredContext = { id: string; sessionId: string; kind: "repo" | "file" | "image"; label: string; source: "attached" | "agent" };
export type StoredCheckpoint = { id: string; sessionId: string; runId: string | null; label: string; gitRef: string | null; createdAt: string };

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
  } catch (e) { console.warn("[b3:closeLocalDb]", formatErrorForLog(e)); }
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

  private async api(path: string, init?: RequestInit): Promise<{ status: number; body: Record<string, unknown> } | null> {
    try {
      const r = await fetch(path, { ...init, credentials: "same-origin", headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
      const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      if (r.status === 503 && body.mode === "offline") this.mode = "indexeddb";
      else if (r.ok) this.mode = "postgres";
      return { status: r.status, body };
    } catch {
      return null;
    }
  }

  async createSession(input: { title?: string; workspaceId?: string; providerProfileId?: string | null } = {}): Promise<StoredSession> {
    if (this.mode !== "indexeddb") {
      const r = await this.api("/api/sessions", { method: "POST", body: JSON.stringify(input) });
      if (r && r.status === 201) {
        const s = r.body.session as StoredSession;
        // Mirror to IndexedDB so the fallback store is complete if the server goes away.
        await this.local.putSession(s).catch((e) => { console.warn("[b3:body]", formatErrorForLog(e)); });
        return s;
      }
    }
    const now = new Date().toISOString();
    const s: StoredSession = { id: "sess_" + rid(), title: input.title || "New session", workspaceId: input.workspaceId || "default", claudeSessionId: null, providerProfileId: input.providerProfileId ?? null, createdAt: now, updatedAt: now, archivedAt: null, pinned: false };
    await this.local.putSession(s).catch((e) => { console.warn("[b3:body]", formatErrorForLog(e)); });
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
    return this.local.bundle(id).catch((e) => { console.warn("[b3:site276]", formatErrorForLog(e)); return null; });
  }

  async updateSession(
    id: string,
    patch: Partial<Pick<StoredSession, "title" | "claudeSessionId" | "providerProfileId" | "pinned">> & { archived?: boolean },
  ) {
    if (this.mode !== "indexeddb") await this.api("/api/sessions/" + encodeURIComponent(id), { method: "PATCH", body: JSON.stringify(patch) });
    // Always mirror: the local store is the fallback when the server is unreachable.
    const s = await this.local.getSession(id).catch((e) => { console.warn("[b3:site285]", formatErrorForLog(e)); return null; });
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
      await this.local.putSession(next).catch((e) => { console.warn("[b3:site296]", formatErrorForLog(e)); });
    }
  }

  async deleteSession(id: string): Promise<boolean> {
    let ok = true;
    if (this.mode !== "indexeddb") {
      const r = await this.api("/api/sessions/" + encodeURIComponent(id), { method: "DELETE" });
      ok = !!r && r.status === 200;
    }
    await this.local.deleteSession(id).catch((e) => { console.warn("[b3:site306]", formatErrorForLog(e)); });
    return ok;
  }

  /**
   * Forks a session from a checkpoint/turn: copies the visible history up to the
   * cut into a new session with a fresh Claude context. Works in Postgres and
   * IndexedDB mode through the same primitives.
   */
  async branchSession(sourceId: string, opts: { fromRunId?: string | null; fromSeq?: number | null } = {}): Promise<StoredSession | null> {
    const bundle = await this.loadSession(sourceId);
    if (!bundle) return null;
    const plan = branchPlan(bundle, { ...opts, newRunId: "br_" + rid() });
    const s = await this.createSession({ title: plan.title, workspaceId: plan.workspaceId, providerProfileId: plan.providerProfileId });
    await this.startRun(s.id, { id: plan.run.id, prompt: plan.run.prompt });
    if (plan.events.length || plan.contexts.length || plan.checkpoints.length) {
      await this.appendEvents(s.id, plan.run.id, plan.events, { contexts: plan.contexts, checkpoints: plan.checkpoints });
    }
    await this.setRunStatus(s.id, plan.run.id, "completed");
    return s;
  }

  async startRun(sessionId: string, run: { id: string; prompt: string; configSnapshot?: unknown }) {
    const row: StoredRun = { id: run.id, sessionId, status: "running", prompt: run.prompt, configSnapshot: run.configSnapshot ?? null, stats: null, lastSeq: 0, startedAt: new Date().toISOString(), endedAt: null };
    await this.local.putRun(row).catch((e) => { console.warn("[b3:startRun]", formatErrorForLog(e)); });
    if (this.mode !== "indexeddb") await this.api("/api/sessions/" + encodeURIComponent(sessionId) + "/events", { method: "POST", body: JSON.stringify({ runId: run.id, events: [], run: { status: "running", prompt: run.prompt, configSnapshot: run.configSnapshot } }) });
  }

  async appendEvents(sessionId: string, runId: string, events: StoredEvent[], extra: { run?: Partial<StoredRun>; contexts?: Omit<StoredContext, "id" | "sessionId">[]; checkpoints?: { label?: string; gitRef?: string | null; seq?: number | null }[]; claudeSessionId?: string | null } = {}) {
    await this.local.putEvents(events).catch((e) => { console.warn("[b3:appendEvents]", formatErrorForLog(e)); });
    const local = await this.local.getRun(runId).catch((e) => { console.warn("[b3:appendEvents]", formatErrorForLog(e)); return null; });
    if (local) {
      const maxSeq = events.reduce((m, e) => Math.max(m, e.seq), local.lastSeq);
      await localStore
        .putRun({ ...local, ...extra.run, lastSeq: maxSeq, endedAt: extra.run?.status && extra.run.status !== "running" ? new Date().toISOString() : local.endedAt } as StoredRun)
        .catch((e) => { console.warn("[b3:appendEvents]", formatErrorForLog(e)); });
    }
    if (extra.contexts?.length) await this.local.putContexts(sessionId, extra.contexts.map((c) => ({ ...c, id: "", sessionId }))).catch((e) => { console.warn("[b3:appendEvents]", formatErrorForLog(e)); });
    for (const cp of extra.checkpoints ?? []) await this.local.putCheckpoint({ id: "cp_" + rid(), sessionId, runId, label: cp.label ?? "", gitRef: cp.gitRef ?? null, createdAt: new Date().toISOString() }).catch((e) => { console.warn("[b3:appendEvents]", formatErrorForLog(e)); });
    if (this.mode === "indexeddb") return;
    await this.api("/api/sessions/" + encodeURIComponent(sessionId) + "/events", {
      method: "POST",
      body: JSON.stringify({ runId, events: events.map((e) => ({ seq: e.seq, kind: e.kind, payload: e.payload })), ...extra }),
    });
  }

  async setRunStatus(sessionId: string, runId: string, status: StoredRun["status"]) {
    const local = await this.local.getRun(runId).catch((e) => { console.warn("[b3:setRunStatus]", formatErrorForLog(e)); return null; });
    if (local) await this.local.putRun({ ...local, status, endedAt: status === "running" ? null : new Date().toISOString() }).catch((e) => { console.warn("[b3:setRunStatus]", formatErrorForLog(e)); });
    if (this.mode !== "indexeddb") await this.api("/api/sessions/" + encodeURIComponent(sessionId) + "/events", { method: "PATCH", body: JSON.stringify({ runId, status }) });
  }

  /** Best-effort flush on page hide. */
  beacon(sessionId: string, body: unknown) {
    if (this.mode === "indexeddb" || typeof navigator === "undefined" || !navigator.sendBeacon) return;
    try {
      navigator.sendBeacon("/api/sessions/" + encodeURIComponent(sessionId) + "/events", new Blob([JSON.stringify(body)], { type: "application/json" }));
    } catch (e) { console.warn("[b3:beacon]", formatErrorForLog(e)); }
  }
}
