// Step 86 — search & indexing core: privacy-scoped full-text + vector
// search over contexts/history/templates.
//
// Gap this closes (measured on origin/main 0e08dd43): grep
// searchService/fullText/invertedIndex/vectorSearch/bm25 over
// server/winkit/daemon + tests = 0 hits. There was no daemon search:
// no owner-scoped index, ranking, or permission boundary to query.
//
// Design: per-owner in-memory inverted index. Title/body are secret-
// redacted (../../shared/redact.mjs) BEFORE tokenizing or storing, so
// secret-shaped content is never indexed or snippeted verbatim.
// Incremental add/update/delete with tombstones; re-index of identical
// content is idempotent by content hash. BM25 ranking with a title
// boost and deterministic id tie-break; phrase ("...") and prefix
// (term*) queries; kind filters; bounded pagination with honest
// total/truncated. Vector search runs over caller-supplied embeddings
// (this service never calls a model) with dimension checks and cosine;
// hybrid merges normalized text+vector scores and discloses both.
// Queries are parsed, never compiled to a user regex (ReDoS-safe).
//
// Honest limits: in-memory library core, not HTTP-wired or persisted;
// snapshot()/restore() is the persistence seam. Snapshot integrity is
// HMAC-SHA256 when the caller supplies integrityKey (wiring must, from
// the vault); without a key it is a plain checksum — tamper-evident
// only against edits that do not recompute it. Embeddings are trusted
// caller input: shape/finiteness are checked, provenance is not.
// CALLER CONTRACT: ownerId must be derived from the authenticated
// session, never the request body; snapshot()/restore() are
// operator-only (they span every owner). Audit is metadata-only
// (hash-chained, no query text, doc ids hashed).
import crypto from "node:crypto";
import { redactString } from "../../shared/redact.mjs";

export const SEARCH_KINDS = Object.freeze([
  "context", "history", "template", "artifact", "run", "note",
]);
const KIND_SET = new Set(SEARCH_KINDS);

export const SEARCH_LIMITS = Object.freeze({
  docsPerOwner: 20000,
  tokensPerOwner: 4000000,
  maxDocChars: 200000,
  maxDocTokens: 20000,
  maxTitleChars: 512,
  maxIdChars: 240,
  maxQueryChars: 512,
  maxQueryTerms: 32,
  maxResults: 100,
  maxEmbeddingDim: 2048,
  maxPrefixExpansions: 256,
  maxAuditEntries: 10000,
  maxOwners: 100000,
  snippetChars: 240,
});

const PROTO_IDS = new Set(["__proto__", "constructor", "prototype"]);
const BM25_K1 = 1.2;
const BM25_B = 0.75;
const TITLE_BOOST = 3;

export class SearchError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "SearchError";
    this.code = code;
  }
}
const validation = (m) => new SearchError("VALIDATION", m);
const limit = (m) => new SearchError("LIMIT", m);
const integrity = (m) => new SearchError("INTEGRITY", m);
// One message for missing AND inaccessible: no existence leak.
const notFound = () => new SearchError("NOT_FOUND", "document not found");

const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

/** Lowercase unicode alphanumeric tokenizer; terms capped at 64 chars. */
export function tokenize(text) {
  const out = [];
  for (const m of String(text).toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)) {
    out.push([...m[0]].slice(0, 64).join(""));
  }
  return out;
}

function checkOwner(ownerId) {
  if (typeof ownerId !== "string" || ownerId.length === 0 || ownerId.length > 128
      || PROTO_IDS.has(ownerId)) {
    throw validation("ownerId must be a non-empty string of at most 128 chars");
  }
  return ownerId;
}
function checkDocId(id) {
  if (typeof id !== "string" || id.length === 0 || id.length > SEARCH_LIMITS.maxIdChars
      || PROTO_IDS.has(id)) {
    throw validation("document id must be a non-empty string of at most "
      + SEARCH_LIMITS.maxIdChars + " chars");
  }
  return id;
}
function checkEmbedding(emb) {
  if (emb == null) return null;
  if (!Array.isArray(emb) || emb.length === 0 || emb.length > SEARCH_LIMITS.maxEmbeddingDim) {
    throw validation("embedding must be an array of 1.." + SEARCH_LIMITS.maxEmbeddingDim + " numbers");
  }
  let norm = 0;
  for (const v of emb) {
    if (typeof v !== "number" || !Number.isFinite(v)) {
      throw validation("embedding values must be finite numbers");
    }
    norm += v * v;
  }
  if (norm === 0) throw validation("embedding must be non-zero");
  return { vec: emb.slice(), norm: Math.sqrt(norm) };
}

