/**
 * Spend guards for POST /api/providers/probe-saved.
 *
 * Every probe is a model-list call plus up to maxModels one-token
 * completions billed to the user's own provider key. Duplicate ids in one
 * request, and concurrent identical requests (double-click, two tabs,
 * client retry), must not multiply that spend: a free-tier quota burned on
 * redundant pings is a 429 on the user's actual first task.
 */

/** Unique non-empty ids in first-seen order; the cap counts unique ids. */
export function dedupeProbeIds(ids: string[], cap = 20): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= cap) break;
  }
  return out;
}

/**
 * Bounded ping count. A non-finite value must fall back to the default:
 * Math.min(40, NaN) is NaN, and slice(0, NaN) probes zero models, which
 * read back as a false "no models found" for a working provider.
 */
export function normalizeMaxModels(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return 8;
  return Math.max(1, Math.min(40, Math.floor(v)));
}

const inflight = new Map<string, Promise<unknown>>();
/** Past this many distinct concurrent probes, run uncoalesced rather than grow unbounded. */
const MAX_INFLIGHT = 512;

/**
 * Share one in-flight probe among concurrent identical callers. The key
 * must identify everything the result depends on (owner, profile, profile
 * updatedAt — secret rotation bumps it, so a rotated key never receives a
 * pre-rotation result — and probe options). Settled entries evict, so a
 * later explicit refresh always re-probes; rejections reach every waiter
 * and also evict, so a retry is never stuck on a cached failure.
 */
export function coalesceProbe<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = inflight.get(key);
  if (existing) return existing as Promise<T>;
  const p = (async () => fn())();
  if (inflight.size < MAX_INFLIGHT) {
    inflight.set(key, p);
    const evict = () => {
      if (inflight.get(key) === p) inflight.delete(key);
    };
    p.then(evict, evict);
  }
  return p;
}
