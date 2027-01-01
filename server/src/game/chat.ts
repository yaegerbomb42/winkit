import { CHAT, cleanChat, paced, type ChatLine, type Pace } from "@winkit/shared";

/** What people wrote in one room: the last lines for whoever comes later, and how fast each of them writes. */
export class Chat {
  lines: ChatLine[] = [];
  private pace = new Map<number, Pace>();
  /** The line to send to everybody. Null when nothing was left of it; "slow" when they write too fast. `now` in seconds. */
  say(id: number, name: string, text: unknown, now: number, team = false): ChatLine | "slow" | null {
    const clean = cleanChat(text); if (!clean) return null; const next = paced(this.pace.get(id), now); if (!next) return "slow";
    this.pace.set(id, next); if (team) return { id, name, text: clean, team }; // Nobody who comes later finds it
    const line = { id, name, text: clean }; this.lines = [...this.lines, line].slice(-CHAT.keep); return line;
  }
  forget(id: number): void { this.pace.delete(id); }
}
