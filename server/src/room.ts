import { draining } from "./release";
import { randomInt } from "node:crypto";
import { Room, ServerError, type Client } from "@colyseus/core";
import { MapSchema, schema, t, type SchemaType } from "@colyseus/schema";
import {
  MAP_IDS, MAX_PLAYERS, cleanMode, headcount, mapById, mapIdOf, mayOpen, MSG, NET, PROTOCOL_VERSION, WorldPhysics, cleanName, isPass, packLook, readCommand, PingGate, readPing,
  type ClientMessages, type JoinOptions, type LobbyInfo, type MapId, type MatchFacts, type Mode, type ServerMessages,
} from "@winkit/shared";
import { logFault } from "./faults";
import { WARMUP, mayAsk } from "./game/warmup";
import { practice } from "./game/practice";
import { Crew } from "./game/crew";
import { Chat } from "./game/chat";
import { Match } from "./game/match";
import { Nav } from "./game/nav";
import { keyOf, openStore, type Store } from "./season/store";
import { buildRules } from "./rules";
import { ticker, traffic } from "./ticker";

export const PlayerInfo = schema({
  id: t.uint8(), name: t.string(), weapon: t.uint8(), kills: t.uint16(), deaths: t.uint16(),
  alive: t.boolean(), connected: t.boolean(), vote: t.boolean(), place: t.uint8(), voice: t.boolean(), bot: t.boolean(), look: t.uint32(), wins: t.uint16(), /** Whose side they are on; 0 in a match without teams. */ team: t.uint8(),
}, "PlayerInfo");
export type PlayerInfo = SchemaType<typeof PlayerInfo>;
export const RoomState = schema({
  phase: t.string(), phaseEnd: t.uint32(),
  host: t.uint8(), code: t.string(), isPrivate: t.boolean(), timeLimit: t.uint16(), players: t.map(PlayerInfo), practice: t.boolean(), teams: t.boolean(), /** Which map it is on. */ map: t.string(),
  /** The weather, and who won the match before. */
  sky: t.uint8(), champion: t.uint8(),
}, "RoomState");
export type RoomState = SchemaType<typeof RoomState>;

