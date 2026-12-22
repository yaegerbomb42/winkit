// Step 73 graph backend core: owner-scoped daemon entity-graph service.
//
// The browser entity graph (assets/entity-graph.js) builds a traversable
// nodes+edges view client-side, but there was no daemon graph service: no
// owner-scoped storage, traversal API, permissions, or versioning. This is
// that core. HONEST LIMITS: in-memory only (snapshot()/restore() is the
// persistence seam, nothing writes disk), and unwired — no HTTP route calls
// it yet. Node kinds + share caps mirror the browser graph exactly.
//
// Safety shape, same as the rest of the platform lane:
// - every label/detail/meta string is secret-redacted at ingest
//   (../../shared/redact.mjs), secret-named meta keys are dropped, and a
//   secret-shaped node id is remapped to "[redacted]:<hash>" with its edges
//   rewritten — the raw secret is never stored.
// - no existence leak: a stranger and a nonexistent graph produce the
//   identical NOT_FOUND error.
// - atomic writes: content is fully validated/normalized before any state
//   mutates; a cap/validation failure stores nothing. Restore likewise
//   builds a fresh state and swaps only on full success.
// CALLER CONTRACT (wiring slice must enforce): actor ids are trusted
// input here — the HTTP layer must derive actorId from the authenticated
// session, never from the request body, and snapshot()/restore() are
// operator-only (they span every owner).
// - deterministic sorted output everywhere (nodes by id, edges by
//   from/to/type, BFS neighbors by id) so hashes and pages are stable.
import crypto from "node:crypto";
import { redactString, isSecretKey } from "../../shared/redact.mjs";

export const GRAPH_KINDS = Object.freeze([
  "agent", "provider", "model", "context", "tool",
  "connector", "skill", "run", "step", "checkpoint",
]);
const KIND_SET = new Set(GRAPH_KINDS);

export const GRAPH_LIMITS = Object.freeze({
  graphsPerOwner: 20,
  nodesPerGraph: 10000,
  edgesPerGraph: 30000,
  id: 240,
  label: 160,
  detail: 320,
  metaKeys: 32,
  traversalDepth: 6,
  traversalNodes: 1000,
  shareNodes: 300,
  shareEdges: 600,
  grantsPerGraph: 500,
  rawEdges: 100000, // pre-dedupe input bound (stored cap is edgesPerGraph)
  metaRawKeys: 4096,
  maxGraphs: 50000, // restore bound across owners
  snapshotBytes: 64 * 1024 * 1024,
});

const EDGE_TYPE_MAX = 64;
const META_KEY_MAX = 64;
const PROTO_IDS = new Set(["__proto__", "constructor", "prototype"]);
const ROLES = new Set(["viewer", "editor"]);

export class GraphError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "GraphError";
    this.code = code;
  }
}
const validation = (m) => new GraphError("VALIDATION", m);
const limit = (m) => new GraphError("LIMIT", m);
const forbidden = (m) => new GraphError("FORBIDDEN", m);
// One message for missing AND inaccessible: no existence leak.
const notFound = () => new GraphError("NOT_FOUND", "graph not found");
const conflict = (m) => new GraphError("VERSION_CONFLICT", m);

const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function checkId(value, what) {
  if (typeof value !== "string" || value.length === 0 || value.length > GRAPH_LIMITS.id) {
    throw validation(what + " must be a non-empty string of at most " + GRAPH_LIMITS.id + " chars");
  }
  if (PROTO_IDS.has(value)) throw validation(what + " is a reserved id");
  return value;
}

function cleanMeta(meta) {
  const out = {};
  if (meta == null) return out;
  if (!isObj(meta)) throw validation("node meta must be an object");
  const keys = Object.keys(meta);
  if (keys.length > GRAPH_LIMITS.metaRawKeys) throw limit("meta raw key cap exceeded");
  let kept = 0;
  for (const key of keys.sort(cmp)) {
    if (kept >= GRAPH_LIMITS.metaKeys) break;
    if (PROTO_IDS.has(key) || key.length === 0 || key.length > META_KEY_MAX) continue;
    if (isSecretKey(key)) continue;
    const v = meta[key];
    if (typeof v === "string") out[key] = redactString(v.slice(0, 8192)).slice(0, GRAPH_LIMITS.detail);
    else if (typeof v === "number" && Number.isFinite(v)) out[key] = v;
    else if (typeof v === "boolean" || v === null) out[key] = v;
    else continue; // nested objects/arrays/functions never stored
    kept++;
  }
  return out;
}

