// HTTP routes for the computer service, mounted by the daemon AFTER
// auth (userId comes from the authenticated session, never the body).
// Pure-ish: returns {status, body} or null when the path is not ours,
// so the daemon router stays a one-line mount and tests need no socket.
import crypto from "node:crypto";

export function createComputerRoutes({ service, executor } = {}) {
  if (!service || !executor) return null;
  const { manager } = service;
  const tickets = new Map(); // ticket -> {sessionId, userId, expiresAt}
  // view() mints a ticket on every state poll, so the map must be bounded:
  // prune expired on issue and evict oldest past the cap (estimate: 512
  // covers many concurrent sessions polling within the 5-minute TTL).
  const TICKET_CAP = 512;
  const issueTicket = (s) => {
    const now = Date.now();
    for (const [k, v] of tickets) if (v.expiresAt < now) tickets.delete(k);
    const t = crypto.randomBytes(24).toString("base64url");
    tickets.set(t, { sessionId: s.id, userId: s.userId, expiresAt: now + 5 * 60_000 });
    while (tickets.size > TICKET_CAP) tickets.delete(tickets.keys().next().value);
    return t;
  };
  // Iframe cannot send Authorization: screen access is ticket-scoped to
  // one session/user, 5 min, resolved by the daemon proxy mount.
  const resolveScreenTicket = (ticket, sessionId) => {
    const t = tickets.get(ticket);
    if (!t) return null;
    if (t.expiresAt < Date.now()) { tickets.delete(ticket); return null; }
    if (t.sessionId !== sessionId) return null;
    const s = manager.get(sessionId);
    if (!s || s.userId !== t.userId || s.state !== "running") return null;
    return { hostPort: executor.live.get(sessionId)?.hostPort ?? null };
  };

  const view = (s) => s && ({
    ...s,
    screen: s.state === "running" || s.state === "paused"
      ? { novncPath: `/computer/sessions/${s.id}/screen?ticket=${issueTicket(s)}`, hostPort: executor.live.get(s.id)?.hostPort ?? null }
      : null,
    quota: (() => { try { const q = executor.quota(s); return { bytes: q.bytes, limitBytes: q.limitBytes, over: q.over, complete: q.complete, reason: q.reason }; } catch { return null; } })(),
  });

  const mine = (userId, id) => {
    const s = manager.get(id);
    return s && s.userId === userId ? s : null; // uniform 404: no existence leak
  };

  async function admit(session) {
    // Session entered `starting` via queue admission; run the container.
    try {
      const live = await executor.start(session);
      manager.transition(session.id, "running");
      return { live, session: view(manager.get(session.id)) };
    } catch (e) {
      const to = e.code === "DOCKER_UNCERTAIN" ? "uncertain" : "failed";
      try { manager.transition(session.id, to, { endReason: e.code || "start_failed" }); } catch {}
      return { error: e, session: view(manager.get(session.id)) };
    }
  }

  /** Expire stale + over-quota sessions, stopping their containers. */
  async function sweep() {
    const expired = manager.sweep();
    const stopped = [];
    for (const id of expired) {
      const s = manager.get(id);
      if (s) { await executor.stop(s).catch(() => {}); stopped.push(id); }
    }
    for (const s of manager.sessions.values()) {
      if (["running", "paused"].includes(s.state) && executor.quota(s).over) {
        await executor.stop(s).catch(() => {});
        try { manager.transition(s.id, "stopped", { endReason: "disk_quota" }); } catch {}
        stopped.push(s.id);
      }
    }
    // Admit whoever the freed slots unblocked.
    for (const s of manager.sessions.values()) if (s.state === "starting") await admit(s);
    return stopped;
  }

  async function handle({ method, pathname, userId, tier = "free", body = {} }) {
    if (!pathname.startsWith("/computer/") && pathname !== "/computer") return null;
    if (!userId) return { status: 401, body: { error: "unauthorized" } };

    if (pathname === "/computer/state" && method === "GET") {
      const session = [...manager.sessions.values()].find((s) => s.userId === userId && !["stopped", "failed"].includes(s.state));
      return { status: 200, body: {
        ok: true, enabled: true,
        feasibility: { verdict: service.feasibility.verdict, isolation: service.feasibility.container?.isolation ?? null, reasons: service.feasibility.reasons },
        stats: manager.stats(),
        egress: { policy: executor.egress.policy, allowlist: executor.egress.allowlist },
        quota: { limitBytes: executor.quotaLimit },
        session: session ? view(session) : null,
      } };
    }

    if (pathname === "/computer/sessions" && method === "POST") {
      const r = manager.request({ userId, tier: body.tier === "paid" && tier === "paid" ? "paid" : "free" });
      if (!r.ok) return { status: r.code === "QUEUE_FULL" ? 429 : 409, body: { error: r.code, sessionId: r.sessionId, state: r.state } };
      if (r.session.state === "starting") {
        const a = await admit(r.session);
        if (a.error) return { status: a.error.code === "DISK_QUOTA" ? 507 : 503, body: { error: a.error.code || "start_failed", session: a.session } };
        return { status: 201, body: { session: a.session } };
      }
      return { status: 202, body: { session: view(r.session) } };
    }

    const m = pathname.match(/^\/computer\/sessions\/([^/]+)(?:\/(pause|resume|heartbeat|snapshot))?$/);
    if (m) {
      const [, id, action] = m;
      const s = mine(userId, id);
      if (!s) return { status: 404, body: { error: "session not found" } };
      try {
        if (!action && method === "GET") return { status: 200, body: { session: view(s), container: await executor.inspect(s) } };
        if (!action && method === "DELETE") {
          await executor.stop(s);
          if (!["stopped", "failed"].includes(s.state)) manager.transition(id, "stopped", { endReason: "user" });
          await sweep();
          return { status: 200, body: { ok: true, session: view(manager.get(id)) } };
        }
        if (action === "heartbeat" && method === "POST") {
          manager.touch(id);
          const q = executor.quota(s);
          if (q.over) { await sweep(); return { status: 507, body: { error: "disk_quota", quota: q, session: view(manager.get(id)) } }; }
          return { status: 200, body: { ok: true, quota: { bytes: q.bytes, limitBytes: q.limitBytes } } };
        }
        if (action === "pause" && method === "POST") {
          await executor.pause(s); manager.transition(id, "paused");
          return { status: 200, body: { session: view(manager.get(id)) } };
        }
        if (action === "resume" && method === "POST") {
          await executor.resume(s); manager.transition(id, "running");
          return { status: 200, body: { session: view(manager.get(id)) } };
        }
        if (action === "snapshot" && method === "POST") {
          const meta = manager.recordSnapshot(id, { snapshotId: `snap-${Date.now().toString(36)}`, bytes: executor.quota(s).bytes, location: executor.workspaceDir(s) });
          return { status: 201, body: { snapshot: meta } };
        }
      } catch (e) {
        return { status: e.code === "INVALID_TRANSITION" ? 409 : 503, body: { error: e.code || e.message } };
      }
      return { status: 405, body: { error: "method not allowed" } };
    }
    return { status: 404, body: { error: "not found" } };
  }

  return { handle, sweep, view, resolveScreenTicket };
}
