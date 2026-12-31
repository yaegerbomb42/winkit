import { describe, expect, it, vi } from "vitest";
import { CHAT, cleanChat, paced, type Pace } from "@winkit/shared";
import { Chat } from "../../server/src/game/chat";
import { lineHtml } from "../../client/src/chat";

vi.hoisted(() => vi.stubGlobal("matchMedia", () => ({ matches: false })));

describe("what people write", () => {
  it.each([[5], [null], [{}], [""], ["   "], ["\u200b\u202e"]])("sends nothing for %j", (v) => { expect(cleanChat(v)).toBe(""); });
  it("cuts long lines and joins broken ones", () => { expect(cleanChat("x".repeat(5000))).toHaveLength(CHAT.length); expect(cleanChat(" a\n\n b\t c ")).toBe("a b c"); });
  it("puts stars over rude words, also spelled out", () => { expect(cleanChat("oh shit man")).toBe("oh **** man"); expect(cleanChat("s h i t")).toBe("***"); });
  it("shows markup as text", () => {
    const h = lineHtml({ id: 2, name: "<b>Al</b>", text: `<img src=x onerror="alert(1)">` }, 1); expect(h).not.toContain("<img"); expect(h).not.toContain("<b>Al"); expect(h).toContain("&#60;img");
  });
});
describe("how fast people write", () => {
  it("lets a burst through, then slows down, then recovers", () => {
    let p: Pace | undefined; for (let i = 0; i < CHAT.burst; i++) { const n = paced(p, 0); expect(n).not.toBeNull(); p = n!; }
    expect(paced(p, 0)).toBeNull(); expect(paced(p, CHAT.every)).not.toBeNull();
  });
  it("counts everybody for themselves, and keeps the last lines for whoever comes later", () => {
    const c = new Chat(); for (let i = 0; i < CHAT.burst; i++) expect(c.say(1, "A", `n${i}`, 0)).toMatchObject({ id: 1, name: "A" });
    expect(c.say(1, "A", "more", 0)).toBe("slow"); expect(c.say(2, "B", "hi", 0)).toMatchObject({ id: 2 }); expect(c.say(2, "B", "  ", 0)).toBeNull();
    for (let i = 0; i < 60; i++) c.say(1, "A", `later ${i}`, 100 + i * 5); expect(c.lines).toHaveLength(CHAT.keep); expect(c.lines.at(-1)!.text).toBe("later 59");
  });
});
