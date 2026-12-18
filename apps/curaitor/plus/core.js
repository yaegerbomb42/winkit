// Pulse Plus — pure logic (no DOM access). Imported by plus/main.js and tests.
//
// Everything here is deterministic and dependency-free so it can run in the
// browser and under `node --test`.

export const STORAGE_KEY = "pulse-plus-saved-v1";
export const SHARE_PREFIX = "#pulse=";
export const APP_MARKER = "/apps/curaitor";
export const MAX_SAVED = 250;

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

export function normalizeText(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function isWordChar(ch) {
  return ch >= "a" && ch <= "z";
}

// Score a single token against normalized text. Returns -1 when the token
// cannot be found even as a subsequence.
// Substring hits score high (earlier + word-boundary hits score higher);
// subsequence-only hits score lower but still count as a fuzzy match.
function scoreToken(token, text) {
  const idx = text.indexOf(token);
  if (idx !== -1) {
    let score = 100 - Math.min(idx, 60);
    if (idx === 0 || !isWordChar(text[idx - 1])) score += 25;
    return score;
  }
  // Fuzzy subsequence fallback (e.g. "hadIII" -> "hades iii" won't, but
  // "hdiii" -> "hades iii" will). The match must stay within a bounded span:
  // over a long card body almost any short token is a subsequence somewhere,
  // which would make every card match every search.
  const maxSpan = token.length * 2 + 4;
  let best = -1;
  let start = text.indexOf(token[0]);
  while (start !== -1) {
    let pos = start;
    let ok = true;
    for (let i = 1; i < token.length; i++) {
      const found = text.indexOf(token[i], pos + 1);
      if (found === -1 || found - start + 1 > maxSpan) { ok = false; break; }
      pos = found;
    }
    if (ok) {
      const span = pos - start + 1;
      let score = 40 - (span - token.length);
      if (start === 0 || !isWordChar(text[start - 1])) score += 6;
      if (best === -1 || score > best) best = score;
      if (span === token.length) break;
    }
    start = text.indexOf(token[0], start + 1);
  }
  return best;
}

/**
 * Fuzzy score of `query` against `text`.
 * - Empty query scores 0 (matches everything).
 * - Every whitespace-separated token must match (substring or subsequence).
 * Returns -1 for no match, otherwise a positive score (higher is better).
 */
export function fuzzyScore(query, text) {
  const q = normalizeText(query);
  const t = normalizeText(text);
  if (!q) return 0;
  if (!t) return -1;
  let total = 0;
  for (const token of q.split(" ")) {
    const s = scoreToken(token, t);
    if (s < 0) return -1;
    total += s;
  }
  return total;
}

export function fuzzyMatch(query, text) {
  return fuzzyScore(query, text) >= 0;
}

export function slugify(value) {
  const s = normalizeText(value)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return s || "item";
}

export function hashString(value) {
  const s = String(value ?? "");
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function stableItemId(title, source = "", text = "") {
  const slug = slugify(title || text);
  return `${slug}-${hashString(`${title}|${source}|${String(text).slice(0, 200)}`)}`;
}

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------

function cleanField(value, max) {
  const s = String(value ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/** Normalize any raw object into a saved/feed item (never throws). */
export function normalizeItem(raw, savedAt = null) {
  const r = raw && typeof raw === "object" ? raw : {};
  const title = cleanField(r.title, 240) || cleanField(r.text, 80);
  const text = cleanField(r.text ?? r.summary ?? r.title, 4000);
  const source = cleanField(r.source, 120);
  const author = cleanField(r.author, 120);
  const domain = cleanField(r.domain, 60);
  const url = cleanField(r.url, 500);
  const id = cleanField(r.id, 120) || stableItemId(title, source, text);
  return {
    id,
    title: title || "Untitled",
    text: text || title || "Untitled",
    author,
    source,
    domain,
    url,
    savedAt: typeof r.savedAt === "string" && r.savedAt ? r.savedAt : savedAt,
  };
}

export function itemHaystack(item) {
  const it = item && typeof item === "object" ? item : {};
  const tags = Array.isArray(it.tags) ? it.tags.join(" ") : "";
  return [it.title, it.text, it.domain, it.source, it.author, tags]
    .filter(Boolean)
    .join(" ");
}

// ---------------------------------------------------------------------------
// Presets
// ---------------------------------------------------------------------------

export const PRESETS = [
  { id: "all", label: "All", keywords: [], domains: [] },
  {
    id: "tech-ai",
    label: "Tech & AI",
    keywords: [
      "ai", "tech", "llm", "agent", "karpathy", "tldraw", "whiteboard",
      "internet splitting", "artificial intelligence", "software", "model",
      "stratechery",
    ],
    domains: ["Tech", "AI", "Tools"],
  },
  {
    id: "games",
    label: "Games",
    keywords: ["game", "gaming", "hades", "roguelike", "indie game", "supergiant"],
    domains: ["Gaming"],
  },
  {
    id: "film-tv",
    label: "Film & TV",
    keywords: [
      "film", "movie", "cinema", "golden globes", "awards", "blockbuster",
      "documentary", "a24", "sinners", "letterboxd",
    ],
    domains: ["Film", "Entertainment", "Documentary"],
  },
  {
    id: "food",
    label: "Food",
    keywords: ["ramen", "food", "michelin", "restaurant", "shoyu", "bowl"],
    domains: ["Food"],
  },
  {
    id: "style",
    label: "Style",
    keywords: [
      "fashion", "style", "luxury", "beauty", "rare beauty", "makeup",
      "trend", "sportlux", "selena",
    ],
    domains: ["Style", "Pop Culture"],
  },
  {
    id: "music-art",
    label: "Music & Art",
    keywords: [
      "music", "album", "kendrick", "hiphop", "hip-hop", "pitchfork",
      "sculpture", "moma", "installation",
    ],
    domains: ["Music", "Art"],
  },
];

export function presetById(id) {
  return PRESETS.find((p) => p.id === id) || PRESETS[0];
}

export function itemMatchesPreset(item, presetOrId) {
  const preset = typeof presetOrId === "string" ? presetById(presetOrId) : presetOrId;
  if (!preset || preset.id === "all") return true;
  const it = item && typeof item === "object" ? item : { text: String(item ?? "") };
  if (it.domain && preset.domains.some((d) => normalizeText(d) === normalizeText(it.domain))) {
    return true;
  }
  const haystack = normalizeText(itemHaystack(it));
  return preset.keywords.some((k) => haystack.includes(normalizeText(k)));
}

export function filterByPreset(items, presetOrId) {
  const list = Array.isArray(items) ? items : [];
  return list.filter((item) => itemMatchesPreset(item, presetOrId));
}

// ---------------------------------------------------------------------------
// Search / filter combination
// ---------------------------------------------------------------------------

/** Items matching query + preset, in original order, with scores attached. */
export function filterItems(items, { query = "", preset = "all" } = {}) {
  const list = Array.isArray(items) ? items : [];
  const out = [];
  for (const item of list) {
    if (!itemMatchesPreset(item, preset)) continue;
    const score = fuzzyScore(query, itemHaystack(item));
    if (score < 0) continue;
    out.push({ item, score });
  }
  return out;
}

/** Ranked search results (best score first, stable for ties). */
export function rankSearch(items, query) {
  const list = Array.isArray(items) ? items : [];
  return list
    .map((item, index) => ({ item, index, score: fuzzyScore(query, itemHaystack(item)) }))
    .filter((r) => r.score >= 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ item, score }) => ({ item, score }));
}

/** Wrap-around focus movement for j/k navigation. */
export function moveFocusIndex(current, delta, total) {
  if (!total || total <= 0) return -1;
  if (current < 0 || current >= total) return delta < 0 ? total - 1 : 0;
  return (((current + delta) % total) + total) % total;
}

// ---------------------------------------------------------------------------
// Saved-item store (localStorage or any {getItem,setItem,removeItem} shim)
// ---------------------------------------------------------------------------

export function createSavedStore(storage) {
  let memory = [];
  let persistent = storage && typeof storage.getItem === "function";

  function load() {
    if (!persistent) return memory;
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      const arr = Array.isArray(parsed) ? parsed : parsed?.items;
      if (!Array.isArray(arr)) return [];
      const seen = new Set();
      const items = [];
      for (const rawItem of arr) {
        const item = normalizeItem(rawItem);
        if (!item.title || seen.has(item.id)) continue;
        seen.add(item.id);
        items.push(item);
        if (items.length >= MAX_SAVED) break;
      }
      memory = items;
      return items;
    } catch {
      persistent = false;
      return memory;
    }
  }

  function save() {
    memory = itemsRef.slice();
    if (!persistent) return;
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, items: memory }));
    } catch {
      persistent = false; // quota / private mode: keep working in memory
    }
  }

  let itemsRef = load();

  return {
    list() {
      return itemsRef.map((i) => ({ ...i }));
    },
    size() {
      return itemsRef.length;
    },
    has(id) {
      return itemsRef.some((i) => i.id === id);
    },
    add(rawItem, savedAt = null) {
      const item = normalizeItem(rawItem, savedAt || new Date().toISOString());
      if (itemsRef.some((i) => i.id === item.id)) return false;
      if (itemsRef.length >= MAX_SAVED) return false;
      itemsRef = [item, ...itemsRef];
      save();
      return true;
    },
    remove(id) {
      const before = itemsRef.length;
      itemsRef = itemsRef.filter((i) => i.id !== id);
      if (itemsRef.length !== before) save();
      return itemsRef.length !== before;
    },
    toggle(rawItem) {
      const item = normalizeItem(rawItem);
      if (itemsRef.some((i) => i.id === item.id)) {
        itemsRef = itemsRef.filter((i) => i.id !== item.id);
        save();
        return false;
      }
      if (itemsRef.length >= MAX_SAVED) return false;
      itemsRef = [normalizeItem(item, new Date().toISOString()), ...itemsRef];
      save();
      return true;
    },
    clear() {
      itemsRef = [];
      memory = [];
      if (persistent) {
        try {
          storage.removeItem(STORAGE_KEY);
        } catch {
          persistent = false;
        }
      } else {
        save();
      }
    },
    importItems(rawItems) {
      const incoming = (Array.isArray(rawItems) ? rawItems : []).map((r) => normalizeItem(r));
      let added = 0;
      let skipped = 0;
      const seen = new Set(itemsRef.map((i) => i.id));
      for (const item of incoming) {
        if (!item.title || seen.has(item.id) || itemsRef.length >= MAX_SAVED) {
          skipped++;
          continue;
        }
        seen.add(item.id);
        itemsRef = [...itemsRef, item.savedAt ? item : { ...item, savedAt: new Date().toISOString() }];
        added++;
      }
      if (added) save();
      return { added, skipped, items: itemsRef.map((i) => ({ ...i })) };
    },
  };
}

