// Journal recall: a small in-memory inverted index over journal events
// ({ id, text, ts }) with BM25-ish ranking, phrase boost, and stopword
// filtering. Purpose: given a pile of journal entries, surface the few
// that actually mention a fact being recalled — a rare-term fact buried
// in ~150 routine entries should come back in the top 3.
//
// Design:
// - Index: term -> Map(docKey -> term frequency). Scoring walks only the
//   posting lists of query terms; documents are never scanned wholesale.
// - Ranking: textbook BM25 (k1=1.2, b=0.75 by default, matching
//   daemon/platform/search-service.mjs) with the Robertson IDF
//   ln(1 + (N - df + 0.5) / (df + 0.5)). Query terms are de-duplicated
//   before scoring so repeating a word cannot inflate a score.
// - Phrase boost: if the query's content tokens appear contiguously, in
//   order, in a document's content-token sequence, its BM25 score is
//   multiplied by `phraseBoost` (default 2). Two documents with identical
//   term frequencies and lengths score identically under BM25, so the
//   boost is what separates "red fox runs" from "fox ... red".
// - Stopwords are dropped at index time and query time, so a
//   stopword-only query matches nothing and common words never enter
//   the posting lists.
// - Ties break deterministically: higher score, then newer ts, then id.
//
// search() returns [{ id, text, ts, snippet, score }] sorted by score
// descending. `snippet` is a bounded excerpt of the original text
// centred on the earliest matching term (original casing preserved).
// Duplicate ids replace the previous entry. This is a library core —
// no persistence, no I/O.

export const STOPWORDS = new Set([
  "a", "an", "the", "and", "or", "but", "if", "then", "else", "when",
  "at", "by", "for", "with", "about", "against", "between", "into",
  "through", "during", "before", "after", "above", "below", "to", "from",
  "up", "down", "in", "out", "on", "off", "over", "under", "again",
  "further", "once", "here", "there", "all", "any", "both", "each",
  "few", "more", "most", "other", "some", "such", "no", "nor", "not",
  "only", "own", "same", "so", "than", "too", "very", "can", "will",
  "just", "should", "now", "is", "am", "are", "was", "were", "be",
  "been", "being", "have", "has", "had", "having", "do", "does", "did",
  "doing", "would", "could", "shall", "may", "might", "must", "i",
  "you", "he", "she", "it", "we", "they", "me", "him", "her", "us",
  "them", "my", "your", "his", "its", "our", "their", "this", "that",
  "these", "those", "as", "of",
]);

const DEFAULT_K1 = 1.2;
const DEFAULT_B = 0.75;
const DEFAULT_PHRASE_BOOST = 2;
const DEFAULT_LIMIT = 10;
const SNIPPET_BEFORE = 60;
const SNIPPET_AFTER = 120;

/** Lowercase unicode alphanumeric tokens, stopwords removed. */
export function tokenize(text) {
  return rawTokenize(text).filter((t) => !STOPWORDS.has(t));
}

/** Lowercase unicode alphanumeric tokens, stopwords kept. Terms capped at 64 chars. */
export function rawTokenize(text) {
  if (typeof text !== "string") return [];
  const out = [];
  for (const m of text.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)) {
    out.push([...m[0]].slice(0, 64).join(""));
  }
  return out;
}

function keyOf(id) {
  return String(id);
}

function checkEvent(event) {
  if (typeof event !== "object" || event === null || Array.isArray(event)) {
    throw new TypeError("journal event must be an object { id, text, ts }");
  }
  const { id, text } = event;
  const idOk = (typeof id === "string" && id.length > 0)
    || (typeof id === "number" && Number.isFinite(id));
  if (!idOk) throw new TypeError("journal event id must be a non-empty string or a finite number");
  if (typeof text !== "string") throw new TypeError("journal event text must be a string");
  return { id, text, ts: event.ts ?? 0 };
}

