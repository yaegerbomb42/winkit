export type FeedItem = {
  id: string;
  title: string;
  url: string;
  source: string;
  summary: string;
  tags: string[];
  publishedAt: number;
};

export type Taste = {
  interests: string[];
  bookmarks: string[];
  hidden: string[];
  seen: Record<string, number>;
};

export function emptyTaste(): Taste {
  return { interests: [], bookmarks: [], hidden: [], seen: {} };
}

function blob(item: FeedItem): string {
  return `${item.title} ${item.summary} ${item.tags.join(" ")} ${item.source}`.toLowerCase();
}

export function scoreItem(item: FeedItem, taste: Taste, now = Date.now()): number {
  const text = blob(item);
  let hits = 0;
  for (const interest of taste.interests) {
    const key = interest.trim().toLowerCase();
    if (key && text.includes(key)) hits += 1;
  }
  const ageHours = Math.max(0, (now - item.publishedAt) / 3_600_000);
  const recency = Math.max(0, 72 - ageHours) / 12;
  const book = taste.bookmarks.includes(item.id) ? 12 : 0;
  const seen = taste.seen[item.id] ? 4 : 0;
  return hits * 10 + recency + book - seen;
}

export function rankFeed(items: FeedItem[], taste: Taste, now = Date.now()): FeedItem[] {
  const hidden = new Set(taste.hidden);
  return items
    .filter((item) => item?.id && !hidden.has(item.id))
    .slice()
    .sort((a, b) => {
      const delta = scoreItem(b, taste, now) - scoreItem(a, taste, now);
      return delta !== 0 ? delta : b.publishedAt - a.publishedAt;
    });
}

export function searchFeed(items: FeedItem[], query: string): FeedItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  return items.filter((item) => blob(item).includes(q) || item.url.toLowerCase().includes(q));
}
