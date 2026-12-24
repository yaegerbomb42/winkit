"use client";

import { AppWindow, Bug, FileCode2, Monitor, RefreshCw, Smartphone } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { fetchWorkspaceFileBlob, fetchWorkspaceFiles, type WorkspaceFile } from "@/lib/daemon";
import {
  artifactKind,
  buildErrorPrompt,
  consoleCaptureScript,
  markdownArtifactDoc,
  previewProxyUrl,
  shapeConsoleError,
  type ArtifactKind,
  type PreviewConsoleError,
  type PreviewPort,
} from "@/lib/preview";
import { getSettings } from "@/lib/settings";
import { TimeTravelBar } from "./TimeTravelBar";

type Tab = "screen" | "preview" | "artifact";

/**
 * Tab shell around the computer: [Computer | Live Preview | Artifact].
 * Live Preview auto-detects dev-server ports inside the computer (via
 * /api/preview/ports) and embeds the app through the same-origin proxy in an
 * opaque-origin sandboxed iframe; console errors captured from the preview
 * can be sent to the agent in one click. The Artifact tab renders standalone
 * HTML/SVG/Markdown outputs from /workspace, also sandboxed.
 */
export function PreviewPane({
  screen,
  vmRunning,
  onSendError,
  sessionId = null,
  onOpenSession,
}: {
  screen: ReactNode;
  vmRunning: boolean;
  onSendError: (prompt: string) => void;
  /** Active session for the time-travel scrubber under the stage. */
  sessionId?: string | null;
  /** Selects a forked session created from the scrubber. */
  onOpenSession?: (id: string) => void;
}) {
  const [tab, setTab] = useState<Tab>("screen");
  const [ports, setPorts] = useState<PreviewPort[]>([]);
  const [portsError, setPortsError] = useState("");
  const [port, setPort] = useState<number | null>(null);
  const [path, setPath] = useState("/");
  const [pathDraft, setPathDraft] = useState("/");
  const [viewport, setViewport] = useState<"desktop" | "mobile">("desktop");
  const [reloadNonce, setReloadNonce] = useState(0);
  const [errors, setErrors] = useState<PreviewConsoleError[]>([]);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const workspaceId = getSettings().workspaceId || "default";
  const shownPorts = vmRunning ? ports : [];

  /* ── port detection polling ── */
  useEffect(() => {
    if (!vmRunning) return;
    let alive = true;
    const poll = async () => {
      try {
        const r = await fetch(`/api/preview/ports?workspaceId=${encodeURIComponent(workspaceId)}`, {
          credentials: "same-origin",
          cache: "no-store",
        });
        const j = (await r.json().catch(() => ({}))) as { ports?: PreviewPort[]; unavailable?: string; error?: string };
        if (!alive) return;
        if (!r.ok) {
          setPortsError(j.error || `port detection failed (${r.status})`);
          return;
        }
        setPortsError(j.unavailable || "");
        const found = j.ports ?? [];
        setPorts(found);
        setPort((cur) => (cur !== null && found.some((p) => p.port === cur) ? cur : (found[0]?.port ?? null)));
      } catch {
        if (alive) setPortsError("port detection unreachable");
      }
    };
    void poll();
    const t = setInterval(poll, 5000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [vmRunning, workspaceId]);

  /* ── console capture from the preview/artifact iframe ── */
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (!iframeRef.current || ev.source !== iframeRef.current.contentWindow) return;
      const shaped = shapeConsoleError(ev.data);
      if (!shaped) return;
      setErrors((cur) => {
        const last = cur[cur.length - 1];
        if (last && last.kind === shaped.kind && last.message === shaped.message) return cur;
        return [...cur.slice(-19), shaped];
      });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const sendErrors = useCallback(() => {
    if (!errors.length) return;
    onSendError(buildErrorPrompt(errors, tab === "preview" ? port : null));
    setErrors([]);
  }, [errors, onSendError, port, tab]);

  const tabBtn = (id: Tab, label: string, icon: ReactNode, badge?: number) => (
    <button
      key={id}
      onClick={() => setTab(id)}
      className="seg flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium"
      data-on={tab === id}
      aria-pressed={tab === id}
    >
      {icon}
      {label}
      {badge ? (
        <span className="rounded-full bg-emerald-400/[0.16] px-1.5 py-px font-mono text-[10px] tabular-nums text-emerald-200">{badge}</span>
      ) : null}
    </button>
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="mb-2.5 flex min-w-0 max-w-full flex-none items-center gap-2 overflow-hidden" role="tablist" aria-label="Computer, live preview, artifact">
        <div className="glass scroll flex min-w-0 max-w-full items-center gap-0.5 overflow-x-auto rounded-full p-1">
          {tabBtn("screen", "Computer", <Monitor size={13} />)}
          {tabBtn("preview", "Live Preview", <AppWindow size={13} />, shownPorts.length || undefined)}
          {tabBtn("artifact", "Artifact", <FileCode2 size={13} />)}
        </div>
        <span className="flex-1" />
        {errors.length > 0 && (
          <button
            onClick={sendErrors}
            className="neo-btn flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium !text-red-200 ring-1 ring-red-300/20"
            title="Send captured browser console errors to the agent"
          >
            <Bug size={12} /> Send {errors.length} error{errors.length === 1 ? "" : "s"} to agent
          </button>
        )}
      </div>

      {tab === "screen" && <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{screen}</div>}

      {tab === "preview" && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[18px] border border-white/[0.07] bg-[#101014] shadow-[0_24px_64px_-28px_rgba(0,0,0,0.85)]">
          <div className="flex flex-none flex-wrap items-center gap-2 border-b border-white/[0.06] bg-white/[0.015] px-3 py-2.5">
            {shownPorts.length === 0 ? (
              <span className="flex items-center gap-2 text-[12px] text-white/45">
                <i className={`dot ${vmRunning ? "dot-live text-amber-300" : "text-white/25"}`} />
                {vmRunning ? "No dev server detected in the computer yet — start one (e.g. npm run dev) and it will appear here." : "Start the computer to detect dev servers."}
              </span>
            ) : (
              shownPorts.map((p) => (
                <button
                  key={p.port}
                  onClick={() => {
                    setPort(p.port);
                    setErrors([]);
                  }}
                  className={`flex h-8 items-center gap-1.5 rounded-full border px-3 font-mono text-[11.5px] tabular-nums transition ${
                    port === p.port
                      ? "border-amber-300/35 bg-amber-300/[0.08] text-white"
                      : "border-white/[0.07] bg-white/[0.02] text-white/50 hover:border-white/[0.14] hover:text-white"
                  }`}
                  aria-pressed={port === p.port}
                  title={`${p.label} on computer port ${p.port}`}
                >
                  <i className={`dot ${port === p.port ? "dot-live text-emerald-300" : "text-white/30"}`} />:{p.port} {p.known ? p.label : ""}
                </button>
              ))
            )}
            <span className="flex-1" />
            <form
              className="flex items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                const next = pathDraft.startsWith("/") ? pathDraft : "/" + pathDraft;
                setPath(next);
                setPathDraft(next);
                setErrors([]);
              }}
            >
              <input
                value={pathDraft}
                onChange={(e) => setPathDraft(e.target.value)}
                className="h-8 w-48 rounded-full border border-white/[0.08] bg-black/30 px-3.5 font-mono text-[11.5px] text-white/85 shadow-[inset_0_2px_6px_rgba(0,0,0,0.35)] outline-none transition focus:border-amber-300/40"
                aria-label="Preview path"
                spellCheck={false}
              />
            </form>
            <button
              onClick={() => {
                setErrors([]);
                setReloadNonce((n) => n + 1);
              }}
              className="neo-btn flex h-8 w-8 items-center justify-center rounded-full"
              aria-label="Reload preview"
              title="Reload preview"
            >
              <RefreshCw size={13} />
            </button>
            <button
              onClick={() => setViewport(viewport === "desktop" ? "mobile" : "desktop")}
              className="neo-btn flex h-8 w-8 items-center justify-center rounded-full"
              aria-label={`Switch to ${viewport === "desktop" ? "mobile" : "desktop"} viewport`}
              title={`${viewport === "desktop" ? "Mobile" : "Desktop"} viewport`}
            >
              {viewport === "desktop" ? <Smartphone size={13} /> : <Monitor size={13} />}
            </button>
          </div>
          {portsError && <div className="flex flex-none items-center gap-2 px-3.5 py-2 font-mono text-[11px] text-amber-200/75"><i className="dot text-amber-300" />{portsError}</div>}
          {errors.length > 0 && (
            <div className="scroll max-h-24 flex-none space-y-0.5 overflow-y-auto border-b border-red-300/[0.12] bg-red-400/[0.04] px-3.5 py-2.5">
              {errors.slice(-3).map((e, i) => (
                <div key={i} className="flex items-center gap-2 truncate font-mono text-[11px] text-red-200/85" title={e.message}>
                  <Bug size={11} className="flex-none text-red-300/70" />
                  [{e.kind}] {e.message}
                </div>
              ))}
            </div>
          )}
          <div className="flex min-h-0 flex-1 justify-center bg-black/30">
            {port !== null ? (
              <iframe
                key={`${port}:${path}:${reloadNonce}`}
                ref={iframeRef}
                src={previewProxyUrl(workspaceId, port, path)}
                title={`Live preview of computer port ${port}`}
                sandbox="allow-scripts allow-forms allow-modals allow-popups"
                className="h-full border-0 bg-white"
                style={{ width: viewport === "mobile" ? 390 : "100%", maxWidth: "100%" }}
              />
            ) : (
              <div className="flex flex-col items-center justify-center gap-3 text-[12.5px] text-white/40">
                <span className="flex h-11 w-11 items-center justify-center rounded-full border border-white/[0.07] bg-white/[0.03] text-white/45"><AppWindow size={17} /></span>
                Waiting for a dev server…
              </div>
            )}
          </div>
        </div>
      )}

      {tab === "artifact" && <ArtifactViewer iframeRef={iframeRef} onErrorsReset={() => setErrors([])} />}

      <TimeTravelBar sessionId={sessionId} onOpenSession={onOpenSession} />
    </div>
  );
}

