import { bindingPanel, boundKey, labelFor } from "./controls";
import "@fontsource/barlow-condensed/500.css"; import "@fontsource/barlow-condensed/600.css"; import "@fontsource/barlow-condensed/700.css"; import "@fontsource/barlow/400.css"; import "@fontsource/barlow/500.css";
import "./style.css"; import "./lobby.css"; import "./controls.css"; import "./victory.css"; import "./menu.css"; import "./hud.css"; import "./front.css";
import { ARMOR_MAX, BTN, CAUSE, FARWAKE_MATCH, cleanMode, LADDER, POWERS, POWER_COLOR, POWER_USES, REGION_NAMES, RULES, NAME_LENGTH, STREAKS, TIME_CHOICES, WEAPONS, WP, aloft, horizSpeed, powerTime, shownName, isPartyCode, type JoinOptions, type Phase, type ServerMessages, type SimState, type Zone, gunOf, perkGun } from "@winkit/shared";
import { BuildBar } from "./build-bar";
import type { Game } from "./game";
import { leaderboard } from "./leaderboard";
import { showLobbies } from "./lobbies";
import { GUIDE, choice, icon, wireGuide } from "./menu-html";
import { Compass } from "./compass";
import { Minimap } from "./minimap";
import { PLATES, glyph, keyed, plateFill, zoneLine } from "./hud-parts";
import { RidePanel } from "./ride-panel";
import { Party } from "./party";
import { portal } from "./portal";
import { SERVER_URL, type MatchState, type PlayerRow } from "./net";
import { Rewards, levelOf, type Medal } from "./rewards";
import { isTouch, saveSettings, settings, type Settings } from "./settings";
import { showVictory, type VictoryCard } from "./victory";
import { practiceKit } from "./practice";
import { openReport } from "./report-box";
import { standings } from "./standings";
import { cardLine } from "./class-html";
import { openClasses } from "./class-screen";
import { activeClass, loadClasses, saveClasses } from "./classes";
import { cardHtml, starsHtml } from "./season-html";
import { openSeason } from "./season-screen";
import { myPass } from "./season";
import { PilotHud } from "./pilot-hud";
import { streakArt } from "./streak-art";
import { StreakBoard } from "./streaks";
import { SquadHud } from "./squad-hud";
import { teamCard } from "./team-card";
import { MODES, teamsHtml, teamsUp } from "./team-look";
import { esc, ordinal } from "./text";

const el = <T extends HTMLElement = HTMLElement>(html: string): T => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstElementChild as T; };
const $ = <T extends HTMLElement = HTMLElement>(s: string, r: ParentNode = document) => r.querySelector<T>(s)!;
const time = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const CONTROLS: [string, string][] = [["W A S D", "move"], ["Mouse", "aim and fire"], ["Right mouse", "aim down sights"], ["Shift", "sprint"], ["Shift twice", "tactical sprint"], ["C", "crouch. While sprinting: slide, and again to get up at once"], ["Space", "jump, vault, climb. Again in the air against a wall: kick off it"], ["E", "pick up, open and close, get in"], ["Left / right click, or → / ←", "next / previous player while watching"], ["R", "reload"], ["I", "look your weapon over"], ["T or mouse wheel", "swap knife and gun"], ...POWERS.map((p, i): [string, string] => [`${p.key} or ${i + 1}`, p.name]), ["Q", "build. Then 1 to 7 or the wheel choose, click places, R turns"], ["B", "call in a kill streak reward"], ["H", "call in your class, once per match"], ["J", "in teams: buy your team back"], ["N", "throw a sticky camera"], ["K", "look through your camera. Fire blows it up"], ["Enter", "write to everybody in the match"], ["V", "talk, when set to push to talk"], ["Y or middle mouse", "point at something for your team. Twice: enemy"], ["M", "full map"], ["Tab", "scoreboard"], ["Esc", "menu"], ["Controller", "sticks move and look, RT fire, LT aim, A jump, B crouch, X reload, D-pad down pick up, D-pad up swap, D-pad left build (RB / LB choose, X turn, RT place), Start kill streak reward, D-pad right call in your class, Back scoreboard, RB / LB next / previous player while watching"]];
/** Lines in a player list, so 50 fit on a screen; fewer after a match, above the buttons. */
const MOST_ROWS = 14, END_ROWS = 7, END_TEAMS = 4;
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The way into the other game, a page of its own under /farwake/. Only in builds that carry it. */
const FARWAKE = import.meta.env.VITE_FARWAKE === "1" ? `<a class="farwake" href="${import.meta.env.BASE_URL}farwake/">Farwake survival</a>` : "";
export class UI {
  /** The friends I play with, over any number of matches. */
  readonly party = new Party();
  /** Draws what a change of the party changes on the start menu, while that is on screen; and goes into a match from there. */
  private onParty: (() => void) | null = null; private enter: ((fn: (o: JoinOptions) => Promise<void>) => void) | null = null; private squad!: SquadHud;
  private buildBar!: BuildBar; private map!: Minimap; private compass!: Compass; private plates: HTMLElement[] = []; private thumbs: HTMLElement[] = []; private readonly ride = new RidePanel(); private pinged = new Map<number, HTMLElement>(); private hits = new Map<number, { e: HTMLElement; sum: number; t: number }>(); private talkers = "";
  private screens = $("#screens"); private hudEl = $("#hud"); private game!: Game; private h: Record<string, HTMLElement> = {}; private cache = new Map<HTMLElement, string>(); private marks = new Map<number, HTMLElement>(); private pilotHud!: PilotHud; private hurtT = 0; private lobbyOpen = false; private endTitle = ""; private film: HTMLElement | null = null; private refresh: (() => void) | null = null;