// ---------------------------------------------------------------------------
// Export / import
// ---------------------------------------------------------------------------

export function buildExportJSON(items) {
  const list = (Array.isArray(items) ? items : []).map((i) => normalizeItem(i));
  return JSON.stringify({ app: "pulse", version: 1, count: list.length, items: list }, null, 2);
}

function escapeMdTitle(s) {
  return String(s ?? "").replace(/\s+/g, " ").trim().replace(/^#+\s*/, "");
}

export function buildMarkdown(items) {
  const list = (Array.isArray(items) ? items : []).map((i) => normalizeItem(i));
  const lines = [`# Pulse — Saved items (${list.length})`, ""];
  if (list.length === 0) {
    lines.push("_No saved items yet._", "");
    return lines.join("\n");
  }
  for (const item of list) {
    lines.push(`## ${escapeMdTitle(item.title)}`, "");
    const meta = [item.source, item.domain, item.author].filter(Boolean).join(" · ");
    if (meta) lines.push(meta, "");
    if (item.text && normalizeText(item.text) !== normalizeText(item.title)) {
      lines.push(item.text, "");
    }
    if (item.url) lines.push(`[Open link](${item.url})`, "");
    lines.push("---", "");
  }
  return lines.join("\n");
}

/** Parse an exported JSON file. Throws Error with a readable message. */
export function parseImportJSON(text) {
  let parsed;
  try {
    parsed = JSON.parse(String(text ?? ""));
  } catch {
    throw new Error("That file is not valid JSON.");
  }
  const arr = Array.isArray(parsed) ? parsed : parsed?.items;
  if (!Array.isArray(arr)) {
    throw new Error("Expected a JSON array of saved items (or an object with an items array).");
  }
  return arr.map((r) => normalizeItem(r)).filter((i) => i.title || i.text);
}

// ---------------------------------------------------------------------------
// Share-hash state: #pulse=<base64url(JSON {v, preset, items})>
// ---------------------------------------------------------------------------

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function bytesToBase64Url(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += B64[(triple >> 18) & 63];
    out += B64[(triple >> 12) & 63];
    if (i + 1 < bytes.length) out += B64[(triple >> 6) & 63];
    if (i + 2 < bytes.length) out += B64[triple & 63];
  }
  return out.replace(/\+/g, "-").replace(/\//g, "_");
}

function base64UrlToBytes(payload) {
  const clean = String(payload ?? "").replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) throw new Error("invalid base64url");
  const padded = clean + "=".repeat((4 - (clean.length % 4)) % 4);
  const bytes = [];
  for (let i = 0; i < padded.length; i += 4) {
    const c0 = B64.indexOf(padded[i]);
    const c1 = B64.indexOf(padded[i + 1]);
    const c2 = padded[i + 2] === "=" ? 0 : B64.indexOf(padded[i + 2]);
    const c3 = padded[i + 3] === "=" ? 0 : B64.indexOf(padded[i + 3]);
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) throw new Error("invalid base64url");
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    bytes.push((triple >> 16) & 255);
    if (padded[i + 2] !== "=") bytes.push((triple >> 8) & 255);
    if (padded[i + 3] !== "=") bytes.push(triple & 255);
  }
  return new Uint8Array(bytes);
}