/** Parse a query into {terms, prefixes, phrases}; never builds a regex. */
function parseQuery(query) {
  if (typeof query !== "string") throw validation("query must be a string");
  if (query.length > SEARCH_LIMITS.maxQueryChars) {
    throw limit("query exceeds " + SEARCH_LIMITS.maxQueryChars + " chars");
  }
  const phrases = [];
  const rest = query.replace(/"([^"]*)"/g, (_, inner) => {
    const toks = tokenize(inner);
    if (toks.length) phrases.push(toks);
    return " ";
  });
  const terms = [];
  const prefixes = [];
  for (const raw of rest.split(/\s+/)) {
    if (!raw) continue;
    if (raw.endsWith("*") && raw.length > 1) {
      const p = tokenize(raw.slice(0, -1));
      if (p.length) prefixes.push(p[0]);
    } else {
      terms.push(...tokenize(raw));
    }
  }
  const total = terms.length + prefixes.length
    + phrases.reduce((n, p) => n + p.length, 0);
  if (total > SEARCH_LIMITS.maxQueryTerms) {
    throw limit("query exceeds " + SEARCH_LIMITS.maxQueryTerms + " terms");
  }
  return { terms, prefixes, phrases };
}

function pageOpts(opts) {
  const o = isObj(opts) ? opts : {};
  let limitN = o.limit == null ? 20 : o.limit;
  let offset = o.offset == null ? 0 : o.offset;
  if (!Number.isFinite(limitN) || !Number.isFinite(offset)) {
    throw validation("limit/offset must be finite numbers");
  }
  limitN = Math.max(1, Math.min(SEARCH_LIMITS.maxResults, Math.floor(limitN)));
  offset = Math.max(0, Math.floor(offset));
  let kinds = null;
  if (o.kinds != null) {
    if (!Array.isArray(o.kinds)) throw validation("kinds must be an array");
    if (o.kinds.some((k) => !KIND_SET.has(k))) throw validation("unknown kind filter");
    kinds = new Set(o.kinds);
  }
  const staleAfterMs = Number.isFinite(o.staleAfterMs) ? o.staleAfterMs : null;
  return { limitN, offset, kinds, staleAfterMs };
}

export class SearchService {
  #integrityKey;
  #owners = new Map(); // ownerId -> state