/**
 * Validate + normalize {nodes, edges} into stored form. Pure: throws before
 * the caller mutates anything, which is what makes putGraph atomic.
 * Returns {nodes (sorted), edges (sorted), droppedEdges, dedupedEdges}.
 */
function normalizeContent(input) {
  if (!isObj(input)) throw validation("graph content must be an object {nodes, edges}");
  const rawNodes = input.nodes ?? [];
  const rawEdges = input.edges ?? [];
  if (!Array.isArray(rawNodes)) throw validation("nodes must be an array");
  if (!Array.isArray(rawEdges)) throw validation("edges must be an array");
  if (rawEdges.length > GRAPH_LIMITS.rawEdges) {
    throw limit("rawEdges cap " + GRAPH_LIMITS.rawEdges + " exceeded");
  }
  if (rawNodes.length > GRAPH_LIMITS.nodesPerGraph) {
    throw limit("nodesPerGraph cap " + GRAPH_LIMITS.nodesPerGraph + " exceeded");
  }

  const remap = new Map(); // original id -> stored id
  const nodes = new Map();
  for (const raw of rawNodes) {
    if (!isObj(raw)) throw validation("each node must be an object");
    const id = checkId(raw.id, "node id");
    if (remap.has(id)) throw validation("duplicate node id: " + redactString(id).slice(0, 80));
    if (!KIND_SET.has(raw.kind)) throw validation("unknown node kind: " + String(raw.kind).slice(0, 40));
    let storedId = id;
    if (redactString(id) !== id) {
      // Secret-shaped id: never store it. Deterministic hash suffix keeps
      // distinct secrets distinct; loop only if that collides with a
      // literal id already present.
      storedId = "[redacted]:" + sha256(id).slice(0, 12);
      let n = 2;
      while (nodes.has(storedId)) storedId = "[redacted]:" + sha256(id).slice(0, 12) + ":" + n++;
    }
    remap.set(id, storedId);
    const label = raw.label == null ? storedId : redactString(String(raw.label).slice(0, 8192)).slice(0, GRAPH_LIMITS.label);
    const detail = raw.detail == null ? "" : redactString(String(raw.detail).slice(0, 8192)).slice(0, GRAPH_LIMITS.detail);
    nodes.set(storedId, { id: storedId, kind: raw.kind, label, detail, meta: cleanMeta(raw.meta) });
  }

  let droppedEdges = 0;
  let dedupedEdges = 0;
  const edgeKeys = new Set();
  const edges = [];
  for (const raw of rawEdges) {
    if (!isObj(raw)) throw validation("each edge must be an object");
    const from = remap.get(raw.from);
    const to = remap.get(raw.to);
    if (from === undefined || to === undefined) { droppedEdges++; continue; } // dangling (incl. secret-shaped ghosts)
    const rawType = raw.type ?? raw.rel;
    const type = rawType == null || String(rawType).length === 0
      ? "related"
      : redactString(String(rawType).slice(0, 8192)).slice(0, EDGE_TYPE_MAX);
    const key = from + "\0" + to + "\0" + type;
    if (edgeKeys.has(key)) { dedupedEdges++; continue; }
    edgeKeys.add(key);
    edges.push({ from, to, type });
  }
  if (edges.length > GRAPH_LIMITS.edgesPerGraph) {
    throw limit("edgesPerGraph cap " + GRAPH_LIMITS.edgesPerGraph + " exceeded");
  }
  const sortedNodes = [...nodes.values()].sort((a, b) => cmp(a.id, b.id));
  edges.sort((a, b) => cmp(a.from, b.from) || cmp(a.to, b.to) || cmp(a.type, b.type));
  return { nodes: sortedNodes, edges, droppedEdges, dedupedEdges };
}

function contentHash(nodes, edges) {
  // Canonical: nodes/edges already sorted, meta keys inserted sorted.
  return sha256(JSON.stringify({ nodes, edges }));
}

const copyNode = (n) => ({ id: n.id, kind: n.kind, label: n.label, detail: n.detail, meta: { ...n.meta } });
const copyEdge = (e) => ({ from: e.from, to: e.to, type: e.type });

export class GraphService {
  constructor({ now = Date.now } = {}) {
    this.now = typeof now === "function" ? now : Date.now;
    this.graphs = new Map(); // graphId -> record (tombstones retained)
  }