function sanitizeShareState(raw) {
  if (!raw || typeof raw !== "object") return null;
  const presetId = typeof raw.preset === "string" ? raw.preset : "all";
  const preset = presetById(presetId).id;
  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  const seen = new Set();
  const items = [];
  for (const r of rawItems) {
    const item = normalizeItem(r);
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    items.push(item);
    if (items.length >= MAX_SAVED) break;
  }
  return { v: 1, preset, items };
}

/** Encode {preset, items} into a base64url payload (no "#pulse=" prefix). */
export function encodeShareState(state) {
  const clean = sanitizeShareState(state) || { v: 1, preset: "all", items: [] };
  const json = JSON.stringify(clean);
  return bytesToBase64Url(new TextEncoder().encode(json));
}

/** Decode a payload produced by encodeShareState. Returns null when invalid. */
export function decodeShareState(payload) {
  try {
    const bytes = base64UrlToBytes(String(payload ?? "").trim());
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    return sanitizeShareState(parsed);
  } catch {
    return null;
  }
}

export function encodeShareHash(state) {
  return `${SHARE_PREFIX}${encodeShareState(state)}`;
}

/**
 * Extract shared state from a hash string ("#pulse=..."), a bare payload,
 * or a full URL. Returns null when there is no valid share state.
 */
