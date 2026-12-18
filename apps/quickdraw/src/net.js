// Leaderboard client for yaeger-api + localStorage fallback.
// Every remote call has a short timeout; failures fall back to local scores
// so the game works fully offline. `fetchImpl` and `storage` are injectable
// for tests.

export const GAME_SLUG = "quickdraw";
export const LOCAL_SCORES_KEY = "quickdraw_local_scores_v1";
export const DEFAULT_TIMEOUT_MS = 4000;
const FALLBACK_API = "https://147-224-158-118.sslip.io/api";

export function apiBase() {
  try {
    if (typeof window !== "undefined" && window.YAEGER_API) return String(window.YAEGER_API);
  } catch (e) { /* ignore */ }
  return FALLBACK_API;
}

function defaultStorage() {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch (e) {
    return null;
  }
}

function clampPlayer(name) {
  return String(name ?? "Player").trim().slice(0, 24) || "Player";
}

function clampMeta(meta) {
  return String(meta ?? "").trim().slice(0, 40);
}

function toEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  const score = Number(raw.score);
  if (!Number.isFinite(score)) return null;
  return {
    id: raw.id != null ? String(raw.id) : undefined,
    player: clampPlayer(raw.player ?? raw.name),
    score,
    meta: clampMeta(raw.meta),
    createdAt: raw.createdAt ?? null,
  };
}

/** Load locally-saved scores (sorted desc, max 30). Never throws. */
export function loadLocalScores(storage = defaultStorage()) {
  if (!storage) return [];
  try {
    const raw = JSON.parse(storage.getItem(LOCAL_SCORES_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw.map(toEntry).filter(Boolean).sort((a, b) => b.score - a.score).slice(0, 30);
  } catch (e) {
    return [];
  }
}

/** Save one score locally (sorted desc, capped at 30). Returns the entry. */
export function saveLocalScore(entry, storage = defaultStorage()) {
  const clean = toEntry(entry) || { player: "Player", score: 0, meta: "" };
  const full = {
    id: clean.id || `local-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
    player: clean.player,
    score: clean.score,
    meta: clean.meta,
    createdAt: clean.createdAt || new Date().toISOString(),
  };
  if (storage) {
    try {
      const list = loadLocalScores(storage);
      list.push(full);
      list.sort((a, b) => b.score - a.score);
      storage.setItem(LOCAL_SCORES_KEY, JSON.stringify(list.slice(0, 30)));
    } catch (e) { /* quota / privacy mode: keep the entry in-memory only */ }
  }
  return full;
}

/** Merge two score lists, de-duplicated by id, sorted desc (max 30). */
export function mergeScores(a, b) {
  const seen = new Set();
  const out = [];
  for (const e of [...(a || []), ...(b || [])]) {
    const clean = toEntry(e);
    if (!clean) continue;
    const key = clean.id || `${clean.player}|${clean.score}|${clean.createdAt}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  out.sort((x, y) => y.score - x.score);
  return out.slice(0, 30);
}

/** Run a fetch with an AbortController timeout (plus a race so stubborn fetches still time out). */
async function fetchWithTimeout(url, init, fetchImpl, timeoutMs) {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const opts = { ...(init || {}) };
  if (controller) opts.signal = controller.signal;
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try { if (controller) controller.abort(); } catch (e) { /* ignore */ }
      reject(new Error("leaderboard request timed out"));
    }, timeoutMs);
  });
  try {
    const fetched = Promise.resolve(fetchImpl(url, opts));
    fetched.catch(() => {}); // avoid unhandled rejection if the race timed out first
    return await Promise.race([fetched, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * GET the leaderboard. Resolves { scores, source: "api" | "local" }.
 * A response without a scores array (e.g. an offline-fallback shim) counts
 * as a miss and falls back to local scores.
 */
export async function fetchLeaderboard({
  game = GAME_SLUG,
  fetchImpl = (...args) => fetch(...args),
  timeoutMs = DEFAULT_TIMEOUT_MS,
  storage,
} = {}) {
  try {
    const res = await fetchWithTimeout(`${apiBase()}/games/scores?game=${encodeURIComponent(game)}`, {}, fetchImpl, timeoutMs);
    if (!res || !res.ok) throw new Error(`leaderboard HTTP ${res && res.status}`);
    const data = await res.json();
    if (!data || !Array.isArray(data.scores)) throw new Error("leaderboard response missing scores");
    const scores = data.scores.map(toEntry).filter(Boolean);
    return { scores, source: "api" };
  } catch (e) {
    return { scores: loadLocalScores(storage), source: "local" };
  }
}

/**
 * POST a score. Resolves { saved: "api" | "local", entry }.
 * On any failure (including shim responses without an entry) the score is
 * kept in localStorage.
 */
export async function submitScore(
  { player, score, meta = "" },
  { game = GAME_SLUG, fetchImpl = (...args) => fetch(...args), timeoutMs = DEFAULT_TIMEOUT_MS, storage } = {},
) {
  const body = {
    game,
    player: clampPlayer(player),
    score: Math.round(Number(score) || 0),
    meta: clampMeta(meta),
  };
  try {
    const res = await fetchWithTimeout(`${apiBase()}/games/scores`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }, fetchImpl, timeoutMs);
    if (!res || !res.ok) throw new Error(`score HTTP ${res && res.status}`);
    const data = await res.json();
    const entry = data && toEntry(data.entry);
    if (!entry) throw new Error("score response missing entry");
    return { saved: "api", entry };
  } catch (e) {
    return { saved: "local", entry: saveLocalScore(body, storage) };
  }
}
