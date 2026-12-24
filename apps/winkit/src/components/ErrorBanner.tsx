"use client";

import { TriangleAlert, X } from "lucide-react";
import type { ErrorInfo } from "@/lib/errorInfo";

/**
 * The one error surface for the workspace: clear title, likely cause, the
 * original message as detail, and a single recovery action plus dismiss.
 * Classification lives in src/lib/errorInfo.ts.
 */
export function ErrorBanner({
  info,
  onAction,
  onDismiss,
  className = "",
}: {
  info: ErrorInfo;
  /** Invoked for the recovery action; omit to render a dismiss-only banner. */
  onAction?: () => void;
  onDismiss?: () => void;
  className?: string;
}) {
  const showAction = !!onAction && info.action !== "dismiss";
  return (
    <div
      role="alert"
      className={`glass rise flex items-start gap-3 rounded-2xl border border-red-300/20 bg-red-400/[0.06] px-4 py-3 ${className}`}
    >
      <TriangleAlert size={16} className="mt-0.5 flex-none text-red-300/90" />
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium text-red-100">{info.title}</div>
        <div className="mt-0.5 text-[12px] leading-relaxed text-white/60">{info.cause}</div>
        {info.detail && info.detail !== info.cause && (
          <details className="mt-1">
            <summary className="cursor-pointer text-[11px] text-white/40 hover:text-white/70">Technical details</summary>
            <div className="mt-1 break-words font-mono text-[11px] text-red-300/70">{info.detail}</div>
          </details>
        )}
      </div>
      <div className="flex flex-none items-center gap-1.5">
        {showAction && (
          <button onClick={onAction} className="neo-btn h-8 rounded-full px-3.5 text-[12px]">
            {info.actionLabel}
          </button>
        )}
        {onDismiss && (
          <button onClick={onDismiss} className="neo-btn h-8 w-8 rounded-full" aria-label="Dismiss error">
            <X size={13} />
          </button>
        )}
      </div>
    </div>
  );
}
