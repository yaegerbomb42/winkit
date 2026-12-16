"use client";

import { Info, TriangleAlert, X } from "lucide-react";

/**
 * Structural info shapes — intentionally NOT imported from @/lib/errorInfo,
 * so this component typechecks against BOTH the legacy ErrorInfo (pre-41)
 * and the canonical one (post-41). Once Patch A lands, these can be replaced
 * by `import type { ErrorInfo, LegacyErrorInfo } from "@/lib/errorInfo"`.
 */
type CanonicalAction = { id: string; label: string; kind: "primary" | "secondary" };
type CanonicalBannerInfo = {
  kind: string;
  tone: "danger" | "warn";
  headline: string;
  detail: string;
  actions: CanonicalAction[];
};
type LegacyBannerInfo = {
  kind: string;
  title: string;
  cause: string;
  action: string;
  actionLabel: string;
  detail: string;
};

/**
 * The one error surface for the workspace. Renders the canonical taxonomy
 * (sprint/41-errorInfo.ts): tone picks role (danger → alert, warn → status),
 * headline is never truncated, detail WRAPS in full (no CSS truncate — the
 * old class silently cut VmScreen boot errors), and every action from
 * classifyError is rendered with exactly one primary.
 *
 * Accepts the legacy ErrorInfo shape too, so this component can land BEFORE
 * errorInfo.ts is replaced; legacy infos render title/cause + their single
 * action exactly as before. Classification lives in src/lib/errorInfo.ts.
 */
export function ErrorBanner({
  info,
  onAction,
  onDismiss,
  className = "",
}: {
  info: CanonicalBannerInfo | LegacyBannerInfo;
  /** Invoked with the clicked action id ("retry" | "re-pair" | …); legacy infos pass their RecoveryAction. */
  onAction?: (actionId: string) => void;
  onDismiss?: () => void;
  className?: string;
}) {
  const canonical = "headline" in info;
  const headline = canonical ? info.headline : info.title;
  const cause = canonical ? null : info.cause;
  const detail = info.detail;
  const tone = canonical
    ? info.tone
    : info.kind === "daemon-unreachable" || info.kind === "auth" || info.kind === "docker" || info.kind === "vm-boot" || info.kind === "unknown"
      ? "danger"
      : "warn";
  const actions: CanonicalAction[] = canonical
    ? info.actions.filter((a) => a.id !== "dismiss" || !onDismiss)
    : info.action !== "dismiss" && onAction
      ? [{ id: "retry", label: info.actionLabel, kind: "primary" }]
      : [];
  const legacyActionId = canonical ? null : info.action;
  const danger = tone === "danger";

  return (
    <div
      role={danger ? "alert" : "status"}
      aria-live={danger ? "assertive" : "polite"}
      className={`glass rise flex items-start gap-3 rounded-2xl border px-4 py-3 ${className} ${
        danger ? "border-red-300/20 bg-red-400/[0.06]" : "border-amber-300/20 bg-amber-400/[0.06]"
      }`}
    >
      {danger ? (
        <TriangleAlert size={16} className="mt-0.5 flex-none text-red-300/90" />
      ) : (
        <Info size={16} className="mt-0.5 flex-none text-amber-300/90" />
      )}
      <div className="min-w-0 flex-1">
        <div className={`text-[13px] font-medium ${danger ? "text-red-100" : "text-amber-100"}`}>{headline}</div>
        {cause && <div className="mt-0.5 text-[12px] leading-relaxed text-white/60">{cause}</div>}
        {detail && detail !== headline && detail !== cause && (
          <div
            className={`mt-1 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap ${
              danger ? "text-red-300/70" : "text-amber-200/70"
            }`}
          >
            {detail}
          </div>
        )}
      </div>
      <div className="flex flex-none flex-wrap items-center gap-1.5">
        {onAction &&
          actions.map((a) => (
            <button
              key={a.id + a.label}
              onClick={() => onAction(legacyActionId ?? a.id)}
              className={`${a.kind === "primary" ? "go-btn" : "neo-btn"} h-8 rounded-full px-3.5 text-[12px]`}
            >
              {a.label}
            </button>
          ))}
        {onDismiss && (
          <button onClick={onDismiss} className="neo-btn h-8 w-8 rounded-full" aria-label="Dismiss error">
            <X size={13} />
          </button>
        )}
      </div>
    </div>
  );
}
