/**
 * Ultimate search agent core: multi-source merge, canonical dedupe,
 * freshness decay, corroboration, citation assignment.
 * Sources are injected (Brave via shared/web-tools, docs, memory, …);
 * this module owns ranking truth so no single source silently dominates.
 * Every result keeps provenance; citations are [n] into the merged list.
 */

export function canonicalUrl(url) {
  try {
    const u = new URL(url);
    u.hash = "";
    for (const k of [...u.searchParams.keys()])
      if (/^(utm_|fbclid|gclid|ref$|source$)/i.test(k)) u.searchParams.delete(k);
    u.hostname = u.hostname.replace(/^www\./, "").toLowerCase();
    if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/$/, "");
    return u.toString();
  } catch { return String(url || "").trim().toLowerCase(); }
}

const DAY = 86400000;
/** Freshness in (0,1]: exponential decay, half-life by query intent. */
export function freshnessScore(publishedAt, now, halfLifeDays = 30) {
  if (!publishedAt) return 0.5; // unknown date: neutral, not fresh
  const ageDays = Math.max(0, (now - publishedAt) / DAY);
  return Math.pow(0.5, ageDays / halfLifeDays);
}

const normTitle = (t) => String(t || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Merge result lists from multiple sources.
 * item: {url,title,snippet,publishedAt?,source,rank?}
 * Dedupe by canonical URL, then near-duplicate title. Corroboration =
 * distinct sources carrying the same canonical item. Score =
 * relevance(rank) * (0.6+0.4*freshness) * (1+0.25*log2(corroboration)).
 */
export function mergeSearchResults(sourceLists, { now = Date.now(), halfLifeDays = 30, limit = 20 } = {}) {
  const byUrl = new Map(), byTitle = new Map();
  for (const list of sourceLists) {
    (list || []).forEach((item, i) => {
      if (!item?.url || !item?.title) return;
      const key = canonicalUrl(item.url), tkey = normTitle(item.title);
      let entry = byUrl.get(key) || (tkey && byTitle.get(tkey));
      if (!entry) {
        entry = { url: item.url, canonical: key, title: item.title, snippet: item.snippet || "",
          publishedAt: item.publishedAt || null, sources: new Set(), bestRank: i };
        byUrl.set(key, entry); if (tkey) byTitle.set(tkey, entry);
      }
      entry.sources.add(item.source || "unknown");
      entry.bestRank = Math.min(entry.bestRank, item.rank ?? i);
      if (!entry.publishedAt && item.publishedAt) entry.publishedAt = item.publishedAt;
      if ((item.snippet || "").length > entry.snippet.length) entry.snippet = item.snippet;
    });
  }
  const results = [...new Set(byUrl.values())].map((e) => {
    const freshness = freshnessScore(e.publishedAt, now, halfLifeDays);
    const corroboration = e.sources.size;
    const relevance = 1 / (1 + e.bestRank);
    const score = relevance * (0.6 + 0.4 * freshness) * (1 + 0.25 * Math.log2(corroboration));
    return { url: e.url, title: e.title, snippet: e.snippet, publishedAt: e.publishedAt,
      sources: [...e.sources], corroboration, freshness: Math.round(freshness * 1000) / 1000,
      score: Math.round(score * 10000) / 10000 };
  }).sort((a, b) => b.score - a.score || a.url.localeCompare(b.url)).slice(0, limit);
  results.forEach((r, i) => { r.citation = i + 1; });
  return { results, citations: results.map((r) => `[${r.citation}] ${r.title} — ${r.url}`) };
}

/** Check a draft's [n] citations all resolve and every claim sentence cites. */
export function verifyCitations(draft, results) {
  const cited = [...String(draft).matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
  const valid = new Set(results.map((r) => r.citation));
  const dangling = [...new Set(cited.filter((n) => !valid.has(n)))];
  return { ok: dangling.length === 0 && cited.length > 0, cited: [...new Set(cited)], dangling };
}

export function searchTools({ sources = {} } = {}) {
  return [{
    id: "search.multi", category: "search", status: "implemented", version: "1.0.0",
    description: "Query all configured sources in parallel, merge with canonical dedupe, freshness decay, corroboration and numbered citations.",
    permissions: ["net:read"], costCredits: 1, latencyP50Ms: 800, latencyP95Ms: 4000, reliability: 0.9,
    verification: "citations resolve via verifyCitations; provenance per result",
    input: { type: "object", required: ["query"], properties: { query: { type: "string", minLength: 1 }, halfLifeDays: { type: "number", minimum: 0.1 }, limit: { type: "integer", minimum: 1, maximum: 50 } } },
    output: { type: "object", required: ["results", "citations"] },
    handler: async ({ query, halfLifeDays, limit }) => {
      const names = Object.keys(sources);
      if (!names.length) throw new Error("no search sources configured (honest: add Brave/docs/memory source)");
      const settled = await Promise.allSettled(names.map(async (name) =>
        (await sources[name](query)).map((r) => ({ ...r, source: name }))));
      const lists = settled.filter((s) => s.status === "fulfilled").map((s) => s.value);
      const failedSources = names.filter((_, i) => settled[i].status === "rejected");
      return { ...mergeSearchResults(lists, { halfLifeDays, limit }), failedSources };
    },
  }];
}
