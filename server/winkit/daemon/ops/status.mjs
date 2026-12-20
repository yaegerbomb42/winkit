// Status aggregation for status.html: honest component states, no fake uptime.
export function summarizeStatus(checks = []) {
  const norm = checks.map((c) => ({
    name: String(c.name || "component"),
    state: ["operational", "degraded", "down", "unknown"].includes(c.state) ? c.state : "unknown",
    detail: String(c.detail || "").slice(0, 200),
  }));
  const overall = norm.some((c) => c.state === "down") ? "down"
    : norm.some((c) => c.state === "degraded" || c.state === "unknown") ? "degraded" : "operational";
  return { overall, components: norm, at: new Date().toISOString() };
}
export async function probe(name, url, fetchFn = fetch, timeoutMs = 5000) {
  try {
    const r = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) });
    // Status alone judges the probe; cancel the unread body so the
    // connection is released now, not at timeout/GC. Best-effort: an
    // already-errored stream needs no cancel, verdict stands either way.
    if (r.body) await r.body.cancel().then(() => true, () => false);
    return { name, state: r.ok ? "operational" : "degraded", detail: `HTTP ${r.status}` };
  } catch { return { name, state: "down", detail: "unreachable" }; }
}
