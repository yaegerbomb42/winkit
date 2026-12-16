/**
 * Workspace pane layout: pure clamp/drag/persistence math for the 3-column
 * workspace (conversation log | VM screen | resource grid) and the 2x2 pane
 * grid inside the right column (unit-tested in tests/ux-polish.test.mjs).
 * The Workspace component owns pointer handling and localStorage I/O.
 */

export type PaneLayout = {
  /** Left conversation-log column width in px (large screens). */
  sidebar: number;
  /** Right resource-grid column width in px (large screens). */
  grid: number;
  /** Left column share of the 2x2 grid width, 0..1. */
  col: number;
  /** Top row share of the 2x2 grid height, 0..1. */
  row: number;
};

export const DEFAULT_LAYOUT: PaneLayout = { sidebar: 360, grid: 560, col: 0.5, row: 0.5 };

export const LAYOUT_LIMITS = {
  sidebar: { min: 240, max: 560 },
  grid: { min: 320, max: 900 },
  col: { min: 0.28, max: 0.72 },
  row: { min: 0.28, max: 0.72 },
} as const;

/** localStorage key, following the winkit.settings.v1 convention. */
/** Minimum width kept for the center VM stage column on large screens. */
export const MIN_CENTER_WIDTH = 340;
/** Two vertical split handles (12px each) plus rounding slack. */
const HANDLE_ALLOWANCE = 28;

export const LAYOUT_KEY = "winkit.panes.v2";

/** Separate key for the conversation-log collapse state (a boolean, not a size). */
export const LOG_COLLAPSED_KEY = "winkit.panes.log-collapsed.v2";

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/**
 * Clamp every field into range. Non-finite/missing fields fall back to the
 * default. When the container width is known, the outer columns also stay
 * under 45% (log) and 55% (grid) of it so the VM column can never be squeezed
 * out on narrow windows.
 */
export function clampLayout(partial: Partial<PaneLayout> | null | undefined, containerWidth?: number): PaneLayout {
  const pick = (v: number | undefined, fallback: number, lim: { min: number; max: number }) =>
    clamp(typeof v === "number" && Number.isFinite(v) ? v : fallback, lim.min, lim.max);
  let sidebar = pick(partial?.sidebar, DEFAULT_LAYOUT.sidebar, LAYOUT_LIMITS.sidebar);
  let grid = pick(partial?.grid, DEFAULT_LAYOUT.grid, LAYOUT_LIMITS.grid);
  if (containerWidth && containerWidth > 0) {
    sidebar = clamp(sidebar, LAYOUT_LIMITS.sidebar.min, Math.max(LAYOUT_LIMITS.sidebar.min, containerWidth * 0.45));
    grid = clamp(grid, LAYOUT_LIMITS.grid.min, Math.max(LAYOUT_LIMITS.grid.min, containerWidth * 0.55));
    // Always leave the center VM / Live Preview / Artifact column a usable width: the two
    // outer columns together may not exceed the container minus that minimum (minus handles).
    const outerBudget = containerWidth - MIN_CENTER_WIDTH - HANDLE_ALLOWANCE;
    const overflow = sidebar + grid - outerBudget;
    if (overflow > 0) {
      // Shrink the wider inspector first, then the log, never below their minimums.
      const gridRoom = grid - LAYOUT_LIMITS.grid.min;
      const gridCut = Math.min(Math.max(0, gridRoom), overflow);
      grid -= gridCut;
      const rest = overflow - gridCut;
      if (rest > 0) sidebar = Math.max(LAYOUT_LIMITS.sidebar.min, sidebar - rest);
      const still = sidebar + grid - outerBudget;
      if (still > 0) grid = Math.max(200, grid - still);
    }
  }
  return {
    sidebar: Math.round(sidebar),
    grid: Math.round(grid),
    col: pick(partial?.col, DEFAULT_LAYOUT.col, LAYOUT_LIMITS.col),
    row: pick(partial?.row, DEFAULT_LAYOUT.row, LAYOUT_LIMITS.row),
  };
}

/** Log column width after dragging its handle by deltaPx from startPx. */
export const sidebarFromDrag = (startPx: number, deltaPx: number, containerWidth?: number): number =>
  clampLayout({ sidebar: startPx + deltaPx }, containerWidth).sidebar;

/** Resource-grid column width after dragging its handle: dragging left widens it. */
export const gridFromDrag = (startPx: number, deltaPx: number, containerWidth?: number): number =>
  clampLayout({ grid: startPx - deltaPx }, containerWidth).grid;

/**
 * New 0..1 fraction after dragging a divider by deltaPx inside a container of
 * containerPx. A zero/unknown container leaves the fraction untouched.
 */
export function fractionFromDrag(
  startFraction: number,
  deltaPx: number,
  containerPx: number,
  lim: { min: number; max: number },
): number {
  if (!containerPx || !Number.isFinite(containerPx)) return clamp(startFraction, lim.min, lim.max);
  return clamp(startFraction + deltaPx / containerPx, lim.min, lim.max);
}

/** Parse a persisted layout; corrupt or foreign data yields the default. */
export function parseLayout(raw: string | null | undefined): PaneLayout {
  if (!raw) return { ...DEFAULT_LAYOUT };
  try {
    const v = JSON.parse(raw) as Partial<PaneLayout>;
    if (!v || typeof v !== "object") return { ...DEFAULT_LAYOUT };
    return clampLayout(v);
  } catch {
    return { ...DEFAULT_LAYOUT };
  }
}

export const serializeLayout = (layout: PaneLayout): string => JSON.stringify(clampLayout(layout));

/** CSS grid track pair for a divider fraction, e.g. "0.5fr 0.5fr". */
export const trackPair = (fraction: number): string => `${fraction.toFixed(4)}fr ${(1 - fraction).toFixed(4)}fr`;
