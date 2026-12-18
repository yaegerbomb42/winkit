import { describe, expect, it } from "vitest";
import { decodeBoard, encodeBoard, loadTaste, saveTaste, toggleId, type MemoryStorage } from "./state";

function mem(): MemoryStorage {
  const bag = new Map<string, string>();
  return { getItem: (k) => bag.get(k) ?? null, setItem: (k, v) => { bag.set(k, v); } };
}

describe("taste state", () => {
  it("round-trips taste and ignores corrupt json", () => {
    const storage = mem();
    expect(loadTaste(storage).interests).toEqual([]);
    saveTaste(storage, { interests: ["space"], bookmarks: ["hn:1"], hidden: [], seen: { "hn:1": 1 } });
    expect(loadTaste(storage).bookmarks).toEqual(["hn:1"]);
    storage.setItem("pulse.taste.v1", "{");
    expect(loadTaste(storage).interests).toEqual([]);
  });

  it("toggles ids and shares a board token", () => {
    expect(toggleId(["a"], "b")).toEqual(["a", "b"]);
    expect(toggleId(["a", "b"], "a")).toEqual(["b"]);
    const token = encodeBoard({
      name: "Night desk",
      items: [{ id: "hn:1", title: "Hello", url: "https://example.com", source: "HN", summary: "", tags: ["tech"], publishedAt: 1 }],
    });
    const board = decodeBoard(token);
    expect(board?.name).toBe("Night desk");
    expect(board?.items[0].url).toBe("https://example.com");
    expect(decodeBoard("%%%")).toBeNull();
  });
});
