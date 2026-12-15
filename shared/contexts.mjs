/**
 * Context state contract shared by the host daemon, the VM contexts MCP and the UI.
 *
 * One tiny sidecar per workspace, `<workspace>/.winkit/contexts/state.json`:
 *
 *   { "version": 1, "states": { "<context-id>": "pinned" | "pruned" } }
 *
 * An id that is absent is "auto". The index stays the source of truth for which
 * contexts exist; this file only carries the user's pin/prune decisions. Every
 * function here is pure (no fs, no daemon imports) so the daemon, the MCP shim
 * and tests can share exactly one interpretation of the state.
 */

export const CONTEXT_STATE_VERSION = 1;
export const CONTEXT_STATES = ["pinned", "auto", "pruned"];
export const CONTEXT_STATE_FILE = ".winkit/contexts/state.json";
export const CONTEXT_CHARS_PER_TOKEN = 4;
/** Hard cap for one pinned body in the prompt summary. */
export const CONTEXT_PINNED_ITEM_TOKENS = 2000;
/** Total pinned budget: min(this, share of the per-turn max context). */
export const CONTEXT_PINNED_TOTAL_TOKENS = 8000;
export const CONTEXT_PINNED_BUDGET_SHARE = 0.1;
/** Auto contexts keep the historical one-liner list, capped like before. */
export const CONTEXT_SUMMARY_AUTO_MAX = 40;

const CONTEXT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,199}$/;
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** True for an id that can safely be used as an object key and shown in a prompt. */
export function isContextId(id) {
  return typeof id === "string" && CONTEXT_ID_RE.test(id) && !DANGEROUS_KEYS.has(id);
}

const emptyState = () => ({ version: CONTEXT_STATE_VERSION, states: {} });

/**
 * Accepts both the full sidecar object ({ version, states }) and a bare
 * `{ <id>: state }` map, so a caller can never silently lose every state by
 * passing the inner map.
 */
function stateMap(state) {
  if (!state || typeof state !== "object" || Array.isArray(state)) return {};
  const inner = state.states;
  if (inner && typeof inner === "object" && !Array.isArray(inner)) return inner;
  return state;
}

/**
 * Defensive read: anything malformed is dropped and the result is always a
 * usable `{ version, states }`. "auto" is represented by absence.
 */
export function normalizeContextState(raw) {
  const out = emptyState();
  for (const [id, value] of Object.entries(stateMap(raw))) {
    if (!isContextId(id) || DANGEROUS_KEYS.has(id)) continue;
    if (value !== "pinned" && value !== "pruned") continue; // auto = absent
    out.states[id] = value;
  }
  return out;
}

/** State of one id: "pinned" | "pruned", or "auto" when absent. Accepts a full object or a bare map. */
export function contextStateOf(state, id) {
  const value = stateMap(state)[id];
  return value === "pinned" || value === "pruned" ? value : "auto";
}

/** Returns a new normalized state with one id set (auto deletes the entry). */
export function applyContextStateChange(state, id, next) {
  if (!isContextId(id)) throw new Error("invalid context id");
  if (!CONTEXT_STATES.includes(next)) throw new Error("state must be pinned, auto or pruned");
  const out = normalizeContextState(state);
  if (next === "auto") delete out.states[id];
  else out.states[id] = next;
  return out;
}

/** Validates a POST /contexts/state payload; 400 for bad input, 404 for unknown ids. */
export function validateContextStateChange(input, knownIds = null) {
  const id = input && typeof input.id === "string" ? input.id.trim() : "";
  const state = input && typeof input.state === "string" ? input.state : "";
  if (!isContextId(id)) return { ok: false, status: 400, error: "invalid context id" };
  if (!CONTEXT_STATES.includes(state)) return { ok: false, status: 400, error: "state must be pinned, auto or pruned" };
  if (Array.isArray(knownIds) && !knownIds.includes(id)) return { ok: false, status: 404, error: "unknown context id" };
  return { ok: true, id, state };
}

/** Stamps every index entry with its state (absent = auto). */
export function mergeContextState(entries, state) {
  return (Array.isArray(entries) ? entries : []).map((entry) => ({ ...(entry || {}), state: contextStateOf(state, entry && entry.id) }));
}

/** The GET /contexts/state payload: current index entries plus the raw state map. */
export function contextStatePayload(entries, state, maxContextTokens) {
  const normalized = normalizeContextState(state);
  const budget = Number(maxContextTokens);
  return {
    version: CONTEXT_STATE_VERSION,
    maxContextTokens: Number.isFinite(budget) && budget > 0 ? Math.round(budget) : 200000,
    states: normalized.states,
    contexts: mergeContextState(entries, normalized).map(({ id, name, kind, state }) => ({ id, name: name || id, kind: kind || "file", state })),
  };
}

