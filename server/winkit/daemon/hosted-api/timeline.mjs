import { BODY_CAPS, err, loadStore, newId, notFound, nowIso, oversized, saveStore, seg } from "./store.mjs";
const frames = (s) => (s.events || []).map((e, i) => ({
  index: i, runId: e.runId, seq: e.seq, kind: e.kind,
  text: typeof e.payload?.text === "string" ? e.payload.text.slice(0, 500) : undefined,
  createdAt: e.createdAt,
}));
export function handle({ method, pathname, query, body, owner }, deps = {}) {
  if (!pathname.startsWith("/api/timeline")) return null;
  const sessionId = seg(pathname, 2), sub = seg(pathname, 3), sub2 = seg(pathname, 4);
  if (!sessionId) return null;
  const store = loadStore(owner, deps);
  const s = store.sessions[sessionId];
  if (!s) return notFound("session");
  if (!sub && method === "GET") {
    const f = frames(s);
    return { status: 200, body: { mode: "daemon", sessionId, frames: f,
      stats: { runs: (s.runs || []).length, events: f.length, checkpoints: (s.checkpoints || []).length },
      lineage: { parentSessionId: s.parentSessionId ?? null, forkedFromStep: s.forkedFromStep ?? null } } };
  }
  if (sub === "diff" && method === "GET") {
    const from = Number(query.get("from")), to = Number(query.get("to"));
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0) return err(400, "from and to step indexes are required");
    const f = frames(s);
    if (from >= f.length || to >= f.length) return err(404, "session or step not found");
    const cp = (s.checkpoints || [])[Math.min(to, (s.checkpoints || []).length - 1)] || null;
    return { status: 200, body: { mode: "daemon", sessionId, diff: {
      from, to, frames: f.slice(Math.min(from, to), Math.max(from, to) + 1),
      range: cp ? { from: cp.preSha ?? null, to: cp.postSha ?? null } : null,
      daemonDiffPath: "/workspace/diff",
    } } };
  }
  if (sub === "export" && method === "GET") {
    const format = query.get("format") === "md" ? "markdown" : "json";
    const trace = { sessionId, title: s.title, frames: frames(s), runs: s.runs || [] };
    const text = format === "markdown"
      ? "# Winkit replay " + sessionId + "\n\n" + trace.frames.map((f) => "- [" + f.index + "] " + f.kind + (f.text ? ": " + f.text : "")).join("\n") + "\n"
      : JSON.stringify(trace, null, 2);
    return { status: 200, body: { mode: "daemon", format, contentType: format === "markdown" ? "text/markdown" : "application/json", filename: "winkit-replay-" + sessionId + "." + (format === "markdown" ? "md" : "json"), content: text } };
  }
  if (sub === "preview" && method === "GET") {
    const step = Number(query.get("step"));
    if (!Number.isInteger(step) || step < 0) return err(400, "step index is required");
    const f = frames(s);
    if (step >= f.length) return notFound("step");
    return { status: 200, body: { mode: "daemon", sessionId, preview: { step, frame: f[step], framesUpToStep: step + 1 } } };
  }
  if (sub === "fork" && !sub2 && method === "POST") {
    if (oversized(body, BODY_CAPS.medium)) return err(413, "payload too large");
    const stepIndex = Number(body?.stepIndex ?? body?.step);
    if (!Number.isInteger(stepIndex) || stepIndex < 0) return err(400, "stepIndex is required");
    if (stepIndex >= Math.max(1, (s.events || []).length)) return err(404, "session or step not found");
    const childId = newId("sess");
    const cp = (s.checkpoints || [])[(s.checkpoints || []).length - 1] || null;
    store.sessions[childId] = {
      id: childId, title: (typeof body?.title === "string" && body.title.trim() ? body.title.trim().slice(0, 200) : s.title + " (fork)"),
      workspaceId: s.workspaceId + "-fork-" + childId.slice(5, 13), claudeSessionId: null,
      providerProfileId: s.providerProfileId ?? null, parentSessionId: sessionId, forkedFromStep: stepIndex,
      createdAt: nowIso(), updatedAt: nowIso(), archivedAt: null, pinned: false,
      runs: [], events: (s.events || []).slice(0, stepIndex + 1), contexts: s.contexts || [], checkpoints: s.checkpoints || [],
      forkTargetSha: cp?.postSha ?? cp?.preSha ?? null,
    };
    saveStore(owner, store, deps);
    return { status: 201, body: { mode: "daemon", sessionId: childId, fork: {
      sessionId: childId, parentSessionId: sessionId, forkedFromStep: stepIndex,
      newPrompt: typeof body?.newPrompt === "string" ? body.newPrompt.slice(0, 8000) : undefined,
      restore: { status: cp ? "pending-daemon" : "no-checkpoint", targetSha: store.sessions[childId].forkTargetSha, workspaceId: store.sessions[childId].workspaceId, parentWorkspaceId: s.workspaceId },
    } } };
  }
  if (sub === "fork" && sub2 === "restore" && method === "POST") {
    if (!s.parentSessionId) return err(409, "session is not a fork");
    const parent = store.sessions[s.parentSessionId];
    if (!parent) return notFound("parent session");
    if (!s.forkTargetSha) return { status: 200, body: { mode: "daemon", restore: { status: "no-checkpoint" } } };
    return { status: 200, body: { mode: "daemon", restore: { status: "pending-daemon", targetSha: s.forkTargetSha, workspaceId: s.workspaceId, parentWorkspaceId: parent.workspaceId } } };
  }
  return null;
}