  bind(game: Game) {
    this.game = game;
    const h = this.hudEl;
    h.innerHTML = `<div class="mk"></div><div class="pingmarks"></div><div class="cross"><i></i><i></i><i></i><i></i></div><div class="hitm"><i></i><i></i><i></i><i></i></div><canvas class="compass"></canvas>
      <div class="tally"><span class="teamsup" hidden>${glyph("teams")}<b></b></span><span class="a">${glyph("people")}<b></b></span><span class="b">${glyph("kills")}<b></b></span></div><div class="feed"></div>
      <canvas class="mini"></canvas><div class="matchline"><span class="time"></span><span class="zoneline"></span></div><div class="talkers"></div>
      <div class="corner bl"><div class="vital"><span class="hp"></span><div><span class="limp"></span>${PLATES}<div class="hpbar"><i></i></div></div></div></div>
      <div class="corner br"><div class="streaks"></div><div class="hand"><div class="powers">${POWERS.map((p, i) => `<div class="power"><div class="ring">${icon(i)}<em></em></div><kbd>${p.key}</kbd></div>`).join("")}</div><div class="gun"><div class="ammo"></div><p><span class="wn"></span><small class="other-gun"></small></p></div></div></div>
      <div class="alert"></div><div class="prompt" hidden></div><div class="fall" hidden>In the fallout. Move toward the green circle</div><div class="chain"><i></i></div><div class="picked"></div><div class="nums"></div>
      <div class="elim"></div><div class="medals"></div><div class="note"></div><div class="dead" hidden></div><div class="prot"></div><div class="count" hidden></div><div class="stats"></div><div class="watching" hidden><b></b><span></span></div><div class="board" hidden></div>`;
    for (const k of ["mk", "cross", "hitm", "compass", "tally", "teamsup", "matchline", "zoneline", "other-gun", "a", "time", "b", "feed", "vital", "hp", "limp", "powers", "wn", "alert", "prompt", "fall", "chain", "picked", "nums", "talkers", "pingmarks", "mini", "gun", "ammo", "elim", "medals", "note", "dead", "prot", "count", "stats", "watching", "board", "streaks"]) this.h[k] = $(`.${k}`, h);
    POWERS.forEach((_, i) => { const e = this.h.powers!.children[i] as HTMLElement; e.style.setProperty("--c", POWER_COLOR[i]!); });
    this.h.bar = $(".hpbar i", h); this.plates = [...h.querySelectorAll<HTMLElement>(".bl .plates u")]; this.map = new Minimap(this.h.mini as HTMLCanvasElement); this.compass = new Compass(this.h.compass as HTMLCanvasElement);
    if (isTouch) {
      const t = $("#touch"), b = (bit: number, label: string, css: string) => `<div data-b="${bit}" style="${css}">${label}</div>`;
      t.classList.toggle("left-hand", settings.leftHanded);
      t.innerHTML = `<div class="knob"></div><div class="touch-buttons">${b(BTN.fire, "FIRE", "right:26px;bottom:78px;width:84px;height:84px")}${b(BTN.ads, "AIM", "right:122px;bottom:120px")}${b(BTN.jump, "JUMP", "right:26px;bottom:176px")}${b(BTN.crouch, "DUCK", "right:122px;bottom:40px")}${b(BTN.reload, "LOAD", "right:200px;bottom:78px;width:52px;height:52px")}${b(BTN.use, "USE", "right:200px;bottom:140px;width:52px;height:52px")}${b(BTN.swap, "SWAP", "right:262px;bottom:78px;width:52px;height:52px")}${POWERS.map((_, i) => b([BTN.pounce, BTN.flash, BTN.mega, BTN.shield][i]!, icon(i), `right:${26 + i * 60}px;bottom:252px;width:52px;height:52px`)).join("")}<div data-s="1" role="button" hidden>STREAK</div><div data-k="1" role="button" hidden>CLASS</div><div data-j="1" role="button" hidden>BUY BACK</div><div data-p="1" role="button">PING</div><div data-m="1" role="button" aria-label="Map"></div><div data-l="throw" role="button" hidden>CAMERA</div><div data-l="look" role="button" hidden>LOOK</div><div data-w="-1" role="button" aria-label="Previous player">‹ PREVIOUS</div><div data-w="1" role="button" aria-label="Next player">NEXT ›</div></div>`;
    }
    if (isTouch) this.thumbs = [BTN.pounce, BTN.flash, BTN.mega, BTN.shield].map((b) => $(`#touch [data-b="${b}"]`));
    game.energy.mount(h); game.classCall.mount(h); game.gadgets.mount(h); this.pilotHud = new PilotHud(h); this.squad = new SquadHud($(".bl", h)); this.buildBar = new BuildBar(isTouch ? $("#touch") : h, isTouch);
    // What belongs together stands together, whoever draws it: the team over one's own health, and what the hands can do over the gun
    const br = $(".br", h); $(".hand", br).append(this.ride.root); for (const c of [".lethal", ".clscall"]) br.prepend($(c, h)); if (!isTouch) br.prepend($(".build", h)); $(".streaks", br).before($(".clscall", br)); $(".bl", h).append($(".vital", h));
    this.game.input.onLock = (on) => { if (!on) game.skipReplay(); if (on) this.close(); else if (game.net.connected && !this.endTitle && !this.film && !game.killcam.playing && !game.parade.playing && game.phase !== "ended") this.lobby(); $("#touch").hidden = !on || !isTouch; };
    this.game.input.onEscape = () => { if (game.killcam.playing) game.killcam.stop(); };
    const past = (): void => { if (game.parade.playing && game.parade.seconds > 1.5) game.parade.stop(); }; addEventListener("pointerdown", past);
    addEventListener("keydown", (e) => { if (e.code === "Space" || e.code === "Escape" || e.code === "Enter") past(); if (game.killcam.playing && !game.replaying && (e.code === "Space" || e.code === "Escape")) game.killcam.stop(); });
    this.party.onChange = () => this.onParty?.(); this.party.onLost = (why) => { if (this.onParty) $(".error", this.screens).textContent = why; };
    this.party.onGo = (m) => { const code = this.party.view?.code ?? ""; if (game.net.connected || !code) return; settings.mode = "teams"; this.showMenu(); this.enter?.((o) => game.net.join(m.match, { ...o, party: code, size: m.size, fill: m.fill })); };
    this.screens.addEventListener("click", (e) => { const t = (e.target as HTMLElement).closest<HTMLElement>("[data-team]"); if (t) { game.net.send("team", { team: Number(t.dataset.team) }); game.audio.play("ui", 0.5); } });
    this.screens.addEventListener("click", (e) => { const b = (e.target as HTMLElement).closest<HTMLElement>("[data-mute]"); if (!b) return; const id = Number(b.dataset.mute), m = game.voice.muted; if (m.has(id)) m.delete(id); else m.add(id); this.game.chat.redraw(); this.roster(); });
    $("#touch").addEventListener("pointerdown", () => game.pressSkip());
    game.input.onMenu = (act) => this.padMenu(act);
  }
  private set(e: HTMLElement, s: string, html = false) { if (this.cache.get(e) === s) return; this.cache.set(e, s); if (html) e.innerHTML = s; else e.textContent = s; }
  /** `talk` in the new panel is where the chat goes. */
  private show(node: HTMLElement) { this.onParty = this.enter = null; this.game.chat.dock(null); this.screens.replaceChildren(node); this.game.chat.dock(node.querySelector<HTMLElement>(".talk")); this.refresh = null; }
  private padMenu(act: "up" | "down" | "left" | "right" | "ok" | "back") {
    const root = this.screens; if (!root.childElementCount) return;
    const nodes = [...root.querySelectorAll<HTMLElement>("button, input, select")].filter((e) => !e.hidden && !(e as HTMLButtonElement).disabled);
    if (!nodes.length) return;
    const i = Math.max(0, nodes.indexOf(document.activeElement as HTMLElement));
    if (act === "ok") { (document.activeElement as HTMLElement | null)?.click?.(); return; }
    if (act === "back") { root.querySelector<HTMLElement>(".btn.go, .btn")?.focus(); return; }
    const n = act === "up" || act === "left" ? (i + nodes.length - 1) % nodes.length : (i + 1) % nodes.length; nodes[n]?.focus();
  }
  close() { this.game.chat.dock(null); this.screens.replaceChildren(); this.lobbyOpen = false; this.refresh = null; }
  loading(f: number) { $("#loading i").style.width = `${Math.round(f * 100)}%`; }
  ready() { const l = $("#loading"); l.style.opacity = "0"; setTimeout(() => l.remove(), 500); }
  fatal(msg: string) { $("#loading p").textContent = msg; $("#loading .bar").remove(); }

  // ---- Main menu

