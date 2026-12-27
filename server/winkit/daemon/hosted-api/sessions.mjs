import { BODY_CAPS, err, loadStore, newId, notFound, nowIso, oversized, saveStore, seg, str } from "./store.mjs";
export const RUN_STATUSES = ["running", "paused", "completed", "error", "stopped"];
const pub = (s) => { const { runs, events, contexts, checkpoints, ...rest } = s; return { ...rest, runCount: (runs || []).length }; };

export function handle({ method, pathname, query, body, owner }, deps = {}) {
  if (!pathname.startsWith("/api/sessions")) return null;
  const id = seg(pathname, 2);
  const sub = seg(pathname, 3);
  const store = loadStore(owner, deps);
  const save = () => saveStore(owner, store, deps);

  if (!id && method === "GET") {
    const q = (query.get("q") || "").trim().toLowerCase();
    const includeArchived = query.get("includeArchived") === "1";
    let list = Object.values(store.sessions).filter((s) => includeArchived || !s.archivedAt);
    if (q) list = list.filter((s) => s.title.toLowerCase().includes(q) ||
      (s.runs || []).some((r) => (r.prompt || "").toLowerCase().includes(q)) ||
      (s.events || []).some((e) => ((e.payload?.text || "") + (e.payload?.detail || "")).toLowerCase().includes(q)));
    list.sort((a, b) => Number(b.pinned) - Number(a.pinned) || String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return { status: 200, body: { mode: "daemon", sessions: list.slice(0, 100).map(pub) } };
  }
  if (!id && method === "POST") {
    if (oversized(body, BODY_CAPS.medium)) return err(413, "payload too large");
    const sid = typeof body?.id === "string" && /^[\w-]{1,80}$/.test(body.id) ? body.id : newId("sess");
    if (store.sessions[sid]) { store.sessions[sid].updatedAt = nowIso(); save(); return { status: 201, body: { session: pub(store.sessions[sid]) } }; }
    const parent = typeof body?.parentSessionId === "string" && store.sessions[body.parentSessionId] ? body.parentSessionId : null;
    const s = {
      id: sid, title: str(body?.title) || "New session", workspaceId: str(body?.workspaceId, 80) || "default",
      claudeSessionId: null, providerProfileId: typeof body?.providerProfileId === "string" ? body.providerProfileId : null,
      parentSessionId: parent, forkedFromStep: parent && Number.isInteger(body?.forkedFromStep) && body.forkedFromStep >= 0 ? body.forkedFromStep : null,
      createdAt: nowIso(), updatedAt: nowIso(), archivedAt: null, pinned: false,
      runs: [], events: [], contexts: [], checkpoints: [],
    };
    store.sessions[sid] = s; save();
    return { status: 201, body: { session: pub(s) } };
  }
  if (!id) return null;
  const s = store.sessions[id];
  if (!s) return notFound(sub === "events" ? "session" : "session");

  if (!sub && method === "GET") {
    const activeRun = [...(s.runs || [])].reverse().find((r) => r.status === "running" || r.status === "paused") || null;
    return { status: 200, body: { mode: "daemon", session: pub(s), runs: s.runs || [], activeRun, events: s.events || [], contexts: s.contexts || [], checkpoints: s.checkpoints || [] } };
  }
  if (!sub && method === "PATCH") {
    if (oversized(body, BODY_CAPS.medium)) return err(413, "payload too large");
    if (typeof body?.title === "string") s.title = body.title.slice(0, 200);
    if (body?.claudeSessionId !== undefined) s.claudeSessionId = body.claudeSessionId === null ? null : String(body.claudeSessionId).slice(0, 200);
    if (body?.providerProfileId !== undefined) s.providerProfileId = body.providerProfileId === null ? null : String(body.providerProfileId).slice(0, 200);
    if (typeof body?.archived === "boolean") s.archivedAt = body.archived ? nowIso() : null;
    if (typeof body?.pinned === "boolean") s.pinned = body.pinned;
    s.updatedAt = nowIso(); save();
    return { status: 200, body: { session: pub(s) } };
  }
  if (!sub && method === "DELETE") { delete store.sessions[id]; save(); return { status: 200, body: { deleted: true, id } }; }

  if (sub === "events" && method === "POST") {
    if (oversized(body, BODY_CAPS.events)) return err(413, "payload too large");
    if (typeof body?.runId !== "string" || !/^[\w-]{1,120}$/.test(body.runId)) return err(400, "runId is required");
    let run = (s.runs || []).find((r) => r.id === body.runId);
    if (!run) {
      run = { id: body.runId, status: "running", prompt: str(body?.run?.prompt, 8000) || "", configSnapshot: body?.run?.configSnapshot ?? null, stats: body?.run?.stats ?? null, lastSeq: 0, startedAt: nowIso(), endedAt: null };
      s.runs.push(run);
    }
    if (body?.run && typeof body.run === "object") {
      if (RUN_STATUSES.includes(body.run.status)) run.status = body.run.status;
      if (typeof body.run.prompt === "string") run.prompt = body.run.prompt.slice(0, 8000);
      if (body.run.stats !== undefined) run.stats = body.run.stats;
      if (run.status !== "running" && run.status !== "paused" && !run.endedAt) run.endedAt = nowIso();
    }
    const incoming = Array.isArray(body.events) ? body.events.slice(0, 5000) : [];
    let added = 0;
    for (const e of incoming) {
      const seq = Number(e?.seq);
      if (!Number.isInteger(seq) || seq < 0) continue;
      if (s.events.some((x) => x.runId === body.runId && x.seq === seq)) continue;
      s.events.push({ runId: body.runId, seq, kind: str(e.kind || e.type, 80) || "event", payload: e.payload ?? e, createdAt: nowIso() });
      run.lastSeq = Math.max(run.lastSeq || 0, seq); added++;
    }
    s.events.sort((a, b) => a.seq - b.seq);
    if (Array.isArray(body.contexts)) s.contexts = body.contexts.slice(0, 200).map((c, i) => ({ id: String(c.id || "ctx_" + i), kind: String(c.kind || "file"), label: String(c.label || "").slice(0, 200), source: String(c.source || "attached"), uri: c.uri ?? null, pinned: !!c.pinned }));
    if (Array.isArray(body.checkpoints)) {
      for (const cp of body.checkpoints.slice(0, 500)) {
        const cid = String(cp.id || newId("ckpt"));
        if (!s.checkpoints.some((x) => x.id === cid)) s.checkpoints.push({
          id: cid, runId: body.runId, seq: Number.isInteger(cp.seq) ? cp.seq : null,
          label: str(cp.label) || null, gitRef: str(cp.gitRef, 200) || null,
          preSha: str(cp.preSha, 64) || null, postSha: str(cp.postSha, 64) || null,
          filesChanged: Number(cp.filesChanged) || 0, insertions: Number(cp.insertions) || 0, deletions: Number(cp.deletions) || 0,
          createdAt: nowIso(),
        });
      }
    }
    if (typeof body.claudeSessionId === "string") s.claudeSessionId = body.claudeSessionId.slice(0, 200);
    s.updatedAt = nowIso(); save();
    return { status: 200, body: { ok: true, runId: body.runId, added, lastSeq: run.lastSeq } };
  }
  if (sub === "events" && method === "PATCH") {
    if (oversized(body, BODY_CAPS.small)) return err(413, "payload too large");
    if (typeof body?.runId !== "string" || !RUN_STATUSES.includes(body?.status)) return err(400, "runId and a valid status are required");
    const run = (s.runs || []).find((r) => r.id === body.runId);
    if (!run) return notFound("run");
    run.status = body.status;
    if (body.status !== "running" && body.status !== "paused") run.endedAt = nowIso();
    save();
    return { status: 200, body: { run } };
  }
  return null;
}