export function parseShareHash(input) {
  if (!input || typeof input !== "string") return null;
  let payload = null;
  const idx = input.indexOf(SHARE_PREFIX);
  if (idx !== -1) payload = input.slice(idx + SHARE_PREFIX.length);
  else if (/^[A-Za-z0-9_-]+$/.test(input.trim())) payload = input.trim();
  if (!payload) return null;
  payload = payload.split(/[&#]/)[0];
  return payload ? decodeShareState(payload) : null;
}

// ---------------------------------------------------------------------------
// Routing / asset path helpers (the prebuilt bundle assumes it is served
// from the origin root: BrowserRouter path "/" and image srcs "/assets/…")
// ---------------------------------------------------------------------------

function dirOf(pathname) {
  const p = String(pathname || "/");
  if (p.endsWith("/")) return p;
  const idx = p.lastIndexOf("/");
  return idx === -1 ? "/" : p.slice(0, idx + 1);
}

/**
 * Split a pathname served under /apps/curaitor/ into the path the bundle's
 * router expects ("/…") plus the real mount prefix ("/apps/curaitor/").
 */
export function stripAppPrefix(pathname, marker = APP_MARKER) {
  const p = String(pathname || "/");
  const idx = marker ? p.indexOf(marker) : -1;
  if (idx === -1) {
    return { stripped: p, mount: dirOf(p), hasPrefix: false, original: p };
  }
  let rest = p.slice(idx + marker.length);
  if (rest === "") rest = "/";
  if (!rest.startsWith("/")) rest = `/${rest}`;
  return {
    stripped: rest,
    mount: `${p.slice(0, idx + marker.length)}/`,
    hasPrefix: true,
    original: p,
  };
}

/** Rewrite a root-absolute "/assets/<file>" src so it resolves under `mount`. */
export function rewriteAssetPath(src, mount) {
  if (typeof src !== "string" || !mount || mount === "/") return src;
  const m = src.match(/^\/assets\/([^/?#]+)((?:[?#].*)?)$/);
  if (!m) return src;
  const base = mount.endsWith("/") ? mount : `${mount}/`;
  return `${base}assets/${m[1]}${m[2] || ""}`;
}