/** Static collision is immutable, so one copy of each map serves every room on it. */
const worlds = new Map<MapId, { phys: WorldPhysics; /** Ways through it, remembered once found. */ nav: Nav }>();
const placeOf = (id: MapId): { phys: WorldPhysics; nav: Nav } => { const had = worlds.get(id); if (had) return had; const phys = new WorldPhysics(mapById(id)), made = { phys, nav: new Nav(phys) }; worlds.set(id, made); return made; };
/** Gets the slow part over with before anybody plays. Needs the physics engine. */
export const prepareWorld = (): void => { for (const id of MAP_IDS) placeOf(id).nav.survey(); };
/** Season progress. In memory until the server says where to keep it. */
let store: Store | null = null;
export const useStore = (s: Store): void => { store = s; };
const saved = (): Store => (store ??= openStore(null));
/** Progress is never worth a match: when it cannot be read or saved, the log says so and everybody plays on. */
const attempt = <T>(what: string, job: () => T): T | null => { try { return job(); } catch (e) { logFault(what, e); return null; } };
const SEEDS = 2 ** 32;
/** Matches take turns with what is not done every tick. */
const TURNS = 6;
let opened = 0;
/** Every public match running here, for the count on the start menu. */
const lobbies = new Set<MatchRoom>();
export const publicMatches = (): LobbyInfo[] => [...lobbies].map((r) => r.info());
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // No 0/O or 1/I.
export const CODE_LENGTH = 6;
const newCode = () => Array.from({ length: CODE_LENGTH }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join("");
const SPECTATOR_SLOTS = 4;
const limit = (value: string | undefined, otherwise: number): number => { const n = Number(value); return value && Number.isInteger(n) && n >= 0 ? n : otherwise; };
/** Four big public matches, with a place kept for every kind that has none, and a few small private or practice ones that never take their place. Refuse more rather than slow down the running ones. */
export const LOBBIES = limit(process.env.LOBBIES, 4), PRIVATE_ROOMS = limit(process.env.PRIVATE_ROOMS, 2);
/** One of several processes only counts its own; whoever stands in front of them looks after the kinds. */
const freeFor = (mode: Mode): boolean => (process.env.WORKER === "1" ? lobbies.size < LOBBIES : mayOpen(mode, [...lobbies].map((r) => r.mode), LOBBIES));
const RULES_OF_BUILDING = buildRules(process.env);
/** Private and practice matches running here. */
const sideRooms = new Set<MatchRoom>();

/** Thin adapter between Colyseus and {@link Match}: seats, messages and the scoreboard state. */
export class MatchRoom extends Room<{ state: RoomState }> {
  match!: Match;
  mode: Mode = "solo";
  /** The bots of a public match; private ones have none. */
  private crew: Crew | null = null; /** Bots that keep people company in the warm-up of a private match, and never play it. */ private company: Crew | null = null;
  private shut = false;
  private readonly chat = new Chat();
  private ids = new Map<string, number>(); // sessionId -> player id; 0 for spectators
  private byId = new Map<number, Client>();
  private stop: (() => void) | null = null;

  async onCreate(o: JoinOptions) {
    if (draining() && !o?.private && !o?.practice) throw new ServerError(4110, "Updating between matches");
    const practising = o?.practice === true, isPrivate = practising || o?.private === true; this.mode = practising && o?.mode === "teams" ? "solo" : cleanMode(o?.mode); const map = mapIdOf(this.mode), place = placeOf(map);
    if (isPrivate ? sideRooms.size >= PRIVATE_ROOMS : !freeFor(this.mode)) throw new ServerError(4110, "The server is busy");
    this.maxClients = isPrivate ? MAX_PLAYERS + SPECTATOR_SLOTS : MAX_PLAYERS;
    this.maxMessagesPerSecond = 300;
    this.patchRate = 100;
    this.roomId = newCode(); // The room id is the invite code.
    const turn = opened++ % TURNS;
    this.match = new Match({ isPrivate, turn, mode: this.mode, drop: !practising, build: RULES_OF_BUILDING, ...(isPrivate ? { clear: () => this.company?.warm(0) } : { staff: () => this.staff(), settled: (id, facts) => this.settled(id, facts) }) }, place.phys, {
      send: (to, type, msg) => { if (to === null) this.broadcast(type, msg); else this.byId.get(to)?.send(type, msg); },
    });
    if (!isPrivate) { this.crew = new Crew(this.match, randomInt(SEEDS), place.nav.forMatch(this.match.phys)); lobbies.add(this); } else { sideRooms.add(this); if (!practising) this.company = new Crew(this.match, randomInt(SEEDS), place.nav.forMatch(this.match.phys)); }
    const s = new RoomState();
    s.code = this.roomId; s.isPrivate = isPrivate; s.practice = practising; s.teams = this.mode === "teams"; s.map = map; s.timeLimit = this.match.settings.timeLimit; s.sky = s.champion = 0; s.players = new MapSchema<PlayerInfo>();
    this.state = s;
    await this.setMetadata({ mode: this.mode }); // What people are matched by, said even where a page did not
    if (isPrivate) await this.setPrivate(true);

    this.onMessageBytes(MSG.command, (client: Client, bytes: Uint8Array) => {
      const id = this.ids.get(client.sessionId);
      traffic.messagesIn++; traffic.bytesIn += bytes?.byteLength ?? 0;
      const c = id && bytes instanceof Uint8Array ? readCommand(bytes) : null;
      if (c) this.match.command(id!, c);
    });
    const on = <T>(type: string, fn: (id: number, msg: Partial<T>) => void) =>
      this.onMessage(type, (client: Client, msg: unknown) => {
        const id = this.ids.get(client.sessionId);
        if (id) fn(id, (msg && typeof msg === "object" ? msg : {}) as Partial<T>);
      });
    this.onMessage("hello", (client: Client) => {
      const welcome: ServerMessages["welcome"] = { strays: this.match.things.strays(), chat: this.chat.lines, cams: this.match.gadgets.cams, smoke: this.match.gadgets.smoke, id: this.ids.get(client.sessionId) ?? 0, tick: this.match.tickNo, build: PROTOCOL_VERSION, axes: this.match.axes, gone: this.match.gone(), zone: this.match.zone, drops: this.match.drops, parked: this.match.streaks.parked, crates: this.match.crates.list, burnt: this.match.scenery.spent(), flight: this.match.flight, pieces: this.match.building.rows(), rules: this.match.building.rules, full: this.match.players.get(this.ids.get(client.sessionId) ?? 0)?.builtFull ?? 0, earned: [...(this.match.players.get(this.ids.get(client.sessionId) ?? 0)?.earned ?? [])] };
      client.send("welcome", welcome); const p = this.match.players.get(welcome.id); if (p) { this.match.classes.tell(p); this.match.buyback.remind(p.id); }
    });
    on<ClientMessages["practice"]>("practice", (id, msg) => { if (practising || mayAsk(msg.give)) practice(this.match, id, msg); }); if (!practising) on("start", (id) => this.match.requestStart(id));
    on("build", (id, msg) => { this.match.building.ask(id, msg); });
    on<ClientMessages["lethal"]>("lethal", (id, m) => { this.match.gadgets.act(id, m.act); });
    on<ClientMessages["chat"]>("chat", (id, m) => { this.say(id, m.text, m.team === true); });
    on<ClientMessages["ping"]>("ping", (id, m) => { this.point(id, m); });
    on("look", (id) => { this.dress(id); });
    on("streak", (id) => { this.match.streaks.callIn(id); });
    on("class", (id, msg) => { this.match.classes.choose(id, msg); }); on("callClass", (id) => { this.match.classes.callIn(id); }); on("buyBack", (id) => { this.match.buyback.callIn(id); });
    on<ClientMessages["team"]>("team", (id, m) => { if (this.match.changeTeam(id, m.team)) this.sync(); });
    on<{ yes: boolean }>("rematch", (id, m) => this.match.vote(id, m.yes === true));
    on<{ on: boolean }>("voice", (id, m) => { const p = this.match.players.get(id); if (p) { p.voice = m.on === true; this.sync(); } });
    // Browsers agree on a direct voice link through here. The server carries the envelope to one person in the same room and never hears the audio.
    on<{ to: number; data: unknown }>("rtc", (id, m) => { if (typeof m.to === "number" && m.to !== id && this.match.players.get(id)?.voice) this.byId.get(m.to)?.send("rtc", { from: id, data: m.data }); });
    this.onMessage("settings", (client: Client, msg: unknown) => {
      const id = this.ids.get(client.sessionId);
      if (id && this.match.applySettings(id, msg)) this.sync();
    });

    this.stop = ticker.add(() => this.guarded());
    this.sync();
  }

  onJoin(client: Client, o: JoinOptions) {
    if (this.crew && draining()) throw new ServerError(4110, "Updating between matches");
    if (o?.spectate === true && this.match.opts.isPrivate) { this.ids.set(client.sessionId, 0); return; }
    const id = this.seat();
    if (!id) throw new ServerError(4100, "This match is full");
    this.ids.set(client.sessionId, id); this.byId.set(id, client);
    this.match.join(id, this.uniqueName(cleanName(o?.name)), false, o); this.match.classes.choose(id, o?.class);
    this.recognise(id, o?.pass); this.restaff(); this.sync();
  }
  /** Whose progress a player here adds to, and since when they have been here. The same browser counts once in a match. */
  private known = new Map<number, { key: string; since: number }>();
  private recognise(id: number, pass: unknown): void {
    if (!isPass(pass)) return; const key = keyOf(pass); if ([...this.known.values()].some((k) => k.key === key)) return;
    this.known.set(id, { key, since: Date.now() }); attempt("A visit was not counted", () => saved().join(key)); this.dress(id);
  }
  private readonly pings = new PingGate();
  /** To the others on their side. Whoever pointed has already seen it. */
  private point(id: number, m: unknown): void {
    const p = this.match.players.get(id), at = p && p.alive && p.team > 0 ? readPing(m, p.sim) : null; if (!at || !this.pings.pass(id, Date.now() / 1000)) return;
    for (const q of this.match.squads?.members(p!.team) ?? []) if (q.id !== id) this.byId.get(q.id)?.send("ping", { ...at, from: id } satisfies ServerMessages["ping"]);
  }
  /** Everybody in the room reads it, the dead and those who only watch as well. */
  private say(id: number, text: unknown, team = false): void {
    const p = this.match.players.get(id); if (!p) return; const own = team && p.team > 0, line = this.chat.say(id, p.name, text, Date.now() / 1000, own);
    if (line === "slow") this.byId.get(id)?.send("notice", { text: "Slow down a little" } satisfies ServerMessages["notice"]); else if (line && own) for (const q of this.match.squads!.members(p.team)) this.byId.get(q.id)?.send("chat", line); else if (line) this.broadcast("chat", line);
  }
  private dress(id: number): void {
    const k = this.known.get(id), p = this.match.players.get(id); if (!k || !p) return;
    const own = attempt("Season progress could not be read", () => saved().read(k.key)); if (own) { p.look = packLook(own.look); p.wins = own.wins; this.sync(); }
  }
  private settled(id: number, facts: MatchFacts): void {
    const k = this.known.get(id); if (!k) return; const r = attempt("A match was not added to somebody's progress", () => saved().settle(k.key, facts)); if (!r) return;
    this.byId.get(id)?.send("progress", r satisfies ServerMessages["progress"]); const p = this.match.players.get(id); if (p) p.wins = r.profile.wins;
  }
  private forget(id: number): void {
    const k = this.known.get(id); if (!k) return; this.known.delete(id); attempt("Time played was not counted", () => saved().stay(k.key, (Date.now() - k.since) / 1000));
  }
  /** Bots for every place nobody took; in Farwake none at all once enough people are here. */
  private staff(): void { this.crew?.warm(0); this.crew?.staff(headcount(this.mode, this.match.people.length)); }
  /** Somebody came or went after the bots were called in, but before the fight. */
  private restaff(): void { if (this.match.phase === "countdown" && this.match.people.length) this.crew?.staff(headcount(this.mode, this.match.people.length)); this.warm(); }
  /** People who wait have somebody to shoot at. Those bots leave when the match begins, and the ones who play it come in. */
  private warm(): void { const { phase, people } = this.match; if (phase !== "waiting") return; const places = people.length ? MAX_PLAYERS - people.length : 0; this.crew?.warm(Math.min(WARMUP.bots, places)); this.company?.warm(Math.min(WARMUP.privateBots, places)); }
  /** The id for somebody new, or 0 when there is no place. People come first: in a full match a bot gives up its place. */
  private seat(): number {
    const m = this.match;
    if (m.people.length >= MAX_PLAYERS) return 0;
    if (this.crew && this.mode !== "teams" && !this.running && m.players.size >= headcount(this.mode, m.people.length)) return this.crew.dismiss();
    if (this.company && m.players.size >= MAX_PLAYERS) return this.company.dismiss();
    let id = 1; while (m.players.has(id)) id++;
    return id;
  }
  info(): LobbyInfo { const people = this.match.people.length; return { mode: this.mode, phase: this.match.phase, people, bots: this.match.phase === "waiting" ? 0 : this.match.players.size - people, startsIn: this.match.startsIn }; }
  private uniqueName(name: string) {
    const taken = new Set([...this.match.players.values()].map((p) => p.name));
    for (let i = 2, base = name; taken.has(name); i++) name = `${base.slice(0, 13)} ${i}`;
    return name;
  }
  /** Connection lost without leaving: hold the seat for a while. */
  onDrop(client: Client) {
    this.match.setConnected(this.ids.get(client.sessionId) ?? 0, false);
    this.allowReconnection(client, NET.reconnectSeconds).catch(() => {}); // Nobody came back in time, or the room is closing: onLeave tidies up
  }
  onReconnect(client: Client) {
    const id = this.ids.get(client.sessionId);
    if (id) { this.byId.set(id, client); this.match.setConnected(id, true); }
  }
  onLeave(client: Client) {
    const id = this.ids.get(client.sessionId);
    this.ids.delete(client.sessionId);
    if (id) { this.byId.delete(id); this.chat.forget(id); this.pings.forget(id); this.forget(id); this.match.leave(id); this.restaff(); this.sync(); }
  }
  onDispose() { this.close(); }
  private close(): void { this.stop?.(); this.match.things.free(); lobbies.delete(this); sideRooms.delete(this); }

  /** A match that fails ends alone: the others in this process play on. */
  private guarded(): void {
    try { this.update(); } catch (e) {
      logFault(`Match ${this.roomId} failed and is closed`, e); this.close();
      this.disconnect().catch((x: unknown) => logFault("Closing a failed match", x));
    }
  }
  private update() {
    const m = this.match;
    if (this.crew && m.phase !== "live" && draining()) {
      if (this.state.phase !== m.phase) this.sync();
      return;
    }
    this.crew?.drive(); this.company?.drive();
    m.tick();
    if (m.snapshotDue()) {
      for (const client of this.clients) {
        const bytes = m.snapshot(this.ids.get(client.sessionId) ?? 0);
        client.sendBytes(MSG.snapshot, bytes);
        traffic.bytesOut += bytes.byteLength + 2; traffic.messagesOut++;
      }
      m.flushed();
    }
    if (m.tickNo % 6 === 0) { this.warm(); this.sync(); }
    this.door();
  }
  private get running(): boolean { return this.match.phase === "live" || this.match.phase === "ended"; }
  /** People are matched into a public match only until it starts, as long as they can go elsewhere. With every lobby busy they come in, watch, and play the next one. */
  private door() {
    const elsewhere = freeFor(this.mode) || [...lobbies].some((r) => r.mode === this.mode && !r.running), shut = this.crew !== null && ((this.running && elsewhere) || (this.shut && this.hasReachedMaxClients())); if (shut === this.shut) return;
    this.shut = shut; void (shut ? this.lock() : this.unlock());
  }
  /** Mirrors scoreboard facts into Colyseus state, which only transmits what changed. */
  private sync() {
    const m = this.match, s = this.state;
    s.phase = m.phase; s.phaseEnd = m.phaseEnd; s.host = m.hostId; s.sky = m.sky; s.champion = m.champion;
    s.timeLimit = m.settings.timeLimit;
    for (const p of m.players.values()) {
      const key = String(p.id);
      let i = s.players.get(key);
      if (!i || i.name !== p.name || i.bot !== p.bot) { i = new PlayerInfo(); i.id = p.id; i.name = p.name; i.bot = p.bot; s.players.set(key, i); }
      i.weapon = p.weapon; i.place = p.place; i.voice = p.voice; i.kills = p.kills; i.deaths = p.deaths; i.alive = p.alive; i.connected = p.connected; i.vote = p.vote; i.look = p.look; i.wins = p.wins; i.team = p.team;
    }
    for (const key of [...s.players.keys()]) if (!m.players.has(Number(key))) s.players.delete(key);
  }
}
