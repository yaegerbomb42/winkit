import crypto from "node:crypto";
import { BODY_CAPS, err, loadStore, newId, notFound, nowIso, oversized, saveStore, seg } from "./store.mjs";
export const BUCKETS = ["user_profile", "behavior_rules", "project_facts", "past_fixes"];
const clean = (t) => String(t ?? "").replace(/\s+/g, " ").trim().slice(0, 2000);
const fingerprint = (t) => crypto.createHash("sha256").update(clean(t).toLowerCase()).digest("hex");
function parseInput(raw) {
  if (!raw || typeof raw !== "object" || !BUCKETS.includes(raw.bucket) || !clean(raw.text)) return null;
  return {
    bucket: raw.bucket, text: clean(raw.text),
    source: typeof raw.source === "string" ? raw.source.slice(0, 80) : "manual",
    sessionId: typeof raw.sessionId === "string" ? raw.sessionId.slice(0, 120) : null,
    paths: Array.isArray(raw.paths) ? raw.paths.map(String).filter(Boolean).slice(0, 12) : [],
    pinned: raw.pinned === true,
    ...(typeof raw.evidenceClass === "string" ? { evidenceClass: raw.evidenceClass } : {}),
  };
}
function createOne(store, input) {
  const fp = fingerprint(input.text);
  const dup = Object.values(store.memories).find((m) => m.fingerprint === fp && !m.supersededAt);
  if (dup) return { memory: dup, action: "duplicate", reason: "exact duplicate", superseded: [] };
  const m = {
    id: newId("mem"), ...input, fingerprint: fp,
    keywords: [...new Set(input.text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3))].slice(0, 24),
    hits: 0, supersededAt: null, supersededBy: null, createdAt: nowIso(), updatedAt: nowIso(),
  };
  store.memories[m.id] = m;
  return { memory: m, action: "create", reason: null, superseded: [] };
}
export function handle({ method, pathname, query, body, owner }, deps = {}) {
  if (!pathname.startsWith("/api/memory")) return null;
  const id = seg(pathname, 2);
  const store = loadStore(owner, deps);
  const save = () => saveStore(owner, store, deps);
  if (!id && method === "GET") {
    const q = (query.get("q") || "").toLowerCase(), bucket = query.get("bucket") || "";
    let list = Object.values(store.memories).filter((m) => query.get("includeSuperseded") === "1" || !m.supersededAt);
    if (BUCKETS.includes(bucket)) list = list.filter((m) => m.bucket === bucket);
    if (query.get("pinned") === "1") list = list.filter((m) => m.pinned);
    if (q) list = list.filter((m) => m.text.toLowerCase().includes(q) || m.source.toLowerCase().includes(q));
    list.sort((a, b) => Number(b.pinned) - Number(a.pinned) || String(b.updatedAt).localeCompare(String(a.updatedAt)));
    const limit = Math.max(1, Math.min(500, Number(query.get("limit")) || 200));
    return { status: 200, body: { mode: "daemon", memories: list.slice(0, limit) } };
  }
  if (!id && method === "POST") {
    if (oversized(body, BODY_CAPS.large)) return err(413, "payload too large");
    const raw = Array.isArray(body?.memories) ? body.memories.slice(0, 100) : [body];
    const inputs = raw.map(parseInput).filter(Boolean);
    if (!inputs.length) return err(400, "a valid bucket and text are required");
    const results = inputs.map((i) => createOne(store, i)); save();
    const memories = results.map((r) => r.memory).filter(Boolean);
    const added = results.filter((r) => r.action === "create").length;
    if (inputs.length === 1 && !Array.isArray(body?.memories)) {
      const r = results[0];
      return { status: r.action === "create" ? 201 : 200, body: { mode: "daemon", memory: r.memory, memories, action: r.action, reason: r.reason, superseded: [], added, skipped: added ? 0 : 1 } };
    }
    return { status: 201, body: { mode: "daemon", memory: memories[0] ?? null, memories, added, skipped: results.length - added, superseded: [] } };
  }
  if (!id) return null;
  const m = store.memories[id];
  if (!m) return notFound("memory");
  if (method === "PATCH") {
    if (oversized(body, BODY_CAPS.medium)) return err(413, "payload too large");
    if (body?.text !== undefined && typeof body.text !== "string") return err(400, "text must be a string");
    if (body?.bucket !== undefined && !BUCKETS.includes(body.bucket)) return err(400, "unknown bucket");
    if (body?.pinned !== undefined && typeof body.pinned !== "boolean") return err(400, "pinned must be a boolean");
    if (body?.text === undefined && body?.bucket === undefined && body?.pinned === undefined) return err(400, "nothing to update");
    if (typeof body.text === "string") {
      const fp = fingerprint(body.text);
      if (Object.values(store.memories).some((x) => x.id !== id && x.fingerprint === fp && !x.supersededAt)) return err(409, "duplicate memory");
      m.text = clean(body.text); m.fingerprint = fp;
    }
    if (body.bucket) m.bucket = body.bucket;
    if (typeof body.pinned === "boolean") m.pinned = body.pinned;
    m.updatedAt = nowIso(); save();
    return { status: 200, body: { mode: "daemon", memory: m } };
  }
  if (method === "DELETE") { delete store.memories[id]; save(); return { status: 200, body: { deleted: true, id } }; }
  return null;
}
