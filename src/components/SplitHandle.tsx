"use client";

import { useRef, type CSSProperties } from "react";

/**
 * Draggable pane divider. Pointer capture keeps the drag alive outside the
 * handle; moves are coalesced through requestAnimationFrame so layout updates
 * land at most once per frame. Double-click resets; arrow keys nudge.
 *
 * `onDrag` receives the total delta in px from drag start (not per-move), so
 * the parent can compute the new size from its drag-start snapshot via the
 * pure math in src/lib/panes.ts.
 */
export function SplitHandle({
  orientation,
  label,
  onDragStart,
  onDrag,
  onDragEnd,
  onReset,
  className = "",
  style,
}: {
  orientation: "vertical" | "horizontal";
  label: string;
  onDragStart?: () => void;
  onDrag: (deltaPx: number) => void;
  onDragEnd?: () => void;
  onReset: () => void;
  className?: string;
  style?: CSSProperties;
}) {
  const drag = useRef<{ start: number; raf: number; pending: number } | null>(null);
  const vertical = orientation === "vertical";

  const flush = () => {
    const d = drag.current;
    if (!d) return;
    d.raf = 0;
    onDrag(d.pending);
  };

  return (
    <div
      role="separator"
      aria-orientation={vertical ? "vertical" : "horizontal"}
      aria-label={label}
      title={`${label} — drag to resize, double-click to reset`}
      tabIndex={0}
      style={style}
      className={`group relative flex-none touch-none select-none ${vertical ? "w-3 cursor-col-resize" : "h-3 cursor-row-resize"} ${className}`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        onDragStart?.();
        drag.current = { start: vertical ? e.clientX : e.clientY, raf: 0, pending: 0 };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        d.pending = (vertical ? e.clientX : e.clientY) - d.start;
        if (!d.raf) d.raf = requestAnimationFrame(flush);
      }}
      onPointerUp={() => {
        const d = drag.current;
        if (!d) return;
        if (d.raf) cancelAnimationFrame(d.raf);
        onDrag(d.pending);
        drag.current = null;
        onDragEnd?.();
      }}
      onPointerCancel={() => {
        if (drag.current?.raf) cancelAnimationFrame(drag.current.raf);
        drag.current = null;
        onDragEnd?.();
      }}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 24 : 8;
        const back = vertical ? "ArrowLeft" : "ArrowUp";
        const fwd = vertical ? "ArrowRight" : "ArrowDown";
        if (e.key === back || e.key === fwd) {
          e.preventDefault();
          onDragStart?.();
          onDrag(e.key === fwd ? step : -step);
          onDragEnd?.();
        }
      }}
    >
      <span
        className={`absolute rounded-full bg-white/10 transition-colors group-hover:bg-teal-300/50 group-active:bg-teal-300/70 ${
          vertical ? "left-1/2 top-1/2 h-10 w-[3px] -translate-x-1/2 -translate-y-1/2" : "left-1/2 top-1/2 h-[3px] w-10 -translate-x-1/2 -translate-y-1/2"
        }`}
      />
    </div>
  );
}