  #roleOf(record, actorId) {
    if (!record || record.deleted) return null;
    if (record.ownerId === actorId) return "owner";
    return record.grants.get(actorId) ?? null;
  }

  #accessible(actorId, graphId) {
    checkId(actorId, "actor id");
    checkId(graphId, "graph id");
    const record = this.graphs.get(graphId);
    const role = this.#roleOf(record, actorId);
    if (!role) throw notFound();
    return { record, role };
  }

  #ownerGraphCount(ownerId) {
    let n = 0;
    for (const r of this.graphs.values()) if (!r.deleted && r.ownerId === ownerId) n++;
    return n;
  }

  /**
   * Create or replace a graph. Owner creates; owner/editor replace.
   * Identical content is idempotent (same version, changed:false).
   * expectedVersion, when given, must equal the current version (0 for a
   * brand-new graph) or VERSION_CONFLICT.
   */
  putGraph(actorId, graphId, content, { expectedVersion } = {}) {
    checkId(actorId, "actor id");
    checkId(graphId, "graph id");
    if (expectedVersion !== undefined && (!Number.isInteger(expectedVersion) || expectedVersion < 0)) {
      throw validation("expectedVersion must be a non-negative integer");
    }
    const existing = this.graphs.get(graphId);
    if (existing && !existing.deleted) {
      const role = this.#roleOf(existing, actorId);
      if (!role) throw notFound();
      if (role === "viewer") throw forbidden("viewer role cannot modify the graph");
    } else if (existing?.deleted && existing.ownerId !== actorId) {
      throw notFound(); // tombstone is the owner's; no leak, no hijack
    }
    const { nodes, edges, droppedEdges, dedupedEdges } = normalizeContent(content);
    const hash = contentHash(nodes, edges);
    const currentVersion = existing ? existing.version : 0;
    if (expectedVersion !== undefined && expectedVersion !== currentVersion) {
      throw conflict("expected version " + expectedVersion + ", current version " + currentVersion);
    }
    if (existing && !existing.deleted && existing.contentHash === hash) {
      return { graphId, version: existing.version, contentHash: hash, nodeCount: nodes.length,
               edgeCount: edges.length, droppedEdges, dedupedEdges, changed: false };
    }
    const isNewLive = !existing || existing.deleted;
    if (isNewLive && this.#ownerGraphCount(actorId) >= GRAPH_LIMITS.graphsPerOwner) {
      throw limit("graphsPerOwner cap " + GRAPH_LIMITS.graphsPerOwner + " exceeded");
    }
    const ts = this.now();
    const record = existing ?? {
      graphId, ownerId: actorId, version: 0, contentHash: "", nodes: [], edges: [],
      grants: new Map(), deleted: false, createdAt: ts, updatedAt: ts,
    };
    record.version = currentVersion + 1;
    record.contentHash = hash;
    record.nodes = nodes;
    record.edges = edges;
    record.deleted = false;
    record.updatedAt = ts;
    // Grants survive content replacement; owner never changes on editor put.
    this.graphs.set(graphId, record);
    return { graphId, version: record.version, contentHash: hash, nodeCount: nodes.length,
             edgeCount: edges.length, droppedEdges, dedupedEdges, changed: true };
  }

  getGraph(actorId, graphId) {
    const { record, role } = this.#accessible(actorId, graphId);
    return {
      graphId: record.graphId,
      ownerId: record.ownerId,
      role,
      version: record.version,
      contentHash: record.contentHash,
      nodeCount: record.nodes.length,
      edgeCount: record.edges.length,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      grants: role === "owner"
        ? [...record.grants.entries()].map(([granteeId, r]) => ({ granteeId, role: r }))
            .sort((a, b) => cmp(a.granteeId, b.granteeId))
        : [],
      nodes: record.nodes.map(copyNode),
      edges: record.edges.map(copyEdge),
    };
  }

  grant(actorId, graphId, granteeId, role) {
    checkId(granteeId, "grantee id");
    if (!ROLES.has(role)) throw validation("role must be viewer or editor");
    const { record, role: actorRole } = this.#accessible(actorId, graphId);
    if (actorRole !== "owner") throw forbidden("only the owner can grant access");
    if (granteeId === record.ownerId) throw validation("owner already has full access");
    if (!record.grants.has(granteeId) && record.grants.size >= GRAPH_LIMITS.grantsPerGraph) {
      throw limit("grantsPerGraph cap " + GRAPH_LIMITS.grantsPerGraph + " exceeded");
    }
    record.grants.set(granteeId, role);
    return { graphId, granteeId, role };
  }

  revoke(actorId, graphId, granteeId) {
    checkId(granteeId, "grantee id");
    const { record, role } = this.#accessible(actorId, graphId);
    if (role !== "owner") throw forbidden("only the owner can revoke access");
    return { graphId, granteeId, revoked: record.grants.delete(granteeId) };
  }

  /** Owner-only. Tombstone bumps the version so a stale CAS cannot
   *  resurrect the graph at its pre-delete version; a recreate continues
   *  at tombstone version + 1. Grants are cleared. */
  deleteGraph(actorId, graphId) {
    const { record, role } = this.#accessible(actorId, graphId);
    if (role !== "owner") throw forbidden("only the owner can delete the graph");
    record.deleted = true;
    record.version += 1;
    record.nodes = [];
    record.edges = [];
    record.contentHash = contentHash([], []);
    record.grants.clear();
    record.updatedAt = this.now();
    return { graphId, deleted: true, version: record.version };
  }

  #adjacency(record, direction) {
    const adj = new Map(record.nodes.map((n) => [n.id, []]));
    for (const e of record.edges) {
      if (direction !== "in") adj.get(e.from).push(e.to);
      if (direction !== "out") adj.get(e.to).push(e.from);
    }
    for (const list of adj.values()) {
      list.sort(cmp);
      // dedupe multi-edge neighbors for stable BFS
      for (let i = list.length - 1; i > 0; i--) if (list[i] === list[i - 1]) list.splice(i, 1);
    }
    return adj;
  }

  #checkDirection(direction) {
    if (!["both", "out", "in"].includes(direction)) throw validation("direction must be both, out, or in");
    return direction;
  }

  /**
   * Deterministic BFS from startId. Neighbors expand in id order; the
   * visited set is capped at traversalNodes (truncated:true when the cap
   * cuts the frontier). kinds filters expansion results (pruned nodes are
   * not traversed through); the start node is always included. limit/offset
   * page over the visited order.
   */
  traverse(actorId, graphId, startId, { depth = 2, direction = "both", kinds, limit, offset = 0 } = {}) {
    const { record } = this.#accessible(actorId, graphId);
    this.#checkDirection(direction);
    checkId(startId, "start id");
    const byId = new Map(record.nodes.map((n) => [n.id, n]));
    if (!byId.has(startId)) throw new GraphError("NOT_FOUND", "start node not found");
    let kindSet = null;
    if (kinds !== undefined) {
      if (!Array.isArray(kinds) || kinds.some((k) => !KIND_SET.has(k))) {
        throw validation("kinds must be an array of known node kinds");
      }
      kindSet = new Set(kinds);
    }
    const maxDepth = Math.max(0, Math.min(GRAPH_LIMITS.traversalDepth,
      Number.isFinite(depth) ? Math.floor(depth) : 2));
    const pageLimit = Math.max(1, Math.min(GRAPH_LIMITS.traversalNodes,
      Number.isFinite(limit) ? Math.floor(limit) : GRAPH_LIMITS.traversalNodes));
    const pageOffset = Math.max(0, Number.isFinite(offset) ? Math.floor(offset) : 0);

    const adj = this.#adjacency(record, direction);
    const visited = [{ id: startId, depth: 0 }];
    const seen = new Set([startId]);
    let frontier = [startId];
    let capCut = false;
    for (let d = 1; d <= maxDepth && frontier.length; d++) {
      const next = [];
      for (const id of frontier) {
        for (const nb of adj.get(id)) {
          if (seen.has(nb)) continue;
          if (kindSet && !kindSet.has(byId.get(nb).kind)) continue;
          if (visited.length >= GRAPH_LIMITS.traversalNodes) { capCut = true; continue; }
          seen.add(nb);
          visited.push({ id: nb, depth: d });
          next.push(nb);
        }
      }
      frontier = next;
    }
    const page = visited.slice(pageOffset, pageOffset + pageLimit);
    const pageIds = new Set(page.map((v) => v.id));
    const nextOffset = pageOffset + page.length < visited.length ? pageOffset + page.length : null;
    return {
      graphId,
      startId,
      nodes: page.map((v) => ({ ...copyNode(byId.get(v.id)), depth: v.depth })),
      edges: record.edges.filter((e) => pageIds.has(e.from) && pageIds.has(e.to)).map(copyEdge),
      totalNodes: visited.length,
      truncated: capCut || nextOffset !== null,
      nextOffset,
    };
  }

  /** BFS shortest path; honest found:false (truncated:true if the visited
   *  cap cut the search before exhausting the graph). */
  shortestPath(actorId, graphId, fromId, toId, { direction = "both" } = {}) {
    const { record } = this.#accessible(actorId, graphId);
    this.#checkDirection(direction);
    checkId(fromId, "from id");
    checkId(toId, "to id");
    const ids = new Set(record.nodes.map((n) => n.id));
    if (!ids.has(fromId) || !ids.has(toId)) throw new GraphError("NOT_FOUND", "path endpoint not found");
    if (fromId === toId) return { found: true, path: [fromId], edges: [], truncated: false };
    const adj = this.#adjacency(record, direction);
    const parent = new Map([[fromId, null]]);
    let frontier = [fromId];
    let truncated = false;
    while (frontier.length && !parent.has(toId)) {
      const next = [];
      for (const id of frontier) {
        for (const nb of adj.get(id)) {
          if (parent.has(nb)) continue;
          if (parent.size >= GRAPH_LIMITS.traversalNodes) { truncated = true; continue; }
          parent.set(nb, id);
          next.push(nb);
        }
      }
      frontier = next;
    }
    if (!parent.has(toId)) return { found: false, path: [], edges: [], truncated };
    const path = [];
    for (let cur = toId; cur !== null; cur = parent.get(cur)) path.unshift(cur);
    const edges = [];
    for (let i = 0; i + 1 < path.length; i++) {
      const a = path[i], b = path[i + 1];
      const e = record.edges.find((x) => (x.from === a && x.to === b) || (direction === "both" && x.from === b && x.to === a));
      if (e) edges.push(copyEdge(e));
    }
    return { found: true, path, edges, truncated: false };
  }

  /**
   * Capped, re-redacted share artifact (mirrors the browser share caps).
   * With focusId: BFS neighborhood; without: whole graph in id order.
   * totals are the pre-cap neighborhood/graph counts.
   */
  shareArtifact(actorId, graphId, { focusId, depth = 2 } = {}) {
    const { record } = this.#accessible(actorId, graphId);
    let orderedIds;
    let totalNodes;
    let totalEdges;
    if (focusId !== undefined) {
      // True neighborhood, not the traversal-capped page: totals must not
      // understate (graph itself is bounded: 10k nodes / 30k edges).
      checkId(focusId, "focus id");
      const ids = new Set(record.nodes.map((n) => n.id));
      if (!ids.has(focusId)) throw new GraphError("NOT_FOUND", "start node not found");
      const maxDepth = Math.max(0, Math.min(GRAPH_LIMITS.traversalDepth,
        Number.isFinite(depth) ? Math.floor(depth) : 2));
      const adj = this.#adjacency(record, "both");
      orderedIds = [focusId];
      const seen = new Set([focusId]);
      let frontier = [focusId];
      for (let d = 1; d <= maxDepth && frontier.length; d++) {
        const next = [];
        for (const id of frontier) for (const nb of adj.get(id)) {
          if (seen.has(nb)) continue;
          seen.add(nb); orderedIds.push(nb); next.push(nb);
        }
        frontier = next;
      }
      totalNodes = orderedIds.length;
      totalEdges = record.edges.filter((e) => seen.has(e.from) && seen.has(e.to)).length;
    } else {
      orderedIds = record.nodes.map((n) => n.id);
      totalNodes = record.nodes.length;
      totalEdges = record.edges.length;
    }
    const keptIds = orderedIds.slice(0, GRAPH_LIMITS.shareNodes);
    const kept = new Set(keptIds);
    const byId = new Map(record.nodes.map((n) => [n.id, n]));
    // Re-redact on the way out even though ingest already did: defense in
    // depth for anything that arrived via restore().
    const nodes = keptIds.map((id) => {
      const n = copyNode(byId.get(id));
      n.label = redactString(n.label).slice(0, GRAPH_LIMITS.label);
      n.detail = redactString(n.detail).slice(0, GRAPH_LIMITS.detail);
      n.meta = cleanMeta(n.meta);
      return n;
    });
    const allEdges = record.edges.filter((e) => kept.has(e.from) && kept.has(e.to));
    const edges = allEdges.slice(0, GRAPH_LIMITS.shareEdges).map(copyEdge);
    return {
      version: 1,
      graphId,
      graphVersion: record.version,
      generatedAt: new Date(this.now()).toISOString(),
      focusId: focusId ?? null,
      nodes,
      edges,
      totals: { nodes: totalNodes, edges: totalEdges },
      truncated: keptIds.length < totalNodes || edges.length < totalEdges,
    };
  }

  stats(ownerId) {
    checkId(ownerId, "owner id");
    let graphCount = 0, totalNodes = 0, totalEdges = 0;
    for (const r of this.graphs.values()) {
      if (r.deleted || r.ownerId !== ownerId) continue;
      graphCount++;
      totalNodes += r.nodes.length;
      totalEdges += r.edges.length;
    }
    return { ownerId, graphCount, totalNodes, totalEdges };
  }

  snapshot() {
    return {
      version: 1,
      graphs: [...this.graphs.values()]
        .sort((a, b) => cmp(a.graphId, b.graphId))
        .map((r) => ({
          graphId: r.graphId,
          ownerId: r.ownerId,
          version: r.version,
          contentHash: r.contentHash,
          deleted: r.deleted,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          grants: [...r.grants.entries()].map(([granteeId, role]) => ({ granteeId, role }))
            .sort((a, b) => cmp(a.granteeId, b.granteeId)),
          nodes: r.nodes.map(copyNode),
          edges: r.edges.map(copyEdge),
        })),
    };
  }

  /**
   * Replace all state from a snapshot (object or JSON string). Fully
   * validated + re-redacted into a fresh map first; corrupt input throws
   * and leaves existing state untouched.
   */
  restore(input) {
    let data = input;
    if (typeof input === "string" && input.length > GRAPH_LIMITS.snapshotBytes) {
      throw limit("snapshot byte cap exceeded");
    }
    if (typeof input === "string") {
      try { data = JSON.parse(input); } catch { throw validation("snapshot is not valid JSON"); }
    }
    if (!isObj(data) || data.version !== 1 || !Array.isArray(data.graphs)) {
      throw validation("snapshot must be {version:1, graphs:[...]}");
    }
    if (data.graphs.length > GRAPH_LIMITS.maxGraphs) throw limit("maxGraphs cap exceeded in snapshot");
    const next = new Map();
    const perOwner = new Map();
    for (const g of data.graphs) {
      if (!isObj(g)) throw validation("snapshot graph must be an object");
      const graphId = checkId(g.graphId, "graph id");
      const ownerId = checkId(g.ownerId, "owner id");
      if (next.has(graphId)) throw validation("duplicate graph id in snapshot: " + graphId);
      if (!Number.isInteger(g.version) || g.version < 1) throw validation("snapshot version must be a positive integer");
      const deleted = g.deleted === true;
      const { nodes, edges } = normalizeContent({ nodes: g.nodes ?? [], edges: g.edges ?? [] });
      const hash = contentHash(nodes, edges);
      if (g.contentHash !== undefined && g.contentHash !== hash) {
        throw validation("snapshot contentHash mismatch for graph " + graphId);
      }
      const grants = new Map();
      if (g.grants !== undefined) {
        if (!Array.isArray(g.grants)) throw validation("snapshot grants must be an array");
        if (g.grants.length > GRAPH_LIMITS.grantsPerGraph) throw limit("grantsPerGraph cap exceeded in snapshot");
        for (const gr of g.grants) {
          if (!isObj(gr) || !ROLES.has(gr.role)) throw validation("snapshot grant role must be viewer or editor");
          const granteeId = checkId(gr.granteeId, "grantee id");
          if (granteeId === ownerId) throw validation("snapshot grant to owner");
          if (grants.has(granteeId)) throw validation("duplicate snapshot grant");
          grants.set(granteeId, gr.role);
        }
      }
      if (!deleted) {
        const count = (perOwner.get(ownerId) ?? 0) + 1;
        if (count > GRAPH_LIMITS.graphsPerOwner) throw limit("graphsPerOwner cap exceeded in snapshot");
        perOwner.set(ownerId, count);
      }
      next.set(graphId, {
        graphId, ownerId, version: g.version, contentHash: hash,
        nodes: deleted ? [] : nodes, edges: deleted ? [] : edges,
        grants: deleted ? new Map() : grants, deleted,
        createdAt: Number.isFinite(g.createdAt) ? g.createdAt : this.now(),
        updatedAt: Number.isFinite(g.updatedAt) ? g.updatedAt : this.now(),
      });
      if (deleted && (nodes.length || edges.length)) {
        // Tombstone content is discarded, and its hash is the empty hash.
        next.get(graphId).contentHash = contentHash([], []);
      }
    }
    this.graphs = next;
    return { graphs: next.size };
  }
}
