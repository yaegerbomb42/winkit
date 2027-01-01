import { RULES, cleanMode, headcount, type LobbyInfo, type Mode, type Phase } from "@winkit/shared";
import { MODES } from "./team-look";

/* The live count on the start menu: when the next match starts, and how many people and bots are in each public one. */
const EVERY = 4000, TICK = 250, DRIFT = 1500, TIMEOUT = 3500, MOST_ROWS = 6;
const STATES: Record<Phase, string> = { waiting: "Waiting", countdown: "Starting", live: "Playing", ended: "Finished" };

const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;
const people = (n: number) => many(n, "person", "people"), bots = (n: number) => many(n, "bot", "bots");
const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const isLobby = (v: unknown): v is LobbyInfo => {
  const l = (v ?? {}) as Partial<Record<keyof LobbyInfo, unknown>>;
  return typeof l.phase === "string" && Object.hasOwn(STATES, l.phase) && isCount(l.people) && isCount(l.bots) && isCount(l.startsIn);
};

/** What the server says about its public matches, or null when it says nothing usable, as an older one does. */
export function readStatus(body: unknown): LobbyInfo[] | null {
  const list = body && typeof body === "object" ? (body as { matches?: unknown }).matches : null;
  return Array.isArray(list) ? list.filter(isLobby).map((l) => ({ ...l, mode: cleanMode(l.mode) })) : null;
}
export function summarise(all: readonly LobbyInfo[]): string {
  if (!all.length) return "No public match is running. Press Play to start one.";
  const sum = (k: "people" | "bots") => all.reduce((n, l) => n + l[k], 0);
  return `${people(sum("people"))} and ${bots(sum("bots"))} in ${many(all.length, "public match", "public matches")}`;
}
export const clock = (s: number): string => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
/** The match somebody pressing Play now would be in time for, or null when none is counting down. */
export function nextStart(all: readonly LobbyInfo[]): number | null {
  const open = all.filter((l) => l.startsIn > 0 && (l.phase === "waiting" || l.phase === "countdown")).map((l) => l.startsIn);
  return open.length ? Math.min(...open) : null;
}
export function describeLobby(l: LobbyInfo): { state: string; who: string } {
  return { state: `${MODES.find((m) => m.mode === l.mode)!.name}, ${STATES[l.phase].toLowerCase()}`, who: `${people(l.people)}, ${l.phase === "waiting" && l.people < headcount(l.mode, l.people) && !l.bots ? "bots join at the start" : l.bots ? bots(l.bots) : "no bots"}` };
}

/** Keeps `box` up to date for as long as it is on the page. Stays hidden while the server cannot be asked. */
export function showLobbies(box: HTMLElement, server: string, mode: () => Mode): void {
  let startAt: number | null = null;
  const next = document.createElement("p"), digits = document.createElement("b"), words = document.createElement("span"); next.className = "next"; next.setAttribute("role", "timer"); next.append(digits, words);
  /** Between two answers the clock runs on by itself. */
  const count = (): void => {
    const left = startAt === null ? 0 : Math.ceil((startAt - Date.now()) / 1000);
    digits.textContent = clock(left > 0 ? left : RULES.wait + RULES.countdown); words.textContent = left > 0 ? "until the next match starts" : "from pressing Play to the next match";
  };
  const draw = (all: LobbyInfo[] | null): void => {
    box.hidden = !all; if (!all) return;
    const s = nextStart(all.filter((l) => l.mode === mode())), at = s === null ? null : Date.now() + s * 1000; if (at === null || startAt === null || Math.abs(at - startAt) > DRIFT) startAt = at;
    const head = document.createElement("p"); head.textContent = summarise(all);
    const rows = all.slice(0, MOST_ROWS).map((l) => {
      const d = describeLobby(l), li = document.createElement("li"), b = document.createElement("b"); b.textContent = d.state; li.append(b, d.who); return li;
    });
    const list = document.createElement("ul"); list.append(...rows); count(); box.replaceChildren(next, head, list);
  };
  const timer = setInterval(() => { if (box.isConnected) count(); else clearInterval(timer); }, TICK);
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
