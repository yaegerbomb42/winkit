// HTTP routes for the computer service, mounted by the daemon AFTER
// auth (userId comes from the authenticated session, never the body).
// Pure-ish: returns {status, body} or null when the path is not ours,
// so the daemon router stays a one-line mount and tests need no socket.
import crypto from "node:crypto";
import { detectAdapters, publicAdapters } from "./adapters.mjs";
import { computerSetupCard } from "./byoc-setup.mjs";
import { deskCall, hasScreen, isDeskVerb, screenTarget } from "./desk.mjs";

export function createComputerRoutes({ service, executor, lifecycle = null } = {}) {
  if (!service || !executor) return null;
  const { manager } = service;
  // Persistent-admin mode: only the admin account / host operator may use
  // the computer at all. isAdmin comes from the daemon's authenticated
  // session (scope admin or operator kind), never from the request body.
  const config = service.config || { mode: "sessions", adminOnly: false, persistent: false, label: null };
  const tickets = new Map(); // ticket -> {sessionId, userId, expiresAt}
  // view() mints a ticket on every state poll, so the map must be bounded:
  // prune expired on issue and evict oldest past the cap (estimate: 512
  // covers many concurrent sessions polling within the 5-minute TTL).
  const TICKET_CAP = 512;
  const ticketBySession = new Map(); // sessionId -> ticket (stable across polls)
  const issueTicket = (s, { fresh = false } = {}) => {
    const now = Date.now();
    for (const [k, v] of tickets) if (v.expiresAt < now) tickets.delete(k);
    // Reuse the session's live ticket: minting per state poll changed the
    // iframe src every 10s and tore down the noVNC stream each time.
    const existing = ticketBySession.get(s.id);
    if (!fresh && existing && tickets.has(existing)
      && tickets.get(existing).expiresAt - now > 60_000) return existing;
    const t = crypto.randomBytes(24).toString("base64url");
    tickets.set(t, { sessionId: s.id, userId: s.userId, expiresAt: now + 5 * 60_000 });
    ticketBySession.set(s.id, t);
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
    const live = executor.live.get(sessionId);
    return { hostPort: live?.hostPort ?? null, target: screenTarget(live), vncPassword: live?.vncPassword ?? null };
  };
  // Authenticated ticket refresh for the viewer's reconnect path; the
  // session must belong to the caller and still be running.
  const refreshScreenTicket = (userId, sessionId, { isAdmin = false } = {}) => {
    if (config.adminOnly && !isAdmin) return null;
    const s = mine(userId, sessionId);
    if (!s || s.state !== "running") return null;
    const ticket = issueTicket(s, { fresh: true });
    return { ticket, novncPath: `/computer/sessions/${s.id}/screen/view?ticket=${ticket}` };
  };
  // noVNC static assets are not sensitive (same posture as workspace VNC),
  // but only proxy while that session is actually running.
  const screenHostPort = (sessionId) => {
    const s = manager.get(sessionId);
    if (!s || s.state !== "running") return null;
    return executor.live.get(sessionId)?.hostPort ?? null;
  };
  const screenTargetFor = (sessionId) =>
    manager.get(sessionId)?.state === "running" ? screenTarget(executor.live.get(sessionId)) : null;
  let adapterCache = { at: 0, value: null };
  const adapters = () => {
    if (Date.now() - adapterCache.at > 30_000) {
      adapterCache = { at: Date.now(), value: publicAdapters(detectAdapters()) };
    }
    return adapterCache.value;
  };

  // Container evidence for a claimed running/paused state, checked on
  // read: between ops a container can vanish/exit/be unpaused behind
  // the session claim, and the state poll must not present that claim
  // (or a screen ticket into it) as a live VM. Read-only: no
  // transition/journal here — ensure/resume reconcile to truth.
  // Shapeless inspect (test doubles) = no evidence either way.
  const evidenceFor = async (s, seen) => {
    if (!s || !["running", "paused"].includes(s.state)) return null;
    if (seen === undefined) {
      try { seen = await executor.inspect(s); } catch (e) {
        seen = { status: "uncertain", error: String(e?.message || e) };
      }
    }
    if (!seen || typeof seen.status !== "string" || !seen.status) return null;
    const container = seen.status.toLowerCase();
    const verified = container === s.state;
    return { claimed: s.state, container, verified, degraded: !verified,
      ...(verified ? {} : { detail: `session claims ${s.state} but container is ${container}; ensure/resume to reconcile` }) };
  };

  const view = (s, evidence = null) => s && ({
    ...s,
    ...(evidence ? { evidence } : {}),
    // Running only: a paused container's stream would hang, and the UI
    // honestly says resume. hostPort is loopback-internal, never leaked.
    // Degraded evidence (container not actually running) gets no ticket.
    screen: s.state === "running" && evidence?.degraded
      ? { error: "screen_unavailable", detail: evidence.detail }
      : s.state === "running" && hasScreen(executor.live.get(s.id))
      ? { novncPath: `/computer/sessions/${s.id}/screen/view?ticket=${issueTicket(s)}` }
      : s.state === "running" ? { error: "screen_unavailable", detail: "screen port unpublished; restart session" } : null,
    quota: (() => { try { const q = executor.quota(s); return { bytes: q.bytes, limitBytes: q.limitBytes, over: q.over, complete: q.complete, reason: q.reason }; } catch { return null; } })(),
  });

  const mine = (userId, id) => {
    const s = manager.get(id);
    return s && s.userId === userId ? s : null; // uniform 404: no existence leak
  };

  // Session entered `starting` via queue admission; run the container.
  // Through the lifecycle, never a bare executor.start: unserialized +
  // unjournaled it raced ensure/sweep driving the same `starting`
  // session (second container on one workspace; loser's transition
  // marked the winner failed/uncertain, orphaning it with the slot
  // freed) and durable phase never learned the container was running.
  const admitInflight = new Map(); // legacy no-lifecycle dedupe
  async function admit(session) {
    if (lifecycle) {
      const r = await lifecycle.admit(session.id);
      if (!r.ok) {
        return { error: Object.assign(new Error(r.error || r.code), { code: r.code }),
          session: view(manager.get(session.id)) };
      }
      return { live: r.live ?? null, queued: !!r.queued, session: view(manager.get(session.id)) };
    }
    const pending = admitInflight.get(session.id);
    if (pending) return pending;
    const p = (async () => {
      try {
        const live = await executor.start(session);
        if (manager.get(session.id)?.state === "starting") manager.transition(session.id, "running");
        return { live, session: view(manager.get(session.id)) };
      } catch (e) {
        const to = e.code === "DOCKER_UNCERTAIN" ? "uncertain" : "failed";
        try {
          if (manager.get(session.id)?.state === "starting") {
            manager.transition(session.id, to, { endReason: e.code || "start_failed" });
          }
        } catch {}
        return { error: e, session: view(manager.get(session.id)) };
      } finally { admitInflight.delete(session.id); }
    })();
    admitInflight.set(session.id, p);
    return p;
  }

  /** Expire stale + over-quota sessions, stopping their containers. */
  async function sweep() {
    // As-needed: idle compute suspends (workspace/journal persist, slot
    // freed) before any expiry stop is considered.
    if (lifecycle) await lifecycle.sweepIdle().catch(() => []);
    const stopped = [];
    if (lifecycle) {
      // Peek, never manager.sweep()'s synchronous transition: expiry and
      // quota stops go through the lifecycle, serialized + journaled
      // with the condition rechecked under the lock, so they cannot
      // transition/stop under an in-flight suspend/ensure/admit.
      for (const id of manager.expiredIds()) {
        const r = await lifecycle.expire(id).catch(() => null);
        if (r?.stopped) stopped.push(id);
      }
      for (const s of [...manager.sessions.values()]) {
        if (["running", "paused"].includes(s.state) && executor.quota(s).over) {
          const r = await lifecycle.stopForQuota(s.id).catch(() => null);
          if (r?.stopped) stopped.push(s.id);
        }
      }
    } else {
      const expired = manager.sweep();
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
    }
    // Admit whoever the freed slots unblocked.
    for (const s of manager.sessions.values()) if (s.state === "starting") await admit(s);
    return stopped;
  }

  async function handle({ method, pathname, userId, tier = "free", body = {}, isAdmin = false, userAgent = "", platform = "" }) {
    if (!pathname.startsWith("/computer/") && pathname !== "/computer") return null;
    if (!userId) return { status: 401, body: { error: "unauthorized" } };
    // BYOC setup card: admin sees BOTH computers (VPS persistent +
    // local BYOC, selectable); every other user gets the one-command
    // local setup only. Served to tenants
    // too — this is guidance, not computer access.
    if (pathname === "/computer/setup" && method === "GET") {
      return { status: 200, body: { ok: true, setup: computerSetupCard({
        isAdmin, adminOnly: config.adminOnly, userAgent, platform,
        // Admin two-computers preference (vps-persistent|local-byoc);
        // the card validates it and forces tenants to local-byoc.
        selected: typeof body.selected === "string" ? body.selected : undefined,
        os: typeof body.os === "string" ? body.os : "unknown",
        installing: body.installing === true,
        paired: body.paired === true,
        online: body.online === true,
      }) } };
    }
    if (config.adminOnly && !isAdmin) {
      // Tenant in persistent-admin mode: honest denied state for the UI,
      // hard 403 for every action. No session/feasibility/egress detail.
      if (pathname === "/computer/state" && method === "GET") {
        return { status: 200, body: {
          ok: true, enabled: true, mode: config.mode, adminOnly: true,
          persistent: true, label: config.label, access: "denied", session: null,
          setup: computerSetupCard({ isAdmin: false, adminOnly: true, userAgent, platform }),
        } };
      }
      return { status: 403, body: { error: "computer_admin_only",
        detail: "the persistent computer is admin-only" } };
    }

    if (pathname === "/computer/state" && method === "GET") {
      const session = [...manager.sessions.values()].find((s) => s.userId === userId && !["stopped", "failed"].includes(s.state));
      return { status: 200, body: {
        ok: true, enabled: true,
        mode: config.mode, adminOnly: config.adminOnly, persistent: config.persistent,
        label: config.label, access: config.adminOnly ? "admin" : "user",
        feasibility: { verdict: service.feasibility.verdict, isolation: service.feasibility.container?.isolation ?? null, reasons: service.feasibility.reasons },
        stats: manager.stats(),
        egress: { policy: executor.egress.policy, allowlist: executor.egress.allowlist },
        quota: { limitBytes: executor.quotaLimit },
        adapters: adapters(),
        session: session ? view(session, await evidenceFor(session)) : null,
        durable: lifecycle ? (() => { const d = lifecycle.state(userId).durable; return { phase: d.phase, journalSeq: d.journalSeq, journalCorruptAt: d.journalCorruptAt, checkpoint: d.checkpoint }; })() : null,
      } };
    }

    // As-needed entry: idempotent ensure (start/resume/recreate on the
    // persistent workspace). Safe to call on every UI open / task start.
    if (pathname === "/computer/ensure" && method === "POST") {
      if (!lifecycle) return { status: 501, body: { error: "lifecycle_not_wired" } };
      const r = await lifecycle.ensure(userId, { tier: body.tier === "paid" && tier === "paid" ? "paid" : "free" });
      if (!r.ok) return { status: r.code === "QUEUE_FULL" ? 429 : r.code === "UNCERTAIN" || r.code === "JOURNAL_CORRUPT" ? 503 : 409, body: { error: r.code, detail: r.error ?? null, session: r.session ? view(r.session) : null } };
      return { status: r.queued ? 202 : 200, body: { ok: true, queued: !!r.queued, session: view(r.session) } };
    }

    // Drive the caller's own running desktop: look, act, status, tools,
    // configure (which control methods are allowed), human (hand over/back).
    const control = pathname.match(/^\/computer\/control\/([a-z]+)$/);
    if (control) {
      const [, verb] = control;
      if (!isDeskVerb(verb)) return { status: 404, body: { error: "not found" } };
      const s = [...manager.sessions.values()].find((x) => x.userId === userId && x.state === "running");
      if (s) manager.touch(s.id);
      return deskCall(s && executor.live.get(s.id), verb, body);
    }

    // Kill switch: stop+remove the caller's live session now. Workspace
    // and browser profile persist; ensure restarts on the same volume.
    // Idempotent: no live session is a successful no-op, never an error.
    if (pathname === "/computer/kill" && method === "POST") {
      const live = [...manager.sessions.values()].find(
        (s) => s.userId === userId && !["stopped", "failed"].includes(s.state));
      if (!live) return { status: 200, body: { ok: true, killed: false, session: null } };
      if (lifecycle) {
        const r = await lifecycle.stop(live.id, "kill");
        if (!r.ok) return { status: 503, body: { error: r.code, detail: r.error ?? null, session: view(manager.get(live.id)) } };
      } else {
        await executor.stop(live);
        if (!["stopped", "failed"].includes(live.state)) {
          try { manager.transition(live.id, "stopped", { endReason: "kill" }); } catch {}
        }
      }
      await sweep();
      return { status: 200, body: { ok: true, killed: true, session: view(manager.get(live.id)) } };
    }

    if (pathname === "/computer/sessions" && method === "POST") {
      const r = manager.request({ userId, tier: body.tier === "paid" && tier === "paid" ? "paid" : "free" });
      if (!r.ok) return { status: r.code === "QUEUE_FULL" ? 429 : 409, body: { error: r.code, sessionId: r.sessionId, state: r.state } };
      if (r.session.state === "starting") {
        const a = await admit(r.session);
        if (a.error) return { status: a.error.code === "DISK_QUOTA" ? 507 : 503, body: { error: a.error.code || "start_failed", detail: a.error.message ?? null, session: a.session } };
        return { status: a.queued ? 202 : 201, body: { session: a.session } };
      }
      return { status: 202, body: { session: view(r.session) } };
    }

    const m = pathname.match(/^\/computer\/sessions\/([^/]+)(?:\/(pause|resume|suspend|heartbeat|snapshot))?$/);
    if (m) {
      const [, id, action] = m;
      const s = mine(userId, id);
      if (!s) return { status: 404, body: { error: "session not found" } };
      try {
        if (!action && method === "GET") {
          const container = await executor.inspect(s).catch((e) => ({ status: "uncertain", error: String(e?.message || e) }));
          return { status: 200, body: { session: view(s, await evidenceFor(s, container)), container } };
        }
        if (!action && method === "DELETE") {
          // Through the lifecycle, never a bare executor.stop: unserialized
          // it raced an in-flight start (stop ran before the container
          // existed, session marked stopped, then the start landed a
          // running container behind it — orphaned with its slot freed)
          // and an in-flight suspend (stopped mid-snapshotting, then
          // suspend's yielded transition threw), and it journaled
          // nothing, so durable phase kept claiming "running".
          if (lifecycle) {
            const r = await lifecycle.stop(id, "user");
            if (!r.ok) return { status: 503, body: { error: r.code, detail: r.error ?? null, session: view(manager.get(id)) } };
            await sweep();
            return { status: 200, body: { ok: true, session: view(manager.get(id)),
              ...(r.recordingDegraded ? { recordingDegraded: true } : {}) } };
          }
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
          // Through the lifecycle, never a bare executor.pause: unserialized
          // it raced suspend (pause landed mid-snapshotting, then suspend's
          // yielded transition threw after the container was removed,
          // wedging a paused session with no container) and it journaled
          // nothing, so durable phase still claimed running.
          if (lifecycle) {
            const r = await lifecycle.pause(id);
            if (!r.ok) return { status: r.code === "NOT_PAUSABLE" ? 409 : 503, body: { error: r.code, detail: r.error ?? null, session: view(manager.get(id)) } };
            return { status: 200, body: { ok: true, session: view(manager.get(id)) } };
          }
          if (s.state === "paused") return { status: 200, body: { session: view(s) } };
          if (s.state !== "running") return { status: 409, body: { error: "NOT_PAUSABLE", session: view(s) } };
          await executor.pause(s); manager.transition(id, "paused");
          return { status: 200, body: { session: view(manager.get(id)) } };
        }
        if (action === "suspend" && method === "POST") {
          if (!lifecycle) return { status: 501, body: { error: "lifecycle_not_wired" } };
          const r = await lifecycle.suspend(id, "user");
          if (!r.ok) return { status: 503, body: { error: r.code, detail: r.error ?? null, session: view(manager.get(id)) } };
          await sweep();
          return { status: 200, body: { ok: true, suspended: true, session: view(manager.get(id)) } };
        }
        if (action === "resume" && method === "POST") {
          if (lifecycle) {
            const r = await lifecycle.resume(id);
            if (!r.ok) return { status: r.code === "NOT_RESUMABLE" ? 409 : 503, body: { error: r.code, detail: r.error ?? null, session: view(manager.get(id)) } };
            return { status: r.queued ? 202 : 200, body: { ok: true, queued: !!r.queued, session: view(manager.get(id)) } };
          }
          if (s.state === "running") return { status: 200, body: { session: view(s) } };
          if (s.state !== "paused") return { status: 409, body: { error: "NOT_RESUMABLE", session: view(s) } };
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

  return { handle, sweep, view, resolveScreenTicket, refreshScreenTicket, screenHostPort, screenTargetFor };
}
