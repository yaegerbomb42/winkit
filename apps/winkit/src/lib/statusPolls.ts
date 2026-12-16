"use client";

/**
 * Shared status polls (BUILDER-66 Patch A): the HITL and preview-port polls
 * lifted out of VmScreen/PreviewPane so the Workspace shell can own exactly
 * ONE instance of each and feed every consumer (TopBar pill, RunPill,
 * VmScreen choreography, PreviewPane) from the same data — instead of the
 * pre-54 state where approvals/preview were invisible outside their panes
 * (TopBar/RunPill received null).
 *
 * Poll counts are unchanged: Workspace instantiates each hook once and
 * passes the result down as props; VmScreen/PreviewPane fall back to their
 * own internal hook only when no prop is supplied (standalone use), so
 * there is never a second poller for the same endpoint in the real app.
 * Intervals and enable conditions are the extracted components' originals:
 * HITL 1500ms while the agent runs / 5000ms idle, only while the VM is live;
 * preview ports 5000ms, only while the VM is running.
 */
import { useCallback, useEffect, useState } from "react";
import { fetchHitl, type HitlStatus } from "./daemon";
import { getSettings } from "./settings";
import type { PreviewPort } from "./preview";

/** HITL status poll formerly inline in VmScreen (fetchHitl /hitl). */
export function useHitlStatus(enabled: boolean, agentRunning: boolean) {
  const [hitl, setHitl] = useState<HitlStatus | null>(null);
  const [hitlStale, setHitlStale] = useState(false);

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
    if (!enabled) return;
    const first = setTimeout(() => void refreshHitl(), 0);
    const t = setInterval(() => void refreshHitl(), agentRunning ? 1500 : 5000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [enabled, agentRunning, refreshHitl]);

  return { hitl, hitlStale, refreshHitl };
}

export type HitlPoll = ReturnType<typeof useHitlStatus>;

/** Dev-server port detection poll formerly inline in PreviewPane. */
export function usePreviewPorts(vmRunning: boolean, workspaceId: string) {
  const [ports, setPorts] = useState<PreviewPort[]>([]);
  const [portsError, setPortsError] = useState("");
  const [port, setPort] = useState<number | null>(null);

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

  return { ports, portsError, port, setPort };
}

export type PreviewPortsPoll = ReturnType<typeof usePreviewPorts>;
