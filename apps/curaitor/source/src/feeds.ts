import type { FeedItem } from "./rank";

const INTEREST_QUERIES: Record<string, string> = {
  tech: "technology",
  code: "programming",
  science: "science",
  design: "design",
  music: "music",
  film: "film",
  games: "games",
  food: "cooking",
  climate: "climate",
  space: "space",
};

export function queriesFor(interests: string[]): string[] {
  const out = interests.map((i) => INTEREST_QUERIES[i.toLowerCase()] || i).filter(Boolean);
  return out.length ? out.slice(0, 6) : ["technology", "science", "culture"];
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

type HnHit = { objectID?: string; title?: string; url?: string; story_text?: string; created_at_i?: number; points?: number };
type DevArticle = { id?: number; title?: string; url?: string; description?: string; published_at?: string; tag_list?: string[]; user?: { name?: string } };

export async function fetchHackerNews(query: string): Promise<FeedItem[]> {
  const data = await getJson(`https://hn.algolia.com/api/v1/search?tags=story&hitsPerPage=12&query=${encodeURIComponent(query)}`) as { hits?: HnHit[] };
  return (data.hits || []).flatMap((hit) => {
    if (!hit.objectID || !hit.title || !hit.url) return [];
    return [{
      id: `hn:${hit.objectID}`,
      title: hit.title,
      url: hit.url,
      source: "Hacker News",
      summary: (hit.story_text || `${hit.points ?? 0} points`).replace(/<[^>]+>/g, "").slice(0, 280),
      tags: [query],
      publishedAt: (hit.created_at_i || 0) * 1000,
    }];
  });
}

export async function fetchDevTo(query: string): Promise<FeedItem[]> {
  const data = await getJson(`https://dev.to/api/articles?per_page=8&tag=${encodeURIComponent(query)}`) as DevArticle[];
  if (!Array.isArray(data)) return [];
  return data.flatMap((article) => {
    if (!article.id || !article.title) return [];
    return [{
      id: `dev:${article.id}`,
      title: article.title,
      url: article.url || `https://dev.to/${article.id}`,
      source: article.user?.name ? `DEV · ${article.user.name}` : "DEV",
      summary: (article.description || "").slice(0, 280),
      tags: article.tag_list || [query],
      publishedAt: article.published_at ? Date.parse(article.published_at) : Date.now(),
    }];
  });
}

export async function fetchWikipedia(): Promise<FeedItem[]> {
  const d = new Date();
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  type WikiRow = { titles?: { normalized?: string; display?: string }; extract?: string; content_urls?: { desktop?: { page?: string } } };
  const data = await getJson(`https://en.wikipedia.org/api/rest_v1/feed/featured/${y}/${m}/${day}`) as {
    tfa?: WikiRow;
    mostread?: { articles?: WikiRow[] };
  };
  const rows = [data.tfa, ...(data.mostread?.articles || []).slice(0, 6)].filter(Boolean);
  return rows.flatMap((row, index) => {
    const title = row?.titles?.normalized || row?.titles?.display;
    const url = row?.content_urls?.desktop?.page;
    if (!title || !url) return [];
    return [{
      id: `wiki:${title}`,
      title,
      url,
      source: index === 0 ? "Wikipedia · featured" : "Wikipedia",
      summary: (row.extract || "").slice(0, 280),
      tags: ["knowledge"],
      publishedAt: Date.now() - index * 3_600_000,
    }];
  });
}

export function offlineSamples(interests: string[]): FeedItem[] {
  const now = Date.now();
  const seeds = [
    ["hn:offline-1", "How ranking a personal feed actually works", "https://en.wikipedia.org/wiki/Recommender_system", "Notes", "tech"],
    ["wiki:offline-2", "Public-domain knowledge still beats a blank page", "https://en.wikipedia.org/wiki/Wikipedia:Featured_articles", "Wikipedia", "knowledge"],
    ["dev:offline-3", "Ship a static curator with no account", "https://dev.to/t/webdev", "DEV", "code"],
  ] as const;
  return seeds.map(([id, title, url, source, tag], i) => ({
    id, title, url, source,
    summary: interests.length ? `Matched your starter interests: ${interests.join(", ")}.` : "Starter item while live feeds are unreachable.",
    tags: [tag, ...interests.slice(0, 2)],
    publishedAt: now - i * 3_600_000,
  }));
}

export async function loadFeed(interests: string[]): Promise<{ items: FeedItem[]; live: boolean; errors: string[] }> {
  const queries = queriesFor(interests);
  const errors: string[] = [];
  const batches = await Promise.all([
    ...queries.slice(0, 3).map((q) => fetchHackerNews(q).catch((e: Error) => { errors.push(e.message); return [] as FeedItem[]; })),
    fetchDevTo(queries[0] || "webdev").catch((e: Error) => { errors.push(e.message); return [] as FeedItem[]; }),
    fetchWikipedia().catch((e: Error) => { errors.push(e.message); return [] as FeedItem[]; }),
  ]);
  const seen = new Set<string>();
  const items: FeedItem[] = [];
  for (const batch of batches) {
    for (const item of batch) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
  }
  if (!items.length) return { items: offlineSamples(interests), live: false, errors };
  return { items, live: true, errors };
}
