// Memory graph: long-horizon episodic / semantic / procedural memory.
//
// One graph, three node kinds, mirroring the classic cognitive split:
//   episodic   — what happened (a run, an observation, a conversation turn)
//   semantic   — what is true (subject/predicate/value facts, patterns)
//   procedural — how to do it (named step sequences with outcome stats)
//
// Mechanisms, all deterministic and dependency-free (clock and ids are
// injectable so tests and replays are exact):
//   * decay            — exponential forgetting with per-kind half-lives;
//                        importance and repeated access slow it down.
//   * consolidation    — episodes that independently support the same fact
//                        (or keep co-occurring) promote that fact to
//                        long-term semantic memory; the episodes fade.
//   * contradictions   — same subject+predicate, different value: linked,
//                        surfaced, and resolvable by superseding the loser.
//   * provenance       — every node carries evidence entries; confidence is
//                        a noisy-OR over evidence weights, never a bare claim.
//   * retrieval        — TF-IDF lexical seeding + spreading activation over
//                        typed edges, scored by decayed strength/confidence.
//   * forgetting       — prune/forget leaves a tombstone (content hash +
//                        evidence weight) so weak re-assertions of forgotten
//                        material cannot silently resurrect it.
//   * snapshot/restore — versioned plain-JSON state, validated on restore.

export const MEMORY_GRAPH_VERSION = 1;
export const NODE_TYPES = Object.freeze(["episodic", "semantic", "procedural"]);
export const EDGE_TYPES = Object.freeze([
  "related", "causes", "supports", "contradicts", "derived_from",
  "part_of", "precedes", "uses", "supersedes", "mentions",
]);

const DAY = 24 * 60 * 60 * 1000;
export const DEFAULT_HALF_LIVES_MS = Object.freeze({
  episodic: 7 * DAY,       // raw episodes fade in about a week
  semantic: 90 * DAY,      // facts persist for a quarter
  procedural: 180 * DAY,   // skills persist longest
});

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const finite = (v) => typeof v === "number" && Number.isFinite(v);
const norm = (v) => String(v ?? "").trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Lowercase alphanumeric tokens, length >= 2, order preserved, deduped,
 * with light suffix stemming so "crashed"/"crashing"/"crashes" meet
 * "crash" in retrieval. Deliberately crude — no dictionary, no surprises.
 */
export function tokenize(text) {
  const seen = new Set();
  const out = [];
  for (const raw of String(text ?? "").toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 2) continue;
    let tok = raw;
    if (tok.length > 5 && tok.endsWith("ing")) tok = tok.slice(0, -3);
    else if (tok.length > 4 && tok.endsWith("ed")) tok = tok.slice(0, -2);
    else if (tok.length > 4 && tok.endsWith("es")) tok = tok.slice(0, -2);
    else if (tok.length > 3 && tok.endsWith("s") && !tok.endsWith("ss")) tok = tok.slice(0, -1);
    if (tok.length < 2 || seen.has(tok)) continue;
    seen.add(tok);
    out.push(tok);
  }
  return out;
}

