import { describe, expect, it } from "vitest";
import { emptyTaste, rankFeed, scoreItem, searchFeed, type FeedItem } from "./rank";

const now = 1_700_000_000_000;
const items: FeedItem[] = [
  { id: "a", title: "Rust compiler notes", url: "https://example.com/a", source: "HN", summary: "borrow checker", tags: ["code"], publishedAt: now - 3_600_000 },
  { id: "b", title: "Sourdough schedule", url: "https://example.com/b", source: "DEV", summary: "bread", tags: ["food"], publishedAt: now },
  { id: "c", title: "Hidden launch", url: "https://example.com/c", source: "HN", summary: "secret", tags: ["tech"], publishedAt: now },
];

describe("rankFeed", () => {
  it("puts interest matches above recency-only items", () => {
    const taste = { ...emptyTaste(), interests: ["rust"] };
    const ranked = rankFeed(items, taste, now);
    expect(ranked[0].id).toBe("a");
  });

  it("boosts bookmarks and drops hidden ids", () => {
    const taste = { ...emptyTaste(), bookmarks: ["b"], hidden: ["c"] };
    const ranked = rankFeed(items, taste, now);
    expect(ranked.map((i) => i.id)).toEqual(["b", "a"]);
    expect(scoreItem(items[1], taste, now)).toBeGreaterThan(scoreItem(items[0], taste, now));
  });

  it("searches title, summary, and url", () => {
    expect(searchFeed(items, "sourdough").map((i) => i.id)).toEqual(["b"]);
    expect(searchFeed(items, "example.com/a").map((i) => i.id)).toEqual(["a"]);
    expect(searchFeed(items, "  ")).toHaveLength(3);
  });
});
