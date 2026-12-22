export declare const CONFORMANCE_TIERS: string[];
export declare const TIER_ADAPTER: Record<string, string | null>;
export declare function classifyCatalogProvider(provider: unknown): string;
export declare function adapterScorecard(catalog: unknown): {
  source: string; fetched: string | null; providers: number; models: number;
  tiers: Record<string, { providers: number; models: number; adapter: string | null }>;
  adapterCoveredProviders: number; unclaimedProviders: number;
  metadata: Record<string, number>; honestLabel: string;
};
export declare function formatScorecardMarkdown(card: ReturnType<typeof adapterScorecard>): string;