/** FNV-1a 32-bit hash as 8 hex chars. Stable across runs/processes. */
export function contentHash(text) {
  let h = 0x811c9dc5;
  const s = String(text ?? "");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** Canonical identity of a fact, used for dedupe and contradiction checks. */
export function factKey(subject, predicate, value) {
  return `${norm(subject)}|${norm(predicate)}|${norm(value)}`;
}
export function factSlot(subject, predicate) {
  return `${norm(subject)}|${norm(predicate)}`;
}

function valuesEqual(a, b) {
  if (finite(a) && finite(b)) return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  return norm(a) === norm(b);
}

/** Noisy-OR over evidence weights: independent weak evidence accumulates. */
export function evidenceConfidence(provenance) {
  let miss = 1;
  for (const p of provenance ?? []) miss *= 1 - clamp(finite(p?.weight) ? p.weight : 0.5, 0, 0.99);
  return clamp(1 - miss, 0, 0.99);
}

function normalizeProvenance(input, at) {
  const list = Array.isArray(input) ? input : input ? [input] : [];
  return list.map((p) => ({
    source: String(p?.source ?? "unknown"),
    weight: clamp(finite(p?.weight) ? p.weight : 0.5, 0, 1),
    ref: p?.ref != null ? String(p.ref) : null,
    at: finite(p?.at) ? p.at : at,
  }));
}

export class MemoryGraph {
  constructor(opts = {}) {
    this.now = typeof opts.now === "function" ? opts.now : Date.now;
    this.halfLives = { ...DEFAULT_HALF_LIVES_MS, ...(opts.halfLivesMs ?? {}) };
    this.consolidationMinEpisodes = opts.consolidationMinEpisodes ?? 3;
    this.nodes = new Map();       // id -> node
    this.edges = new Map();       // `${from}|${type}|${to}` -> edge
    this.tombstones = new Map();  // content hash -> tombstone
    this.seq = 0;
  }

  _at(at) { return finite(at) ? at : this.now(); }
  _id(prefix) { return `${prefix}-${++this.seq}`; }

  // ---- creation -------------------------------------------------------

  _baseNode(type, input, at) {
    const label = String(input.label ?? input.summary ?? input.name ?? "").trim();
    if (!label) throw new TypeError(`${type} node requires a label/summary/name`);
    const provenance = normalizeProvenance(input.provenance, at);
    const hash = contentHash(`${type}|${norm(label)}|${norm(input.content ?? "")}` +
      (type === "semantic" ? `|${factKey(input.subject, input.predicate, input.value)}` : ""));
    return {
      id: input.id ? String(input.id) : this._id(type.slice(0, 3)),
      type,
      label,
      content: String(input.content ?? ""),
      tags: [...new Set((input.tags ?? []).map(norm).filter(Boolean))],
      importance: clamp(finite(input.importance) ? input.importance : 0.5, 0, 1),
      confidence: finite(input.confidence)
        ? clamp(input.confidence, 0, 0.99)
        : (provenance.length ? evidenceConfidence(provenance) : 0.6),
      strength: clamp(finite(input.strength) ? input.strength : 1, 0, 1),
      status: "active", // active | consolidated | superseded
      pinned: Boolean(input.pinned),
      consolidated: false,
      consolidatedInto: null,
      provenance,
      hash,
      createdAt: at,
      updatedAt: at,
      lastAccessAt: at,
      accessCount: 0,
    };
  }

  /**
   * Tombstone gate: forgotten material may only return on strictly stronger
   * evidence than it had when forgotten (or an explicit force). Returns the
   * blocking tombstone, or null when insertion may proceed.
   */
  _tombstoneBlock(hash, provenance, force) {
    if (force) return null;
    const tomb = this.tombstones.get(hash);
    if (!tomb) return null;
    return evidenceConfidence(provenance) > tomb.evidenceWeight ? null : tomb;
  }

  /**
   * Record an episode. `facts: [{subject, predicate, value, provenance?}]`
   * are upserted as semantic nodes linked `fact -derived_from-> episode`,
   * which is what consolidation later counts as independent support.
   * Returns the episode node, or null if blocked by a tombstone.
   */
  addEpisode(input = {}) {
    const at = this._at(input.at);
    const node = this._baseNode("episodic", input, at);
    if (this._tombstoneBlock(node.hash, node.provenance, input.force)) return null;
    node.factIds = [];
    this.nodes.set(node.id, node);
    for (const fact of input.facts ?? []) {
      const { fact: factNode } = this.addFact({
        ...fact,
        provenance: fact.provenance ?? node.provenance,
        at,
        force: input.force,
      });
      if (factNode && !node.factIds.includes(factNode.id)) {
        node.factIds.push(factNode.id);
        this.link(factNode.id, node.id, "derived_from", { weight: 0.8, at });
      }
    }
    for (const tag of node.tags) this._linkTagPeers(node, tag, at);
    return node;
  }

  // Episodes sharing a tag get a weak `related` edge so activation can
  // travel between them; capped to the most recent peers to stay sparse.
  _linkTagPeers(node, tag, at) {
    let linked = 0;
    const peers = [...this.nodes.values()]
      .filter((n) => n.id !== node.id && n.type === "episodic" && n.status === "active" && n.tags.includes(tag))
      .sort((a, b) => b.createdAt - a.createdAt);
    for (const peer of peers) {
      if (linked >= 5) break;
      this.link(node.id, peer.id, "related", { weight: 0.3, at });
      linked++;
    }
  }

  /**
   * Upsert a semantic fact. Identical subject/predicate/value reinforces the
   * existing node (provenance appended, confidence = noisy-OR of all
   * evidence). Same slot, different value creates a contradiction edge.
   * Returns { fact, created, reinforced, contradictions, blockedByTombstone }.
   */
  addFact(input = {}) {
    const at = this._at(input.at);
    if (input.subject == null || input.predicate == null || input.value == null) {
      throw new TypeError("fact requires subject, predicate and value");
    }
    const label = input.label ?? `${input.subject} ${input.predicate} ${input.value}`;
    const provenance = normalizeProvenance(input.provenance, at);
    const key = factKey(input.subject, input.predicate, input.value);
    const slot = factSlot(input.subject, input.predicate);

    for (const node of this.nodes.values()) {
      if (node.type !== "semantic" || node.status === "superseded") continue;
      if (factKey(node.subject, node.predicate, node.value) === key) {
        node.provenance.push(...provenance);
        node.confidence = Math.max(node.confidence, evidenceConfidence(node.provenance));
        node.strength = clamp(node.strength + 0.1, 0, 1);
        node.updatedAt = at;
        node.lastAccessAt = at;
        return { fact: node, created: false, reinforced: true, contradictions: this._contradictionsOf(node) };
      }
    }

    const node = this._baseNode("semantic", { ...input, label }, at);
    node.subject = String(input.subject);
    node.predicate = String(input.predicate);
    node.value = input.value;
    const tomb = this._tombstoneBlock(node.hash, provenance, input.force);
    if (tomb) return { fact: null, created: false, reinforced: false, contradictions: [], blockedByTombstone: tomb };
    this.nodes.set(node.id, node);

    const contradictions = [];
    for (const other of this.nodes.values()) {
      if (other.id === node.id || other.type !== "semantic" || other.status !== "active") continue;
      if (factSlot(other.subject, other.predicate) === slot && !valuesEqual(other.value, node.value)) {
        this.link(node.id, other.id, "contradicts", { weight: 1, at });
        contradictions.push({ a: node.id, b: other.id, slot, values: [node.value, other.value] });
      }
    }
    return { fact: node, created: true, reinforced: false, contradictions };
  }

  /** Register a procedure (skill). Outcome stats start from a Beta(1,1) prior. */
  addProcedure(input = {}) {
    const at = this._at(input.at);
    if (!Array.isArray(input.steps) || input.steps.length === 0) {
      throw new TypeError("procedure requires a non-empty steps array");
    }
    const existing = [...this.nodes.values()].find(
      (n) => n.type === "procedural" && norm(n.label) === norm(input.name ?? input.label));
    if (existing) {
      existing.steps = input.steps.map(String);
      existing.updatedAt = at;
      return existing;
    }
    const node = this._baseNode("procedural", input, at);
    if (this._tombstoneBlock(node.hash, node.provenance, input.force)) return null;
    node.steps = input.steps.map(String);
    node.preconditions = (input.preconditions ?? []).map(String);
    node.successes = 0;
    node.failures = 0;
    this.nodes.set(node.id, node);
    return node;
  }

  /** Record a procedure run; confidence becomes its posterior success rate. */
  recordProcedureOutcome(id, success, at) {
    const node = this._require(id, "procedural");
    const when = this._at(at);
    if (success) node.successes++; else node.failures++;
    node.confidence = (1 + node.successes) / (2 + node.successes + node.failures);
    node.strength = clamp(node.strength + (success ? 0.1 : -0.05), 0, 1);
    node.updatedAt = when;
    node.lastAccessAt = when;
    node.accessCount++;
    return node;
  }

  procedureSuccessRate(id) {
    const node = this._require(id, "procedural");
    return (1 + node.successes) / (2 + node.successes + node.failures);
  }

  // ---- edges ----------------------------------------------------------

  link(fromId, toId, type = "related", opts = {}) {
    if (!EDGE_TYPES.includes(type)) throw new TypeError(`unknown edge type: ${type}`);
    if (!this.nodes.has(fromId) || !this.nodes.has(toId)) {
      throw new TypeError(`link endpoint missing: ${fromId} -> ${toId}`);
    }
    if (fromId === toId) throw new TypeError("self-edges are not allowed");
    const key = `${fromId}|${type}|${toId}`;
    const existing = this.edges.get(key);
    if (existing) {
      existing.weight = clamp(Math.max(existing.weight, finite(opts.weight) ? opts.weight : existing.weight), 0, 1);
      existing.updatedAt = this._at(opts.at);
      return existing;
    }
    const edge = {
      from: fromId, to: toId, type,
      weight: clamp(finite(opts.weight) ? opts.weight : 0.5, 0, 1),
      createdAt: this._at(opts.at), updatedAt: this._at(opts.at),
    };
    this.edges.set(key, edge);
    return edge;
  }

  neighbors(id, opts = {}) {
    const out = [];
    for (const e of this.edges.values()) {
      if (opts.type && e.type !== opts.type) continue;
      if (e.from === id && opts.direction !== "in") out.push({ node: this.nodes.get(e.to), edge: e, direction: "out" });
      else if (e.to === id && opts.direction !== "out") out.push({ node: this.nodes.get(e.from), edge: e, direction: "in" });
    }
    return out.filter((n) => n.node);
  }

  getNode(id) { return this.nodes.get(id) ?? null; }
  nodesByType(type, opts = {}) {
    return [...this.nodes.values()].filter(
      (n) => n.type === type && (opts.includeInactive || n.status === "active"));
  }
  _require(id, type) {
    const node = this.nodes.get(id);
    if (!node) throw new TypeError(`no such node: ${id}`);
    if (type && node.type !== type) throw new TypeError(`node ${id} is ${node.type}, not ${type}`);
    return node;
  }

  // ---- decay & forgetting ----------------------------------------------

  /**
   * Decayed strength at `at` without mutating. Half-life stretches with
   * importance and access count (rehearsal protects memory); consolidated
   * episodes decay 4x faster because their gist now lives in the fact.
   */
  strengthAt(node, at) {
    const when = this._at(at);
    const since = Math.max(0, when - Math.max(node.updatedAt, node.lastAccessAt));
    let halfLife = this.halfLives[node.type] ?? DEFAULT_HALF_LIVES_MS.semantic;
    halfLife *= (1 + 2 * node.importance) * (1 + Math.log1p(node.accessCount));
    if (node.status === "consolidated") halfLife /= 4;
    if (node.consolidated) halfLife *= 2; // promoted facts are long-term
    return clamp(node.strength * Math.pow(0.5, since / halfLife), 0, 1);
  }

  /** Apply decay to every node. Returns ids now below `threshold`. */
  decay(at, opts = {}) {
    const when = this._at(at);
    const threshold = finite(opts.threshold) ? opts.threshold : 0.05;
    const belowThreshold = [];
    for (const node of this.nodes.values()) {
      node.strength = this.strengthAt(node, when);
      node.updatedAt = when;
      if (node.strength < threshold && !node.pinned) belowThreshold.push(node.id);
    }
    return { at: when, decayed: this.nodes.size, belowThreshold };
  }

  /**
   * Forget a node: remove it and its edges, leave a tombstone keyed by
   * content hash carrying the evidence weight it had, so only stronger
   * evidence (or force) can bring the same content back.
   */
  forget(id, opts = {}) {
    const node = this._require(id);
    const at = this._at(opts.at);
    const tombstone = {
      hash: node.hash, label: node.label, type: node.type,
      reason: String(opts.reason ?? "forgotten"),
      evidenceWeight: evidenceConfidence(node.provenance),
      forgottenAt: at,
    };
    this.tombstones.set(node.hash, tombstone);
    this.nodes.delete(id);
    for (const [key, e] of this.edges) {
      if (e.from === id || e.to === id) this.edges.delete(key);
    }
    return tombstone;
  }

  /**
   * Forget every node whose decayed strength fell below `threshold`
   * (episodic by default; pinned and high-importance nodes are exempt).
   */
  prune(opts = {}) {
    const at = this._at(opts.at);
    const threshold = finite(opts.threshold) ? opts.threshold : 0.05;
    const types = opts.types ?? ["episodic"];
    const victims = [...this.nodes.values()].filter((n) =>
      types.includes(n.type) && !n.pinned && n.importance < 0.9 &&
      this.strengthAt(n, at) < threshold);
    if (opts.dryRun) return { forgotten: [], candidates: victims.map((n) => n.id) };
    const forgotten = victims.map((n) => { this.forget(n.id, { at, reason: "pruned: decayed" }); return n.id; });
    return { forgotten, candidates: forgotten };
  }

  isTombstoned(hash) { return this.tombstones.get(hash) ?? null; }

  // ---- consolidation ----------------------------------------------------

  /**
   * Promote repeatedly-observed structure into long-term semantic memory.
   * Two paths:
   *  1. A fact independently supported by >= minEpisodes episodes becomes
   *     consolidated (confidence boosted, decay halved); those episodes are
   *     marked consolidated and fade 4x faster — gist kept, detail dropped.
   *  2. A tag pair co-occurring in >= minEpisodes active episodes becomes a
   *     semantic pattern fact ("pattern co-occurs a+b"), once.
   * Idempotent: already-consolidated facts/patterns are not re-promoted.
   */
  consolidate(opts = {}) {
    const at = this._at(opts.at);
    const minEpisodes = opts.minEpisodes ?? this.consolidationMinEpisodes;
    const promoted = [];
    const patterns = [];
    const consolidatedEpisodes = new Set();

    for (const fact of this.nodesByType("semantic")) {
      if (fact.consolidated) continue;
      const supporters = this.neighbors(fact.id, { type: "derived_from", direction: "out" })
        .map((n) => n.node)
        .filter((n) => n.type === "episodic");
      const distinct = [...new Map(supporters.map((n) => [n.id, n])).values()];
      if (distinct.length < minEpisodes) continue;
      fact.consolidated = true;
      fact.confidence = clamp(1 - (1 - fact.confidence) * 0.5, 0, 0.99);
      fact.strength = clamp(fact.strength + 0.2, 0, 1);
      fact.updatedAt = at;
      fact.provenance.push({
        source: "consolidation", weight: 0.5,
        ref: `${distinct.length} episodes`, at,
      });
      promoted.push(fact.id);
      for (const ep of distinct) {
        if (ep.status === "active") {
          ep.status = "consolidated";
          ep.consolidatedInto = fact.id;
          ep.strength = clamp(ep.strength * 0.5, 0, 1);
          consolidatedEpisodes.add(ep.id);
        }
      }
    }

    const pairCounts = new Map(); // "a+b" -> Set<episodeId>
    for (const ep of this.nodesByType("episodic")) {
      const tags = [...ep.tags].sort((a, b) => a.localeCompare(b));
      for (let i = 0; i < tags.length; i++) {
        for (let j = i + 1; j < tags.length; j++) {
          const key = `${tags[i]}+${tags[j]}`;
          if (!pairCounts.has(key)) pairCounts.set(key, new Set());
          pairCounts.get(key).add(ep.id);
        }
      }
    }
    for (const [pair, episodeIds] of pairCounts) {
      if (episodeIds.size < minEpisodes) continue;
      const { fact, created } = this.addFact({
        subject: "pattern", predicate: "co-occurs", value: pair,
        label: `pattern: ${pair.replace("+", " + ")}`,
        tags: pair.split("+"),
        provenance: [{ source: "consolidation", weight: 0.6, ref: `${episodeIds.size} episodes`, at }],
        at,
      });
      if (fact && created) {
        fact.consolidated = true;
        patterns.push(fact.id);
        for (const epId of episodeIds) {
          if (this.nodes.has(epId)) this.link(fact.id, epId, "derived_from", { weight: 0.6, at });
        }
      }
    }
    return { promoted, patterns, consolidatedEpisodes: [...consolidatedEpisodes] };
  }

  // ---- contradictions -----------------------------------------------------

  _contradictionsOf(node) {
    return this.neighbors(node.id, { type: "contradicts" })
      .filter(({ node: other }) => other.status === "active" && node.status === "active")
      .map(({ node: other }) => ({
        a: node.id, b: other.id,
        slot: factSlot(node.subject, node.predicate),
        values: [node.value, other.value],
        confidences: [node.confidence, other.confidence],
      }));
  }

  /** All unresolved contradiction pairs (deduped, both sides active). */
  contradictions() {
    const seen = new Set();
    const out = [];
    for (const e of this.edges.values()) {
      if (e.type !== "contradicts") continue;
      const key = [e.from, e.to].sort((a, b) => a.localeCompare(b)).join("|");
      if (seen.has(key)) continue;
      seen.add(key);
      const a = this.nodes.get(e.from);
      const b = this.nodes.get(e.to);
      if (!a || !b || a.status !== "active" || b.status !== "active") continue;
      out.push({
        a: a.id, b: b.id, slot: factSlot(a.subject, a.predicate),
        values: [a.value, b.value], confidences: [a.confidence, b.confidence],
        // Evidence-weighted leader: who would win if resolved right now.
        leader: evidenceConfidence(a.provenance) * a.confidence >=
          evidenceConfidence(b.provenance) * b.confidence ? a.id : b.id,
      });
    }
    return out;
  }

  /**
   * Resolve a contradiction: loser is superseded (kept for provenance,
   * excluded from retrieval/contradictions, confidence crushed), winner is
   * reinforced and linked `supersedes` -> loser.
   */
  resolveContradiction(winnerId, loserId, opts = {}) {
    const winner = this._require(winnerId, "semantic");
    const loser = this._require(loserId, "semantic");
    const at = this._at(opts.at);
    loser.status = "superseded";
    loser.confidence = clamp(loser.confidence * 0.2, 0, 0.99);
    loser.updatedAt = at;
    loser.provenance.push({ source: "contradiction-resolution", weight: 0, ref: String(opts.reason ?? winnerId), at });
    winner.confidence = clamp(1 - (1 - winner.confidence) * 0.5, 0, 0.99);
    winner.strength = clamp(winner.strength + 0.1, 0, 1);
    winner.updatedAt = at;
    this.link(winnerId, loserId, "supersedes", { weight: 1, at });
    return { winner, loser };
  }

  /** Auto-resolve every contradiction toward its evidence-weighted leader. */
  resolveAllContradictions(opts = {}) {
    const resolved = [];
    for (const c of this.contradictions()) {
      const loserId = c.leader === c.a ? c.b : c.a;
      this.resolveContradiction(c.leader, loserId, { ...opts, reason: opts.reason ?? "evidence-weighted" });
      resolved.push({ winner: c.leader, loser: loserId, slot: c.slot });
    }
    return resolved;
  }

  // ---- retrieval ------------------------------------------------------------

  _nodeTokens(node) {
    const parts = [node.label, node.content, node.tags.join(" ")];
    if (node.type === "semantic") parts.push(`${node.subject} ${node.predicate} ${node.value}`);
    if (node.type === "procedural") parts.push((node.steps ?? []).join(" "));
    return tokenize(parts.join(" "));
  }

  /**
   * Spreading-activation retrieval. Lexical TF-IDF overlap seeds activation;
   * activation then spreads over edges (both directions, `contradicts`
   * excluded — a contradiction should surface via contradictions(), not as
   * a recommendation) decaying per hop. Final score combines lexical match,
   * spread activation, decayed strength and confidence. Returned nodes are
   * "touched" (access count + small strength boost) unless touch:false —
   * retrieval is rehearsal.
   */
  retrieve(query, opts = {}) {
    const at = this._at(opts.at);
    const k = opts.k ?? 10;
    const hops = opts.hops ?? 2;
    const types = opts.types ?? null;
    const queryTokens = tokenize(query);
    if (queryTokens.length === 0) return [];

    const candidates = [...this.nodes.values()].filter(
      (n) => n.status !== "superseded" && (!types || types.includes(n.type)));
    const tokenSets = new Map(candidates.map((n) => [n.id, new Set(this._nodeTokens(n))]));

    // IDF over the candidate corpus: rare shared terms count more.
    const df = new Map();
    for (const set of tokenSets.values()) {
      for (const tok of queryTokens) if (set.has(tok)) df.set(tok, (df.get(tok) ?? 0) + 1);
    }
    const idf = (tok) => Math.log(1 + candidates.length / (1 + (df.get(tok) ?? 0)));
    const queryWeight = queryTokens.reduce((s, t) => s + idf(t), 0) || 1;

    const lexical = new Map();
    for (const node of candidates) {
      const set = tokenSets.get(node.id);
      let hit = 0;
      for (const tok of queryTokens) if (set.has(tok)) hit += idf(tok);
      if (hit > 0) lexical.set(node.id, hit / queryWeight);
    }
    // Explicit seeds (e.g. "what is related to this run?") join at full match.
    for (const seedId of opts.seedIds ?? []) {
      if (this.nodes.has(seedId)) lexical.set(seedId, Math.max(lexical.get(seedId) ?? 0, 1));
    }
    if (lexical.size === 0) return [];

    // Spreading activation: BFS layers, each hop keeps 55% * edge weight.
    const spread = new Map();
    const via = new Map();
    let frontier = new Map(lexical);
    for (let hop = 0; hop < hops; hop++) {
      const next = new Map();
      for (const [id, activation] of frontier) {
        for (const { node: neighbor, edge } of this.neighbors(id)) {
          if (edge.type === "contradicts" || neighbor.status === "superseded") continue;
          if (types && !types.includes(neighbor.type)) continue;
          const delivered = activation * edge.weight * 0.55;
          if (delivered < 0.01) continue;
          if (delivered > (spread.get(neighbor.id) ?? 0)) {
            spread.set(neighbor.id, delivered);
            via.set(neighbor.id, id);
          }
          if (delivered > (next.get(neighbor.id) ?? 0)) next.set(neighbor.id, delivered);
        }
      }
      frontier = next;
      if (frontier.size === 0) break;
    }

    const scored = [];
    const ids = new Set([...lexical.keys(), ...spread.keys()]);
    for (const id of ids) {
      const node = this.nodes.get(id);
      if (!node) continue;
      const lex = lexical.get(id) ?? 0;
      const act = id && lexical.has(id) ? (spread.get(id) ?? 0) * 0.5 : (spread.get(id) ?? 0);
      const strength = this.strengthAt(node, at);
      const confidenceFactor = 0.5 + 0.5 * node.confidence;
      const score = strength * confidenceFactor * (lex + 0.6 * act);
      if (score <= 0) continue;
      scored.push({
        node, score,
        breakdown: { lexical: lex, activation: act, strength, confidence: node.confidence },
        via: via.get(id) ?? null,
      });
    }
    scored.sort((a, b) => b.score - a.score || a.node.id.localeCompare(b.node.id));
    const top = scored.slice(0, k);

    if (opts.touch !== false) {
      for (const { node } of top) {
        node.accessCount++;
        node.lastAccessAt = at;
        node.strength = clamp(node.strength + 0.05, 0, 1);
      }
    }
    return top;
  }

  /** Provenance chain for a node: its evidence plus derived_from ancestors. */
  explain(id, opts = {}) {
    const node = this._require(id);
    const maxDepth = opts.maxDepth ?? 3;
    const chain = [];
    const visited = new Set([id]);
    let frontier = [node];
    for (let depth = 0; depth <= maxDepth && frontier.length; depth++) {
      const next = [];
      for (const n of frontier) {
        chain.push({
          id: n.id, type: n.type, label: n.label, depth,
          confidence: n.confidence, evidenceWeight: evidenceConfidence(n.provenance),
          provenance: n.provenance,
        });
        for (const { node: parent } of this.neighbors(n.id, { type: "derived_from", direction: "out" })) {
          if (!visited.has(parent.id)) { visited.add(parent.id); next.push(parent); }
        }
      }
      frontier = next;
    }
    return chain;
  }

  // ---- snapshot / restore ---------------------------------------------------

  snapshot() {
    return {
      version: MEMORY_GRAPH_VERSION,
      seq: this.seq,
      halfLives: { ...this.halfLives },
      consolidationMinEpisodes: this.consolidationMinEpisodes,
      nodes: [...this.nodes.values()].map((n) => structuredClone(n)),
      edges: [...this.edges.values()].map((e) => ({ ...e })),
      tombstones: [...this.tombstones.values()].map((t) => ({ ...t })),
    };
  }

  /**
   * Restore from snapshot(). Fails closed: unknown version or malformed
   * entries throw rather than partially trusting corrupt state.
   */
  static restore(data, opts = {}) {
    if (!data || typeof data !== "object") throw new TypeError("snapshot must be an object");
    if (data.version !== MEMORY_GRAPH_VERSION) {
      throw new TypeError(`unsupported memory graph version: ${data.version}`);
    }
    if (!Array.isArray(data.nodes) || !Array.isArray(data.edges) || !Array.isArray(data.tombstones)) {
      throw new TypeError("snapshot requires nodes/edges/tombstones arrays");
    }
    const graph = new MemoryGraph({
      ...opts,
      halfLivesMs: data.halfLives,
      consolidationMinEpisodes: data.consolidationMinEpisodes,
    });
    graph.seq = finite(data.seq) ? data.seq : 0;
    for (const node of data.nodes) {
      if (!node?.id || !NODE_TYPES.includes(node.type)) {
        throw new TypeError(`malformed node in snapshot: ${node?.id ?? "?"}`);
      }
      graph.nodes.set(node.id, structuredClone(node));
    }
    for (const edge of data.edges) {
      if (!graph.nodes.has(edge?.from) || !graph.nodes.has(edge?.to) || !EDGE_TYPES.includes(edge.type)) {
        throw new TypeError(`malformed edge in snapshot: ${edge?.from} -> ${edge?.to}`);
      }
      graph.edges.set(`${edge.from}|${edge.type}|${edge.to}`, { ...edge });
    }
    for (const tomb of data.tombstones) {
      if (!tomb?.hash) throw new TypeError("malformed tombstone in snapshot");
      graph.tombstones.set(tomb.hash, { ...tomb });
    }
    return graph;
  }

  stats(at) {
    const byType = { episodic: 0, semantic: 0, procedural: 0 };
    const byStatus = {};
    let strengthSum = 0;
    for (const node of this.nodes.values()) {
      byType[node.type]++;
      byStatus[node.status] = (byStatus[node.status] ?? 0) + 1;
      strengthSum += this.strengthAt(node, at);
    }
    return {
      nodes: this.nodes.size,
      edges: this.edges.size,
      tombstones: this.tombstones.size,
      byType, byStatus,
      contradictions: this.contradictions().length,
      consolidatedFacts: [...this.nodes.values()].filter((n) => n.consolidated).length,
      meanStrength: this.nodes.size ? strengthSum / this.nodes.size : 0,
    };
  }
}
