import "./style.css";
import { loadFeed } from "./feeds";
import { rankFeed, searchFeed, type FeedItem, type Taste } from "./rank";
import { decodeBoard, encodeBoard, loadTaste, saveTaste, toggleId, type BoardPayload } from "./state";

const STARTER = ["tech", "code", "science", "design", "music", "film", "games", "food", "climate", "space"];
const app = document.querySelector<HTMLElement>("#app")!;
const storage = localStorage;

type Mp = {
  online: boolean;
  mode: string;
  code: string | null;
  isHost: boolean;
  inviteUrl: () => string;
  setState: (s: unknown) => boolean;
  send: (e: string, d: unknown) => boolean;
};

let taste = loadTaste(storage);
let items: FeedItem[] = [];
let query = "";
let status = "Loading public feeds…";
let live = false;
let boardName = "My board";
let mp: Mp | null = null;
let sharedBoard: BoardPayload | null = null;

function persist() { saveTaste(storage, taste); }

function visible(): FeedItem[] {
  const base = sharedBoard ? sharedBoard.items as FeedItem[] : items;
  return searchFeed(rankFeed(base, taste), query);
}

function el(html: string): HTMLElement {
  const t = document.createElement("template");
  t.innerHTML = html.trim();
  return t.content.firstElementChild as HTMLElement;
}

function render() {
  const onboarded = taste.interests.length > 0 || localStorage.getItem("pulse.onboarded") === "1";
  app.replaceChildren(el(`<div>
    <header>
      <div>
        <h1>Pulse <span>curates</span></h1>
        <p class="sub">${status}${mp?.code ? ` · room ${mp.code}` : mp ? " · solo" : ""}</p>
      </div>
      <div class="row">
        <button class="ghost" id="share" type="button">Copy board link</button>
        <button class="ghost" id="room" type="button">${mp?.online ? "Copy room invite" : "Start shared room"}</button>
      </div>
    </header>
    <main></main>
    <footer>No account. Bookmarks stay in this browser. Shared rooms use WonderMP when the VPS is reachable.</footer>
  </div>`));
  const main = app.querySelector("main")!;
  if (!onboarded) {
    main.append(el(`<section class="gate card"><h2>What should Pulse watch for?</h2><p>Pick a few interests. You can change them any time — nothing is uploaded until you share a board.</p><div class="interests" id="picks"></div><div class="row"><button class="solid" id="start" type="button">Start my feed</button><button class="ghost" id="skip" type="button">Skip with a mixed feed</button></div></section>`));
    const picks = main.querySelector("#picks")!;
    for (const name of STARTER) {
      const b = el(`<button class="chip" type="button">${name}</button>`) as HTMLButtonElement;
      b.setAttribute("aria-pressed", taste.interests.includes(name) ? "true" : "false");
      b.addEventListener("click", () => {
        taste.interests = toggleId(taste.interests, name);
        b.setAttribute("aria-pressed", taste.interests.includes(name) ? "true" : "false");
      });
      picks.append(b);
    }
    main.querySelector("#start")!.addEventListener("click", () => finishOnboarding(taste.interests.length ? taste.interests : ["tech", "science"]));
    main.querySelector("#skip")!.addEventListener("click", () => finishOnboarding(["tech", "science", "culture"]));
  } else {
    main.append(el(`<div class="row" style="margin:8px 0 12px"><input class="search" id="q" placeholder="Search this feed" value="" /><button class="ghost" id="refresh" type="button">Refresh</button></div>`));
    const input = main.querySelector<HTMLInputElement>("#q")!;
    input.value = query;
    input.addEventListener("input", () => { query = input.value; renderList(main); });
    main.querySelector("#refresh")!.addEventListener("click", () => { void refresh(); });
    const chips = el(`<div class="interests"></div>`);
    for (const name of STARTER) {
      const b = el(`<button class="chip" type="button">${name}</button>`) as HTMLButtonElement;
      b.setAttribute("aria-pressed", taste.interests.includes(name) ? "true" : "false");
      b.addEventListener("click", () => {
        taste.interests = toggleId(taste.interests, name);
        persist();
        render();
      });
      chips.append(b);
    }
    main.append(chips);
    renderList(main);
  }
  app.querySelector("#share")!.addEventListener("click", async () => {
    const saved = visible().filter((item) => taste.bookmarks.includes(item.id));
    const payload: BoardPayload = { name: boardName, items: (saved.length ? saved : visible().slice(0, 12)) };
    const url = new URL(location.href);
    url.searchParams.set("board", encodeBoard(payload));
    await navigator.clipboard.writeText(url.toString()).catch(() => {});
    status = saved.length ? "Board link copied (bookmarks)." : "Board link copied (top of this feed).";
    mp?.setState({ board: payload, at: Date.now() });
    render();
  });
  app.querySelector("#room")!.addEventListener("click", async () => {
    if (mp?.online && mp.code) {
      await navigator.clipboard.writeText(mp.inviteUrl()).catch(() => {});
      status = `Invite copied for room ${mp.code}.`;
      render();
      return;
    }
    await connectMp();
  });
}

