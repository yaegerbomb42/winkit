/**
 * Hosted routing (James live bug 2026-12-23): the dashboard is a static
 * export on winkit.live; there is no Next server behind /api/*. The daemon
 * is proxied same-origin under /winkit (assets/admin.js pattern), so hosted
 * API calls must be /winkit/api/*. Local dev (localhost) keeps /api/*,
 * served by the Next routes.
 */
export function isHosted(): boolean {
  if (typeof window === "undefined") return false;
  return !/^(localhost|127\.|\[::1\])/.test(window.location.hostname);
}

export function apiPath(path: string): string {
  if (!path.startsWith("/api/")) return path;
  return isHosted() ? "/winkit" + path : path;
}

/** Hosted daemon base (same-origin proxy); local pairing stays opt-in. */
export const HOSTED_DAEMON_BASE = "/winkit";
