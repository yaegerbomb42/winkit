/**
 * Next.js cache boundary for the catalog. Kept apart from catalog-aggregator.ts so the pure
 * aggregation logic stays importable by the Node test runner (next/cache is bundler-only).
 */
import { cacheLife, cacheTag } from "next/cache";
import { aggregateCatalog, CATALOG_TAG, seedOnlySnapshot } from "./catalog-aggregator";
import type { CatalogSnapshot } from "./catalog-schema";

export { CATALOG_TAG };

export async function getAggregatedCatalog(): Promise<CatalogSnapshot> {
  "use cache";
  cacheTag(CATALOG_TAG);
  cacheLife({ stale: 300, revalidate: 900, expire: 86_400 });
  try {
    return await aggregateCatalog();
  } catch (e) {
    return seedOnlySnapshot((e as Error).message);
  }
}