function limitValue(raw) {
  if (typeof raw !== "number" && typeof raw !== "string") {
    throw new TypeError("search limit must be a number");
  }
  const n = Number(raw);
  if (Number.isNaN(n)) return DEFAULT_LIMIT;
  if (n === Infinity) return Number.MAX_SAFE_INTEGER;
  if (n === -Infinity) return 0;
  return Math.max(0, Math.floor(n));
}

function checkLimit(options) {
  if (typeof options === "number" || typeof options === "string") return limitValue(options);
  if (options && typeof options === "object") {
    const raw = options.limit ?? options.topK ?? options.k;
    if (raw !== undefined) return limitValue(raw);
  }
  return DEFAULT_LIMIT;
}

function tsValue(ts) {
  if (typeof ts === "number" && Number.isFinite(ts)) return ts;
  if (ts instanceof Date) {
    const t = ts.getTime();
    return Number.isFinite(t) ? t : 0;
  }
  if (typeof ts === "string" && ts.trim() !== "") {
    const trimmed = ts.trim();
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(trimmed)) return Number(trimmed);
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

/** Does `phrase` occur as a contiguous subsequence of `tokens`? */
function containsPhrase(tokens, phrase) {
  if (phrase.length < 2 || phrase.length > tokens.length) return false;
  outer: for (let i = 0; i + phrase.length <= tokens.length; i++) {
    for (let j = 0; j < phrase.length; j++) {
      if (tokens[i + j] !== phrase[j]) continue outer;
    }
    return true;
  }
  return false;
}

function makeSnippet(text, terms) {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= SNIPPET_BEFORE + SNIPPET_AFTER) return flat;
  const lower = flat.toLowerCase();
  let idx = -1;
  for (const term of terms) {
    const at = lower.indexOf(term);
    if (at !== -1 && (idx === -1 || at < idx)) idx = at;
  }
  if (idx === -1) return flat.slice(0, SNIPPET_BEFORE + SNIPPET_AFTER) + "…";
  let start = Math.max(0, idx - SNIPPET_BEFORE);
  let end = Math.min(flat.length, idx + SNIPPET_AFTER);
  // Snap to word boundaries so the excerpt does not start/end mid-word.
  if (start > 0) {
    const sp = flat.indexOf(" ", start);
    if (sp !== -1 && sp < idx) start = sp + 1;
  }
  if (end < flat.length) {
    const sp = flat.lastIndexOf(" ", end);
    if (sp > idx) end = sp;
  }
  return (start > 0 ? "…" : "") + flat.slice(start, end) + (end < flat.length ? "…" : "");
}

export class JournalRecall {
  #docs = new Map(); // key -> { id, text, ts, tokens, termFreq, len }
  #postings = new Map(); // term -> Map(key -> tf)
  #totalLen = 0;
  #k1;
  #b;
  #phraseBoost;

  /**
   * Accepts either an options object ({ k1, b, phraseBoost }) or, for
   * convenience, an initial events array as the first argument:
   * new JournalRecall(events) / new JournalRecall(events, options).
   */
  constructor(eventsOrOptions = {}, maybeOptions = {}) {
    let events = [];
    let opts = eventsOrOptions ?? {};
    if (Array.isArray(eventsOrOptions)) {
      events = eventsOrOptions;
      opts = maybeOptions ?? {};
    } else if (maybeOptions && Object.keys(maybeOptions).length > 0) {
      opts = { ...opts, ...maybeOptions };
    }
    const { k1 = DEFAULT_K1, b = DEFAULT_B, phraseBoost = DEFAULT_PHRASE_BOOST } = opts;
    if (typeof k1 !== "number" || !Number.isFinite(k1) || k1 < 0) {
      throw new TypeError("k1 must be a non-negative finite number");
    }
    if (typeof b !== "number" || !Number.isFinite(b) || b < 0 || b > 1) {
      throw new TypeError("b must be a finite number between 0 and 1");
    }
    if (typeof phraseBoost !== "number" || !Number.isFinite(phraseBoost) || phraseBoost < 0) {
      throw new TypeError("phraseBoost must be a non-negative finite number");
    }
    this.#k1 = k1;
    this.#b = b;
    this.#phraseBoost = phraseBoost;
    if (events.length > 0) this.addAll(events);
  }

