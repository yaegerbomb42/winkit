"use client";

/**
 * Status at a glance — runner, VM, provider, queue — at the top of the VM
 * settings tab. Everything shown comes from state the app already holds:
 * the useDaemon poll (1.8s, shared) and browser provider settings. No new
 * polling; the refresh button reuses useDaemon's existing refresh, and
 * "checked …" reads the daemon state's own timestamp. Unknowns stay
 * unknown — no invented green checks.
 */

import { useEffect, useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import type { DaemonState, Link } from "@/lib/daemon";
import { deriveHealth, formatCheckedAgo, healthSummary, type HealthTone } from "@/lib/healthStatus";
import { providerOf, type Settings } from "@/lib/settings";
import { useSettingsV2 } from "@/lib/settingsV2";

const DOT_TONE: Record<HealthTone, string> = {
  ok: "on",
  warn: "warn",
  bad: "warn",
  idle: "off",
  unknown: "off",
};

export function HealthStatus({
  s,
  link,
  state,
  refresh,
}: {
  s: Settings;
  link: Link;
  state: DaemonState | null;
  refresh: () => void;
}) {
  const v2 = useSettingsV2();
  // Re-render once a second only so the "checked … ago" label stays honest;
  // the underlying data still arrives on the shared daemon poll.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const rows = useMemo(() => {
    const active = v2.activeProfileId ? v2.profiles[v2.activeProfileId] : undefined;
    const provider = active
      ? { label: active.label, model: active.model, enabled: active.enabled !== false }
      : s.apiKey
        ? { label: providerOf(s.provider).label, model: s.model }
        : null;
    return deriveHealth({
      link,
      daemon: state
        ? {
            vm: state.vm,
            docker: state.docker,
            image: state.image,
            version: state.version,
            hostModel: state.host?.model,
            hostPlatform: state.host?.platform,
            cores: state.host?.cores,
            runner: state.runner
              ? {
                  mode: state.runner.mode,
                  runnerEnabled: state.runner.runnerEnabled,
                  pausedAll: state.runner.pausedAll,
                  queueDepth: state.runner.queueDepth,
                  activeJobs: state.runner.activeJobs.length,
                  maxConcurrentJobs: state.runner.caps?.maxConcurrentJobs,
                  capsExceeded: state.runner.capsExceeded,
                }
              : null,
          }
        : null,
      provider,
    });
  }, [link, state, v2, s.apiKey, s.provider, s.model]);

  const checked = link === "online" ? formatCheckedAgo(now, state?.t) : null;

  return (
    <div>
      <div className="flex items-center gap-2 pb-1 pt-0.5">
        <span className="text-[13px] font-medium text-white/85">{healthSummary(rows)}</span>
        <span className="flex-1" />
        {checked && <span className="font-mono text-[10px] tabular-nums text-white/30">checked {checked}</span>}
        <button
          type="button"
          onClick={refresh}
          className="neo-btn h-7 w-7 rounded-full"
          aria-label="Refresh status"
          title="Refresh status"
        >
          <RefreshCw size={12} />
        </button>
      </div>
      <ul aria-label="System status">
        {rows.map((r) => (
          <li key={r.id} className="flex items-center gap-3 border-b border-white/[0.04] py-2.5 last:border-b-0">
            <i className="dot" data-tone={DOT_TONE[r.tone]} aria-hidden />
            <span className="w-20 shrink-0 text-[10px] uppercase tracking-[0.12em] text-white/30">{r.label}</span>
            <span className="min-w-0 flex-1">
              <span className={`block truncate text-[12.5px] ${r.tone === "unknown" ? "text-white/40" : "text-white/80"}`}>
                {r.value}
              </span>
              {r.detail && <span className="block truncate text-[11px] text-white/35">{r.detail}</span>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
