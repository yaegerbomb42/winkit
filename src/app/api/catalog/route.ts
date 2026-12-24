import { getAggregatedCatalog } from "@/lib/catalog-cache";
import { mergeSearchResults, searchRegistry, seedOnlySnapshot } from "@/lib/catalog-aggregator";
import { matchesQuery, sortCatalogEntries, TRUST_TIERS, type CatalogSnapshot, type TrustTier } from "@/lib/catalog-schema";
import { sha256Hex } from "@/lib/catalog-security";
import { clientIp } from "@/lib/server/http";

const CACHE_CONTROL = "public, max-age=60, stale-while-revalidate=300";
const CACHE_CONTROL_INCOMPLETE = "private, max-age=0, must-revalidate";
const MAX_QUERY_LENGTH = 200;
// Live search is unauthenticated: bound it per client bucket (clientIp is
// "direct" for everyone without a trusted proxy, i.e. a global bucket —
// still protective). Over-budget degrades honestly to the cached index.
const SEARCH_BUCKET_MAX = 30;
const SEARCH_BUCKET_WINDOW_MS = 60_000;
const searchBuckets = new Map<string, { at: number; count: number }>();
function searchBudgetOk(req: Request): boolean {
  const key = clientIp(req.headers);
  const now = Date.now();
  const bucket = searchBuckets.get(key);
  if (!bucket || now - bucket.at >= SEARCH_BUCKET_WINDOW_MS) {
    if (searchBuckets.size >= 1024) searchBuckets.clear();
    searchBuckets.set(key, { at: now, count: 1 });
    return true;
  }
  bucket.count++;
  return bucket.count <= SEARCH_BUCKET_MAX;
}

function etagMatches(header: string | null, etag: string): boolean {
  if (!header) return false;
  const strip = (v: string) => v.trim().replace(/^W\//, "");
  return header.split(",").some((h) => h.trim() === "*" || strip(h) === strip(etag));
}

export async function GET(req: Request) {
  let snapshot: CatalogSnapshot;
  let fallback = false;
  try {
    snapshot = await getAggregatedCatalog();
  } catch {
    snapshot = seedOnlySnapshot("aggregation failed");
    fallback = true;
  }
  const url = new URL(req.url);
  const trust = url.searchParams.get("trust");
  const kind = url.searchParams.get("kind");
  const q = url.searchParams.get("q") ?? "";
  if (q.length > MAX_QUERY_LENGTH) return Response.json({ error: "q too long" }, { status: 400 });
  let entries = snapshot.entries;
  if (trust && (TRUST_TIERS as readonly string[]).includes(trust)) entries = entries.filter((e) => e.trust === (trust as TrustTier));
  else if (entries.some((e) => e.trust === "blocked")) entries = entries.filter((e) => e.trust !== "blocked");
  if (kind) entries = entries.filter((e) => e.kind === kind);
  let searchIncomplete = false;
  let searchStatus: CatalogSnapshot["sources"][number] | null = null;
  if (q && !searchBudgetOk(req)) {
    searchIncomplete = true;
    searchStatus = { name: "mcp-registry-search", status: "error", count: 0, error: "live search rate limited; cached index only" };
    entries = entries.filter((e) => matchesQuery(e, q));
  } else if (q) {
    // The cached snapshot is normally the whole registry, but a live search pass guarantees
    // servers outside a truncated/partial slice are still findable. Offline it degrades to
    // filtering the cached index.
    const live = await searchRegistry(q);
    // A truncated/failed live search must not be served as a fresh complete
    // result set: the source header drops to offline-fallback below.
    searchIncomplete = live.status.status !== "ok";
    searchStatus = live.status;
    const extra = live.entries.filter((e) => (trust ? e.trust === trust : e.trust !== "blocked") && (!kind || e.kind === kind));
    const liveIds = new Set(extra.map((e) => e.id));
    entries = mergeSearchResults(entries, extra).filter((e) => matchesQuery(e, q) || liveIds.has(e.id));
  }
  const filtered = entries !== snapshot.entries;
  if (filtered) entries = sortCatalogEntries(entries);
  const etag = filtered ? 'W/"' + sha256Hex(snapshot.etag + "|" + trust + "|" + kind + "|" + q + "|" + entries.map((e) => e.id).join(",")).slice(0, 16) + '"' : snapshot.etag;
  const incomplete = fallback || searchIncomplete || snapshot.sources.some((s) => s.name === "mcp-registry" && s.status !== "ok");
  // A partial/fallback snapshot must not be shared-cached as fresh, and the
  // live-search status belongs in the body, not only in a header.
  const headers = { etag, "cache-control": incomplete ? CACHE_CONTROL_INCOMPLETE : CACHE_CONTROL, "x-winkit-catalog-source": incomplete ? "offline-fallback" : "live" };
  if (etagMatches(req.headers.get("if-none-match"), etag)) return new Response(null, { status: 304, headers });
  const sources = searchStatus ? [...snapshot.sources.filter((s) => s.name !== "mcp-registry-search"), searchStatus] : snapshot.sources;
  return Response.json({ ...snapshot, etag, entries, sources }, { headers });
}
