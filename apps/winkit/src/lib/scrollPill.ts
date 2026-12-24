/**
 * Jump-to-latest pill for the trajectory (competitor parity: the
 * ChatGPT/Claude scroll-back pattern, clean-room).
 *
 * Auto-stick already pauses when the user scrolls up to read history
 * during a long run — but nothing said new entries had arrived, and
 * getting back meant scrolling by hand. The pill appears only while
 * scrolled away from the bottom and names the real count of entries
 * that arrived since scroll-up. The count is derived from entry
 * totals the caller already holds; nothing is estimated.
 */

/** Distance from the bottom (px) that still counts as "at the latest". */
export const NEAR_BOTTOM_PX = 40;

export type ScrollMetrics = {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
};

/** Pixels of content below the visible window; never negative. */
export function distanceFromBottom(m: ScrollMetrics): number {
  return Math.max(0, m.scrollHeight - m.scrollTop - m.clientHeight);
}

export function isNearBottom(m: ScrollMetrics, threshold: number = NEAR_BOTTOM_PX): boolean {
  return distanceFromBottom(m) <= threshold;
}

export type PillState = { visible: boolean; newCount: number; label: string };

/**
 * `seenCount` is the entry total when the user last sat at the bottom;
 * `totalCount` is the current total. A shrink (session reset) clamps
 * the new count at zero rather than going negative.
 */
export function pillState(opts: {
  nearBottom: boolean;
  seenCount: number;
  totalCount: number;
}): PillState {
  if (opts.nearBottom || opts.totalCount <= 0) {
    return { visible: false, newCount: 0, label: "" };
  }
  const newCount = Math.max(0, opts.totalCount - opts.seenCount);
  const label = newCount > 0 ? `${newCount} new · Jump to latest` : "Jump to latest";
  return { visible: true, newCount, label };
}