function ArtifactViewer({
  iframeRef,
  onErrorsReset,
}: {
  iframeRef: React.RefObject<HTMLIFrameElement | null>;
  onErrorsReset: () => void;
}) {
  const [files, setFiles] = useState<WorkspaceFile[] | null>(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<{ file: WorkspaceFile; kind: Exclude<ArtifactKind, null>; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetchWorkspaceFiles(getSettings());
      setFiles(r.files.filter((f) => artifactKind(f.path)));
      setError("");
    } catch (e) {
      setError((e as Error).message);
      setFiles([]);
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    return () => clearTimeout(first);
  }, [load]);

  const open = async (f: WorkspaceFile) => {
    const kind = artifactKind(f.path);
    if (!kind) return;
    onErrorsReset();
    try {
      const blob = await fetchWorkspaceFileBlob(getSettings(), f.path, true);
      setSelected({ file: f, kind, text: await blob.text() });
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const srcDoc = selected
    ? selected.kind === "markdown"
      ? markdownArtifactDoc(selected.text)
      : selected.kind === "html"
        ? consoleCaptureScript("") + selected.text
        : `<!doctype html><html><body style="margin:0;background:#101014;display:grid;place-items:center;min-height:100vh">${selected.text}</body></html>`
    : "";

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[18px] border border-white/[0.07] bg-[#101014] shadow-[0_24px_64px_-28px_rgba(0,0,0,0.85)]">
      <div className="flex flex-none flex-wrap items-center gap-2 border-b border-white/[0.06] bg-white/[0.015] px-3 py-2.5">
        {files === null ? (
          <span className="flex items-center gap-2 text-[12px] text-white/45"><i className="dot dot-live text-amber-300" />Loading artifacts…</span>
        ) : files.length === 0 ? (
          <span className="text-[12px] text-white/45">No HTML/SVG/Markdown artifacts in /workspace yet.</span>
        ) : (
          files.slice(0, 24).map((f) => (
            <button
              key={f.path}
              onClick={() => void open(f)}
              className={`flex h-8 items-center gap-1.5 rounded-full border px-3 font-mono text-[11.5px] transition ${
                selected?.file.path === f.path
                  ? "border-amber-300/35 bg-amber-300/[0.08] text-white"
                  : "border-white/[0.07] bg-white/[0.02] text-white/50 hover:border-white/[0.14] hover:text-white"
              }`}
              title={f.path}
            >
              <FileCode2 size={12} /> {f.name}
            </button>
          ))
        )}
        <span className="flex-1" />
        <button onClick={() => void load()} className="neo-btn flex h-8 w-8 items-center justify-center rounded-full" aria-label="Refresh artifacts" title="Refresh">
          <RefreshCw size={13} />
        </button>
      </div>
      {error && <div className="flex flex-none items-center gap-2 px-3.5 py-2 font-mono text-[11px] text-red-200/85"><i className="dot text-red-300" />{error}</div>}
      {selected ? (
        <iframe
          key={selected.file.path}
          ref={iframeRef}
          srcDoc={srcDoc}
          title={`Artifact ${selected.file.name}`}
          sandbox={selected.kind === "html" ? "allow-scripts allow-forms allow-modals" : ""}
          className="min-h-0 flex-1 border-0 bg-white"
        />
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-[12.5px] text-white/40"><span className="flex h-11 w-11 items-center justify-center rounded-full border border-white/[0.07] bg-white/[0.03] text-white/45"><FileCode2 size={17} /></span>Pick an artifact to render it.</div>
      )}
    </div>
  );
}