/**
 * Inlines the body of every pinned context into its index entry (capped), so
 * the prompt summary stays pure over the written index. `readBody(entry,
 * maxChars)` returns the text; callers should read at most maxChars (+1 to
 * know it was truncated) instead of loading a huge file whole.
 */
export function withPinnedBodies(entries, state, readBody, { perItemTokens = CONTEXT_PINNED_ITEM_TOKENS } = {}) {
  const capChars = Math.max(0, Math.round(perItemTokens)) * CONTEXT_CHARS_PER_TOKEN;
  return (Array.isArray(entries) ? entries : []).map((entry) => {
    if (contextStateOf(state, entry && entry.id) !== "pinned") return entry;
    let text = "";
    try {
      const maxChars = capChars + 1;
      text = String((typeof readBody === "function" ? readBody(entry, maxChars) : "") ?? "").slice(0, maxChars);
    } catch {
      text = "";
    }
    const truncated = text.length > capChars;
    return {
      ...entry,
      // The exact total is unknown when the read was capped; the summary marker
      // then reports only what was shown.
      pinnedChars: truncated ? null : text.length,
      pinnedText: truncated ? text.slice(0, capChars) : text,
      ...(truncated ? { pinnedTruncated: true } : {}),
    };
  });
}

/** Neutralizes wrapper tags so an inlined body can never close the prompt block early. */
export function neutralizeContextTags(text) {
  return String(text ?? "").replace(/<(\/?)(winkit_contexts)\b/gi, "&lt;$1$2");
}

const oneLineText = (value, max) => {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
};

const indentBody = (text) =>
  String(text ?? "")
    .split(/\r?\n/)
    .map((line) => "    " + line)
    .join("\n");

/** Guaranteed body chars per shown pinned entry before any remainder is distributed. */
export const CONTEXT_PINNED_FLOOR_CHARS = 500;
/** Smallest body worth showing for an entry (keeps headers from starving everyone). */
const CONTEXT_MIN_BODY_CHARS = 40;
/** Room kept for the truncation marker when the budget allows it. */
const CONTEXT_MARKER_RESERVE = 100;

const headerLine = (entry) => "- [pinned] " + String(entry.id) + " · " + oneLineText(entry.name || entry.id, 80) + " (" + (entry.kind || "file") + ")";
const unavailableLine = (id) => '    (body unavailable; read_context {"id":"' + id + '"} to try again)';
const markerLine = (id, shown, total) => "    …truncated at " + shown + (total ? " of " + total : "") + ' chars; read_context {"id":"' + id + '"} for the rest';
const omissionLine = (n) => "- …" + n + " more pinned context" + (n === 1 ? "" : "s") + " omitted; read_context by id";

/**
 * Lines for pinned contexts, in index order, under two caps: per item and in
 * total (min 8000 tokens, 10% of the per-turn budget). Entries are expected to
 * carry `state` (see mergeContextState).
 *
 * Allocation is a starvation guard, not first-come: every shown entry gets a
 * floor (500 chars when the budget allows), then the remainder is distributed
 * in index order because curator order is priority. Every emitted line --
 * headers, bodies and markers -- is charged to the total cap, so the result can
 * never overshoot it; entries that do not fit are omitted with one line naming
 * how many remain.
 */