function renderList(main: HTMLElement) {
  main.querySelector("#list")?.remove();
  const list = el(`<div id="list"></div>`);
  const rows = visible();
  if (!rows.length) list.append(el(`<p class="banner">Nothing matches. Clear search or pick another interest.</p>`));
  for (const item of rows) {
    const card = el(`<article class="card"><h2></h2><p></p><div class="meta"><span class="src"></span><span class="row"><button class="ghost save" type="button">Save</button><button class="ghost hide" type="button">Hide</button><a target="_blank" rel="noopener">Open</a></span></div></article>`);
    card.querySelector("h2")!.textContent = item.title;
    card.querySelector("p")!.textContent = item.summary || item.source;
    card.querySelector(".src")!.textContent = `${item.source}${taste.bookmarks.includes(item.id) ? " · saved" : ""}`;
    const link = card.querySelector("a")!;
    link.setAttribute("href", item.url);
    card.querySelector(".save")!.addEventListener("click", () => {
      taste.bookmarks = toggleId(taste.bookmarks, item.id);
      taste.seen[item.id] = Date.now();
      persist();
      publishBoard();
      render();
    });
    card.querySelector(".hide")!.addEventListener("click", () => {
      taste.hidden = toggleId(taste.hidden, item.id);
      persist();
      render();
    });
    card.addEventListener("click", (ev) => {
      if ((ev.target as HTMLElement).closest("button,a")) return;
      taste.seen[item.id] = Date.now();
      persist();
    });
    list.append(card);
  }
  main.append(list);
}

function publishBoard() {
  const saved = items.filter((item) => taste.bookmarks.includes(item.id));
  if (!saved.length || !mp?.online) return;
  mp.setState({ board: { name: boardName, items: saved }, at: Date.now() });
}

async function finishOnboarding(interests: string[]) {
  taste.interests = interests;
  localStorage.setItem("pulse.onboarded", "1");
  persist();
  render();
  await refresh();
}

async function refresh() {
  status = "Loading public feeds…";
  render();
  const result = await loadFeed(taste.interests);
  items = result.items;
  live = result.live;
  status = live ? `${items.length} stories ranked to your interests.` : "Live feeds unreachable — showing offline starters.";
  render();
}

type WonderJoin = (opts: Record<string, unknown>) => Promise<Mp>;

async function connectMp() {
  const WonderMP = (window as unknown as { WonderMP?: { join: WonderJoin } }).WonderMP;
  if (!WonderMP) { status = "Shared rooms unavailable in this page. Solo feed still works."; render(); return; }
  mp = await WonderMP.join({
    game: "curaitor",
    name: "Reader",
    maxPlayers: 8,
    onState: (state: { board?: BoardPayload }) => {
      if (state?.board?.items) {
        sharedBoard = state.board;
        boardName = state.board.name || boardName;
        status = `Viewing shared board “${boardName}”.`;
        render();
      }
    },
    onRoom: () => render(),
  });
  status = mp.online ? `Room ${mp.code} is live.` : "Offline — solo feed, room sync paused.";
  render();
}

const params = new URLSearchParams(location.search);
const token = params.get("board");
if (token) {
  const board = decodeBoard(token);
  if (board) {
    sharedBoard = board;
    boardName = board.name;
    localStorage.setItem("pulse.onboarded", "1");
    if (!taste.interests.length) taste.interests = ["tech"];
    status = `Opened shared board “${board.name}”.`;
  }
}
render();
if (localStorage.getItem("pulse.onboarded") === "1") void refresh();
if (params.get("room")) void connectMp();
