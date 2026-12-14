"use client";

import type { CSSProperties, ReactNode } from "react";

export const TINT = {
  context: "52 211 153",
  mcp: "34 211 238",
  connectors: "167 139 250",
  tools: "251 191 36",
} as const;

export function fmtBytes(n: number, digits = 1) {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1000 && i < u.length - 1) {
    n /= 1000;
    i++;
  }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(digits)} ${u[i]}`;
}

export const fmtRate = (n: number) => `${fmtBytes(n)}/s`;

export function fmtTime(ms: number) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function Panel({
  title,
  count,
  tint,
  children,
  className = "",
  action,
}: {
  title: string;
  count?: ReactNode;
  tint?: string;
  children: ReactNode;
  className?: string;
  action?: ReactNode;
}) {
  return (
    <section
      className={`glass ${tint ? "tint" : ""} flex min-h-0 flex-col rounded-[18px] ${className}`}
      style={tint ? ({ "--c": tint } as CSSProperties) : undefined}
    >
      <header className="flex h-11 flex-none items-center justify-between gap-2 px-4">
        <h2 className="label truncate" style={tint ? { color: `rgb(${tint} / 0.85)` } : undefined}>
          {title}
        </h2>
        <div className="flex flex-none items-center gap-2">
          {action}
          {count !== undefined && count !== "" && (
            <span className="font-mono text-[11px] tabular-nums" style={{ color: tint ? `rgb(${tint})` : "rgb(255 255 255 / 0.42)" }}>
              {count}
            </span>
          )}
        </div>
      </header>
      {children}
    </section>
  );
}

export type ChipState = "active" | "idle" | "off";

export function Chip({
  icon,
  label,
  state,
  live,
  onClick,
  title,
  warn,
}: {
  icon?: ReactNode;
  label: string;
  state: ChipState;
  live?: boolean;
  onClick?: () => void;
  title?: string;
  warn?: boolean;
}) {
  const inner = (
    <>
      {icon}
      <span>{label}</span>
      {(live || warn) && (
        <i
          className={`dot ${live ? "dot-live" : ""}`}
          style={{ color: warn ? "rgb(248 113 113)" : undefined }}
        />
      )}
    </>
  );
  return onClick ? (
    <button type="button" className="chip" data-s={state} onClick={onClick} title={title}>
      {inner}
    </button>
  ) : (
    <div className="chip" data-s={state} title={title}>
      {inner}
    </div>
  );
}

export function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="mb-3 last:mb-0">
      <div className="mb-1.5 text-[10px] font-medium uppercase tracking-[0.14em] text-white/30">{label}</div>
      <div className="flex flex-wrap gap-1.5">{children}</div>
    </div>
  );
}

export function Spark({ data, color, max, className = "" }: { data: number[]; color: string; max?: number; className?: string }) {
  const w = 100;
  const h = 26;
  const pts = data.length ? data : [0];
  const m = max ?? Math.max(1, ...pts) * 1.15;
  const step = w / Math.max(1, 47);
  const off = w - (pts.length - 1) * step;
  const coords = pts.map((v, i) => `${(off + i * step).toFixed(2)},${(h - 2 - Math.min(1, v / m) * (h - 4)).toFixed(2)}`);
  const id = `g${color.replace(/\D/g, "")}`;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className={className} aria-hidden>
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={`rgb(${color})`} stopOpacity="0.32" />
          <stop offset="1" stopColor={`rgb(${color})`} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={`${off},${h} ${coords.join(" ")} ${w},${h}`} fill={`url(#${id})`} />
      <polyline points={coords.join(" ")} fill="none" stroke={`rgb(${color})`} strokeWidth="1.4" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

/* ── primitives ─────────────────────────────────────────── */

export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`skeleton ${className}`} aria-hidden />;
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}