  /** Microphone switch, shown in lobbies and settings. */
  private voiceSwitch(): HTMLElement {
    const n = el(`<div class="vox"><div class="seg" role="group" aria-label="Voice chat">${([["off", "Voice off"], ["push", "Hold V to talk"], ["open", "Open mic"]] as const).filter(([v]) => !isTouch || v !== "push").map(([v, t]) => `<button data-v="${v}">${t}</button>`).join("")}</div><p></p></div>`);
    const sel = () => { const v = this.game.voice; for (const b of n.querySelectorAll<HTMLElement>("button")) b.setAttribute("aria-pressed", String(b.dataset.v === settings.voice)); $("p", n).textContent = v.problem || (settings.voice === "off" ? "Turn it on to talk and to hear others who have it on." : "Everyone hears you in the lobby. In a match, only people within 25 m do."); $("p", n).classList.toggle("bad", !!v.problem); };
    for (const b of n.querySelectorAll<HTMLElement>("button")) b.onclick = async () => { settings.voice = b.dataset.v as Settings["voice"]; saveSettings(); this.game.audio.unlock(); this.game.audio.play("ui", 0.5); this.game.voice.problem = ""; sel(); await this.game.voice.apply(); if (this.game.voice.problem) settings.voice = "off"; sel(); };
    sel(); return n;
  }
  private careerLine() { const c = this.game.rewards.career; if (!c.matches) return ""; const l = levelOf(c.xp); return `<div class="career"><b>Level ${l.level}</b><div class="lvl"><i style="width:${(l.into / l.need) * 100}%"></i></div><span>${c.kills} kills, ${c.wins} ${c.wins === 1 ? "win" : "wins"}, best run ${c.bestStreak}</span></div>`; }
  /** Straight into a match, as if the button on the menu was pressed. */
  playNow(): void { this.showMenu(); $(".play", this.screens).click(); }
  joinMatch(code: string): void { this.showMenu(); $<HTMLInputElement>(".code", this.screens).value = code; $<HTMLFormElement>(".joinf", this.screens).requestSubmit(); }
  showMenu(error = "") {
    this.hudEl.hidden = true; $("#touch").hidden = true; this.endTitle = ""; this.letterbox(null); this.lobbyOpen = false; this.game.menuGun = activeClass(loadClasses()).primary.weapon;
    const invite = location.hash.slice(1).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
    const n = el(`<main class="screen menu"><header class="topbar"><div class="name"><h1 class="word">Winkit</h1><p class="lede"></p></div>
      <nav class="tabs" aria-label="Screens"><span class="btn tab on" aria-current="page">Play</span><button class="btn tab season" hidden></button><button class="btn tab set">Settings</button><button class="btn tab bug">Report a bug</button></nav>
      <div class="who">${this.careerLine()}<label class="field"><span>Name</span><input type="text" maxlength="${NAME_LENGTH}" autocomplete="off" spellcheck="false" placeholder="Recruit"></label></div></header>
      <section class="deploy"><div class="seg modes" role="group" aria-label="Kind of match">${MODES.map((m) => `<button type="button" data-mode="${m.mode}">${m.name}<small>${m.about}</small></button>`).join("")}</div>
      ${FARWAKE}
      <div class="stack">${choice("play", "Play", "", "go")}<div class="row">${choice("create", "Private match")}${choice("joinb", "Join match")}</div>${choice("practice", "Practice", "Try every weapon, streak and vehicle")}<button class="btn card classcard">${cardLine(loadClasses())}</button>
      <form class="row joinf" hidden><input type="text" class="code" maxlength="6" autocomplete="off" aria-label="Match code" placeholder="CODE"><button class="btn fit">Join</button><button type="button" class="btn fit watch">Watch</button></form></div><p class="error" role="alert"></p><div class="live" hidden></div><a class="small" href="privacy.html" target="_blank" rel="noopener">Privacy</a></section></main>`);
    n.append(el(GUIDE)); wireGuide($(".arsenal", n));
    const name = $<HTMLInputElement>("input", n), code = $<HTMLInputElement>(".code", n), err = $(".error", n), form = $<HTMLFormElement>(".joinf", n); if (portal.name) { settings.name = portal.name; name.closest<HTMLElement>(".field")!.hidden = true; } name.value = settings.name; err.textContent = error;
    name.oninput = () => { settings.name = name.value; saveSettings(); }; name.onchange = () => { this.party.rename(settings.name); draw(); };
    const go = async (fn: (o: JoinOptions) => Promise<void>, spectate = false) => {
      this.game.audio.unlock(); const all = n.querySelectorAll<HTMLButtonElement>("button.btn"); all.forEach((b) => (b.disabled = true)); err.textContent = "Connecting…";
      try { this.game.begin(spectate); await fn({ name: settings.name, spectate, pass: myPass(), class: activeClass(loadClasses()), mode: settings.mode }); if (this.party.view) { this.party.ready(false); this.party.go(this.game.net.code); } }
      catch (e) { this.game.leave(); this.screens.querySelector(".error")!.textContent = e instanceof Error ? e.message : String(e); }
    };
    const { party } = this, play = $<HTMLButtonElement>(".play", n), words = $("span", play), tell = (t: string): void => { err.textContent = t; };
    /** With friends or without: what a server needs to put us on one side. */
    const sided = (o: JoinOptions): JoinOptions => (settings.mode === "teams" ? { ...o, fill: party.view?.fill ?? settings.teamFill, ...(party.view ? { party: party.view.code, size: party.size } : {}) } : o);
    const card = teamCard({ party, name: () => settings.name, fill: () => settings.teamFill, setFill: (on) => { settings.teamFill = on; saveSettings(); draw(); }, link: (c) => portal.invite(c) ?? `${location.origin}${location.pathname}#${c}`, error: tell, sound: () => { this.game.audio.unlock(); this.game.audio.play("ui", 0.5); } }); $(".modes", n).after(card.root);
    const draw = (): void => {
      const teams = settings.mode === "teams", h = teams ? party.hurdle : { kind: "none" as const }; for (const b of n.querySelectorAll<HTMLElement>("[data-mode]")) b.setAttribute("aria-pressed", String(b.dataset.mode === settings.mode)); card.root.hidden = !teams; if (teams) card.draw();
      $(".lede", n).textContent = settings.mode === "farwake" ? `A frozen dam, a hamlet and the woods between. Bots play until ${FARWAKE_MATCH.crowd} people are in.` : `${WEAPONS.length} weapons. Last ${teams ? "team" : "one"} standing wins.`; if (this.game.net.connected) return;
      this.set(words, h.kind === "follow" ? (h.ready ? "Ready<small>Waiting for your leader. Press to take it back</small>" : "I am ready<small>Your leader starts for everybody</small>") : h.kind === "wait" ? `Play<small>Waiting for ${esc(h.names.join(" and "))}</small>` : teams && party.size > 1 ? `Play<small>${party.size === 2 ? "Both" : `All ${party.size}`} of you go in together</small>` : "Play", true); play.disabled = h.kind === "wait"; $(".create", n).hidden = h.kind === "follow"; play.classList.toggle("set-off", h.kind === "follow" && h.ready);
    };
    for (const b of n.querySelectorAll<HTMLElement>("[data-mode]")) b.onclick = () => { settings.mode = cleanMode(b.dataset.mode); saveSettings(); this.game.audio.unlock(); this.game.audio.play("ui", 0.5); draw(); };
    const joinTeam = (c: string): void => { settings.mode = "teams"; saveSettings(); tell("Joining the team…"); draw(); party.join(c, settings.name).then(() => { tell(""); history.replaceState(null, "", location.pathname + location.search); form.hidden = true; $(".joinb", n).hidden = false; draw(); }, (e: unknown) => { tell(e instanceof Error ? e.message : String(e)); }); };
    play.onclick = () => { const h = settings.mode === "teams" ? party.hurdle : null; if (h?.kind === "follow") { this.game.audio.unlock(); this.game.audio.play("ui", 0.5); party.ready(!h.ready); } else void go((o) => this.game.net.quick(sided(o))); }; $(".create", n).onclick = () => void go((o) => this.game.net.create(sided(o))); $(".practice", n).onclick = () => void go((o) => this.game.net.practice(o));
    const openJoin = () => { form.hidden = false; $(".joinb", n).hidden = true; code.focus(); }; $(".joinb", n).onclick = openJoin;
    const join = (spec: boolean) => { const c = code.value.trim().toUpperCase(); if (isPartyCode(c)) { joinTeam(c); return; } if (c.length < 6) { err.textContent = "A match has six characters, a team five"; return; } void go((o) => this.game.net.join(c, sided(o)), spec); };
    form.onsubmit = (e) => { e.preventDefault(); join(false); }; $(".watch", n).onclick = () => join(true); $(".set", n).onclick = () => this.settings(() => this.showMenu()); $(".bug", n).onclick = () => this.report(() => this.showMenu());
    if (isPartyCode(invite)) joinTeam(invite); else if (invite) { code.value = invite; openJoin(); err.textContent = error || "You have been invited. Join when you are ready."; }
    this.show(n); this.onParty = draw; this.enter = (fn) => void go(fn); draw(); showLobbies($(".live", n), SERVER_URL, () => settings.mode); this.seasonCard($(".season", n)); $(".classcard", n).onclick = () => this.classes(() => this.showMenu());
    if (import.meta.env.VITE_PORTAL !== "crazygames") void import("./shop/menu").then((m) => m.offerSkins(n, this.game, (s) => this.show(s), () => this.showMenu())).catch(() => {}); // The menu works without it
  }
  /** Stays away until the server has answered, so nobody sees an empty season. */
  private seasonCard(b: HTMLElement): void {
    if (import.meta.env.VITE_PORTAL !== "crazygames" && SERVER_URL === location.origin)
      void import("./account").then(m => { if (b.isConnected) m.accountButton(b, this.game.rewards, n => this.show(n), () => this.showMenu()); }).catch(() => {});
    const s = this.game.season, draw = (): void => { if (s.profile) { b.innerHTML = cardHtml(s.profile, Date.now()); b.hidden = false; } };
    b.onclick = () => this.season(() => this.showMenu()); draw(); void s.load().then(draw);
  }
  private season(back: () => void): void { this.show(openSeason(this.game.season, () => this.game.net.send("look", {}), back)); }

  /** The server hears of a class only when the one they play is another. */
  private classes(back: () => void): void {
    let told = JSON.stringify(activeClass(loadClasses()));
    this.show(openClasses({ set: loadClasses(), pictures: this.game.view.portraits, back, keep: (s) => { const c = activeClass(s), now = JSON.stringify(c); if (now !== told) { told = now; this.game.net.send("class", c); } return saveClasses(s); } }));
  }

  // ---- Lobby, pause and settings share one place: the panel shown whenever the mouse is free

