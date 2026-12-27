"use client";

import { X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { computerAction, daemonBase, fetchComputerState, fetchDesk, holdDesk, vncViewerUrl, type ComputerStateView, type DaemonState, type DeskStatus } from "@/lib/daemon";
import { getSettings } from "@/lib/settings";
import { report } from "@/lib/report";

export type ComputerView = { data: ComputerStateView | null; status: number; desk: DeskStatus | null; refresh: () => void };

/** One poller for the panel and the settings sheet. */
export function useComputer(active: boolean): ComputerView {
  const [data, setData] = useState<ComputerStateView | null>(null);
  const [status, setStatus] = useState(0);
  const [desk, setDesk] = useState<DeskStatus | null>(null);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (!active) return;
    let live = true;
    const poll = async () => {
      const r = await fetchComputerState(getSettings());
      if (!live) return;
      setData(r.data);
      setStatus(r.status);
      const d = r.data?.session?.state === "running" ? await fetchDesk(getSettings()).catch(report("read desktop")) : null;
      if (live) setDesk(d);
    };
    void poll();
    const t = setInterval(() => void poll(), 6000);
    return () => { live = false; clearInterval(t); };
  }, [active, nonce]);
  return { data, status, desk, refresh: useCallback(() => setNonce((n) => n + 1), []) };
}

export function ComputerPanel({ view, state, onClose }: { view: ComputerView; state: DaemonState | null; onClose: () => void }) {
  const [src, setSrc] = useState<{ key: string; url: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const session = view.data?.session;
  const running = session?.state === "running";
  const screen = running ? session?.screen?.novncPath : undefined;
  const localVm = !view.data?.enabled && state?.vm === "running";
  const key = screen ? "s:" + session?.id : localVm ? "vm:" + (state?.workspaceId ?? "default") : "";
  // The ticket in the path changes between polls: keep the live frame until the session itself changes.
  useEffect(() => {
    if (!key || src?.key === key) return;
    let live = true;
    void (screen ? Promise.resolve(daemonBase(getSettings()) + screen) : vncViewerUrl(getSettings()))
      .then((url) => { if (live) setSrc({ key, url }); }, () => { if (live) setError("The screen could not be opened. Close this panel and open it again."); });
    return () => { live = false; };
  }, [key, screen, src?.key]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError("");
    try { const r = await fn() as { error?: string } | undefined; if (r?.error) setError(r.error); } catch (e) { setError((e as Error).message); }
    setBusy(false); view.refresh();
  };
  const mine = !!view.desk?.human;
  const denied = view.data?.access === "denied";

  return (
    <aside className="wk-computer" aria-label="Computer">
      <header>
        <h2>Computer</h2>
        {running && view.desk && <button type="button" className={mine ? "wk-btn primary" : "wk-btn"} disabled={busy} onClick={() => void act(() => holdDesk(getSettings(), !mine))}>{mine ? "Hand back" : "Take over"}</button>}
        <button type="button" className="wk-icon" aria-label="Close computer" onClick={onClose}><X size={16} /></button>
      </header>
      {src && key === src.key ? (
        <div className="wk-screen" data-mine={mine || localVm || undefined}><iframe key={src.key} src={src.url} title="Live computer screen" /></div>
      ) : (
        <div className="wk-screen empty">
          {denied ? <p>This computer belongs to the site owner. Run Winkit on your own machine to get one of your own.</p>
            : !view.data?.enabled ? <p>{view.status === 401 ? "Sign in to use the computer." : view.status === 0 ? "Winkit is not answering." : "No computer is set up here."}</p>
            : session && session.state !== "stopped" ? <p>{session.screen?.error ? "The computer is on, but its screen is not answering." : "Starting the computer…"}</p>
            : <><p>The computer is off. Winkit turns it on when a task needs it.</p><button type="button" className="wk-btn" disabled={busy} onClick={() => void act(() => computerAction(getSettings(), "ensure"))}>{busy ? "Starting…" : "Turn on"}</button></>}
        </div>
      )}
      {(error || mine) && <p className={error ? "wk-err" : "wk-hint"} role="status">{error || "You have control. Winkit waits until you hand it back."}</p>}
      {running && !mine && !error && <p className="wk-hint">{view.desk?.window || "Desktop"}</p>}
    </aside>
  );
}