export function pinnedSummaryLines(entries, { maxContextTokens = 200000, perItemTokens = CONTEXT_PINNED_ITEM_TOKENS, totalTokens = CONTEXT_PINNED_TOTAL_TOKENS, budgetShare = CONTEXT_PINNED_BUDGET_SHARE, floorChars = CONTEXT_PINNED_FLOOR_CHARS } = {}) {
  const pinned = (Array.isArray(entries) ? entries : []).filter((entry) => entry && entry.state === "pinned");
  if (!pinned.length) return [];
  const budget = Number(maxContextTokens) > 0 ? Number(maxContextTokens) : 200000;
  const capChars = Math.max(0, Math.min(totalTokens, Math.floor(budget * budgetShare))) * CONTEXT_CHARS_PER_TOKEN;
  if (capChars <= 0) return [];
  const itemCapChars = Math.max(0, Math.round(perItemTokens)) * CONTEXT_CHARS_PER_TOKEN;
  const headers = pinned.map(headerLine);

  // Pass 1: how many entries fit with a guaranteed body and the omission line?
  let headerTotal = 0;
  let shown = 0;
  for (let i = 0; i < pinned.length; i++) {
    const omittedAfter = pinned.length - (i + 1);
    const reserve = omittedAfter > 0 ? omissionLine(omittedAfter).length + 1 : 0;
    const cost = headers[i].length + 1 + CONTEXT_MIN_BODY_CHARS;
    if (headerTotal + cost + reserve > capChars) break;
    headerTotal += headers[i].length + 1;
    shown++;
  }
  if (!shown) return [];
  const omitted = pinned.length - shown;
  const omitLen = omitted ? omissionLine(omitted).length + 1 : 0;

  // Pass 2: floor for everyone, remainder in index order. Keep the marker reserve
  // when the budget can still afford it; drop it rather than starve bodies.
  let bodyPool = Math.max(0, capChars - headerTotal - omitLen - shown * CONTEXT_MARKER_RESERVE);
  if (bodyPool < shown * CONTEXT_MIN_BODY_CHARS) bodyPool = Math.max(0, capChars - headerTotal - omitLen);
  const wants = pinned.slice(0, shown).map((entry) => Math.min(itemCapChars, String(entry.pinnedText ?? "").length));
  const floor = Math.min(Math.max(0, Math.round(floorChars)), Math.floor(bodyPool / Math.max(1, shown)));
  const alloc = wants.map((want) => Math.min(want, floor));
  let spare = bodyPool - alloc.reduce((a, b) => a + b, 0);
  for (let i = 0; i < alloc.length && spare > 0; i++) {
    const more = Math.min(wants[i] - alloc[i], spare);
    alloc[i] += more;
    spare -= more;
  }

  // Pass 3: emit exact lines; `push` is the hard cap for every single line.
  const lines = [];
  let used = 0;
  const push = (line) => {
    if (!line || used + line.length + 1 > capChars) return false;
    lines.push(line);
    used += line.length + 1;
    return true;
  };
  for (let i = 0; i < shown; i++) {
    const entry = pinned[i];
    // Never emit a header without at least its guaranteed body: that would starve
    // an entry while spending the cap on its title.
    const guaranteed = Math.min(CONTEXT_MIN_BODY_CHARS, alloc[i]);
    if (used + headers[i].length + 1 + 4 + guaranteed > capChars) break;
    if (!push(headers[i])) break;
    const body = String(entry.pinnedText ?? "");
    if (!body) {
      push(unavailableLine(entry.id));
      continue;
    }
    const rawShown = body.slice(0, Math.max(0, alloc[i]));
    const indented = indentBody(neutralizeContextTags(rawShown).trimEnd());
    const room = Math.max(0, capChars - used - 1);
    if (indented) {
      const text = indented.length <= room ? indented : indented.slice(0, room);
      if (text.trim()) {
        lines.push(text);
        used += text.length + 1;
      }
    }
    const knownTotal = Number.isFinite(Number(entry.pinnedChars)) && Number(entry.pinnedChars) >= body.length ? Number(entry.pinnedChars) : null;
    if (entry.pinnedTruncated || (knownTotal !== null && knownTotal > rawShown.length)) push(markerLine(entry.id, rawShown.length, knownTotal));
  }
  const remaining = pinned.length - lines.filter((line) => line.startsWith("- [pinned]")).length;
  if (remaining) push(omissionLine(remaining));
  return lines;
}

/**
 * Inner lines of <winkit_contexts>: pinned first (bodies inlined under the
 * caps), then auto one-liners, and pruned omitted entirely.
 */
export function contextSummaryLines(index, state, options = {}) {
  const list = index && Array.isArray(index.contexts) ? index.contexts : [];
  const budget = index && Number(index.maxContextTokens) > 0 ? Number(index.maxContextTokens) : Number(options.maxContextTokens) > 0 ? Number(options.maxContextTokens) : 200000;
  const merged = mergeContextState(list, state);
  const visible = merged.filter((entry) => entry.state !== "pruned");
  if (!visible.length) return ["- (no workspace contexts yet; list_contexts shows any added later)"];
  const lines = [...pinnedSummaryLines(visible, { ...options, maxContextTokens: budget })];
  const auto = visible.filter((entry) => entry.state !== "pinned");
  const maxAuto = Math.max(0, Math.round(Number(options.maxAuto) || CONTEXT_SUMMARY_AUTO_MAX));
  for (const entry of auto.slice(0, maxAuto)) lines.push("- " + entry.id + " · " + oneLineText(entry.name || entry.id, 80) + " (" + (entry.kind || "file") + ")");
  if (auto.length > maxAuto) lines.push("- …and " + (auto.length - maxAuto) + " more (call list_contexts)");
  return lines;
}

/** Counts the visible (non-pruned) contexts, for meters and tests. */
export function visibleContextCount(entries, state) {
  const merged = mergeContextState(entries, state);
  return { total: merged.length, visible: merged.filter((entry) => entry.state !== "pruned").length, pinned: merged.filter((entry) => entry.state === "pinned").length };
}