  #nowFn;
  constructor({ now = () => Date.now(), integrityKey = null } = {}) {
    if (typeof now !== "function") throw validation("now must be a function");
    this.#nowFn = now;
    if (integrityKey != null
        && (typeof integrityKey !== "string" || integrityKey.length < 16)) {
      throw validation("integrityKey must be a string of at least 16 chars");
    }
    this.#integrityKey = integrityKey;
  }
  #now() {
    const t = this.#nowFn();
    if (!Number.isFinite(t) || t < 0 || t > 4102444800000) {
      throw validation("now() must return epoch ms in [0, 2100-01-01]");
    }
    return t;
  }

  #state(ownerId, create = false) {
    checkOwner(ownerId);
    let s = this.#owners.get(ownerId);
    if (!s && create) {
      if (this.#owners.size >= SEARCH_LIMITS.maxOwners) throw limit("owner capacity");
      s = {
        docs: new Map(),       // id -> stored doc
        postings: new Map(),   // term -> Map(id -> tf)
        tombstones: new Set(),
        totalTokens: 0,
        indexVersion: 0,
        embeddingDim: null, embeddingDocs: 0,
        sortedTerms: null, sortedTermsVersion: -1,
        audit: [], auditAnchor: "genesis",
      };
      this.#owners.set(ownerId, s);
    }
    return s ?? null;
  }

  #audit(s, event, fields) {
    const prev = s.audit.length ? s.audit[s.audit.length - 1].hash : s.auditAnchor;
    const entry = { at: this.#now(), event, ...fields, prev };
    entry.hash = sha256(JSON.stringify(entry));
    s.audit.push(entry);
    if (s.audit.length > SEARCH_LIMITS.maxAuditEntries) {
      const dropped = s.audit.splice(0, s.audit.length - SEARCH_LIMITS.maxAuditEntries);
      s.auditAnchor = dropped[dropped.length - 1].hash;
    }
  }

  /** Normalize + redact a raw doc. Pure: throws before any mutation. */
  #normalize(raw) {
    if (!isObj(raw)) throw validation("document must be an object");
    const id = checkDocId(raw.id);
    const kind = raw.kind ?? "context";
    if (!KIND_SET.has(kind)) throw validation("unknown document kind");
    if (typeof raw.body !== "string") throw validation("document body must be a string");
    const titleRaw = raw.title == null ? "" : raw.title;
    if (typeof titleRaw !== "string") throw validation("document title must be a string");
    const title = redactString(titleRaw.slice(0, 8192)).slice(0, SEARCH_LIMITS.maxTitleChars);
    const truncatedChars = Math.max(0, raw.body.length - SEARCH_LIMITS.maxDocChars);
    const body = redactString(raw.body.slice(0, SEARCH_LIMITS.maxDocChars));
    const allTokens = tokenize(body);
    const truncatedTokens = Math.max(0, allTokens.length - SEARCH_LIMITS.maxDocTokens);
    const tokens = allTokens.slice(0, SEARCH_LIMITS.maxDocTokens);
    const terms = new Map(); // term -> {tf, positions}
    tokens.forEach((t, i) => {
      let e = terms.get(t);
      if (!e) { e = { tf: 0, positions: [] }; terms.set(t, e); }
      e.tf++; e.positions.push(i);
    });
    const titleTerms = new Set(tokenize(title));
    const embedding = checkEmbedding(raw.embedding);
    const contentHash = sha256(JSON.stringify([kind, title, body,
      embedding ? embedding.vec : null]));
    return { id, kind, title, body, tokens: tokens.length, terms, titleTerms,
      postingTerms: new Set([...terms.keys(), ...titleTerms]),
      embedding, contentHash, truncatedChars, truncatedTokens };
  }

  #addPostings(s, doc) {
    // Title terms are searchable too (tf 1 when absent from body);
    // phrase positions remain body-only via doc.terms.
    for (const term of doc.postingTerms) {
      let p = s.postings.get(term);
      if (!p) { p = new Map(); s.postings.set(term, p); }
      p.set(doc.id, doc.terms.get(term)?.tf ?? 1);
    }
    s.totalTokens += doc.tokens;
    if (doc.embedding) {
      s.embeddingDim = doc.embedding.vec.length;
      s.embeddingDocs++;
    }
  }
  #dropPostings(s, doc) {
    if (doc.embedding && --s.embeddingDocs <= 0) {
      s.embeddingDocs = 0;
      s.embeddingDim = null;
    }
    for (const term of doc.postingTerms) {
      const p = s.postings.get(term);
      if (p) { p.delete(doc.id); if (p.size === 0) s.postings.delete(term); }
    }
    s.totalTokens -= doc.tokens;
  }

  index(ownerId, raw) {
    checkOwner(ownerId);
    const doc = this.#normalize(raw);
    const s = this.#state(ownerId, true);
    const existing = s.docs.get(doc.id);
    if (doc.embedding && s.embeddingDim !== null
        && doc.embedding.vec.length !== s.embeddingDim
        && !(existing?.embedding && s.embeddingDocs === 1)) {
      throw validation("embedding dimension mismatch: index has "
        + s.embeddingDim + ", document has " + doc.embedding.vec.length);
    }
    if (existing && existing.contentHash === doc.contentHash) {
      return { id: doc.id, status: "unchanged", indexVersion: s.indexVersion,
        truncatedChars: doc.truncatedChars, truncatedTokens: doc.truncatedTokens };
    }
    if (!existing && s.docs.size >= SEARCH_LIMITS.docsPerOwner) {
      throw limit("document cap per owner reached");
    }
    const nextTokens = s.totalTokens - (existing ? existing.tokens : 0) + doc.tokens;
    if (nextTokens > SEARCH_LIMITS.tokensPerOwner) {
      throw limit("token cap per owner reached");
    }
    if (existing) this.#dropPostings(s, existing);
    doc.indexedAt = this.#now();
    s.docs.set(doc.id, doc);
    s.tombstones.delete(doc.id);
    this.#addPostings(s, doc);
    s.indexVersion++;
    this.#audit(s, existing ? "update" : "index",
      { doc: sha256(doc.id).slice(0, 16), kind: doc.kind, tokens: doc.tokens });
    return { id: doc.id, status: existing ? "updated" : "indexed",
      indexVersion: s.indexVersion,
      truncatedChars: doc.truncatedChars, truncatedTokens: doc.truncatedTokens };
  }

  get(ownerId, id) {
    checkDocId(id);
    const s = this.#state(ownerId);
    const doc = s?.docs.get(id);
    if (!doc) throw notFound();
    return { id: doc.id, kind: doc.kind, title: doc.title, body: doc.body,
      indexedAt: doc.indexedAt, indexVersion: s.indexVersion,
      hasEmbedding: doc.embedding !== null };
  }

  remove(ownerId, id) {
    checkDocId(id);
    const s = this.#state(ownerId);
    const doc = s?.docs.get(id);
    if (!doc) throw notFound();
    this.#dropPostings(s, doc);
    s.docs.delete(id);
    s.tombstones.add(id);
    while (s.tombstones.size > SEARCH_LIMITS.docsPerOwner) {
      s.tombstones.delete(s.tombstones.values().next().value);
    }
    s.indexVersion++;
    this.#audit(s, "remove", { doc: sha256(id).slice(0, 16) });
    return { id, status: "removed", indexVersion: s.indexVersion };
  }

  stats(ownerId) {
    const s = this.#state(ownerId);
    if (!s) return { documents: 0, tokens: 0, terms: 0, tombstones: 0, indexVersion: 0 };
    return { documents: s.docs.size, tokens: s.totalTokens, terms: s.postings.size,
      tombstones: s.tombstones.size, indexVersion: s.indexVersion };
  }

  #snippet(doc, terms) {
    const body = doc.body;
    if (body.length <= SEARCH_LIMITS.snippetChars) return body;
    const lower = body.toLowerCase();
    let at = -1;
    for (const t of terms) { const i = lower.indexOf(t); if (i >= 0) { at = i; break; } }
    const start = at < 0 ? 0 : Math.max(0, at - 60);
    return (start > 0 ? "…" : "") + body.slice(start, start + SEARCH_LIMITS.snippetChars) + "…";
  }

  #present(s, doc, scores, queryTerms, staleAfterMs) {
    const ageMs = Math.max(0, this.#now() - doc.indexedAt);
    return {
      id: doc.id, kind: doc.kind, title: doc.title,
      snippet: this.#snippet(doc, queryTerms),
      ...scores,
      indexedAt: doc.indexedAt, ageMs,
      stale: staleAfterMs == null ? false : ageMs > staleAfterMs,
      indexVersion: s.indexVersion,
    };
  }

  /** BM25 scores for a parsed query: Map(id -> {score, matchedTerms}). */
  #textScores(s, parsed) {
    const scores = new Map();
    const N = s.docs.size;
    if (N === 0) return { scores, expansionsTruncated: false };
    const avgLen = Math.max(1, s.totalTokens / N);
    const addTerm = (term, weight) => {
      const p = s.postings.get(term);
      if (!p) return;
      const df = p.size;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      for (const [id, tf] of p) {
        const doc = s.docs.get(id);
        const denom = tf + BM25_K1 * (1 - BM25_B + BM25_B * (doc.tokens / avgLen));
        let sc = weight * idf * ((tf * (BM25_K1 + 1)) / denom);
        if (doc.titleTerms.has(term)) sc *= TITLE_BOOST;
        const cur = scores.get(id) ?? { score: 0, matched: new Set() };
        cur.score += sc; cur.matched.add(term);
        scores.set(id, cur);
      }
    };
    for (const t of new Set(parsed.terms)) addTerm(t, 1);
    let expansionsTruncated = false;
    if (parsed.prefixes.length
        && s.sortedTermsVersion !== s.indexVersion) {
      s.sortedTerms = [...s.postings.keys()].sort(cmp);
      s.sortedTermsVersion = s.indexVersion;
    }
    for (const prefix of new Set(parsed.prefixes)) {
      let n = 0;
      for (const term of s.sortedTerms) {
        if (!term.startsWith(prefix)) continue;
        if (n >= SEARCH_LIMITS.maxPrefixExpansions) { expansionsTruncated = true; break; }
        addTerm(term, 0.5); n++;
      }
    }
    // Phrases are a hard filter + bonus: consecutive body positions.
    for (const phrase of parsed.phrases) {
      for (const t of new Set(phrase)) addTerm(t, 1);
      for (const [id, cur] of [...scores]) {
        const doc = s.docs.get(id);
        const first = doc.terms.get(phrase[0]);
        let ok = false;
        if (first) {
          const sets = phrase.map((t) => {
            const e = doc.terms.get(t);
            return e ? new Set(e.positions) : null;
          });
          if (sets.every(Boolean)) {
            outer: for (const pos of first.positions) {
              for (let i = 1; i < phrase.length; i++) {
                if (!sets[i].has(pos + i)) continue outer;
              }
              ok = true; break;
            }
          }
        }
        if (ok) cur.score *= 1.5; else scores.delete(id);
      }
    }
    return { scores, expansionsTruncated };
  }

  #finish(s, ranked, opts, queryTerms, extra = {}) {
    const total = ranked.length;
    const page = ranked.slice(opts.offset, opts.offset + opts.limitN);
    return {
      results: page.map(([doc, scores]) =>
        this.#present(s, doc, scores, queryTerms, opts.staleAfterMs)),
      total,
      truncated: opts.offset + page.length < total,
      indexVersion: s.indexVersion,
      ...extra,
    };
  }

  search(ownerId, query, opts = {}) {
    const parsed = parseQuery(query);
    const o = pageOpts(opts);
    const s = this.#state(ownerId);
    if (!s) return { results: [], total: 0, truncated: false, indexVersion: 0 };
    const { scores, expansionsTruncated } = this.#textScores(s, parsed);
    const ranked = [...scores]
      .map(([id, v]) => [s.docs.get(id), { score: v.score }])
      .filter(([doc]) => !o.kinds || o.kinds.has(doc.kind))
      .sort((a, b) => b[1].score - a[1].score || cmp(a[0].id, b[0].id));
    const queryTerms = [...parsed.terms, ...parsed.phrases.flat()];
    const out = this.#finish(s, ranked, o, queryTerms, { expansionsTruncated });
    this.#audit(s, "search", { terms: queryTerms.length, results: out.total });
    return out;
  }

  #vectorScores(s, embedding) {
    const q = checkEmbedding(embedding);
    const out = new Map();
    let dim = null;
    for (const doc of s.docs.values()) {
      if (!doc.embedding) continue;
      if (dim === null) dim = doc.embedding.vec.length;
      if (doc.embedding.vec.length !== q.vec.length) {
        throw validation("embedding dimension mismatch: index has "
          + doc.embedding.vec.length + ", query has " + q.vec.length);
      }
      let dot = 0;
      for (let i = 0; i < q.vec.length; i++) dot += q.vec[i] * doc.embedding.vec[i];
      out.set(doc.id, dot / (q.norm * doc.embedding.norm));
    }
    return out;
  }

  searchVector(ownerId, embedding, opts = {}) {
    const o = pageOpts(opts);
    const s = this.#state(ownerId);
    if (!s) { checkEmbedding(embedding); return { results: [], total: 0, truncated: false, indexVersion: 0 }; }
    const scores = this.#vectorScores(s, embedding);
    const ranked = [...scores]
      .map(([id, v]) => [s.docs.get(id), { score: v, vectorScore: v }])
      .filter(([doc]) => !o.kinds || o.kinds.has(doc.kind))
      .sort((a, b) => b[1].score - a[1].score || cmp(a[0].id, b[0].id));
    const out = this.#finish(s, ranked, o, []);
    this.#audit(s, "search_vector", { results: out.total });
    return out;
  }

  searchHybrid(ownerId, { query = "", embedding = null, textWeight = 0.5,
    vectorWeight = 0.5, ...opts } = {}) {
    if (!Number.isFinite(textWeight) || !Number.isFinite(vectorWeight)
        || textWeight < 0 || vectorWeight < 0 || textWeight + vectorWeight === 0) {
      throw validation("hybrid weights must be finite, non-negative, not both zero");
    }
    const parsed = parseQuery(query);
    const o = pageOpts(opts);
    const s = this.#state(ownerId);
    if (!s) return { results: [], total: 0, truncated: false, indexVersion: 0 };
    const { scores: text } = this.#textScores(s, parsed);
    const vec = embedding == null ? new Map() : this.#vectorScores(s, embedding);
    let maxText = 0;
    for (const v of text.values()) if (v.score > maxText) maxText = v.score;
    const ids = new Set([...text.keys(), ...vec.keys()]);
    const ranked = [...ids].map((id) => {
      const textScore = text.get(id)?.score ?? 0;
      const vectorScore = vec.get(id) ?? 0;
      const normText = maxText > 0 ? textScore / maxText : 0;
      const normVec = vec.has(id) ? (vectorScore + 1) / 2 : 0;
      const score = (textWeight * normText + vectorWeight * normVec)
        / (textWeight + vectorWeight);
      return [s.docs.get(id), { score, textScore, vectorScore }];
    }).filter(([doc]) => !o.kinds || o.kinds.has(doc.kind))
      .sort((a, b) => b[1].score - a[1].score || cmp(a[0].id, b[0].id));
    const out = this.#finish(s, ranked, o, [...parsed.terms, ...parsed.phrases.flat()]);
    this.#audit(s, "search_hybrid", { results: out.total });
    return out;
  }

  getAudit(ownerId) {
    const s = this.#state(ownerId);
    return s ? s.audit.map((e) => ({ ...e })) : [];
  }

  verifyAudit(ownerId) {
    const s = this.#state(ownerId);
    if (!s) return true;
    let prev = s.auditAnchor;
    for (const e of s.audit) {
      if (e.prev !== prev) return false;
      const { hash, ...rest } = e;
      if (sha256(JSON.stringify(rest)) !== hash) return false;
      prev = hash;
    }
    return true;
  }

  #digest(payload) {
    return this.#integrityKey
      ? crypto.createHmac("sha256", this.#integrityKey).update(payload).digest("hex")
      : sha256(payload);
  }

  /** Operator-only: spans every owner. */
  snapshot() {
    const owners = [...this.#owners.entries()].sort((a, b) => cmp(a[0], b[0]))
      .map(([ownerId, s]) => ({
        ownerId,
        indexVersion: s.indexVersion,
        tombstones: [...s.tombstones].sort(cmp),
        audit: s.audit.map((e) => ({ ...e })), auditAnchor: s.auditAnchor,
        docs: [...s.docs.values()].sort((a, b) => cmp(a.id, b.id)).map((d) => ({
          id: d.id, kind: d.kind, title: d.title, body: d.body,
          indexedAt: d.indexedAt,
          embedding: d.embedding ? d.embedding.vec.slice() : null,
        })),
      }));
    const payload = JSON.stringify({ version: 1, owners });
    return { version: 1, owners, integrity: this.#integrityKey ? "hmac-sha256" : "sha256",
      checksum: this.#digest(payload) };
  }

  /** Operator-only. Builds fresh state, swaps only on full success. */
  restore(snap) {
    if (!isObj(snap) || snap.version !== 1 || !Array.isArray(snap.owners)
        || typeof snap.checksum !== "string") {
      throw integrity("snapshot shape invalid");
    }
    if (snap.owners.length > SEARCH_LIMITS.maxOwners) throw limit("snapshot owner cap");
    try { snap = structuredClone(snap); } catch { throw integrity("snapshot not cloneable"); }
    const payload = JSON.stringify({ version: 1, owners: snap.owners });
    const expected = this.#digest(payload);
    const a = Buffer.from(expected);
    const b = Buffer.from(snap.checksum);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw integrity("snapshot checksum mismatch");
    }
    const fresh = new Map();
    for (const entry of snap.owners) {
      if (!isObj(entry) || !Array.isArray(entry.docs) || !Array.isArray(entry.tombstones)) {
        throw integrity("snapshot owner entry invalid");
      }
      checkOwner(entry.ownerId);
      if (fresh.has(entry.ownerId)) throw integrity("duplicate owner in snapshot");
      if (entry.docs.length > SEARCH_LIMITS.docsPerOwner) throw limit("snapshot doc cap");
      if (entry.tombstones.length > SEARCH_LIMITS.docsPerOwner
          || entry.tombstones.some((t) => typeof t !== "string"
            || t.length === 0 || t.length > SEARCH_LIMITS.maxIdChars)) {
        throw integrity("snapshot tombstones invalid");
      }
      const audit = entry.audit ?? [];
      if (!Array.isArray(audit) || audit.length > SEARCH_LIMITS.maxAuditEntries) {
        throw integrity("snapshot audit invalid");
      }
      const s = { docs: new Map(), postings: new Map(),
        tombstones: new Set(entry.tombstones),
        totalTokens: 0,
        indexVersion: Number.isSafeInteger(entry.indexVersion)
          && entry.indexVersion >= 0 ? entry.indexVersion : 0,
        embeddingDim: null, embeddingDocs: 0,
        sortedTerms: null, sortedTermsVersion: -1,
        audit: audit.map((e) => ({ ...e })),
        auditAnchor: typeof entry.auditAnchor === "string"
          && entry.auditAnchor.length <= 64 ? entry.auditAnchor : "genesis" };
      let prev = s.auditAnchor;
      for (const e of s.audit) {
        if (!e || e.prev !== prev || typeof e.hash !== "string") {
          throw integrity("snapshot audit chain invalid");
        }
        const { hash, ...rest } = e;
        if (sha256(JSON.stringify(rest)) !== hash) {
          throw integrity("snapshot audit chain invalid");
        }
        prev = hash;
      }
      for (const raw of entry.docs) {
        const doc = this.#normalize(raw); // re-redacts on restore
        if (s.docs.has(doc.id)) throw integrity("duplicate document in snapshot");
        if (doc.embedding && s.embeddingDim !== null
            && doc.embedding.vec.length !== s.embeddingDim) {
          throw integrity("snapshot embedding dimensions inconsistent");
        }
        doc.indexedAt = Number.isFinite(raw.indexedAt)
          && raw.indexedAt >= 0 && raw.indexedAt <= 4102444800000
          ? raw.indexedAt : this.#now();
        if (s.totalTokens + doc.tokens > SEARCH_LIMITS.tokensPerOwner) {
          throw limit("snapshot token cap");
        }
        s.docs.set(doc.id, doc);
        this.#addPostings(s, doc);
      }
      fresh.set(entry.ownerId, s);
    }
    this.#owners = fresh;
    return { owners: fresh.size };
  }
}
