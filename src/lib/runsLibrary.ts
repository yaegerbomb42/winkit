/**
 * Saved-work library + replay client (focus plan lane 6).
 *
 * Pure types/helpers plus thin fetchers over the daemon routes
 * (GET /runs/library, GET /runs/:id/replay, POST /runs/:id/share,
 * GET /runs/:id/shares, DELETE /runs/:id/share/:shareId, GET /shared/:token).
 * Callers pass the daemon base + auth headers so this stays isomorphic and
 * unit-testable; the shapes mirror daemon/runs/library.mjs.
 */

export type RunSummary = {
  runId: string;
  title: string;
  status: string;
  startedAt: string | null;
  endedAt: string | null;
  durationMs: number | null;
  model: string | null;
  providerKind: string | null;
  context: {
    workspaceId: string | null;
    sessionId: string | null;
    label: string | null;
    mode: string | null;
    isolation: string | null;
  };
  detached: boolean;
  lastSeq: number;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheTokens: number | null;
  tokensUsed: number | null;
  costUsd: number | null;
};

export type ReplayStep = {
  seq: number;
  t: number | null;
  offsetMs: number | null;
  kind: string;
  title: string;
  detail: string;
};

export type RunArtifact = {
  kind: "file" | "output";
  path: string | null;
  tool: string | null;
  firstSeq: number;
  lastSeq: number;
  edits: number;
  text?: string;
};

export type ReplayPayload = {
  summary: RunSummary;
  steps: ReplayStep[];
  artifacts: RunArtifact[];
  integrity?: null | { ok: boolean; gaps: { from: number; to: number }[]; corrupt: number; truncatedTail: boolean; invalidAt: number | null; lastSeq?: number };
  shared?: boolean;
  readOnly?: boolean;
  expiresAt?: number;
};

export type ShareGrant = { id: string; runId: string; createdAt: number; expiresAt: number };
export type CreatedShare = { shareId: string; token: string; path: string; createdAt: number; expiresAt: number };

/** "42s", "3m 12s", "1h 05m" — compact run duration for the library list. */
export function formatDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "—";
  const s = Math.round(ms / 1000);
  if (s < 60) return s + "s";
  const m = Math.floor(s / 60);
  if (m < 60) return m + "m " + String(s % 60).padStart(2, "0") + "s";
  return Math.floor(m / 60) + "h " + String(m % 60).padStart(2, "0") + "m";
}

/** Offset label inside a replay ("+0:07"). */
export function formatOffset(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "";
  const s = Math.floor(ms / 1000);
  return "+" + Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}

export const isLiveStatus = (status: string) => status === "running" || status === "paused";

/**
 * Share link a recipient opens: this app with ?share=<token>&daemon=<origin>.
 * The daemon origin travels in the link because the journal lives there; the
 * token alone scopes access to one read-only run.
 */
export function buildShareUrl(appOrigin: string, daemonOrigin: string, token: string): string {
  const u = new URL(appOrigin);
  u.searchParams.set("share", token);
  u.searchParams.set("daemon", daemonOrigin);
  return u.toString();
}

/**
 * Parse + validate ?share=&daemon= from a location search string. The daemon
 * value must be a bare http(s) origin (no path/query/credentials) so a crafted
 * link cannot point the app at an arbitrary URL path.
 */
export function parseShareParams(search: string): { token: string; daemonOrigin: string } | null {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const token = params.get("share") || "";
  const daemon = params.get("daemon") || "";
  if (!/^wks_[A-Za-z0-9_-]{32,}$/.test(token)) return null;
  let url: URL;
  try {
    url = new URL(daemon);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== "/" && url.pathname !== "") return null;
  return { token, daemonOrigin: url.origin };
}

/** Clamp a replay cursor into [0, steps] (cursor = steps revealed). */
export const clampCursor = (cursor: number, total: number) =>
  Math.max(0, Math.min(Math.max(0, total), Math.floor(Number(cursor) || 0)));

type Headers = Record<string, string>;

async function getJson<T>(url: string, headers: Headers): Promise<T> {
  const r = await fetch(url, { headers, credentials: "include", cache: "no-store" });
  if (!r.ok) throw new Error("request failed (" + r.status + ")");
  return (await r.json()) as T;
}

export async function fetchRunsLibrary(base: string, headers: Headers, limit = 100): Promise<RunSummary[]> {
  const data = await getJson<{ runs: RunSummary[] }>(base + "/runs/library?limit=" + limit, headers);
  return Array.isArray(data.runs) ? data.runs : [];
}

export const fetchReplay = (base: string, headers: Headers, runId: string) =>
  getJson<ReplayPayload>(base + "/runs/" + encodeURIComponent(runId) + "/replay", headers);

export async function createShare(base: string, headers: Headers, runId: string, ttlMs?: number): Promise<CreatedShare> {
  const r = await fetch(base + "/runs/" + encodeURIComponent(runId) + "/share", {
    method: "POST",
    headers,
    credentials: "include",
    body: JSON.stringify(ttlMs ? { ttlMs } : {}),
  });
  if (!r.ok) throw new Error("could not create share link (" + r.status + ")");
  return (await r.json()) as CreatedShare;
}

export async function listShares(base: string, headers: Headers, runId: string): Promise<ShareGrant[]> {
  const data = await getJson<{ shares: ShareGrant[] }>(base + "/runs/" + encodeURIComponent(runId) + "/shares", headers);
  return Array.isArray(data.shares) ? data.shares : [];
}

export async function revokeShare(base: string, headers: Headers, runId: string, shareId: string): Promise<void> {
  const r = await fetch(base + "/runs/" + encodeURIComponent(runId) + "/share/" + encodeURIComponent(shareId), {
    method: "DELETE",
    headers,
    credentials: "include",
  });
  if (!r.ok) throw new Error("could not revoke share link (" + r.status + ")");
}

/** Public read-only fetch — no auth headers; the token is the credential. */
export const fetchSharedRun = (daemonOrigin: string, token: string) =>
  getJson<ReplayPayload>(daemonOrigin + "/shared/" + encodeURIComponent(token), {});
