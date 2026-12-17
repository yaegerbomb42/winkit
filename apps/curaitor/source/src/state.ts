import { emptyTaste, type FeedItem, type Taste } from "./rank";

const KEY = "pulse.taste.v1";

export type MemoryStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

export function loadTaste(storage: MemoryStorage): Taste {
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return emptyTaste();
    const parsed = JSON.parse(raw) as Partial<Taste>;
    return {
      interests: Array.isArray(parsed.interests) ? parsed.interests.map(String).slice(0, 24) : [],
      bookmarks: Array.isArray(parsed.bookmarks) ? parsed.bookmarks.map(String) : [],
      hidden: Array.isArray(parsed.hidden) ? parsed.hidden.map(String) : [],
      seen: parsed.seen && typeof parsed.seen === "object" ? (parsed.seen as Record<string, number>) : {},
    };
  } catch {
    return emptyTaste();
  }
}

export function saveTaste(storage: MemoryStorage, taste: Taste): void {
  storage.setItem(KEY, JSON.stringify(taste));
}

export function toggleId(list: string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

export type BoardPayload = {
  name: string;
  items: Pick<FeedItem, "id" | "title" | "url" | "source" | "summary" | "tags" | "publishedAt">[];
};

export function encodeBoard(board: BoardPayload): string {
  const json = JSON.stringify(board);
  const bytes = new TextEncoder().encode(json);
  let bin = "";
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function decodeBoard(token: string): BoardPayload | null {
  try {
    const pad = token.replace(/-/g, "+").replace(/_/g, "/");
    const b64 = pad + "===".slice((pad.length + 3) % 4);
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as BoardPayload;
    if (!parsed || !Array.isArray(parsed.items)) return null;
    return {
      name: String(parsed.name || "Shared board").slice(0, 80),
      items: parsed.items.filter((item) => item && item.id && item.url).slice(0, 40),
    };
  } catch {
    return null;
  }
}
