import { BODY_CAPS, err, loadStore, notFound, oversized, seg } from "./store.mjs";
const pub = (cp, sessionId) => ({ ...cp, sessionId });
export function handle({ method, pathname, query, body, owner }, deps = {}) {
  if (!pathname.startsWith("/api/checkpoints")) return null;
  const id = seg(pathname, 2), sub = seg(pathname, 3);
  const store = loadStore(owner, deps);
  if (!id && method === "GET") {
    const sessionId = query.get("sessionId") || "", runId = query.get("runId");
    if (!sessionId) return err(400, "sessionId is required");
    const s = store.sessions[sessionId];
    if (!s) return notFound("session");
    const checkpoints = (s.checkpoints || []).filter((c) => !runId || c.runId === runId).map((c) => pub(c, sessionId));
    return { status: 200, body: { mode: "daemon", sessionId, checkpoints } };
  }
  if (!id) return null;
  const sessionId = method === "POST" ? (typeof body?.sessionId === "string" ? body.sessionId : "") : (query.get("sessionId") || "");
  if (!sessionId) return err(400, "sessionId is required");
  const s = store.sessions[sessionId];
  const cp = s?.checkpoints?.find((c) => c.id === id);
  if (!cp) return notFound("checkpoint");
  if (!sub && method === "GET") return { status: 200, body: { mode: "daemon", checkpoint: pub(cp, sessionId) } };
  if (sub === "diff" && method === "GET") return { status: 200, body: {
    mode: "daemon", checkpointId: cp.id,
    range: { from: cp.preSha ?? null, to: cp.postSha ?? null },
    summary: { filesChanged: cp.filesChanged || 0, insertions: cp.insertions || 0, deletions: cp.deletions || 0 },
  } };
  if (sub === "rollback" && method === "POST") {
    if (oversized(body, BODY_CAPS.small)) return err(413, "payload too large");
    if (body?.confirm !== true) return err(400, "confirm must be true");
    const target = body?.target === "post" ? "post" : "pre";
    const targetSha = target === "post" ? cp.postSha : cp.preSha;
    if (!targetSha) return err(409, "checkpoint has no snapshot sha");
    return { status: 200, body: { authorized: true, checkpointId: cp.id, target, targetSha } };
  }
  return null;
}
