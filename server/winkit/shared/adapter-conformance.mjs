/**
 * Step 54 — provider adapter conformance scorecard (pure, no network).
 *
 * Winkit speaks four wire protocols (anthropic, openai-chat,
 * openai-responses, gemini-native); the models.dev catalog lists 330
 * providers. This module classifies every catalog provider by how it
 * would actually be reached, so coverage claims stay measured and
 * honest:
 *
 *   native-anthropic   catalog SDK is the Anthropic wire (@ai-sdk/anthropic)
 *   native-gemini      catalog SDK is Google native (@ai-sdk/google)
 *   openai-sdk         @ai-sdk/openai (chat/responses family)
 *   declared-compat    @ai-sdk/openai-compatible — provider declares an
 *                      OpenAI-compatible endpoint; our generic adapter
 *                      applies, but the provider itself is NOT live-tested
 *   specific-sdk       provider-specific SDK (Bedrock, Azure, Vertex,
 *                      GitLab, watsonx, ...): no conformance claim at all
 *                      until a fixture or live probe proves the wire
 *
 * "Fixture-tested adapter" (the contract suite in
 * tests/adapter-conformance.test.mjs) is never the same claim as
 * "live-verified provider". This scorecard only reports the former's
 * reach plus catalog metadata completeness (pricing/context/endpoint).
 *
 * Exists identically in apps/winkit/shared/ and server/winkit/shared/.
 */

export const CONFORMANCE_TIERS = [
  "native-anthropic",
  "native-gemini",
  "openai-sdk",
  "declared-compat",
  "specific-sdk",
];

const TIER_BY_NPM = {
  "@ai-sdk/anthropic": "native-anthropic",
  "@ai-sdk/google": "native-gemini",
  "@ai-sdk/openai": "openai-sdk",
  "@ai-sdk/openai-compatible": "declared-compat",
};

/** Which Winkit wire adapter a tier routes through (null = no claim). */
export const TIER_ADAPTER = {
  "native-anthropic": "anthropic",
  "native-gemini": "gemini-native",
  "openai-sdk": "openai-responses",
  "declared-compat": "openai-chat",
  "specific-sdk": null,
};

export function classifyCatalogProvider(provider) {
  const npm = typeof provider?.npm === "string" ? provider.npm : "";
  return TIER_BY_NPM[npm] ?? "specific-sdk";
}

const isFinitePrice = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;

/**
 * Scorecard over a parsed providers-catalog.json ({ providers: [...] }).
 * Counts are exact over the input; nothing is estimated.
 */
export function adapterScorecard(catalog) {
  const providers = Array.isArray(catalog?.providers) ? catalog.providers : [];
  const tiers = Object.fromEntries(
    CONFORMANCE_TIERS.map((t) => [t, { providers: 0, models: 0, adapter: TIER_ADAPTER[t] }]),
  );
  let models = 0;
  let modelsMissingPrice = 0;
  let modelsMissingContext = 0;
  let providersNoApi = 0;
  let providersNonHttpsApi = 0;
  let providersNoEnvKey = 0;
  let providersNoModels = 0;
  for (const p of providers) {
    const tier = tiers[classifyCatalogProvider(p)];
    const list = Array.isArray(p?.models) ? p.models : [];
    tier.providers += 1;
    tier.models += list.length;
    models += list.length;
    if (!list.length) providersNoModels += 1;
    if (!p?.api) providersNoApi += 1;
    else if (!String(p.api).startsWith("https://")) providersNonHttpsApi += 1;
    if (!Array.isArray(p?.env) || !p.env.length) providersNoEnvKey += 1;
    for (const m of list) {
      if (!isFinitePrice(m?.in) || !isFinitePrice(m?.out)) modelsMissingPrice += 1;
      if (!(typeof m?.ctx === "number" && m.ctx > 0)) modelsMissingContext += 1;
    }
  }
  const adapterCovered = CONFORMANCE_TIERS.filter((t) => TIER_ADAPTER[t])
    .reduce((n, t) => n + tiers[t].providers, 0);
  return {
    source: catalog?.source ?? "unknown",
    fetched: catalog?.fetched ?? null,
    providers: providers.length,
    models,
    tiers,
    adapterCoveredProviders: adapterCovered,
    unclaimedProviders: providers.length - adapterCovered,
    metadata: {
      modelsMissingPrice,
      modelsMissingContext,
      providersNoApi,
      providersNonHttpsApi,
      providersNoEnvKey,
      providersNoModels,
    },
    honestLabel:
      "Adapter coverage = a fixture-tested wire adapter exists for the tier. " +
      "It is not a live verification of any individual provider.",
  };
}

export function formatScorecardMarkdown(card) {
  const rows = CONFORMANCE_TIERS.map((t) => {
    const v = card.tiers[t];
    return `| ${t} | ${v.adapter ?? "— (no claim)"} | ${v.providers} | ${v.models} |`;
  }).join("\n");
  const m = card.metadata;
  return [
    `# Provider adapter conformance scorecard`,
    ``,
    `Catalog: ${card.source}, fetched ${card.fetched ?? "unknown"} — ` +
      `${card.providers} providers, ${card.models} models.`,
    ``,
    `| Tier | Wire adapter | Providers | Models |`,
    `|---|---|---:|---:|`,
    rows,
    ``,
    `Adapter-covered providers: ${card.adapterCoveredProviders}/${card.providers}; ` +
      `unclaimed (specific SDK): ${card.unclaimedProviders}.`,
    ``,
    `Metadata gaps (exact counts): models missing price ${m.modelsMissingPrice}, ` +
      `missing context ${m.modelsMissingContext}; providers without API endpoint ` +
      `${m.providersNoApi} (non-https ${m.providersNonHttpsApi}), without env key ` +
      `name ${m.providersNoEnvKey}, without models ${m.providersNoModels}.`,
    ``,
    card.honestLabel,
    ``,
  ].join("\n");
}