  get size() {
    return this.#docs.size;
  }

  has(id) {
    return this.#docs.has(keyOf(id));
  }

  get(id) {
    const doc = this.#docs.get(keyOf(id));
    return doc ? { id: doc.id, text: doc.text, ts: doc.ts } : undefined;
  }

  /** Index one event { id, text, ts }. Re-adding an id replaces it. Chainable. */
  add(event) {
    const { id, text, ts } = checkEvent(event);
    const key = keyOf(id);
    if (this.#docs.has(key)) this.remove(id);
    const tokens = tokenize(text);
    const termFreq = new Map();
    for (const t of tokens) termFreq.set(t, (termFreq.get(t) ?? 0) + 1);
    this.#docs.set(key, { id, text, ts, tokens, termFreq, len: tokens.length });
    this.#totalLen += tokens.length;
    for (const [term, tf] of termFreq) {
      let posting = this.#postings.get(term);
      if (!posting) this.#postings.set(term, (posting = new Map()));
      posting.set(key, tf);
    }
    return this;
  }

  addAll(events) {
    if (!Array.isArray(events)) throw new TypeError("addAll expects an array of events");
    for (const e of events) this.add(e);
    return this;
  }

  remove(id) {
    const key = keyOf(id);
    const doc = this.#docs.get(key);
    if (!doc) return false;
    for (const term of doc.termFreq.keys()) {
      const posting = this.#postings.get(term);
      if (!posting) continue;
      posting.delete(key);
      if (posting.size === 0) this.#postings.delete(term);
    }
    this.#totalLen -= doc.len;
    this.#docs.delete(key);
    return true;
  }

  clear() {
    this.#docs.clear();
    this.#postings.clear();
    this.#totalLen = 0;
    return this;
  }

  /**
   * BM25-ish search. `options` is a limit number or
   * { limit | topK | k }. Returns [{ id, text, ts, snippet, score }],
   * best first; [] for an empty/stopword-only query or an empty index.
   */
  search(query, options) {
    if (typeof query !== "string") throw new TypeError("query must be a string");
    const limit = checkLimit(options);
    if (limit === 0 || this.#docs.size === 0) return [];
    const phrase = tokenize(query);
    if (phrase.length === 0) return [];
    const terms = [...new Set(phrase)];
    const n = this.#docs.size;
    const avgLen = this.#totalLen / n;
    if (!(avgLen > 0)) return [];

    const scores = new Map(); // key -> score
    for (const term of terms) {
      const posting = this.#postings.get(term);
      if (!posting) continue;
      const df = posting.size;
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
      for (const [key, tf] of posting) {
        const doc = this.#docs.get(key);
        const denom = tf + this.#k1 * (1 - this.#b + (this.#b * doc.len) / avgLen);
        const s = idf * ((tf * (this.#k1 + 1)) / denom);
        scores.set(key, (scores.get(key) ?? 0) + s);
      }
    }

    const results = [];
    for (const [key, score] of scores) {
      const doc = this.#docs.get(key);
      let finalScore = score;
      if (this.#phraseBoost !== 1 && containsPhrase(doc.tokens, phrase)) {
        finalScore = score * this.#phraseBoost;
      }
      results.push({
        id: doc.id,
        text: doc.text,
        ts: doc.ts,
        snippet: makeSnippet(doc.text, terms),
        score: finalScore,
      });
    }
    results.sort((x, y) => (y.score - x.score)
      || (tsValue(y.ts) - tsValue(x.ts))
      || (String(x.id) < String(y.id) ? -1 : String(x.id) > String(y.id) ? 1 : 0));
    return results.slice(0, limit);
  }

  /** Alias for search(). */
  query(q, options) {
    return this.search(q, options);
  }

  /** Alias for search(). */
  recall(q, options) {
    return this.search(q, options);
  }
}

/** Build a JournalRecall, optionally pre-loaded with events. */
export function createJournalRecall(events, options) {
  const index = new JournalRecall(options);
  if (events !== undefined) index.addAll(events);
  return index;
}

export default JournalRecall;
