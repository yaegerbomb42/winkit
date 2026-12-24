"use client";

import { Hand, Lock, Maximize2, Play, Power } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { chooseComputeMode, fetchHitl, resolveApproval, resumeAgent, takeOverVm, vncViewerUrl, type HitlStatus } from "@/lib/daemon";
import { VM_PRESETS, fitVmPreset, getSettings, updateSettings, useSettings, type VmPresetId } from "@/lib/settings";
import type { DaemonState, Link } from "@/lib/daemon";
import { classifyError } from "@/lib/errorInfo";
import {
  composeResumeNote,
  deriveHitlUi,
  detectHandoverRequest,
  handoverBanner,
  initialHandover,
  stripFrames,
  transitionHandover,
  type HandoverState,
  type StepFrame,
} from "@/lib/hitl";
import { ErrorBanner } from "./ErrorBanner";
import { LIVE_PHASE_LABEL, cursorIndex, isViewerMessage, livePhase, returnToLive, shouldReconnectViewer, type WorkspaceCursor } from "@/lib/workspaceCursor";
import type { Entry } from "@/lib/agent";
import { Panel } from "./ui";

export function VmScreen({
  state,
  link,
  agent,
  busy,
  buildLine,
  error,
  autoStatus = "",
  onStart,
  onStop,
  onSetup,
  cursor,
  onCursor,
  entries = [],
}: {
  state: DaemonState | null;
  link: Link;
  agent: boolean;
  busy: boolean;
  buildLine: string;
  error: string;
  /** Live status while the app pairs and boots compute automatically (empty when idle). */
  autoStatus?: string;
  onStart: () => void;
  onStop: () => void;
  onSetup: () => void;
  cursor?: WorkspaceCursor;
  onCursor?: (c: WorkspaceCursor) => void;
  entries?: Entry[];
}) {
  const frame = useRef<HTMLDivElement>(null);
  const settings = useSettings();
  const live = link === "online" && state?.vm === "running";
  // Phase A daemons serve the display only through the authenticated ticket proxy.
  const proxied = !!state?.vnc;
  const workspaceId = state?.workspaceId ?? "default";
  const [viewer, setViewer] = useState<{ key: string; url: string } | null>(null);
  const [viewerError, setViewerError] = useState("");
  const [reloads, setReloads] = useState(0);
  const [viewerConnected, setViewerConnected] = useState(false);
  const [syncEntry, setSyncEntry] = useState<{ id: number; tag: string; text: string; checkpoint: string | null } | null>(null);
  const [seenWorkspace, setSeenWorkspace] = useState(workspaceId);
  if (seenWorkspace !== workspaceId) { setSeenWorkspace(workspaceId); setViewerConnected(false); setReloads(0); setViewer(null); setSyncEntry(null); }
  const viewerKey = `${workspaceId}:${reloads}`;
  const src = proxied ? (viewer && viewer.key === viewerKey ? viewer.url : null) : state?.screen ?? null;
  const [hitl, setHitl] = useState<HitlStatus | null>(null);
  const [hitlStale, setHitlStale] = useState(false);
  const [hitlError, setHitlError] = useState("");
  const [note, setNote] = useState("");
  const [actingKind, setActingKind] = useState<"takeover" | "resume" | "approval" | null>(null);
  const acting = actingKind !== null;
  const [handover, setHandover] = useState<HandoverState>(initialHandover);
  // Trajectory sync: log selection shows here; clicking the VM frame asks the
  // log to jump to the latest action. Link age is tracked so a frozen frame
  // is labeled stale instead of pretending to be live.
  const [linkSince, setLinkSince] = useState<number>(0);
  const [nowTick, setNowTick] = useState<number>(0);
  const linkKey = `${link}:${state?.vm ?? ""}`;
  const [seenLinkKey, setSeenLinkKey] = useState(linkKey);
  if (seenLinkKey !== linkKey) { setSeenLinkKey(linkKey); setLinkSince(nowTick); }
  useEffect(() => {
    const t = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const cursorEntry = cursor && cursor.seq !== null ? entries[cursorIndex(cursor, entries)] : undefined;
  const syncFromCursor = cursorEntry ? { id: cursorEntry.id, tag: cursorEntry.tag, text: cursorEntry.text.slice(0, 120), checkpoint: cursorEntry.checkpoint?.postSha ?? null } : null;
  const staleSec = live ? 0 : Math.floor((nowTick - linkSince) / 1000);
  const frameRef = useRef<HTMLIFrameElement>(null);

  // Best-effort step frame: the VNC viewer iframe is daemon-origin, so the
  // parent can never touch its canvas directly (cross-origin). The viewer
  // page owns the canvas and answers a postMessage capture request
  // ("winkit:capture-frame" → "winkit:frame", see VIEWER_HTML in the
  // daemon); captureFrame returns the timestamped slot immediately and the
  // image is patched in when the reply arrives. Older daemons without the
  // listener never reply (timeout below) and the strip shows plain slots,
  // exactly like the previous cross-origin fallback.
  const pendingCaptures = useRef<Map<StepFrame["kind"], (image: string | null) => void>>(new Map());
  const captureFrame = useCallback((kind: StepFrame["kind"]): StepFrame => {
    const at = new Date().toISOString();
    const viewer = frameRef.current?.contentWindow;
    if (viewer && typeof viewer.postMessage === "function") {
      const timer = setTimeout(() => pendingCaptures.current.delete(kind), 1000);
      pendingCaptures.current.set(kind, (image) => {
        clearTimeout(timer);
        setHandover((h) => ({
          ...h,
          frames: h.frames.map((f) => (f.kind === kind && f.at === at && !f.image ? { ...f, image } : f)),
        }));
      });
      try {
        viewer.postMessage({ type: "winkit:capture-frame", kind }, "*");
      } catch {
        clearTimeout(timer);
        pendingCaptures.current.delete(kind);
      }
    }
    return { kind, at, image: null };
  }, []);

  const host = state ? { platform: state.host.platform, hostCores: state.host.cores, hostMemGb: state.host.memTotal / 1024 ** 3 } : null;
  const presetOf = (id: VmPresetId) => state?.vmPresets?.find((p) => p.id === id) ?? (host ? fitVmPreset(id, host) : VM_PRESETS[id]);
  const selected: VmPresetId = settings.vmPreset ?? "recommended";
  const choosePreset = (id: VmPresetId) => {
    const p = presetOf(id);
    // Recommended keeps Auto (the daemon fits it); Light/Heavy are explicit sizes.
    updateSettings({ vmPreset: id, computeAuto: id === "recommended", cpus: p.cpus, memGb: p.memGb, diskGb: p.diskGb });
  };
  const hostedStatus = state?.hosted?.hosted ? state.hosted : null;
  const adminHosted = !!hostedStatus?.adminWorkspace;
  const launch = () => {
    // The hosted Admin VM always starts on its full-box preset: auto sizing
    // lets the daemon apply it instead of a stale local preset selection.
    if (adminHosted) updateSettings({ computeAuto: true });
    else choosePreset(selected);
    onStart();
  };

  useEffect(() => {
    if (!live || !proxied) return;
    let alive = true;
    vncViewerUrl(getSettings(), workspaceId)
      .then((url) => {
        if (!alive) return;
        setViewer({ key: viewerKey, url });
        setViewerError("");
      })
      .catch((e: Error) => alive && setViewerError(e.message));
    return () => {
      alive = false;
    };
  }, [live, proxied, workspaceId, viewerKey]);

  useEffect(() => {
    // Viewer lifecycle messages are trusted only from our iframe instance.
    const onMessage = (e: MessageEvent) => {
      let origin: string | null = null;
      try { origin = src ? new URL(src).origin : null; } catch {}
      if (!isViewerMessage(e, frameRef.current?.contentWindow, origin)) return;
      if (e.data === "winkit:connected") { setViewerConnected(true); setReloads(0); }
      else if (e.data === "winkit:disconnected") setViewerConnected(false);
      else if (e.data === "winkit:ticket-required") {
        setViewerConnected(false);
        setReloads((n) => (shouldReconnectViewer(n) ? n + 1 : n));
        if (!shouldReconnectViewer(reloads)) setViewerError("Display connection lost after repeated reconnect attempts.");
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [src, reloads]);

  useEffect(() => {
    // The VNC viewer answers captureFrame's postMessage with the frame image
    // (see VIEWER_HTML in the daemon). Only image data URLs are accepted.
    const onFrame = (e: MessageEvent) => {
      if (!isViewerMessage(e, frameRef.current?.contentWindow, null)) return;
      const d = e.data as { type?: string; kind?: string; image?: unknown } | null;
      if (!d || d.type !== "winkit:frame" || (d.kind !== "before" && d.kind !== "after")) return;
      const image = typeof d.image === "string" && d.image.startsWith("data:image/") ? d.image : null;
      const resolve = pendingCaptures.current.get(d.kind);
      if (resolve) {
        pendingCaptures.current.delete(d.kind);
        resolve(image);
      }
    };
    window.addEventListener("message", onFrame);
    return () => window.removeEventListener("message", onFrame);
  }, []);

  const refreshHitl = useCallback(async () => {
    try {
      setHitl(await fetchHitl(getSettings()));
      setHitlStale(false);
    } catch {
      // Older daemons have no HITL endpoints, or the daemon is unreachable:
      // keep the last known lock state but mark it stale so the UI says so.
      setHitlStale(true);
    }
  }, []);

  useEffect(() => {
    if (!live && link !== "online") return;
    const first = setTimeout(() => void refreshHitl(), 0);
    const t = setInterval(() => void refreshHitl(), agent ? 1500 : 5000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [live, link, agent, refreshHitl]);

  const act = async (fn: () => Promise<unknown>, kind: "takeover" | "resume" | "approval" = "approval") => {
    setActingKind(kind);
    setHitlError("");
    try {
      await fn();
      await refreshHitl();
    } catch (e) {
      setHitlError((e as Error).message);
    } finally {
      setActingKind(null);
    }
  };
  const takeControl = () => act(() => takeOverVm(getSettings()), "takeover");
  const resume = () =>
    act(async () => {
      const after = captureFrame("after");
      setHandover((h) => transitionHandover(h, { type: "resume", at: after.at, frame: after }));
      try {
        await resumeAgent(getSettings(), composeResumeNote({ ...handover, frames: [...handover.frames, after] }, note));
      } catch (e) {
        setHandover((h) => transitionHandover(h, { type: "fail" }));
        throw e;
      }
      setNote("");
    }, "resume");

  // Sync the handover ceremony with daemon truth during render (React's
  // adjust-state-on-prop-change pattern): pending approval or LoopGuard lock
  // raises a request; the lock confirms human control (with a before frame);
  // the lock clearing after resume completes the cycle.
  const [syncedHitl, setSyncedHitl] = useState<HitlStatus | null>(null);
  if (live && hitl && hitl !== syncedHitl) {
    setSyncedHitl(hitl);
    const now = new Date().toISOString();
    setHandover((h) => {
      let next = transitionHandover(h, { type: "timeout", now });
      const request = detectHandoverRequest(hitl, now);
      if (request && next.phase === "idle") next = transitionHandover(next, request);
      if (hitl.locked && next.phase !== "human-control" && next.phase !== "resuming") {
        next = transitionHandover(next, { type: "confirm", at: hitl.lock?.since ?? now, frame: captureFrame("before") });
      }
      if (!hitl.locked && next.phase === "resuming") next = transitionHandover(next, { type: "resumed" });
      if (!hitl.locked && next.phase === "human-control" && actingKind !== "resume") {
        // Lock released elsewhere (stale-lock expiry, another client).
        next = { ...initialHandover, frames: next.frames };
      }
      return next;
    });
  }

  // Alt+H in the workspace toggles human control without reaching for the mouse.
  useEffect(() => {
    const onToggle = () => {
      if (!live || acting) return;
      if (hitl?.locked) void resume();
      else void takeControl();
    };
    window.addEventListener("winkit:hitl-toggle", onToggle);
    return () => window.removeEventListener("winkit:hitl-toggle", onToggle);
    // act is re-created per render; its inputs are covered by the deps below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, acting, hitl?.locked, note]);

  const working = busy || state?.vm === "building" || state?.vm === "starting";
  // Hosted daemon framing: admin workspace gets the full-box Admin VM; anyone
  // else on an admin-only hosted daemon gets bring-your-own-compute guidance.
  // Legacy opt-out tenant mode keeps the capacity status/full banner.
  const hosted = hostedStatus;
  const byoHosted = !!hosted?.adminOnly && !hosted.adminWorkspace;
  const slotsFull = !!hosted?.full && !hosted.adminOnly && !live;
  const [switchingLocal, setSwitchingLocal] = useState(false);
  const switchToLocal = async () => {
    setSwitchingLocal(true);
    const r = await chooseComputeMode("local", workspaceId).catch(() => null);
    setSwitchingLocal(false);
    if (r && !r.error) window.location.reload();
  };
  const line = state?.build || buildLine;
  const humanControl = !!hitl?.locked;
  const hitlUi = deriveHitlUi({
    live,
    hitl,
    stale: hitlStale,
    acting: actingKind === "takeover" || actingKind === "resume" ? actingKind : null,
  });
  const pending = (hitl?.approvals ?? []).filter((a) => a.status === "pending");
  const replaying = cursor?.mode === "replay";
  const phase = livePhase({
    runnerReachable: link === "online",
    vmRunning: state?.vm === "running",
    viewerConnected,
    controlAvailable: !!state?.runner?.capabilities?.computerUse || live,
    mode: cursor?.mode ?? "live",
    humanControl,
    viewerExpected: live && proxied,
  });

  return (
    <Panel
      title="Linux"
      className="min-h-0 flex-1"
      action={
        live && (
          <>
            {hitlUi.actionLabel && (
              <button
                onClick={() => (humanControl ? resume() : takeControl())}
                disabled={!hitlUi.actionEnabled}
                className={`flex h-7 items-center gap-1.5 rounded-full px-3 text-[11.5px] font-medium transition disabled:opacity-40 ${
                  humanControl ? "go-btn" : "neo-btn"
                }`}
                title={
                  hitlUi.state === "unknown"
                    ? "Takeover unavailable — daemon did not report HITL status"
                    : humanControl
                      ? "Hand the desktop back to the agent (Alt+H)"
                      : "Pause the agent and control the desktop yourself (Alt+H)"
                }
              >
                <Hand size={12} /> {hitlUi.actionLabel}
              </button>
            )}
            <button onClick={() => frame.current?.requestFullscreen?.()} className="neo-btn h-7 w-7 rounded-full" aria-label="Fullscreen">
              <Maximize2 size={13} />
            </button>
            <button onClick={onStop} className="neo-btn h-7 w-7 rounded-full" aria-label="Stop computer">
              <Power size={13} />
            </button>
          </>
        )
      }
    >
      <div className="relative flex min-h-0 flex-1 items-center justify-center p-2 pt-0">
        {live && state ? (
          <div
            ref={frame}
            onClick={() => window.dispatchEvent(new Event("winkit:vm-focus"))}
            className="relative h-full w-full overflow-hidden rounded-[18px] border border-white/[0.08] bg-black shadow-[0_24px_64px_-24px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(255,255,255,0.06)]"
          >
            <div className="glass pointer-events-none absolute left-3 top-3 z-10 flex max-w-[80%] items-center gap-1.5 rounded-full px-2.5 py-1 font-mono text-[9.5px] text-white/60">
              <i className={`dot ${phase === "live" ? "dot-live text-amber-300" : phase === "human-control" || phase === "replay" ? "text-amber-300" : "text-white/40"}`} />
              <span>{LIVE_PHASE_LABEL[phase]}{phase === "disconnected" && staleSec > 0 ? ` ${staleSec}s` : ""}</span>
              <span className="text-white/35" title="Runner reachable · computer running · viewer connected · control transport">
                {link === "online" ? "runner✓" : "runner✗"} {state?.vm === "running" ? "vm✓" : "vm—"} {viewerConnected ? "viewer✓" : "viewer—"}
              </span>
              {(syncFromCursor ?? syncEntry) && <span className="truncate text-amber-100/80">#{(syncFromCursor ?? syncEntry)!.id} {(syncFromCursor ?? syncEntry)!.tag}: {(syncFromCursor ?? syncEntry)!.text}{(syncFromCursor ?? syncEntry)!.checkpoint ? ` · ⛳ ${(syncFromCursor ?? syncEntry)!.checkpoint!.slice(0, 8)}` : ""}</span>}
            </div>
            {src ? (
              <iframe ref={frameRef} key={src} src={src} title="Computer screen" className="h-full w-full border-0" allow="clipboard-read; clipboard-write; fullscreen" />
            ) : (
              viewerError ? (
                <div className="flex h-full w-full items-center justify-center p-4">
                  <ErrorBanner
                    info={classifyError(viewerError, "viewer")}
                    onAction={() => setReloads((n) => n + 1)}
                    onDismiss={() => setViewerError("")}
                    className="max-w-md"
                  />
                </div>
              ) : (
                <div className="flex h-full w-full items-center justify-center gap-2 font-mono text-[11px] text-white/40"><i className="dot dot-live text-amber-300" />Connecting display…</div>
              )
            )}
            {replaying && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-black/70 p-6 text-center" role="status" aria-label="Replay mode">
                <div className="text-[13px] font-medium text-amber-100">Replay — historical evidence</div>
                <div className="max-w-md text-[12px] leading-relaxed text-white/60">
                  {syncFromCursor ? `#${syncFromCursor.id} ${syncFromCursor.tag}: ${syncFromCursor.text}` : "Select a trajectory step."}
                  <br />No screenshot retained for this step. Replay never sends input to the computer.
                  {agent ? " A run is still live in the background." : ""}
                </div>
                {onCursor && cursor && (
                  <button className="go-btn h-8 rounded-full px-4 text-[12px]" onClick={() => onCursor(returnToLive(cursor))}>Return to live</button>
                )}
              </div>
            )}
            {agent && !humanControl && !replaying && (
              <div className="absolute inset-0 cursor-not-allowed">
                <div className="glass absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full py-1.5 pl-4 pr-1.5 text-[12px] font-medium text-white/85 shadow-[0_16px_40px_-12px_rgba(0,0,0,0.8)]">
                  <Lock size={12} className="text-amber-200" />
                  <span>Agent</span>
                  <i className="dot dot-live text-amber-300" />
                  <button
                    className="pointer-events-auto ml-1 flex h-7 items-center gap-1 rounded-full border border-white/[0.12] bg-white/[0.06] px-3 text-[11.5px] font-medium text-white/90 transition hover:bg-white/[0.12] disabled:opacity-40"
                    disabled={acting}
                    onClick={takeControl}
                  >
                    <Hand size={11} /> Take Over
                  </button>
                </div>
                <div className="pointer-events-none absolute inset-0 rounded-[18px] ring-1 ring-inset ring-amber-300/25" />
              </div>
            )}
            {handover.phase === "requested" && !humanControl && (
              <div className="glass absolute left-1/2 top-4 flex max-w-[94%] -translate-x-1/2 items-center gap-2.5 rounded-full py-1.5 pl-4 pr-1.5 text-[12px] font-medium text-amber-100/95 shadow-[0_16px_40px_-12px_rgba(0,0,0,0.8)] ring-1 ring-amber-300/25">
                <Hand size={12} className="flex-none" />
                <span className="truncate">{handoverBanner(handover)}</span>
                <button
                  className="go-btn h-7 flex-none rounded-full px-3 text-[11.5px] disabled:opacity-40"
                  disabled={acting}
                  onClick={takeControl}
                >
                  Take Over
                </button>
                <button
                  className="neo-btn h-7 flex-none rounded-full px-2.5 text-[11.5px]"
                  onClick={() => setHandover((h) => transitionHandover(h, { type: "cancel" }))}
                >
                  Dismiss
                </button>
              </div>
            )}
            {humanControl && (
              <>
                <div className="glass absolute left-1/2 top-4 flex max-w-[94%] -translate-x-1/2 items-center gap-2.5 rounded-full py-1.5 pl-4 pr-1.5 text-[12px] font-medium text-amber-100/95 shadow-[0_16px_40px_-12px_rgba(0,0,0,0.8)] ring-1 ring-amber-300/25">
                  <Hand size={12} className="flex-none" />
                  <span className="truncate">{handoverBanner(handover) ?? hitlUi.banner ?? "You have control"}</span>
                  <input
                    className="field !h-7 w-44 flex-none !rounded-full text-[11.5px] max-md:hidden"
                    placeholder="What did you change? (optional)"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    aria-label="Human takeover note"
                  />
                  <button
                    className="go-btn h-7 flex-none rounded-full px-3 text-[11.5px] disabled:opacity-40"
                    disabled={acting}
                    onClick={resume}
                  >
                    {actingKind === "resume" ? "Resuming…" : "Resume Agent"}
                  </button>
                </div>
                <div className="pointer-events-none absolute inset-0 rounded-[18px] ring-2 ring-inset ring-amber-300/35" />
                {stripFrames(handover).length > 0 && (
                  <div className="glass absolute bottom-4 left-4 flex items-end gap-2.5 rounded-2xl p-2.5 shadow-[0_16px_40px_-12px_rgba(0,0,0,0.8)]" aria-label="Handover step screenshots">
                    {stripFrames(handover).map((f) => (
                      <figure key={f.kind} className="space-y-1">
                        {f.image ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={f.image} alt={`${f.kind} handover`} className="h-14 w-24 rounded-lg border border-white/[0.12] object-cover" />
                        ) : (
                          <div className="flex h-14 w-24 items-center justify-center rounded-lg border border-dashed border-white/[0.14] bg-black/30 font-mono text-[9px] text-white/40">
                            no capture
                          </div>
                        )}
                        <figcaption className="text-center font-mono text-[9.5px] tabular-nums text-white/50">{f.label}</figcaption>
                      </figure>
                    ))}
                  </div>
                )}
              </>
            )}
            {pending.length > 0 && (
              <div className="glass absolute right-4 top-4 w-72 space-y-2.5 rounded-2xl p-3.5 text-[12px] text-white/85 shadow-[0_16px_40px_-12px_rgba(0,0,0,0.8)] ring-1 ring-amber-300/20">
                <div className="flex items-center gap-2 font-medium text-amber-100"><i className="dot dot-live text-amber-300" />Approval required</div>
                {pending.map((a) => (
                  <div key={a.id} className="space-y-1.5 rounded-xl border border-white/[0.06] bg-black/25 p-2.5">
                    <div className="truncate font-mono text-[11px] text-white/70" title={a.input}>
                      {a.tool} · {a.reason}
                    </div>
                    <div className="line-clamp-2 break-all text-[11px] text-white/45">{a.input}</div>
                    <div className="flex gap-2">
                      <button className="go-btn h-7 rounded-full px-3.5 text-[11.5px] disabled:opacity-40" disabled={acting} onClick={() => act(() => resolveApproval(getSettings(), a.id, "approve"))}>
                        Approve
                      </button>
                      <button className="neo-btn h-7 rounded-full px-3.5 text-[11.5px] disabled:opacity-40" disabled={acting} onClick={() => act(() => resolveApproval(getSettings(), a.id, "deny"))}>
                        Deny
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {hitlError && (
              <ErrorBanner
                info={classifyError(hitlError)}
                onDismiss={() => setHitlError("")}
                className="absolute bottom-4 left-4 max-w-sm"
              />
            )}
          </div>
        ) : (
          <div
            className="flex h-full w-full flex-col items-center justify-center gap-5 rounded-[18px] border border-white/[0.05] bg-black/25 px-6 py-8"
            style={{
              backgroundImage: "radial-gradient(rgb(255 255 255 / 0.05) 1px, transparent 1px)",
              backgroundSize: "22px 22px",
            }}
          >
            {working || (autoStatus && !(link === "online" && state?.vm === "off" && error)) ? (
              <>
                <div className="spin h-9 w-9 rounded-full border-2 border-white/10 border-t-amber-300" />
                <div className="max-w-[70%] truncate font-mono text-[11px] tabular-nums text-white/40">{working && line ? line : autoStatus || line}</div>
              </>
            ) : link === "online" && state?.runner?.runnerEnabled && !state.runner.vmAttach ? (
              <div className="flex max-w-[80%] flex-col items-center gap-2 rounded-2xl border border-amber-300/[0.18] bg-amber-300/[0.04] px-6 py-5 text-center">
                <div className="text-[13px] font-medium text-[#ffc43d]">Runner active — no computer attached</div>
                <div className="text-[12px] leading-relaxed text-white/55">
                  Agents run headless 24/7 on this daemon (shell, files, browser-via-proxy).
                  Attach a local computer only when you want computer-use and the live desktop.
                </div>
                <div className="font-mono text-[11px] tabular-nums text-white/45">
                  {state.runner.queueDepth} queued · {state.runner.activeJobs.length} active
                  {state.runner.pausedAll ? " · paused" : ""}
                </div>
                {pending.length > 0 && (
                  <div className="mt-2 w-full space-y-2 text-left" role="alert" aria-label="Pending approvals">
                    <div className="text-[12px] font-medium text-amber-100">Approval required (headless)</div>
                    {pending.map((a) => (
                      <div key={a.id} className="space-y-1.5 rounded-xl border border-amber-300/20 bg-black/25 p-2.5">
                        <div className="truncate font-mono text-[11px] text-white/70" title={a.input}>{a.tool} · {a.reason}</div>
                        <div className="flex gap-2">
                          <button className="go-btn h-7 rounded-full px-3.5 text-[11.5px] disabled:opacity-40" disabled={acting} onClick={() => act(() => resolveApproval(getSettings(), a.id, "approve"))}>Approve</button>
                          <button className="neo-btn h-7 rounded-full px-3.5 text-[11.5px] disabled:opacity-40" disabled={acting} onClick={() => act(() => resolveApproval(getSettings(), a.id, "deny"))}>Deny</button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : link === "online" && (state?.docker || state?.dockerRuntime?.autoStart !== false) ? (
              <>
                {hosted && !hosted.adminOnly && hosted.limit > 0 && (
                  <div className="flex items-center gap-2 rounded-full border border-white/[0.07] bg-white/[0.03] px-3 py-1 font-mono text-[11px] tabular-nums text-white/50">
                    <i className={`dot ${hosted.full ? "text-amber-300" : "text-emerald-300"}`} />
                    Hosted capacity: {hosted.active}/{hosted.limit} in use
                  </div>
                )}
                {byoHosted ? (
                  <div className="flex max-w-[80%] flex-col items-center gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.03] px-6 py-5 text-center shadow-[0_16px_40px_-20px_rgba(0,0,0,0.8)]">
                    <div className="text-[13px] font-medium text-white/85">Local computer</div>
                    <button onClick={switchToLocal} disabled={switchingLocal} className="go-btn h-8 rounded-full px-4 text-[12px] disabled:opacity-40">
                      {switchingLocal ? "Switching…" : "Switch to local computer"}
                    </button>
                  </div>
                ) : (
                  <>
                {slotsFull && (
                  <div className="flex max-w-[80%] flex-col items-center gap-3 rounded-2xl border border-amber-300/[0.18] bg-amber-300/[0.05] px-6 py-5 text-center shadow-[0_16px_40px_-20px_rgba(0,0,0,0.8)]">
                    <div className="text-[12.5px] text-amber-100/90">All free computer slots are in use</div>
                    <button onClick={switchToLocal} disabled={switchingLocal} className="go-btn h-8 rounded-full px-4 text-[12px] disabled:opacity-40">
                      {switchingLocal ? "Switching…" : "Switch to local computer"}
                    </button>
                  </div>
                )}
                {adminHosted && hosted?.adminCompute && (
                  <div className="flex max-w-[80%] flex-col items-center gap-1.5 rounded-2xl border border-amber-300/[0.18] bg-amber-300/[0.04] px-6 py-4 text-center shadow-[0_16px_40px_-20px_rgba(0,0,0,0.8)]">
                    <div className="text-[13px] font-medium text-[#ffc43d]">Hosted admin computer</div>
                    <div className="font-mono text-[11px] tabular-nums text-white/50">
                      {hosted.adminCompute.cpus} vCPU · {hosted.adminCompute.memGb} GB RAM · {hosted.adminCompute.diskGb} GB disk
                      {" "}· persistent workspace · idle-pause
                    </div>
                  </div>
                )}
                <button onClick={launch} className="go-btn flex h-16 w-16 items-center justify-center rounded-full shadow-[0_18px_44px_-12px_rgba(255,196,61,0.55)] transition-transform hover:scale-[1.04] active:scale-[0.98]" aria-label="Start computer">
                  <Play size={22} fill="currentColor" className="ml-0.5" />
                </button>
                <div className="text-[13.5px] font-medium tracking-[-0.01em] text-white/85">{adminHosted ? "Start admin computer" : "Start local computer"}</div>
                {!adminHosted && (
                <div className="flex flex-wrap justify-center gap-2" role="radiogroup" aria-label="Computer size">
                  {(["light", "recommended", "heavy"] as VmPresetId[]).map((id) => {
                    const p = presetOf(id);
                    return (
                      <button
                        key={id}
                        role="radio"
                        aria-checked={selected === id}
                        onClick={() => choosePreset(id)}
                        className={`flex flex-col items-center gap-0.5 rounded-2xl border px-4 py-2.5 text-[11.5px] transition ${
                          selected === id
                            ? "border-amber-300/35 bg-amber-300/[0.07] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.07)]"
                            : "border-white/[0.07] bg-white/[0.02] text-white/60 hover:border-white/[0.14] hover:text-white"
                        }`}
                      >
                        <span className="font-medium">
                          {p.label}
                          {id === "recommended" ? " · suggested" : ""}
                        </span>
                        <span className="font-mono text-[10px] tabular-nums text-white/45">
                          {p.cpus} CPU · {p.memGb} GB RAM · {p.diskGb} GB disk
                        </span>
                      </button>
                    );
                  })}
                </div>
                )}
                {error && <div className="max-w-[70%] truncate text-[12px] text-red-300/80">{error}</div>}
                  </>
                )}
              </>
            ) : (
              <>
                <button onClick={onSetup} className="neo-btn h-11 rounded-full px-6 text-[13px]">
                  {link === "online" ? state?.dockerError || "Docker" : link === "unpaired" ? "Connect compute" : link === "auth" ? "Re-pair compute" : "Compute offline"}
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </Panel>
  );
}
