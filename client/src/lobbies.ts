import type { LobbyInfo, Phase } from "@winkit/shared";

/* The live count on the start menu: how many people and how many bots are in each public match. */
const EVERY = 4000, TIMEOUT = 3500, MOST_ROWS = 6;
const STATES: Record<Phase, string> = { waiting: "Waiting", countdown: "Starting", live: "Playing", ended: "Finished" };

const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;
const people = (n: number) => many(n, "person", "people"), bots = (n: number) => many(n, "bot", "bots");
const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const isLobby = (v: unknown): v is LobbyInfo => {
  const l = (v ?? {}) as Partial<Record<keyof LobbyInfo, unknown>>;
  return typeof l.phase === "string" && Object.hasOwn(STATES, l.phase) && isCount(l.people) && isCount(l.bots);
};

/** What the server says about its public matches, or null when it says nothing usable, as an older one does. */
export function readStatus(body: unknown): LobbyInfo[] | null {
  const list = body && typeof body === "object" ? (body as { matches?: unknown }).matches : null;
  return Array.isArray(list) ? list.filter(isLobby) : null;
}
export function summarise(all: readonly LobbyInfo[]): string {
  if (!all.length) return "No public match is running. Press Play to start one.";
  const sum = (k: "people" | "bots") => all.reduce((n, l) => n + l[k], 0);
  return `${people(sum("people"))} and ${bots(sum("bots"))} in ${many(all.length, "public match", "public matches")}`;
}
export function describeLobby(l: LobbyInfo): { state: string; who: string } {
  return { state: STATES[l.phase], who: `${people(l.people)}, ${l.phase === "waiting" && !l.bots ? "bots join at the start" : bots(l.bots)}` };
}

/** Keeps `box` up to date for as long as it is on the page. Stays hidden while the server cannot be asked. */
export function showLobbies(box: HTMLElement, server: string): void {
  const draw = (all: LobbyInfo[] | null) => {
    box.hidden = !all; if (!all) return;
    const head = document.createElement("p"); head.textContent = summarise(all);
    const rows = all.slice(0, MOST_ROWS).map((l) => {
      const d = describeLobby(l), li = document.createElement("li"), b = document.createElement("b"); b.textContent = d.state; li.append(b, d.who); return li;
    });
    const list = document.createElement("ul"); list.append(...rows); box.replaceChildren(head, list);
  };
  const ask = async () => {
    if (!box.isConnected) return;
    if (!document.hidden) {
      try { const r = await fetch(`${server}/status`, { signal: AbortSignal.timeout(TIMEOUT) }); draw(r.ok ? readStatus(await r.json()) : null); }
      catch { draw(null); } // Unreachable: the menu works without it, and Play says what is wrong
    }
    setTimeout(() => void ask(), EVERY);
  };
  void ask();
}
