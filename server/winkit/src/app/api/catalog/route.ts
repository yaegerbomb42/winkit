import { getAggregatedCatalog } from "@/lib/catalog-cache";
import { mergeSearchResults, searchRegistry, seedOnlySnapshot } from "@/lib/catalog-aggregator";
import { matchesQuery, sortCatalogEntries, TRUST_TIERS, type CatalogSnapshot, type TrustTier } from "@/lib/catalog-schema";
import { sha256Hex } from "@/lib/catalog-security";

const CACHE_CONTROL = "public, max-age=60, stale-while-revalidate=300";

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
  let entries = snapshot.entries;
  if (trust && (TRUST_TIERS as readonly string[]).includes(trust)) entries = entries.filter((e) => e.trust === (trust as TrustTier));
  else if (entries.some((e) => e.trust === "blocked")) entries = entries.filter((e) => e.trust !== "blocked");
  if (kind) entries = entries.filter((e) => e.kind === kind);
  let searchIncomplete = false;
  if (q) {
    // The cached snapshot is normally the whole registry, but a live search pass guarantees
    // servers outside a truncated/partial slice are still findable. Offline it degrades to
    // filtering the cached index.
    const live = await searchRegistry(q);
    // A truncated/failed live search must not be served as a fresh complete
    // result set: the source header drops to offline-fallback below.
    searchIncomplete = live.status.status !== "ok";
    const extra = live.entries.filter((e) => (trust ? e.trust === trust : e.trust !== "blocked") && (!kind || e.kind === kind));
    const liveIds = new Set(extra.map((e) => e.id));
    entries = mergeSearchResults(entries, extra).filter((e) => matchesQuery(e, q) || liveIds.has(e.id));
  }
  const filtered = entries !== snapshot.entries;
  if (filtered) entries = sortCatalogEntries(entries);
  const etag = filtered ? 'W/"' + sha256Hex(snapshot.etag + "|" + trust + "|" + kind + "|" + q + "|" + entries.map((e) => e.id).join(",")).slice(0, 16) + '"' : snapshot.etag;
  const headers = { etag, "cache-control": CACHE_CONTROL, "x-winkit-catalog-source": fallback || searchIncomplete || snapshot.sources.some((s) => s.name === "mcp-registry" && s.status !== "ok") ? "offline-fallback" : "live" };
  if (etagMatches(req.headers.get("if-none-match"), etag)) return new Response(null, { status: 304, headers });
  return Response.json({ ...snapshot, etag, entries }, { headers });
}