  enterMatch() { this.hudEl.hidden = false; this.h.feed!.replaceChildren(); this.lobby(); }
  lobby() {
    this.lobbyOpen = true; const g = this.game;
    const n = el(`<div class="screen dimmed"><div class="labels"></div><div class="panel"><div class="starts" role="timer" hidden><b></b><span>until the match starts</span></div><h2></h2><p class="sub"></p><div class="invite" hidden><strong></strong><button class="btn fit copy">Copy invite link</button></div><div class="matchset" hidden></div><div class="kit" hidden></div><div class="v"></div><div class="cols"><div class="teams"></div><div class="talk"></div></div><div class="stack"><div class="row main"></div><div class="row more">${choice("classcard", "Classes")}${choice("season", "Season")}${choice("set", "Settings")}${choice("bug", "Report a bug")}${choice("quit", "Leave")}</div></div></div></div>`);
    this.show(n); if (portal.voice) $(".v", n).replaceWith(this.voiceSwitch());
    $(".copy", n).onclick = async (e) => { const url = portal.invite(g.state?.code ?? "") ?? `${location.origin}${location.pathname}#${g.state?.code}`; try { await navigator.clipboard.writeText(url); (e.target as HTMLElement).textContent = "Copied"; } catch { prompt("Invite link", url); } };
    $(".quit", n).onclick = () => { history.replaceState(null, "", location.pathname); g.leave(); }; $(".set", n).onclick = () => this.settings(() => this.lobby()); $(".bug", n).onclick = () => this.report(() => this.lobby()); $(".season", n).onclick = () => this.season(() => this.lobby()); $(".classcard", n).onclick = () => this.classes(() => this.lobby());
    const main = $(".main", n); let shape = "";
    this.refresh = () => {
      const s = g.state; if (!s) { $("h2", n).textContent = "Joining"; return; }
      const host = s.host === g.me && s.isPrivate && !s.practice, waiting = s.phase === "waiting";
      const kit = $(".kit", n); kit.hidden = g.spectating || !(s.practice || waiting); if (!kit.hidden && !kit.firstChild) kit.append(practiceKit((give, i) => { g.net.send("practice", { give, i }); g.audio.unlock(); g.audio.play("ui", 0.5); }, !s.practice));
      $("h2", n).textContent = s.practice ? "Practice" : waiting ? (s.teams ? "Teams" : RULES.name) : g.outOfIt ? "Standings" : "Paused"; $(".invite", n).hidden = !s.isPrivate; $(".invite strong", n).textContent = s.code; if (s.isPrivate) history.replaceState(null, "", `#${s.code}`);
      const starter = s.players.get(String(s.host))?.name ?? "the host";
      $(".sub", n).textContent = g.spectating ? "You are watching this match" : s.practice ? "Take anything, then press Resume. Press Escape to come back here" : !waiting ? (s.phase === "live" && !g.alive ? "The match is still running. Watch it, and play in the next one" : "The match is still running") : s.phaseEnd ? `More players can still join. Bots fill the empty places` : s.isPrivate ? (host ? (s.teams ? "Share the code and pick your sides, then start" : "Share the code, then start when everyone is in") : `Waiting for ${starter} to start`) : "Waiting for more players";
      this.lobbyClock(g); n.classList.toggle("ranking", g.outOfIt); if (g.outOfIt) this.drawStandings($(".teams", n), s); else this.set($(".teams", n), s.teams ? this.sides(s.isPrivate && waiting && !g.spectating) : this.tables(), true);
      n.classList.toggle("lobbying", waiting); n.classList.toggle("practising", s.practice); n.classList.toggle("paused", !waiting && !s.practice && !g.outOfIt); this.drawSettings($(".matchset", n), s, host && waiting);
      const key = `${waiting && host}|${waiting}|${g.spectating}`; if (key !== shape) {
        shape = key; main.replaceChildren(); if (waiting && host) { const b = el(choice("start", "Start match", "", "go")); b.onclick = () => g.net.send("start", {}); main.append(b); }
        const r = el(choice("resume", g.spectating ? "Watch" : waiting && !s.practice ? "Warm up" : "Resume", "", waiting && host ? "" : "go")); r.onclick = () => { g.audio.unlock(); g.input.lock(); }; main.append(r);
      }
    };
    this.refresh();
  }
  roster() { this.refresh?.(); if (this.endTitle) this.drawEnd(); }
  private drawSettings(box: HTMLElement, s: NonNullable<Game["state"]>, edit: boolean) {
    box.hidden = s.phase !== "waiting"; if (box.hidden) return;
    const limit = s.timeLimit;
    if (!edit) { this.set(box, `<p class="rules">${RULES.name} · Last ${s.teams ? "team" : "one"} standing · ${time(limit)}</p>`, true); return; }
    const key = `${limit}|edit`; if (box.dataset.k === key && box.querySelector("button")) return; box.dataset.k = key; this.cache.delete(box);
    box.innerHTML = `<div class="picks" role="group" aria-label="Time limit">${TIME_CHOICES.map((n) => `<button data-t="${n}" aria-pressed="${n === limit}">${Math.floor(n / 60)} min</button>`).join("")}</div>`;
    for (const b of box.querySelectorAll<HTMLElement>("[data-t]")) b.onclick = () => { this.game.net.send("settings", { timeLimit: Number(b.dataset.t) }); this.game.audio.play("ui", 0.5); };
  }
  lobbyHud(on: boolean) { this.hudEl.hidden = on; }
  /** The minute before a match, counted down where everybody waiting looks. Called every frame, so it touches the page only when a second passes. */
  lobbyClock(g: Game): void {
    const e = this.screens.querySelector<HTMLElement>(".starts"); if (!e) return; const left = g.startsIn; if (e.hidden !== !left) e.hidden = !left;
    if (left) { this.set(e.firstElementChild as HTMLElement, time(left)); e.classList.toggle("soon", left <= 10); }
  }
  lobbyLabels(g: Game) {
    const box = this.screens.querySelector<HTMLElement>(".labels"); if (!box) return;
    if (!g.lobbyShowing()) { if (box.childElementCount) box.replaceChildren(); return; }
    const seen = new Set<number>();
    for (const m of g.lobby.marks) {
      const p = g.view.project(m.x, m.y, m.z); if (!p) continue; seen.add(m.id);
      let e = box.querySelector<HTMLElement>(`[data-id="${m.id}"]`);
      if (!e) { e = el(`<div class="tag" data-id="${m.id}"><b></b><small></small></div>`); box.append(e); }
      e.className = `tag${m.me ? " me" : ""}${m.host ? " host" : ""}`;
      const x = Math.max(52, Math.min(innerWidth - 52, p.x)), y = Math.max(36, Math.min(innerHeight - 12, p.y));
      e.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`;
      this.set(e.firstElementChild as HTMLElement, m.name); (e.firstElementChild as HTMLElement).style.color = g.friend(m.id) ? g.colorOf(m.id) : ""; this.set(e.lastElementChild as HTMLElement, `${m.host ? "Host · " : ""}${WEAPONS[m.weapon]?.name ?? ""}`); e.classList.toggle("talk", g.voice.speaking(m.id, performance.now()));
    }
    for (const e of [...box.children]) if (!seen.has(Number((e as HTMLElement).dataset.id))) e.remove();
  }
  phase(p: Phase) { this.refresh?.(); if (p === "countdown" && !this.game.input.captured) this.lobby(); }
  /** Redrawn as people fall, so the list stays where the reader scrolled it. */
  private drawStandings(box: HTMLElement, s: MatchState): void {
    if (s.teams) { const mine = this.game.row, up = teamsUp(s.players.values()); this.set(box, `<div class="sums"><p class="left"><b>${up}</b> ${up === 1 ? "team" : "teams"} left</p>${mine?.place ? `<p>Your team: <b>${ordinal(mine.place)}</b> place</p>` : mine && this.game.teamUp ? "<p>Your team fights on</p>" : ""}</div>${this.sides()}`, true); return; }
    const at = box.querySelector(".standing")?.scrollTop ?? 0; this.set(box, leaderboard(standings(s.players.values(), this.game.me), this.game.me, (id) => this.muteButton(id)), true);
    const list = $(".standing", box); if (list.scrollTop !== at) list.scrollTop = at;
  }
  /** Beside the name of every other person: it covers what they say and what they write. */
  private muteButton(id: number): string {
    const p = this.game.state?.players.get(String(id)); if (!p || p.bot) return ""; if (id === this.game.me) return p.voice ? " <small>voice on</small>" : "";
    return ` <button class="mute" data-mute="${id}">${this.game.voice.muted.has(id) ? "Unmute" : "Mute"}</button>`;
  }
  /** The same for teams. */
  private sides(choose = false, most?: number): string { const s = this.game.state; return s ? teamsHtml(s, { me: this.game.me, phase: s.phase, choose, ...(most ? { most } : {}), beside: (id) => this.muteButton(id) }) : ""; }
  private tables(most = MOST_ROWS): string {
    const s = this.game.state; if (!s) return ""; const br = s.phase !== "waiting", rank = (place: number) => place || (s.phase === "ended" ? 1.5 : 0.5), all = [...s.players.values()].sort((a, b) => (br ? rank(a.place) - rank(b.place) : 0) || b.kills - a.kills || a.deaths - b.deaths);
    const bots = all.filter((p) => p.bot).length; let spare = most - (all.length - bots); const shown = all.filter((p) => !p.bot || spare-- > 0); // Every person is listed; bots fill what is left
    return `<table><tr><th>Player</th><th>Weapon</th><th class="n">Kills</th><th class="n">${br ? "Place" : "Deaths"}</th></tr>${shown.map((p) => `<tr class="${p.id === this.game.me ? "me" : ""} ${p.connected ? "" : "off"}"><td>${p.id === s.champion ? `<i class="crown" title="Won the last match"></i>` : ""}${esc(p.name)}${p.bot ? ` <small class="bot">Bot</small>` : ""}${p.vote && s.phase === "ended" ? " ✓" : ""}${this.muteButton(p.id)}</td><td>${WEAPONS[p.weapon]?.name ?? ""}</td><td class="n">${p.kills}</td><td class="n">${br ? p.place || "" : p.deaths}</td></tr>`).join("")}</table>${bots ? `<p class="mix">${all.length - bots} ${all.length - bots === 1 ? "person" : "people"} and ${bots} ${bots === 1 ? "bot" : "bots"}${shown.length < all.length ? `. ${all.length - shown.length} more bots not listed` : ""}</p>` : ""}`;
  }
  /** Where the player is and what they play on, for a report. */
  about(): string { const g = this.game as Game | undefined; return `${g?.state ? `${g.phase}, ${g.state.players.size} players` : "menu"}, ${settings.preset} graphics, ${innerWidth}x${innerHeight}, ${navigator.userAgent}`; }
  private report(back: () => void): void { this.show(openReport(settings.name, this.about(), back)); }
  settings(back: () => void) {
    const n = el(`<div class="screen dimmed"><div class="panel"><h2>Settings</h2><p class="sub">Changes apply right away unless noted</p><div class="opts"></div><div class="keys">${CONTROLS.map(([k, v]) => `<span><b>${k}</b> ${v}</span>`).join("")}</div><button class="btn go">Done</button></div></div>`), o = $(".opts", n);
    const range = (label: string, k: "sensitivity" | "adsSensitivity" | "fov" | "volume" | "voiceVolume" | "motion", min: number, max: number, step: number, f: (v: number) => string) => { const r = el(`<label class="opt"><span>${label}</span><input type="range" min="${min}" max="${max}" step="${step}" value="${settings[k]}"><output>${f(settings[k])}</output></label>`); const i = $<HTMLInputElement>("input", r); i.oninput = () => { settings[k] = Number(i.value); $("output", r).textContent = f(settings[k]); if (k === "volume") this.game.audio.setVolume(settings.volume); saveSettings(); }; o.append(r); };
    const check = (label: string, k: "invertY" | "toggleAds" | "toggleCrouch" | "adaptive" | "showFps" | "radio" | "announcer" | "botTags" | "energy" | "lens" | "chat" | "soundCues" | "leftHanded") => { const r = el(`<label class="opt"><span>${label}</span><input type="checkbox" ${settings[k] ? "checked" : ""}><output></output></label>`); $<HTMLInputElement>("input", r).onchange = (e) => { settings[k] = (e.target as HTMLInputElement).checked; saveSettings(); if (k === "chat") this.game.chat.redraw(); if (k === "leftHanded") $("#touch").classList.toggle("left-hand", settings.leftHanded); }; o.append(r); };
    range("Look sensitivity", "sensitivity", 0.1, 4, 0.05, (v) => v.toFixed(2)); range("Aiming sensitivity", "adsSensitivity", 0.2, 2, 0.05, (v) => v.toFixed(2)); range("Field of view", "fov", 70, 110, 1, (v) => `${v}°`); range("Camera motion", "motion", 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`); range("Volume", "volume", 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`); if (portal.voice) range("Voice volume", "voiceVolume", 0, 1.5, 0.05, (v) => `${Math.round(v * 100)}%`); if (portal.voice) o.prepend(this.voiceSwitch());
    const q = el(`<label class="opt"><span>Graphics (reloads the page)</span><select>${["auto", "low", "medium", "high"].map((p) => `<option value="${p}" ${settings.preset === p ? "selected" : ""}>${p === "auto" ? `Automatic (${this.game.view.quality.preset})` : p[0]!.toUpperCase() + p.slice(1)}</option>`).join("")}</select><output></output></label>`); $<HTMLSelectElement>("select", q).onchange = (e) => { settings.preset = (e.target as HTMLSelectElement).value as Settings["preset"]; saveSettings(); location.reload(); }; o.append(q);
    check("Show directional footsteps and gunshots", "soundCues");
    if (isTouch) check("Left-handed touch controls", "leftHanded");
    const refresh = () => {
      const key = (k: string) => labelFor(boundKey(settings.bindings, k === "Space" ? k : "Key" + k));
      $(".keys", n).querySelectorAll("b").forEach((e, i) => {
        e.textContent = CONTROLS[i]![0].replace(/\b([A-Z]|Space)\b/g, key);
      });
    };
    refresh();
    o.append(bindingPanel(() => settings.bindings, keys => { settings.bindings = keys; saveSettings(); refresh(); }));
    check("Lower resolution to keep frame rate", "adaptive"); check("Invert vertical look", "invertY"); check("Toggle aim instead of hold", "toggleAds"); check("Toggle crouch instead of hold", "toggleCrouch"); check("Radio chatter in the background", "radio"); check("Announcer", "announcer"); check("Mark bots above their heads", "botTags"); check("Overdrive, dares and flying XP", "energy"); check("Camera effects: glare, adapting eyes, darker edges", "lens"); check("Text chat", "chat"); check("Show performance figures", "showFps");
    $(".btn", n).onclick = back; this.show(n);
  }

  // ---- Match end

  banner(small: string, big: string, secs: number) { const b = el(`<div class="banner"><span>${esc(small)}</span><b>${esc(big)}</b></div>`); $(".banner", this.hudEl)?.remove(); this.hudEl.append(b); b.animate([{ opacity: 0 }, { opacity: 1, offset: 0.1 }, { opacity: 1, offset: 0.85 }, { opacity: 0 }], secs * 1000).onfinish = () => b.remove(); }
  letterbox(c: { title: string; killer: string; victim: string; detail: string } | null) { this.film?.remove(); this.film = null; if (!c) return; this.film = el(`<div class="film"><h3>${c.title}</h3><p>${esc(c.killer)} eliminated ${esc(c.victim)}<small>${c.detail}</small></p></div>`); this.hudEl.append(this.film); }
  showEnd(title: string, awards: ServerMessages["end"]["awards"]) { this.endTitle = title; this.lobbyOpen = false; this.show(el(`<div class="screen dimmed end"><div class="panel"><header><h2></h2><p class="sub"></p></header><div class="pay"><div class="earned xp" hidden></div><div class="earned stars" hidden></div></div><div class="outcome"><div class="teams"></div><div class="awards" hidden></div><div class="talk"></div></div><div class="stack"><button class="btn go again">Rematch</button><button class="btn quit">Return to menu</button></div></div></div>`)); this.drawEnd();
    const n = this.screens.firstElementChild as HTMLElement, g = this.game; if (!g.spectating) this.earned($(".xp", n)); this.progress(); this.awards($(".awards", n), awards); $(".quit", n).onclick = () => { history.replaceState(null, "", location.pathname); g.leave(); }; $(".again", n).onclick = () => { g.net.send("rematch", { yes: !g.row?.vote }); g.audio.unlock(); g.input.lock(); };
    $(".again", n).hidden = g.spectating; }
  /** Stars for this match. They may arrive a moment after the end screen. */
  progress(): void { const box = $(".stars", this.screens) as HTMLElement | null, g = this.game.season.latest; if (!box || !g) return; box.innerHTML = starsHtml(g); box.hidden = !box.innerHTML; }
  /** Who was best at what, now that it is over. */
  private awards(box: HTMLElement, list: ServerMessages["end"]["awards"]): void {
    const rows = [...(this.game.state?.players.values() ?? [])]; box.replaceChildren(...list.flatMap((a) => { const p = rows.find((q) => q.id === a.id); return p ? [el(`<div class="${a.id === this.game.me ? "me" : ""}"><b>${esc(a.title)}</b><span>${esc(shownName(p))}</span><small>${esc(a.detail)}</small></div>`)] : []; })); box.hidden = !box.childElementCount;
  }
  private drawEnd() { const n = $(".end", this.screens), s = this.game.state; if (!n || !s) return; const here = [...s.players.values()].filter((p) => p.connected && !p.bot), v = here.filter((p) => p.vote).length; $("h2", n).textContent = this.endTitle; $(".sub", n).textContent = v ? `${v} of ${here.length} want a rematch. It starts when more than half agree.` : RULES.name; this.set($(".teams", n), s.teams ? this.sides(false, END_TEAMS) : this.tables(END_ROWS), true); $(".again", n).textContent = this.game.row?.vote ? "Waiting for the others" : "Rematch"; }
  private unveil: (() => void) | null = null;
  /** The card over the winner's walk; null takes it away. */
  /** The end is for everybody to see: a panel somebody had open makes way for it. */
  victory(c: VictoryCard | null): void { if (c) this.close(); this.unveil?.(); this.unveil = c && showVictory(document.body, c, (n, gain, rate) => this.game.audio.play(n, gain, rate)); }
  hideEnd() { this.victory(null); this.letterbox(null); if (this.endTitle) { this.endTitle = ""; this.close(); if (!this.game.input.captured) this.lobby(); } }

  // ---- HUD events

  private flash(e: HTMLElement, ms: number) { for (const a of e.getAnimations()) a.cancel(); e.animate([{ opacity: 1 }, { opacity: 1, offset: 0.7 }, { opacity: 0 }], { duration: ms, fill: "forwards" }); }
  notice(t: string) { this.h.note!.textContent = t; this.flash(this.h.note!, 1800); }
  streakReady(name: string, what: "streak" | "class" = "streak"): void { const own = what === "class", p = isTouch ? (own ? "Tap CLASS" : "Tap STREAK") : this.game.input.usingPad ? (own ? "Press D-pad right" : "Press Start") : own ? "Press H" : "Press B"; this.banner(`${p} to call it in`, name, 2.2); }
  streakCalled(by: string, name: string): void { const d = el(`<div><b>${esc(by)}</b><span>called in</span><b>${name}</b></div>`); this.h.feed!.append(d); while (this.h.feed!.childElementCount > 5) this.h.feed!.firstElementChild!.remove(); setTimeout(() => d.remove(), 5500); }
  hitmarker(head: boolean, kill: boolean) { const m = this.h.hitm!; m.className = `hitm${kill ? " kill" : ""}${head ? " head" : ""}`; this.flash(m, kill ? 420 : 200); if (kill || head) m.animate([{ scale: kill ? "1.7" : "1.35" }, { scale: "1" }], { duration: 130, easing: "ease-out" }); }
  /** A number that floats off whoever you hit. Rapid hits add up in place. */
  damage(id: number, x: number, y: number, dmg: number, head: boolean, kill: boolean) {
    const now = performance.now(); let q = this.hits.get(id); if (!q || now - q.t > 420) { q = { e: el(`<b></b>`), sum: 0, t: now }; this.h.nums!.append(q.e); this.hits.set(id, q); } q.sum += Math.round(dmg); q.t = now; const e = q.e; e.textContent = String(q.sum); e.className = kill ? "kill" : head ? "head" : ""; e.style.left = `${x + 34}px`; e.style.top = `${y - 16}px`; for (const a of e.getAnimations()) { a.onfinish = null; a.cancel(); }
    e.animate([{ transform: "scale(1.55)", opacity: 1 }, { transform: "scale(1)", offset: 0.12, opacity: 1 }, { transform: "translateY(-14px)", offset: 0.65, opacity: 1 }, { transform: "translateY(-38px)", opacity: 0 }], { duration: kill ? 1100 : 800, easing: "ease-out" }).onfinish = () => { e.remove(); if (this.hits.get(id)?.e === e) this.hits.delete(id); };
  }
  scorch(dmg: number) { this.hurtT = Math.min(0.8, this.hurtT + 0.15 + dmg / 60); }
  pickup(name: string, kind: string) { const e = el(`<div class="${kind}">+ ${name}</div>`); this.h.picked!.append(e); e.animate([{ opacity: 0, transform: "translateX(-12px)" }, { opacity: 1, transform: "none", offset: 0.12 }, { opacity: 1, offset: 0.7 }, { opacity: 0 }], 1500).onfinish = () => e.remove(); }
  used(i: number) { const elp = this.h.powers!.children[i] as HTMLElement | undefined; elp?.animate([{ transform: "scale(1.7)", filter: "brightness(1.8)" }, { transform: "scale(1)", filter: "none" }], { duration: 380, easing: "ease-out" }); const p = $("#power"); p.className = POWERS[i]!.id; p.style.setProperty("--c", POWER_COLOR[i]!); p.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 560, easing: "ease-out" }); }
  alert(t: string, near: boolean) { const a = this.h.alert!; a.textContent = t; a.classList.toggle("near", near); for (const q of a.getAnimations()) q.cancel(); a.animate([{ opacity: 0 }, { opacity: 1, offset: 0.04 }, { opacity: 1, offset: 0.85 }, { opacity: 0 }], { duration: 7000, fill: "forwards" }); }
  left(n: number, teams = false) { if (n === 2) this.banner(teams ? "Two teams left" : "Two left", "Final fight", 2); else if (n > 2) this.h.a!.animate([{ transform: "scale(1.5)" }, { transform: "scale(1)" }], 260); }
  zone(z: Zone | null) { if (!z) for (const a of this.h.alert?.getAnimations() ?? []) a.cancel(); }
  scope(on: boolean) { const s = $("#scope"); if (s.hidden === on) s.hidden = !on; }
  confetti() { if (calm) return; const box = el(`<div class="confetti"></div>`), hues = ["#f0c987", "#ff7a3a", "#86b6da", "#e8e3d6"]; for (let i = 0; i < 70; i++) { const c = el(`<i style="left:${Math.random() * 100}%;background:${hues[i % 4]};width:${5 + Math.random() * 6}px;height:${8 + Math.random() * 9}px"></i>`); box.append(c); c.animate([{ transform: "translateY(-6vh) rotate(0)" }, { transform: `translate(${(Math.random() - 0.5) * 24}vw, 108vh) rotate(${(Math.random() - 0.5) * 1800}deg)` }], { duration: 2200 + Math.random() * 2200, delay: Math.random() * 700, easing: "cubic-bezier(.2,.4,.7,1)", fill: "both" }); } document.body.append(box); setTimeout(() => box.remove(), 5400); }
  elimination(name: string, k: ServerMessages["kill"], xp: number, medals: Medal[], chain: number) {
    const edge = $("#power"), hot = medals.reduce((t, q) => Math.max(t, q.tier), 0); edge.className = hot >= 3 ? "hot" : "kill"; edge.animate([{ opacity: 0.55 + hot * 0.15 }, { opacity: 0 }], { duration: 380 + hot * 220, easing: "ease-out" });
    if (chain > 1) { const b = el(`<div class="multi c${Math.min(chain, 5)}">${["", "", "Double", "Triple", "Quad", "Rampage"][Math.min(chain, 5)]}${chain > 5 ? ` ×${chain}` : ""}</div>`); $(".multi", this.hudEl)?.remove(); this.hudEl.append(b); b.animate([{ opacity: 0, transform: "scale(2.4)" }, { opacity: 1, transform: "scale(1)", offset: 0.09 }, { transform: "scale(1.03)", opacity: 1, offset: 0.75 }, { opacity: 0, transform: "scale(.96)" }], { duration: 1500, easing: "cubic-bezier(.2,.9,.3,1)" }).onfinish = () => b.remove(); }
    const e = this.h.elim!, top = medals.reduce((t, q) => Math.max(t, q.tier), 0); e.innerHTML = `<b>+${xp}</b><span>${esc(name)}, ${k.distance} m</span>`; e.classList.toggle("head", k.region === 0);
    for (const a of e.getAnimations()) a.cancel(); e.animate([{ opacity: 0, scale: "1.35" }, { opacity: 1, scale: "1", offset: 0.06 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }], { duration: 2000, fill: "forwards", easing: "ease-out" });
    const box = this.h.medals!; box.replaceChildren(); medals.sort((a, b) => b.tier - a.tier).slice(0, 4).forEach((m, i) => { const n = el(`<div class="m${m.tier}">${m.name}</div>`); box.append(n); n.animate([{ opacity: 0, transform: "translateY(10px) scale(1.25)" }, { opacity: 1, transform: "none", offset: 0.09 }, { opacity: 1, offset: 0.82 }, { opacity: 0 }], { duration: 2100 + top * 250, delay: 90 + i * 110, fill: "both", easing: "cubic-bezier(.2,.9,.3,1)" }).onfinish = () => n.remove(); });
  }
  /** Counts the match's XP into the level bar. */
  private earned(box: HTMLElement) {
    const r = this.game.rewards.summary; if (r.to <= r.from) return; box.hidden = false; const l0 = levelOf(r.from);
    box.innerHTML = `<div class="xpl"><b>Level ${l0.level}</b><div class="lvl"><i></i></div><strong>+0</strong></div><p>${r.lines.filter(([, n]) => n > 0).map(([t, n]) => `${t} <b>+${n}</b>`).join("<span></span>")}</p>${r.medals.length ? `<p class="ms">${r.medals.map(([n, k]) => `<em>${n}${k > 1 ? ` ×${k}` : ""}</em>`).join("")}</p>` : ""}`;
    const t0 = performance.now() + 350, total = Math.min(2600, 900 + (r.to - r.from) * 0.8), bar = $(".lvl i", box), num = $("strong", box), lv = $("b", box); let level = l0.level, tick = 0; bar.style.width = `${(l0.into / l0.need) * 100}%`;
    const run = () => {
      if (!box.isConnected) return; const k = Math.max(0, Math.min(1, (performance.now() - t0) / total)), xp = r.from + (r.to - r.from) * (1 - (1 - k) ** 2.2), l = levelOf(xp); bar.style.width = `${(l.into / l.need) * 100}%`; num.textContent = `+${Math.round(xp - r.from)}`;
      if (k > 0 && k < 1 && ++tick % 4 === 0) this.game.audio.play("xp", 0.35, 0.8 + k * 0.7);
      if (l.level > level) { level = l.level; lv.textContent = `Level ${level}`; this.game.audio.play("levelUp", 0.6); box.animate([{ background: "rgb(240 201 135 / .4)" }, { background: "transparent" }], 900); }
      if (k < 1) requestAnimationFrame(run);
    }; requestAnimationFrame(run);
  }
  damageFrom(world: number, dmg: number, yaw: () => number) { this.hurtT = Math.min(1, this.hurtT + dmg / 45); const d = el(`<div class="dmg"></div>`); this.hudEl.append(d); const t0 = performance.now(), run = () => { const k = (performance.now() - t0) / 1100; if (k >= 1) { d.remove(); return; } d.style.transform = `rotate(${yaw() - world}rad)`; d.style.opacity = String(1 - k * k); requestAnimationFrame(run); }; run(); }
  private feed(d: HTMLElement): void { const f = this.h.feed!; f.append(d); while (f.childElementCount > 5) f.firstElementChild!.remove(); setTimeout(() => d.remove(), 5500); }
  /** A team has people back in the match. */
  backFeed(names: string[], mine: boolean): void { const d = el(`<div class="${mine ? "mine" : ""}"><b>${esc(names.join(", "))}</b> <em>${names.length > 1 ? "are" : "is"} back in the match</em></div>`); this.feed(d); }
  killfeed(a: PlayerRow | undefined, b: PlayerRow | undefined, k: ServerMessages["kill"], mine: boolean) { const n = (p?: PlayerRow) => `<b>${esc(p ? shownName(p) : "?")}</b>`; const d = el(k.weapon === CAUSE.blast ? `<div class="${mine ? "mine" : ""}">${n(b)}<span>was lost to the fallout</span></div>` : `<div class="${mine ? "mine" : ""}">${n(a)}<span>${StreakBoard.verb(k.weapon) ?? `${WEAPONS[k.weapon]?.verb ?? "shot"}`}</span>${n(b)}${k.region === 0 && k.weapon < 100 ? "<span>headshot</span>" : ""}</div>`); this.feed(d); }
  died(name: string, k: ServerMessages["kill"], out: boolean) { this.h.dead!.innerHTML = `${k.weapon === CAUSE.blast ? "The fallout got you" : k.weapon === CAUSE.bolt ? `Struck by ${esc(name)}'s lightning` : k.weapon === CAUSE.dog ? `${esc(name)}'s dog got you` : k.weapon === CAUSE.roadkill ? `Run over by ${esc(name)}` : k.weapon === CAUSE.sentry ? `${esc(name)}'s sentry gun got you` : k.weapon === CAUSE.drone ? `${esc(name)} flew a drone into you` : k.weapon === CAUSE.gunship ? `${esc(name)}'s gunship got you` : k.weapon === CAUSE.camera ? `${esc(name)} blew up a camera next to you` : k.weapon === CAUSE.fuel ? `${esc(name)} set off the fuel drum next to you` : `${esc(name)}, ${WEAPONS[k.weapon]?.name ?? ""}, ${k.distance} m, ${REGION_NAMES[k.region]}`}<b></b>`; this.diedAt = performance.now(); this.out = out ? k.left + 1 : 0; }
  private out = 0;
  private diedAt = 0;
  connection(t: string) { $(".net")?.remove(); if (t) { const n = el(`<div class="net" role="status"></div>`); n.textContent = t; document.body.append(n); } }
  overlay(blind: number, smoke: number, sim: SimState | null) { $("#blind").style.opacity = String(Math.min(0.55, blind * 0.9)); $("#smoke").style.opacity = String(smoke); const on = !sim ? "" : sim.shieldT > 0 ? "shield" : sim.megaT > 0 ? "mega" : sim.flashT > 0 ? "flash" : "", a = $("#aura"); if (a.className !== on) a.className = on; this.h.fall!.hidden = smoke < 0.5; this.hurtT = Math.max(0, this.hurtT - 0.02); $("#hurt").style.opacity = String(this.hurtT); }
  /** Standing in smoke, and poison in the blood; both 0 to 1. */
  fumes(fog: number, sick: number): void { $("#fog").style.opacity = String(fog * 0.94); $("#sick").style.opacity = String(sick * 0.85); }
  prompt(t: string) { const e = this.h.prompt; if (!e) return; e.hidden = !t; if (t) this.set(e, keyed(t), true); }

  /** The next reward in line, how far off the following one is, and clocks for whatever is running. */
  private drawStreaks(g: Game, sim: SimState): void {
    const b = g.streaks, next = LADDER.find((s) => s.kills > b.streak), ready = STREAKS[b.list[0] ?? -1], timers: [string, number][] = [["UAV", sim.uavT], ["Double Punch", sim.doubleT], ["Juggernaut", sim.juggT], ["Silenced by EMP", sim.jamT]];
    const run = timers.filter(([, t]) => t > 0).map(([n, t]) => `<em>${n} ${time(Math.ceil(t))}</em>`).join(""), more = b.list.length > 1 ? `<small>+${b.list.length - 1} more</small>` : "";
    this.set(this.h.streaks!, `${run}${ready ? `<div class="ready">${streakArt(ready.id)}<kbd>${isTouch ? "!" : "B"}</kbd><b>${ready.name}</b>${more}</div>` : ""}${next ? `<span class="next">${streakArt(next.id)}${next.name} in ${next.kills - b.streak} ${next.kills - b.streak === 1 ? "kill" : "kills"}</span>` : ""}`, true);
    if (isTouch) $("#touch [data-s]").hidden = !ready;
  }
  /** Markers of the team on the world: kept on the screen when they are just past its edge. */
  private drawPings(g: Game, film: boolean, now: number): void {
    const seen = new Set<number>(), c = g.view.camera.position; if (!film) for (const m of g.callouts.marks(now)) {
      const p = g.view.project(m.x, m.y + 0.3, m.z); if (!p) continue; seen.add(m.from); let e = this.pinged.get(m.from); if (!e) { e = el(`<div class="pingmark"><i></i><b></b><small></small></div>`); this.pinged.set(m.from, e); this.h.pingmarks!.append(e); }
      const x = Math.max(46, Math.min(innerWidth - 46, p.x)), y = Math.max(70, Math.min(innerHeight - 60, p.y)); e.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`; e.style.opacity = m.fade.toFixed(2); e.className = `pingmark k${m.kind}`; e.style.setProperty("--mate", g.state?.teams ? g.colorOf(m.from) : "#ffd24a");
      this.set(e.children[1] as HTMLElement, m.text); this.set(e.children[2] as HTMLElement, `${Math.round(Math.hypot(m.x - c.x, m.y - c.y, m.z - c.z))} m`);
    }
    for (const [id, e] of this.pinged) if (!seen.has(id)) { e.remove(); this.pinged.delete(id); }
  }
  /** Called every frame; touches the DOM only where a value changed. */
  hud(g: Game, ads: number) {
    const h = this.h, s = g.state, sim = g.predict.cur, on = g.alive && g.predict.active && !g.drop.onIsland; if (!s) return; const film = !!this.film, flying = on && g.calls.flying(sim);
    if (this.lobbyOpen && s.phaseEnd) this.refresh?.();
    for (const k of ["vital", "cross", "gun", "powers", "streaks"] as const) h[k]!.hidden = !on || film || (k !== "vital" && aloft(sim)) || (k !== "vital" && k !== "streaks" && flying); this.pilotHud.draw(flying && !film ? g.calls.gauges(sim) : null, g.input.usingPad); const away = film || s.phase === "ended"; h.mini!.hidden = h.compass!.hidden = away || g.drop.onIsland; h.matchline!.hidden = h.tally!.hidden = away; h.feed!.hidden = film; this.ride.draw(on && !film && !flying ? sim : null); h.gun!.hidden ||= !!sim.ride;
    const building = on && g.input.building, afoot = on && !film && !aloft(sim) && !sim.ride && !flying && (s.phase === "live" || s.phase === "waiting"); if (building) h.powers!.hidden = true; if (isTouch) $("#touch").classList.toggle("building", building);
    if (afoot) this.buildBar.draw(g.building, g.remote.serverTick(performance.now()), building, g.input.usingPad); else this.buildBar.hide();
    if (on) { const W = perkGun(gunOf(sim.weapon, sim.fit), sim.perks); this.drawStreaks(g, sim);
      this.set(h.hp!, String(Math.ceil(g.health))); h.bar!.style.width = `${Math.min(100, g.health)}%`; this.plates.forEach((e, i) => { const w = `${plateFill(g.health, i)}%`; if (e.style.width !== w) e.style.width = w; }); h.vital!.classList.toggle("heavy", g.health > ARMOR_MAX); h.vital!.classList.toggle("low", g.health <= 35); this.set(h.limp!, sim.leg > 0.2 ? (sim.legFloor > 0 ? "Leg badly hurt" : "Limping") : "");
      this.set(h.ammo!, sim.weapon === WP.knife ? "" : sim.reload > 0 ? "<small>Reloading</small>" : `${sim.ammo}<small> / ${W.magazine}</small>`, true); h.ammo!.classList.toggle("low", sim.weapon !== WP.knife && sim.ammo <= W.magazine * 0.25 && sim.reload <= 0); this.set(h.wn!, W.name); this.set(h["other-gun"]!, sim.holster >= 0 ? `${WEAPONS[sim.holster]?.name ?? ""}` : "");
      POWERS.forEach((p, i) => { // Only what you hold, or what is still running, is there at all
        const e = h.powers!.children[i] as HTMLElement, n = sim[POWER_USES[i]!], left = powerTime(sim, i), act = left > 0, ring = e.firstElementChild as HTMLElement, f = `${act ? Math.round((left / p.duration) * 100) : 100}%`; e.hidden = !n && !act; if (isTouch) this.thumbs[i]?.classList.toggle("none", e.hidden); if (e.hidden) return;
        e.classList.toggle("active", act); if (ring.dataset.p !== f) { ring.dataset.p = f; ring.style.setProperty("--p", f); } this.set($("em", e), act ? String(Math.ceil(left)) : n > 1 ? String(n) : ""); });
      const spread = Math.min(W.hipSpreadMax, W.hipSpreadFirst + W.hipSpreadStep * sim.burst) + W.moveSpread * Math.min(1, horizSpeed(sim) / 6) + (sim.grounded ? 0 : W.airSpread), px = (spread / ((g.view.camera.fov * Math.PI) / 360)) * (innerHeight / 2); h.cross!.style.setProperty("--g", `${(3 + px).toFixed(1)}px`); h.cross!.style.opacity = String(sim.weapon === WP.minigun && !sim.sprint ? 1 : sim.sprint || sim.weaponLock > 0.02 ? 0.25 : Math.max(0, 1 - ads * 2.2));
    }
    this.set(h.prot!, on && !aloft(sim) && g.protectedT > 0 && s.phase !== "countdown" ? "Spawn protection" : "");
    const mine = g.row, kills = mine?.kills ?? 0, up = [...s.players.values()].filter((p) => p.alive && p.connected).length; this.set(h.a!.lastElementChild as HTMLElement, String(up)); h.a!.title = `${up} left`; h.teamsup!.hidden = !s.teams || s.phase === "waiting"; if (!h.teamsup!.hidden) this.set(h.teamsup!.lastElementChild as HTMLElement, String(teamsUp(s.players.values()))); this.squad.draw(s, g.me, g.mates, !film && !g.drop.onIsland, g.purse, g.serverTick, g.input.usingPad); g.chat.label(); this.set(h.b!.lastElementChild as HTMLElement, String(kills)); this.set(h.zoneline!, zoneLine(g)); this.set(h.time!, s.phase === "live" ? time(g.clock) : s.phase === "waiting" ? (g.startsIn ? `Starts in ${time(g.startsIn)}` : "Warm-up") : "");
    const dead = !g.alive && !g.spectating && this.diedAt > 0 && (this.out > 0 || performance.now() - this.diedAt < 3600) && !film && s.phase !== "ended"; h.dead!.hidden = !dead; if (dead) this.set($("b", h.dead), this.out && s.teams ? (g.teamUp ? "Your team fights on" : mine?.place ? `Your team came ${ordinal(mine.place)}` : "") : this.out ? `${ordinal(this.out)} place` : `Back in ${Math.max(1, Math.ceil(3 - (performance.now() - this.diedAt) / 1000))}`); if (g.alive || s.phase === "waiting" || s.phase === "countdown") this.diedAt = this.out = 0;
    h.count!.hidden = s.phase !== "countdown"; if (s.phase === "countdown") this.set(h.count!, `${s.teams ? "Stay with your team" : "Everyone for themselves"}<b>${Math.max(1, Math.ceil(g.clock))}</b>`, true);
    const board = g.input.scoreboard && !film && s.phase !== "ended"; h.board!.hidden = !board; if (board) this.set(h.board!, `<div class="teams">${s.teams ? this.sides() : this.tables()}</div>`, true);
    const d = settings.showFps ? g.debug() : null; this.set(h.stats!, d ? `${d.fps} fps  ${d.rtt} ms  press ${d.answered} ms\n${d.draws} draws  ${Math.round(d.tris / 1000)}k tris\n${d.preset} ${Math.round(d.scale * 100)}%  ${d.corrections} fixes` : "");
    const watched = film || !g.input.captured ? "" : g.watching; h.watching!.hidden = !watched; if (watched) { this.set($("b", h.watching), `Watching ${watched}`); this.set($("span", h.watching), isTouch ? "" : g.input.usingPad ? "LB previous, RB next" : "Right click or ← previous, left click or → next"); }
    if (isTouch) { $("#touch").classList.toggle("watch", g.input.watching); $("#touch").classList.toggle("filming", film); }
    const seen = new Set<number>(); if (!film) for (const m of g.markers()) { seen.add(m.id); let e = this.marks.get(m.id); if (!e) { e = el(`<div class="mark"><span></span></div>`); this.marks.set(m.id, e); h.mk!.append(e); } const named = m.tag !== "bot"; e.className = `mark${named ? " friend" : ""}${m.tag !== "name" ? " bot" : ""}${m.talking ? " talk" : ""}`; e.style.transform = `translate(${m.x.toFixed(1)}px,${m.y.toFixed(1)}px)`; if (e.dataset.c !== m.color) { e.dataset.c = m.color; e.style.color = m.color; } this.set(e.firstElementChild as HTMLElement, named && (m.dist < 30 || m.talking || m.color || g.watchingOthers) ? (m.color && m.dist >= 30 ? `${m.name} ${Math.round(m.dist)} m` : m.name) : ""); }
    const left = g.rewards.chained > 0 ? g.rewards.chainLeft(performance.now()) / Rewards.window : 0; h.chain!.hidden = !on || film || left <= 0; if (left > 0) (h.chain!.firstElementChild as HTMLElement).style.transform = `scaleX(${left.toFixed(3)})`;
    if (!h.mini!.hidden) this.map.draw(g, g.input.map); const now = performance.now(); if (!h.compass!.hidden) this.compass.draw(g, now); this.drawPings(g, film, now); const who = [...s.players.values()].filter((p) => p.voice && g.voice.speaking(p.id, now)).map((p) => `<span>${esc(p.name)}</span>`).join(""); if (who !== this.talkers) { this.talkers = who; h.talkers!.innerHTML = who; }
    for (const [id, e] of this.marks) if (!seen.has(id)) { e.remove(); this.marks.delete(id); }
  }
}
