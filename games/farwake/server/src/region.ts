import { createHash, randomBytes, randomInt } from "node:crypto";
import type { WebSocket } from "ws";
import { BENCHES, BREAKER, GATE, HALL, HOIST, SPAWN, WORKSHOP } from "../../shared/src/alder.ts";
import { box, MAT, newHit, type Solid } from "../../shared/src/collide.ts";
import { falloff, PART, PARTS, SLOTS, STARTER_FIT, validFit, type Fit } from "../../shared/src/gun.ts";
import { BOX_HOLDS, CACHE_BACK, CACHE_GOODS, CARRY, DEEDS, emptyPack, GOODS, makeCost, move, newPack, RESEARCH, roomFor, START_GOODS, weightOf, type Good, type Goods, type Pack } from "../../shared/src/items.ts";
import { chill, COLD, FIRE_MIN, FIRE_MOST, FIRE_REACH, FIRE_WOOD, rainOf, skyNow, stiff } from "../../shared/src/climate.ts";
import { Finds } from "../../shared/src/finds.ts";
import { cleanName, wanderer } from "../../shared/src/places.ts";
import { CELL, packSelf, packSnap, POSE, PROTOCOL, readCommands, OP_CMD, SEE, STEPS, TICK, type EventState, type Signal, type Pose, type Record0, type ToPage, type ToServer, type Where } from "../../shared/src/protocol.ts";
import { clamp, hash2 } from "../../shared/src/rng.ts";
import { BODY_KEYS, BTN, eyePoint, heightOf, newBody, newOut, RADIUS, step, type Body, type StepOut } from "../../shared/src/sim.ts";
import { Grove } from "../../shared/src/flora.ts";
import { Build, CELL_LIMIT, OWNER_LIMIT, plan, SPEC, solidsOf, type Anchor, type Part, SHAPES } from "../../shared/src/stitch.ts";
import { FIND, GEN_VERSION } from "../../shared/src/terrain.ts";
import { makeWorld, WORLD_SEED, type World } from "../../shared/src/world.ts";
import { newDoc, Person, type Doc, type Past } from "./person.ts";
import type { DropRow, Place, Store } from "./store.ts";

interface Bullet { by: Person; x: number; y: number; z: number; vx: number; vy: number; vz: number; far: number; age: number; behind: number; damage: number; from: { x: number; y: number; z: number } }
const cellOf = (x: number, z: number): string => `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`;
const REACH = 3.1, BLEED = 35, HELP = 3.2, BODY_STAYS = 25, FIGHTING = 12, DROP_LASTS = 45 * 60_000, WEAR = 2, DAY = 86_400_000;
const QUIET = 9 * 60, OPEN = 5 * 60, CALL_EVERY = 12 * 60, CALL_LASTS = 18 * 60, CALL_NEAR = 24;

export interface RegionOptions { seed?: number; now?: () => number; most?: number; quiet?: number; /** Seconds between two sealed crates. */ calls?: number }
/** One piece of the world and everybody in it. No sockets and no clock of its own, so a test can run it as fast as it likes. */
export class Region {
  readonly world: World; readonly build: Build; readonly people = new Map<number, Person>(); readonly byKey = new Map<string, Person>(); private nextId = 1; private nextThing: number; tick = 0; readonly boot = randomBytes(6).toString("hex");
  private grove: Grove;
  private bullets: Bullet[] = []; readonly drops = new Map<number, DropRow>(); readonly spent = new Map<number, number>(); readonly boxes = new Map<number, Pack>(); readonly places = new Map<number, Place>(); private wear = new Map<string, { i: number; j: number; n: number }>(); private records: { grp: number; r: Record0 }[] = [];
  private dirtyParts = new Set<number>(); private goneParts = new Set<number>(); private dirtyBoxes = new Set<number>(); private dirtyDrops = new Set<number>(); private goneDrops = new Set<number>(); private dirtySpent = new Set<number>(); private dirtyWear = new Set<string>(); private dirtyPlaces = new Set<number>(); private gonePlaces = new Set<number>();
  readonly event: EventState = { phase: "quiet", hoist: 0, breaker: 0, until: 0, held: 0, need: 60, pattern: false, power: false, shut: true }; private gate: Solid; private gateShut = true; private hit = newHit(); private now: () => number; readonly most: number; private quiet: number; private friends = new Map<string, Set<string>>();
  private partsIn = new Map<string, Set<number>>(); lastFlush = 0; readonly costs: number[] = []; readonly fires = new Set<number>(); signal: Signal | null = null; private nextCall: number; private calls: number;

  constructor(readonly store: Store, o: RegionOptions = {}) {
    this.now = o.now ?? Date.now; this.most = o.most ?? 32; this.quiet = o.quiet ?? QUIET; this.calls = o.calls ?? CALL_EVERY; this.nextCall = this.now() + this.calls * 400; const seed = Number(store.meta("seed") ?? o.seed ?? WORLD_SEED); store.setMeta("seed", String(seed)); store.setMeta("gen", store.meta("gen") ?? String(GEN_VERSION));
    this.world = makeWorld(seed); this.build = new Build(this.world.space); this.grove = new Grove(this.world.space, this.world.terrain); this.nextThing = Number(store.meta("next") ?? 1);
    { const old = store.parts().filter((p) => p.kind in SPEC); for (const p of old) this.world.finds.wake(p.x, p.z, 40); for (const p of old) { this.build.add(p); this.index(p); } } for (const [id, p] of store.boxes()) this.boxes.set(id, p); for (const d of store.drops()) this.drops.set(d.id, d); for (const [id, back] of store.spent()) this.spent.set(id, back); for (const p of store.places()) this.places.set(p.id, p); for (const [i, j, n] of store.wear()) this.wear.set(`${i},${j}`, { i, j, n });
    this.gate = this.world.space.add(box(GATE.x, GATE.y, GATE.z, GATE.w, GATE.h, 0.16, MAT.steel)); this.event.until = this.now() + this.quiet * 1000 * 0.25; this.weather();
  }
  private index(p: Part, on = true): void { if (p.kind === "fire") { if (on) this.fires.add(p.id); else this.fires.delete(p.id); } const k = cellOf(p.x, p.z), s = this.partsIn.get(k) ?? new Set<number>(); if (on) { s.add(p.id); this.partsIn.set(k, s); } else { s.delete(p.id); if (!s.size) this.partsIn.delete(k); } }
  /** Time passes for what nobody visits: trails grow over, and works left alone for two weeks slowly weaken to a third. They never vanish by themselves. */
  private weather(): void {
    const t = this.now(), last = Number(this.store.meta("weathered") ?? t), days = (t - last) / DAY; this.store.setMeta("weathered", String(t)); if (days < 0.02) return;
    for (const [k, w] of this.wear) { w.n *= 0.94 ** days; this.dirtyWear.add(k); if (w.n < 0.5) this.wear.delete(k); }
    for (const p of this.build.parts.values()) { const idle = (t - (this.places.get(p.group)?.touched ?? p.at)) / DAY; if (idle > 14) { const to = Math.max(p.max * 0.34, p.hp - p.max * 0.03 * days); if (to < p.hp) { p.hp = to; this.dirtyParts.add(p.id); } } }
  }

  // ---- Coming and going
  static keyOf(token: string): string { return createHash("sha256").update(`farwake:${token}`).digest("hex"); }
  join(ws: WebSocket, m: Extract<ToServer, { t: "hello" }>): Person | null {
    const say = (r: ToPage): void => ws.send(JSON.stringify(r)); if (m.v !== PROTOCOL) { say({ t: "refused", why: "Farwake was updated. Reload the page to continue.", code: "version" }); return null; }
    if (typeof m.token !== "string" || !/^[A-Za-z0-9_-]{22,64}$/.test(m.token)) { say({ t: "refused", why: "This page has no valid pass.", code: "bad" }); return null; }
    const key = Region.keyOf(m.token); let p = this.byKey.get(key);
    if (p) { // The same person came back, or opened a second page. The newest page has them
      if (p.ws && p.ws !== ws) { this.send(p, { t: "bye", why: "Farwake is open in another tab." }); const old = p.ws; p.ws = null; old.close(4001); }
      p.ws = ws; p.left = 0; p.lastSeq = 0; p.known.clear(); p.cells.clear(); p.queue.length = 0; const n = cleanName(m.name); if (n) p.name = n;
    } else {
      if (this.people.size >= this.most) { say({ t: "refused", why: "This region is full. Try again in a minute.", code: "full" }); return null; }
      const row = this.store.player(key); let doc: Doc, name: string;
      if (row) { doc = JSON.parse(row.doc) as Doc; name = cleanName(m.name) || row.name; }
      else { let serial = ""; do serial = `FW-${String(randomInt(1000, 9999))}-${"ACDEFGHJKLMNPRTUVWXY"[randomInt(20)]!}${randomInt(10, 99)}`; while (this.store.serialTaken(serial)); doc = newDoc(serial, this.now()); name = cleanName(m.name) || wanderer(randomInt(96)); }
      while (this.people.has(this.nextId) || this.nextId === 0) this.nextId = (this.nextId + 1) & 0xffff; p = new Person(this.nextId, key, name, doc); this.nextId = (this.nextId + 1) & 0xffff; p.ws = ws; this.people.set(p.id, p); this.byKey.set(key, p);
      if (doc.life) { p.takeLife(doc.life); this.wake(p, doc.life.body); }
      this.store.savePlayer(key, doc.gun.serial, name, JSON.stringify(doc), this.now());
    }
    if (m.squad) this.squadJoin(p, m.squad);
    this.send(p, { t: "welcome", v: PROTOCOL, id: p.id, seed: this.world.terrain.seed, gen: GEN_VERSION, tick: this.tick, me: p.me(), cells: this.crowd(), people: [...this.people.values()].filter((q) => q.ws).length, event: this.event, signal: this.signal, code: p.squad, alive: p.alive, cot: this.cotOf(p) !== undefined, boot: this.boot });
    this.send(p, { t: "records", list: this.store.records(null, 40), places: this.named() });
    if (p.alive) this.send(p, { t: "enter", body: BODY_KEYS.map((k) => p.body[k]), hp: p.hp, first: false, tick: this.tick });
    return p;
  }
  /** Where people are, in squares of 512 m and only for the squares. Nobody's place is given away. */
  private crowd(): { i: number; j: number; people: number }[] { const n = new Map<string, number>(); for (const p of this.people.values()) if (p.alive && p.ws) { const k = `${Math.floor(p.body.x / 512)},${Math.floor(p.body.z / 512)}`; n.set(k, (n.get(k) ?? 0) + 1); } return [...n].map(([k, people]) => { const [i, j] = k.split(",").map(Number); return { i: i!, j: j!, people }; }); }
  private named(): { group: number; name: string; x: number; z: number; by: string }[] { return [...this.places.values()].filter((p) => p.name).slice(-200).map((p) => ({ group: p.id, name: p.name, x: p.x, z: p.z, by: p.by })); }
  leave(p: Person, ws: WebSocket): void {
    if (p.ws !== ws) return; p.ws = null; p.queue.length = 0;
    // Safe at a cot: gone at once. Anywhere else the body stays a while, and longer in the middle of a fight
    p.left = p.alive ? (p.shelter ? 0.01 : p.combat > 0 ? BODY_STAYS * 2 : BODY_STAYS) : 0.01;
  }
  private remove(p: Person): void { this.savePerson(p); this.people.delete(p.id); this.byKey.delete(p.key); for (const q of this.people.values()) if (q.known.delete(p.id)) this.send(q, { t: "who", add: [], gone: [p.id] }); p.gone = true; }

  private cotOf(p: Person): Part | undefined { for (const q of this.build.parts.values()) if (q.kind === "cot" && q.owner === p.key) return q; return undefined; }
  enter(p: Person, where: Where): void {
    if (p.alive) { p.queue.length = 0; this.send(p, { t: "enter", body: BODY_KEYS.map((k) => p.body[k]), hp: p.hp, first: false, tick: this.tick }); return; } const g = this.world.ground; let x = SPAWN.x, z = SPAWN.z, yaw = SPAWN.yaw; const n = p.id * 2.4, first = p.doc.gun.lives === 0;
    if (where === "wild") { const a = hash2(this.tick, p.id, 5) / 4294967296, dir = a < 0.5 ? -1 : 1; z = dir * (760 + 900 * ((a * 7) % 1)); x = this.world.terrain.riverX(0, z) + 46 * (a > 0.25 && a < 0.75 ? 1 : -1); yaw = dir > 0 ? 0 : Math.PI; for (let i = 0; i < 40 && (this.world.terrain.slope(x, z) > 0.55 || this.world.terrain.water(x, z) > g.at(x, z)); i++) x += 7; }
    else if (where === "squad") { const m = this.mates(p).find((q) => q.alive && q.combat <= 0 && q.downed === 0); if (m) { x = m.body.x + 2; z = m.body.z + 1.5; yaw = m.body.yaw; } }
    else if (where === "shelter") { const c = this.cotOf(p); if (c) { x = c.x + Math.sin(c.yaw) * 1.1; z = c.z + Math.cos(c.yaw) * 1.1; yaw = c.yaw; this.start(p, x, c.y, z, yaw, first); return; } }
    if (where === "frontier") { x += Math.cos(n) * 2.2; z += Math.sin(n) * 2.2; } this.start(p, x, g.at(x, z), z, yaw, first);
  }
  private start(p: Person, x: number, y: number, z: number, yaw: number, first: boolean): void {
    const h = this.hit; if (this.world.space.support(x, z, y + 1.6, y - 3, h)) y = h.y; p.pack = newPack(START_GOODS); p.pieces = {}; p.fit = { ...STARTER_FIT }; p.setFit(p.fit); p.since = this.now(); p.built = 0; p.last = ""; p.away = 0; p.shelter = false; p.warm = 100; p.wet = 0; p.fire = 0; p.warmSaid = ""; p.doc.gun.lives++;
    const b = newBody(x, y, z, yaw); b.ammo = p.stats.mag; b.reserve = START_GOODS.rounds; this.wake(p, BODY_KEYS.map((k) => b[k])); p.hp = 100; this.send(p, { t: "enter", body: BODY_KEYS.map((k) => p.body[k]), hp: 100, first, tick: this.tick }); this.send(p, { t: "me", me: p.me() });
  }
  private wake(p: Person, body: number[]): void { const b = newBody(0, 0, 0); BODY_KEYS.forEach((k, i) => { if (Number.isFinite(body[i])) b[k] = body[i]!; }); p.body = b; p.alive = true; p.downed = 0; p.combat = 0; p.past.length = 0; p.queue.length = 0; p.bank = 0; p.dirty = true; }

  // ---- Talking
  send(p: Person, m: ToPage): void { if (p.ws?.readyState === 1) { const s = JSON.stringify(m); p.bytes += s.length; p.ws.send(s); } }
  private near(x: number, z: number, m: ToPage, except?: Person): void { const k = cellOf(x, z); for (const p of this.people.values()) if (p !== except && p.cells.has(k)) this.send(p, m); }
  private everybody(m: ToPage): void { for (const p of this.people.values()) this.send(p, m); }
  bytesIn(p: Person, data: Buffer): void {
    const v = new DataView(data.buffer, data.byteOffset, data.byteLength); if (v.byteLength < 2 || v.getUint8(0) !== OP_CMD) return; const list = readCommands(v); if (!list || !p.alive) return;
    for (const c of list) if (c.seq > p.lastSeq && p.queue.length < 24) { p.lastSeq = c.seq; p.queue.push(c); }
  }
  message(p: Person, raw: string): void {
    if ((p.talk -= 1) < 0) return; let m: ToServer; try { m = JSON.parse(raw) as ToServer; } catch { return; } if (typeof m !== "object" || !m) return; const num = (...a: unknown[]): boolean => a.every((n) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) < 1e8);
    switch (m.t) {
      case "clock": if (num(m.at)) this.send(p, { t: "clock", at: m.at, tick: this.tick }); return;
      case "enter": if (["frontier", "wild", "squad", "shelter"].includes(m.where)) this.enter(p, m.where); return;
      case "leave": if (p.shelter || !p.alive) p.left = 0.01; return;
      case "squad": if (m.do === "make") { this.squadLeave(p); p.squad = Array.from({ length: 5 }, () => "ACDEFGHJKLMNPQRTUVWXY3479"[randomInt(25)]!).join(""); } else if (m.do === "join" && typeof m.code === "string") this.squadJoin(p, m.code); else if (m.do === "leave") this.squadLeave(p); this.squadTell(p); return;
      case "report": if (typeof m.who === "string" && typeof m.what === "string") { this.store.report(this.now(), p.doc.gun.serial, m.who.slice(0, 60), m.what.slice(0, 300)); this.send(p, { t: "say", kind: "note", text: "Reported. Thank you." }); } return;
      case "voice": { const q = typeof m.to === "number" ? this.people.get(m.to) : undefined; if (q && q.ws && Math.hypot(q.body.x - p.body.x, q.body.z - p.body.z) < 60) this.send(q, { t: "voice", from: p.id, data: m.data }); return; }
      case "gunName": { const n = cleanName(m.name, 18); if (n) { p.doc.gun.name = n; p.note(`Named “${n}”`); p.dirty = true; this.send(p, { t: "me", me: { gun: p.me().gun } }); } else this.send(p, { t: "say", kind: "warn", text: "That name can't be engraved" }); return; }
      case "saveFit": { if (typeof m.name !== "string") return; const n = cleanName(m.name, 18, "Fit"); p.doc.saves = p.doc.saves.filter((s) => s.name !== n); if (m.fit && validFit(m.fit) && p.doc.saves.length < 12) p.doc.saves.push({ name: n, fit: m.fit }); this.send(p, { t: "me", me: { saves: p.doc.saves } }); return; }
    }
    if (!p.alive || p.downed) return;
    switch (m.t) {
      case "stitch": { const ok = (a: Anchor): boolean => !!a && num(a.x, a.y, a.z, a.nx, a.ny, a.nz, a.part); if (ok(m.a) && ok(m.b) && num(m.yaw, m.n) && SHAPES.includes(m.shape)) this.stitch(p, m); return; }
      case "use": if (num(m.id)) this.use(p, m.kind, m.id); return;
      case "box": if (num(m.id)) this.useBox(p, m.id, !!m.put, m.good); return;
      case "fit": if (validFit(m.fit)) this.refit(p, m.fit); return;
      case "make": this.make(p, String(m.part)); return;
      case "study": this.study(p, String(m.part)); return;
      case "learn": this.learn(p); return;
      case "name": if (num(m.group)) this.namePlace(p, m.group, m.name); return;
      case "look": if (num(m.group)) { const g = this.places.get(m.group); if (g) this.send(p, { t: "story", group: g.id, name: g.name, by: g.by, since: g.since, parts: [...this.build.parts.values()].filter((q) => q.group === g.id).length, records: this.story(g.id) }); } return;
      case "ping": if (num(m.x, m.y, m.z) && ["go", "danger", "build"].includes(m.kind)) for (const q of [p, ...this.mates(p)]) this.send(q, { t: "ping", from: p.name, x: m.x, y: m.y, z: m.z, kind: m.kind }); return;
    }
  }

  // ---- Squads
  private mates(p: Person): Person[] { return p.squad ? [...this.people.values()].filter((q) => q !== p && q.squad === p.squad) : []; }
  private squadJoin(p: Person, code: string): void { const c = code.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 5); if (c.length !== 5) return; if ([...this.people.values()].filter((q) => q.squad === c && q !== p).length >= 4) { this.send(p, { t: "say", kind: "warn", text: "That squad is full" }); return; } this.squadLeave(p); p.squad = c; for (const q of this.mates(p)) { this.befriend(p, q); this.send(q, { t: "say", kind: "note", text: `${p.name} joined your squad` }); } }
  private squadLeave(p: Person): void { p.squad = ""; this.send(p, { t: "squad", code: "", mates: [] }); }
  private befriend(a: Person, b: Person): void { for (const [x, y] of [[a, b], [b, a]] as const) { const s = this.friends.get(x.key) ?? new Set<string>(); s.add(y.key); this.friends.set(x.key, s); } }
  private squadTell(p: Person): void { if (p.squad) this.send(p, { t: "squad", code: p.squad, mates: this.mates(p).map((q) => ({ id: q.id, name: q.name, hp: q.alive ? Math.round(q.hp) : 0, x: Math.round(q.body.x), y: Math.round(q.body.y), z: Math.round(q.body.z), down: q.downed > 0 })) }); }
  private mayTouch(p: Person, part: Part): boolean { return part.owner === p.key || !!this.friends.get(part.owner)?.has(p.key) && [...this.people.values()].some((q) => q.key === part.owner && q.squad && q.squad === p.squad); }

  // ---- Building
  private stitch(p: Person, m: Extract<ToServer, { t: "stitch" }>): void {
    const no = (why: string): void => this.send(p, { t: "no", n: m.n, why }), b = p.body, eye = { x: 0, y: 0, z: 0 }; eyePoint(b, eye); if (p.body.mt > 0) { no("Not while climbing"); return; }
    for (const a of [m.a, m.b]) { const d = Math.hypot(a.x - eye.x, a.y - eye.y, a.z - eye.z); if (d > p.stats.reach + 1.6) { no("Out of reach"); return; }
      // The point must be real and in sight from about here
      const dx = (a.x + a.nx * 0.06 - eye.x) / d, dy = (a.y + a.ny * 0.06 - eye.y) / d, dz = (a.z + a.nz * 0.06 - eye.z) / d; if (d > 0.8 && this.world.space.ray(eye.x, eye.y, eye.z, dx, dy, dz, d - 0.75, this.hit) && this.world.space.ray(eye.x, eye.y + 0.35, eye.z, dx, dy - 0.35 / d, dz, d - 0.9, this.hit)) { no("No clear line to that point"); return; } }
    const shape = m.shape, pl = plan(this.world.space, m.a, m.b, shape, m.yaw, p.stats.reach, p.stats.thrift, this.build); if (!pl.ok) { no(pl.why); return; }
    const g = p.pack.goods; for (const k of ["metal", "timber", "aggregate"] as const) if (g[k] < pl.cost[k]) { no(`Not enough ${k}`); return; }
    if ((this.build.perCell.get(Build.cell(pl.parts[0]!.x, pl.parts[0]!.z)) ?? 0) + pl.parts.length > CELL_LIMIT) { no("This ground can't carry more"); return; } if ((this.build.perOwner.get(p.key) ?? 0) + pl.parts.length > OWNER_LIMIT) { no("You have built all you can keep up"); return; }
    for (const q of this.people.values()) if (q.alive) for (const w of pl.parts) for (const s of solidsOf(w)) if (inside(s, q.body)) { no(q === p ? "You are standing in it" : "Somebody is standing there"); return; }
    for (const k of ["metal", "timber", "aggregate"] as const) g[k] -= pl.cost[k];
    const around = new Set<number>(); for (const f of [m.a.part, m.b.part]) { const q = this.build.parts.get(f); if (q) around.add(q.group); } const ids: number[] = []; let group = [...around][0] ?? 0; const t = this.now(), fresh: Part[] = [];
    for (const w of pl.parts) { const max = Math.round(SPEC[w.kind].hp * p.stats.bond), q: Part = { ...w, id: this.nextThing++, hp: max, max, owner: p.key, name: p.name, at: t, group: 0, bond: p.stats.bond, ...(w.kind === "fire" ? { open: true, until: t + FIRE_MIN * 60_000 } : {}) }; this.build.add(q); fresh.push(q); ids.push(q.id); if (!group) for (const l of this.build.linksOf(q.id)) { const o = this.build.parts.get(l); if (o?.group) { group = o.group; break; } } if (q.kind === "box") { this.boxes.set(q.id, newPack()); this.dirtyBoxes.add(q.id); } }
    const c = fresh[0]!; if (!group) { group = this.nextThing++; this.places.set(group, { id: group, name: "", by: p.name, since: t, x: c.x, z: c.z, touched: t }); }
    const place = this.places.get(group) ?? { id: group, name: "", by: p.name, since: t, x: c.x, z: c.z, touched: t }; place.touched = t; this.places.set(group, place); this.dirtyPlaces.add(group);
    for (const q of fresh) { q.group = group; this.index(q); this.dirtyParts.add(q.id); this.near(q.x, q.z, { t: "part", p: q, n: m.n, by: p.id }); }
    p.built += fresh.length; p.doc.gun.built += fresh.length; const names: Record<string, string> = { bridge: "a crossing", ramp: "a ramp", cover: "cover", wall: "a wall", door: "a doorway", floor: "a floor", roof: "a roof", post: "a post", box: "a store", bench: "a workbench", cot: "a shelter", fire: "a fire" }; p.last = `Put up ${names[pl.shape] ?? "something"}`; this.work(p, `kind:${pl.shape}`); this.write(group, "built", p.name, c.x, c.z, `${p.name} put up ${names[pl.shape] ?? "a part"}`); this.sendMe(p);
  }
  private work(p: Person, what: string): void { if (!p.doc.works.includes(what)) { p.doc.works.push(what); this.teach(p); } }
  private write(grp: number, kind: string, who: string, x: number, z: number, text: string): void { const l = this.records.at(-1); if (l && l.grp === grp && l.r.text === text && this.now() - l.r.at < 60_000) return; const r = { at: this.now(), kind, who, x: Math.round(x), z: Math.round(z), text }; this.records.push({ grp, r }); }
  private story(g: number): Record0[] { return [...this.records.filter((r) => r.grp === g).map((r) => r.r).reverse(), ...this.store.records(g, 30)].slice(0, 30); }
  /** Damage to a part, and everything that comes down with it. */
  private strike(part: Part, dmg: number, by: Person): void {
    part.hp -= dmg; this.dirtyParts.add(part.id); by.fired = this.tick; if (part.hp > 0) { this.near(part.x, part.z, { t: "crack", id: part.id, hp: part.hp }); return; } this.topple([part.id], "shot", part, by.name);
  }
  private topple(ids: number[], why: "shot" | "salvage", at: Part, who: string): void {
    const links = ids.flatMap((id) => this.build.linksOf(id)).filter((id) => !ids.includes(id)); for (const id of ids) this.lose(id); const fell = this.build.falling([...new Set(links)]);
    this.near(at.x, at.z, { t: "gone", ids, why, x: at.x, y: at.y, z: at.z }); if (fell.length) { this.near(at.x, at.z, { t: "gone", ids: fell, why: "fell", x: at.x, y: at.y, z: at.z }); for (const id of fell) this.lose(id); }
    if (why === "shot") this.write(at.group, "broke", who, at.x, at.z, fell.length ? `${who} shot out a support and ${fell.length + ids.length} pieces came down` : `${who} shot out a piece`);
    if (![...this.build.parts.values()].some((q) => q.group === at.group)) { this.places.delete(at.group); this.gonePlaces.add(at.group); this.dirtyPlaces.delete(at.group); }
  }
  private lose(id: number): void { const p = this.build.remove(id); if (!p) return; this.index(p, false); this.goneParts.add(id); this.dirtyParts.delete(id); this.dirtyBoxes.delete(id); const b = this.boxes.get(id); if (b) { this.boxes.delete(id); if (!emptyPack(b)) this.drop(p.x, p.y, p.z, "pack", "a broken store", b); } }
  private namePlace(p: Person, id: number, raw: string): void {
    const g = this.places.get(id), n = cleanName(raw, 24); if (!g) return; if (!n) { this.send(p, { t: "say", kind: "warn", text: "That name can't be used" }); return; } if (g.name && g.by !== p.name) { this.send(p, { t: "say", kind: "warn", text: `${g.by} already named this place` }); return; } if (![...this.build.parts.values()].some((q) => q.group === id && q.owner === p.key)) { this.send(p, { t: "say", kind: "warn", text: "Build or mend something here first" }); return; }
    g.name = n; g.by = p.name; g.touched = this.now(); this.dirtyPlaces.add(id); this.write(id, "named", p.name, g.x, g.z, `${p.name} named it ${n}`); this.work(p, "named"); this.everybody({ t: "records", list: this.store.records(null, 40), places: this.named() }); this.near(g.x, g.z, { t: "say", kind: "radio", text: `${n} is on the map` });
  }

  // ---- Things in the world
  private by(p: Person, x: number, y: number, z: number, r = REACH): boolean { return Math.hypot(p.body.x - x, p.body.z - z) < r && Math.abs(p.body.y + 0.8 - y) < 2.4; }
  private use(p: Person, kind: Extract<ToServer, { t: "use" }>["kind"], id: number): void {
    const t = this.now(), e = this.event, tell = (text: string, k: "note" | "warn" = "warn"): void => this.send(p, { t: "say", kind: k, text });
    if (kind === "cache" && this.signal?.id === id) kind = "signal";
    if (kind === "cache") { const c = this.cacheOf(id); if (!c || !this.by(p, c.x, c.y, c.z) || this.spent.has(id)) return; const from = newPack({ metal: 0, timber: 0, aggregate: 0, fittings: 0, rounds: 0, dressings: 0, ...CACHE_GOODS[c.kind] }); if (!p.withPack(() => move(from, p.pack))) { tell("You can't carry more"); return; } this.spent.set(id, t + CACHE_BACK * 1000); this.dirtySpent.add(id); this.near(c.x, c.z, { t: "cache", id, full: false }); this.sendMe(p); return; }
    if (kind === "drop") { const d = this.drops.get(id); if (!d || !this.by(p, d.x, d.y, d.z)) return; if (d.what === "pattern") { if (weightOf(p.pack) + 0.4 > CARRY) { tell("You can't carry more"); return; } p.pack.patterns.push(...d.pack.patterns); d.pack.patterns = []; } else if (!p.withPack(() => move(d.pack, p.pack))) { tell("You can't carry more"); return; }
      // Taken by one person, once: the drop is changed here and now, and the next hand finds what is left
      if (emptyPack(d.pack)) { this.drops.delete(id); this.goneDrops.add(id); this.dirtyDrops.delete(id); this.near(d.x, d.z, { t: "ungone", id }); } else { this.dirtyDrops.add(id); tell("You left what you couldn't carry", "note"); } p.dirty = true; this.sendMe(p); return; }
    if (kind === "door") { const q = this.build.parts.get(id); if (!q || q.kind !== "door" || !this.by(p, q.x, q.y - 0.6, q.z)) return; if (!this.mayTouch(p, q)) { tell(`Locked by ${q.name}`); return; } this.build.swing(id, !q.open); this.dirtyParts.add(id); this.near(q.x, q.z, { t: "door", id, open: !!q.open }); return; }
    if (kind === "mend") { const q = this.build.parts.get(id); if (!q || !this.by(p, q.x, q.y, q.z, 5) || q.hp >= q.max) return; if (t < p.mendT) return; if (p.pack.goods.metal < 1) { tell("Mending needs metal"); return; } p.mendT = t + 180; p.pack.goods.metal--; q.hp = Math.min(q.max, q.hp + q.max * 0.2); this.dirtyParts.add(id); const g = this.places.get(q.group); if (g) { g.touched = t; this.dirtyPlaces.add(g.id); } this.near(q.x, q.z, { t: "crack", id, hp: q.hp }); if (q.owner !== p.key) this.work(p, "mended for others"); if (q.hp >= q.max) this.write(q.group, "mended", p.name, q.x, q.z, `${p.name} mended it`); this.sendMe(p); return; }
    if (kind === "salvage") { const q = this.build.parts.get(id); if (!q || !this.by(p, q.x, q.y, q.z, 5)) return; if (!this.mayTouch(p, q)) { tell(`${q.name} built this`); return; } const back = SPEC[q.kind].cost, f = 0.6 * (q.hp / q.max); for (const k of ["metal", "timber", "aggregate"] as const) p.pack.goods[k] += Math.min(roomFor(p.pack, k), Math.floor(back[k] * f)); this.topple([id], "salvage", q, p.name); this.sendMe(p); return; }
    if (kind === "rest") { const q = this.build.parts.get(id); if (!q || q.kind !== "cot" || !this.by(p, q.x, q.y, q.z)) return; if (p.combat > 0) { tell("Not this soon after a fight"); return; } p.shelter = true; p.dirty = true; tell("Safe here. You can leave the world now, and wake up in this place", "note"); return; }
    if (kind === "feed") { const q = this.build.parts.get(id); if (!q || q.kind !== "fire" || !this.by(p, q.x, q.y, q.z)) return; const left = q.open ? Math.max(0, (q.until ?? 0) - t) : 0; if (left > (FIRE_MOST - FIRE_MIN) * 60_000) { tell("It has all the wood it can take", "note"); return; } if (p.pack.goods.timber < FIRE_WOOD) { tell(`A fire takes ${FIRE_WOOD} timber`); return; } p.pack.goods.timber -= FIRE_WOOD; q.until = t + left + FIRE_MIN * 60_000; this.burn(q, true); const g = this.places.get(q.group); if (g) { g.touched = t; this.dirtyPlaces.add(g.id); } if (q.owner !== p.key) this.work(p, "kept a stranger's fire"); this.sendMe(p); return; }
    if (kind === "signal") { const s = this.signal; if (!s || s.id !== id || !this.by(p, s.x, s.y, s.z)) return; if (s.phase === "working") { tell("The seal is letting go. Stay close", "note"); return; } s.phase = "working"; s.held = 0; s.need = this.near2(s.x, s.z, 200) < 2 ? 30 : 60; p.combat = Math.max(p.combat, 2); this.everybody({ t: "say", kind: "radio", text: `Somebody is opening the crate at ${s.name}` }); this.tellSignal(); return; }
    if (kind === "hoist" || kind === "breaker") { const at = kind === "hoist" ? HOIST : BREAKER; if (!this.by(p, at.x, at.y, at.z)) return; if (e.phase !== "called") { tell(e.phase === "quiet" ? "Dead. The line may come back" : "Already holding", "note"); return; } e[kind] = t + this.window(); p.last = kind === "hoist" ? "Opened the sluice at Alder Reach" : "Closed the breaker at Alder Reach"; this.work(p, `turbine:${kind}`); this.near(at.x, at.z, { t: "say", kind: "radio", text: kind === "hoist" ? "Sluice open. Water in the penstocks" : "Breaker closed. Waiting for load" }); this.tellEvent(); return; }
    if (kind === "pattern") { if (!e.pattern || !this.by(p, WORKSHOP.x, WORKSHOP.y + 0.6, WORKSHOP.z, 5) || this.gateShut) return; if (weightOf(p.pack) + 0.4 > CARRY) { tell("You can't carry more"); return; } e.pattern = false; p.pack.patterns.push("a_burst"); p.last = "Took the pattern from the workshop"; p.dirty = true; e.power = false; this.everybody({ t: "say", kind: "radio", text: "Alder Reach lost power. Somebody has the pattern" }); this.tellEvent(); this.sendMe(p); }
  }
  private useBox(p: Person, id: number, put: boolean, good?: string): void {
    const q = this.build.parts.get(id), b = this.boxes.get(id); if (!q || !b || !this.by(p, q.x, q.y, q.z)) return; if (!this.mayTouch(p, q)) { this.send(p, { t: "say", kind: "warn", text: `Locked by ${q.name}` }); return; }
    if (good !== undefined) { const only = GOODS.includes(good as Good) ? (good as Good) : undefined; if (only || good === "all") p.withPack(() => (put ? move(p.pack, b, BOX_HOLDS, only) : move(b, p.pack, CARRY, only))); this.dirtyBoxes.add(id); this.sendMe(p); } this.send(p, { t: "box", id, pack: b });
  }
  private cacheOf(id: number) { return id < 1000 ? this.world.site.caches.find((q) => q.id === id) : this.world.finds.cache(id); }
  private atBench(p: Person, operating = false): boolean { for (const { f, site } of this.world.finds.live.values()) if (Math.hypot(f.x - p.body.x, f.z - p.body.z) < f.r + 6 && site.props.some((q) => q.model === "workbench" && this.by(p, q.x, q.y, q.z))) return true; if (BENCHES.some((b, i) => (i === 0 || this.event.power || !operating) && (i === 0 || !this.gateShut) && this.by(p, b.x, b.y, b.z))) return true; return [...this.build.joined([...this.build.parts.values()].filter((q) => q.kind === "bench" && this.by(p, q.x, q.y, q.z)).map((q) => q.id), 1).values()].length > 0; }
  private refit(p: Person, f: Fit): void {
    if (!this.atBench(p)) { this.send(p, { t: "say", kind: "warn", text: "Parts are changed at a workbench" }); this.sendMe(p); return; }
    for (const s of SLOTS) { const want = f[s], has = p.fit[s]; if (want === has) continue; const loose = p.pack.pieces.findIndex((q) => q.p === want); if (want !== STARTER_FIT[s] && loose < 0) continue; const now: Fit = { ...p.fit, [s]: want }; if (!validFit(now) && !validFit({ ...f })) continue;
      if (p.pieces[s]) { p.pack.pieces.push(p.pieces[s]!); delete p.pieces[s]; } if (want !== STARTER_FIT[s]) { const i = p.pack.pieces.findIndex((q) => q.p === want); p.pieces[s] = p.pack.pieces.splice(i, 1)[0]!; } p.fit = now; p.doc.gun.fits++; }
    const sound = (): boolean => validFit(p.fit); if (!sound()) for (const s of SLOTS) if (p.pieces[s] && !sound()) { p.pack.pieces.push(p.pieces[s]!); delete p.pieces[s]; p.fit[s] = STARTER_FIT[s]; }
    p.setFit(p.fit); this.sendMe(p); for (const q of this.people.values()) q.known.delete(p.id);
  }
  private pay(p: Person, c: Partial<Goods>): boolean { return p.withPack(() => { for (const k of GOODS) if ((c[k] ?? 0) > p.pack.goods[k]) return false; for (const k of GOODS) p.pack.goods[k] -= c[k] ?? 0; return true; }); }
  private make(p: Person, id: string): void { const q = PART.get(id); if (!q || !p.doc.known.includes(id) || STARTER_FIT[q.slot] === id) return; if (!this.atBench(p)) return; if (!this.pay(p, makeCost(id))) { this.send(p, { t: "say", kind: "warn", text: "That takes 3 fittings and 10 metal" }); return; } p.pack.pieces.push({ p: id, by: p.doc.gun.serial, name: p.name }); this.sendMe(p); }
  private study(p: Person, id: string): void { const q = PART.get(id); if (!q || p.doc.known.includes(id) || !this.atBench(p)) return; if (!this.pay(p, { fittings: RESEARCH })) { this.send(p, { t: "say", kind: "warn", text: `Working a part out takes ${RESEARCH} fittings` }); return; } p.doc.known.push(id); p.note(`Worked out the ${q.name}`); this.send(p, { t: "say", kind: "learn", text: q.name }); this.sendMe(p); }
  private learn(p: Person): void { if (!p.pack.patterns.length) return; if (!this.atBench(p, true)) { this.send(p, { t: "say", kind: "warn", text: "A pattern is learned at a working bench" }); return; } const id = p.pack.patterns.shift()!; p.doc.patterns++; if (!p.doc.known.includes(id)) { p.doc.known.push(id); this.send(p, { t: "say", kind: "learn", text: PART.get(id)!.name }); p.note(`Learned the ${PART.get(id)!.name} from the turbine pattern`); } else p.withPack(() => { p.pack.goods.fittings += Math.min(roomFor(p.pack, "fittings"), 6); }); this.teach(p); this.sendMe(p); }
  private teach(p: Person): void { for (const id of p.learnt()) this.send(p, { t: "say", kind: "learn", text: PART.get(id)!.name }); this.send(p, { t: "me", me: { known: p.doc.known, deeds: p.me().deeds } }); }
  sendMe(p: Person): void { p.dirty = true; this.send(p, { t: "me", me: { pack: p.me().pack, fit: p.fit, gun: p.me().gun } }); }
  private drop(x: number, y: number, z: number, what: "pack" | "pattern", from: string, pack: Pack): DropRow { const h = this.hit; if (this.world.space.support(x, z, y + 1, y - 60, h)) y = h.y; const water = this.world.terrain.water(x, z); if (water > y) y = water - 0.12; const d: DropRow = { id: this.nextThing++, x, y, z, what, from, until: this.now() + DROP_LASTS, pack }; this.drops.set(d.id, d); this.dirtyDrops.add(d.id); this.near(x, z, { t: "drop", d: { id: d.id, x, y, z, what, from, until: d.until } }); return d; }

  // ---- The failed turbine
  private window(): number { return this.around() < 2 ? 240_000 : 100_000; }
  private around(): number { let n = 0; for (const p of this.people.values()) if (p.alive && Math.hypot(p.body.x - 25, p.body.z) < 160) n++; return n; }
  private tellEvent(): void { this.everybody({ t: "event", e: this.event }); }
  private runEvent(): void {
    const e = this.event, t = this.now();
    if (e.phase === "quiet") { if (t < e.until || !this.around()) return; e.phase = "called"; e.hoist = e.breaker = 0; e.held = 0; e.pattern = false; e.power = false; this.shut(true); this.everybody({ t: "say", kind: "radio", text: "Alder Reach: the turbine is asking for water. Two controls, one workshop" }); this.tellEvent(); return; }
    if (e.phase === "called") { let ch = false; for (const k of ["hoist", "breaker"] as const) if (e[k] && e[k] < t) { e[k] = 0; ch = true; } if (e.hoist && e.breaker) { e.phase = "power"; e.need = this.around() < 2 ? 40 : 70; e.held = 0; e.power = true; ch = true; this.everybody({ t: "say", kind: "radio", text: "Alder Reach is making power. Hold the hall until the workshop opens" }); } if (ch) this.tellEvent(); return; }
    if (e.phase === "power") { const inHall = [...this.people.values()].some((p) => p.alive && !p.downed && p.body.x > HALL.x0 - 14 && p.body.x < HALL.x1 + 14 && p.body.z > HALL.z0 - 6 && p.body.z < HALL.z1 + 14); e.held = Math.max(0, e.held + (inHall ? 1 : -0.7) / TICK); if (this.tick % TICK === 0) this.tellEvent(); if (e.held >= e.need) { e.phase = "open"; e.until = t + OPEN * 1000; e.pattern = true; this.shut(false); for (const c of this.world.site.caches) if (Math.hypot(c.x - 28, c.z) < 60 && this.spent.delete(c.id)) { this.dirtySpent.add(c.id); this.near(c.x, c.z, { t: "cache", id: c.id, full: true }); } this.everybody({ t: "say", kind: "radio", text: "The workshop at Alder Reach is open" }); this.write(0, "event", "", 25, 0, "The turbine at Alder Reach ran again"); this.tellEvent(); } return; }
    if (t > e.until) { e.phase = "quiet"; e.power = false; e.pattern = false; e.until = t + this.quiet * 1000; this.tellEvent(); }
  }
  /** The blast door never closes on anybody: it waits until the way is clear. */
  private shut(on: boolean): void { if (on === this.gateShut) return; if (on && [...this.people.values()].some((p) => p.alive && inside(this.gate, p.body))) return; if (on) this.world.space.add(this.gate); else this.world.space.remove(this.gate); this.gateShut = on; this.event.shut = on; }

  // ---- Fires, and a sealed crate somewhere away from the station
  private burn(q: Part, on: boolean): void { if (q.open !== on) { q.open = on; this.near(q.x, q.z, { t: "door", id: q.id, open: on }); } this.dirtyParts.add(q.id); }
  private roofed(x: number, y: number, z: number): boolean { return this.world.space.ray(x, y, z, 0, 1, 0, 30, this.hit); }
  private smoulder(): void { const t = this.now(), rain = rainOf(skyNow(t)); for (const id of this.fires) { const q = this.build.parts.get(id); if (!q?.open) continue; if (rain > 0.4 && !this.roofed(q.x, q.y + 0.5, q.z)) q.until = (q.until ?? 0) - 4500; if ((q.until ?? 0) <= t) this.burn(q, false); } }
  /** Three times a second: how warm somebody is. The page is told when it changes. */
  private warmth(p: Person): void {
    const b = p.body; let near = 0; for (const id of this.fires) { const q = this.build.parts.get(id); if (q?.open) near = Math.max(near, clamp(1.35 - Math.hypot(q.x - b.x, q.y - b.y, q.z - b.z) / FIRE_REACH, 0, 1)); } p.fire = near; chill(p, skyNow(this.now()), { y: b.y, roof: this.roofed(b.x, b.y + 1.9, b.z), swim: !!b.swim, speed: Math.hypot(b.vx, b.vz), fire: near }, 1 / 3); b.cold = Math.round(stiff(p.warm) * 50) / 50;
    if (p.warm <= 0) { p.hp -= 0.16; if (p.hp <= 0) { p.hurtBy = ""; this.die(p, "the cold"); return; } this.send(p, { t: "hp", hp: p.hp }); } const say = `${Math.ceil(p.warm / 2)},${Math.round(p.wet * 10)},${near > 0}`; if (say !== p.warmSaid) { p.warmSaid = say; this.send(p, { t: "warm", warm: Math.ceil(p.warm), wet: Math.round(p.wet * 100) / 100, fire: near > 0 }); }
  }
  private near2(x: number, z: number, r: number): number { let n = 0; for (const p of this.people.values()) if (p.alive && !p.downed && Math.hypot(p.body.x - x, p.body.z - z) < r) n++; return n; }
  private tellSignal(): void { this.everybody({ t: "signal", s: this.signal }); }
  /** Half a second at a time. A crate is called where somebody can walk to it, never where nobody is. */
  private runSignal(): void {
    const s = this.signal, t = this.now();
    if (!s) {
      if (t < this.nextCall) return; const l = [...this.people.values()].filter((p) => p.alive && p.ws); if (!l.length) { this.nextCall = t + 30_000; return; } const p = l[randomInt(l.length)]!, ci = Math.floor(p.body.x / FIND), cj = Math.floor(p.body.z / FIND), may: { f: NonNullable<ReturnType<World["terrain"]["find"]>>; d: number }[] = [];
      for (let j = cj - 4; j <= cj + 4; j++) for (let i = ci - 4; i <= ci + 4; i++) { const f = this.world.terrain.find(i, j); if (!f) continue; const d = Math.hypot(f.x - p.body.x, f.z - p.body.z); if (d > 180 && d < 1500) may.push({ f, d }); } may.sort((a, b) => a.d - b.d); const one = may[randomInt(Math.max(1, Math.min(4, may.length)))]; if (!one) { this.nextCall = t + 60_000; return; }
      const list = Finds.build(one.f).caches, c = list.find((q) => q.kind === "field") ?? list.find((q) => q.kind === "parts") ?? list[0]; if (!c) { this.nextCall = t + 60_000; return; } this.signal = { id: c.id, x: c.x, y: c.y, z: c.z, name: one.f.name, phase: "called", held: 0, need: 30, until: t + CALL_LASTS * 1000 };
      if (this.spent.delete(c.id)) this.dirtySpent.add(c.id); this.near(c.x, c.z, { t: "cache", id: c.id, full: true }); this.everybody({ t: "say", kind: "radio", text: `Smoke over ${one.f.name}. A sealed crate from the works` }); this.tellSignal(); return;
    }
    if (s.phase === "called") { if (t > s.until) { this.signal = null; this.nextCall = t + this.calls * 1000; this.everybody({ t: "say", kind: "radio", text: `Nobody came to ${s.name}. The smoke is gone` }); this.tellSignal(); } return; }
    s.held = Math.max(0, s.held + (this.near2(s.x, s.z, CALL_NEAR) ? 0.5 : -0.5)); if (s.held <= 0) { s.phase = "called"; s.until = Math.max(s.until, t + 60_000); } if (s.held < s.need) { this.tellSignal(); return; }
    // One loose part that nobody starts with, and the makings of the next
    const q = PARTS.filter((x) => STARTER_FIT[x.slot] !== x.id)[randomInt(PARTS.length - SLOTS.length)]!, pack = newPack({ metal: 20, timber: 10, aggregate: 0, fittings: 8, rounds: 60, dressings: 2 }); pack.pieces.push({ p: q.id, by: "Alder Works", name: "Alder Works" }); this.signal = null; this.nextCall = t + this.calls * 1000; this.spent.set(s.id, t + CACHE_BACK * 1000); this.dirtySpent.add(s.id); this.near(s.x, s.z, { t: "cache", id: s.id, full: false }); this.drop(s.x, s.y + 0.3, s.z, "pack", "the works", pack);
    for (const p of this.people.values()) if (p.alive && Math.hypot(p.body.x - s.x, p.body.z - s.z) < CALL_NEAR) { p.last = `Opened the crate at ${s.name}`; this.work(p, "crate"); } this.everybody({ t: "say", kind: "radio", text: `The crate at ${s.name} is open` }); this.write(0, "event", "", s.x, s.z, `A sealed crate was opened at ${s.name}`); this.tellSignal();
  }

  // ---- One tick
  step(): void {
    const t0 = performance.now(); this.tick++;
    for (const p of [...this.people.values()]) {
      p.talk = Math.min(50, p.talk + 22 / TICK); if (p.left > 0 && (p.left -= 1 / TICK) <= 0) { this.remove(p); continue; }
      if (!p.alive) continue; this.grove.wake(p.body.x, p.body.z); if ((this.tick + p.id) % TICK === 0) this.world.finds.wake(p.body.x, p.body.z); if (p.combat > 0) p.combat -= 1 / TICK; this.move(p); if (!p.alive) continue;
      p.past.push({ tick: this.tick, x: p.body.x, y: p.body.y, z: p.body.z, crouch: p.body.crouch, lean: p.body.lean, yaw: p.body.yaw }); if (p.past.length > 16) p.past.shift(); this.condition(p); if ((this.tick + p.id) % 10 === 0) { this.moved(p); this.warmth(p); }
    }
    this.fly(); this.runEvent(); if (this.tick % 15 === 0) this.runSignal(); if (this.tick % 90 === 0) { this.tidy(); this.smoulder(); } if (this.tick % 15 === 0) for (const p of this.people.values()) if (p.squad) this.squadTell(p);
    for (const p of this.people.values()) if (p.ws) this.show(p); const ms = performance.now() - t0; this.costs.push(ms); if (this.costs.length > 3000) this.costs.shift();
  }
  private out: StepOut = newOut();
  private move(p: Person): void {
    // One step is earned every sixtieth of a second; a dozen can be saved up for a page that stumbles
    p.bank = Math.min(14, p.bank + STEPS); let done = 0;
    while (p.queue.length && p.bank >= 1) {
      const c = p.queue.shift()!; p.bank--; done++; if (p.downed) { c.btn &= BTN.crouch; c.btn |= BTN.crouch; c.mx = Math.round(c.mx * 0.25); c.mz = Math.round(c.mz * 0.25); } if (c.btn & BTN.heal && (p.pack.goods.dressings < 1 || p.hp >= 100)) c.btn &= ~BTN.heal; if (c.btn & BTN.heal && p.body.heal === 0) p.body.heal = 1e-3;
      const o = this.out; o.shots.length = 0; o.landed = 0; step(p.body, c, p.stats, this.world.space, o); p.seen = c.seen; if (c.btn & BTN.fire) p.shelter = false;
      for (const s of o.shots) { const behind = clamp(this.tick - c.seen, 0, 8), v = p.stats.velocity; this.bullets.push({ by: p, x: s.x, y: s.y, z: s.z, vx: s.dx * v, vy: s.dy * v, vz: s.dz * v, far: 0, age: 0, behind, damage: p.stats.damage, from: { x: s.x, y: s.y, z: s.z } }); p.doc.gun.shots++; p.fired = this.tick; p.dirty = true; for (const q of this.people.values()) if (q !== p && q.ws && Math.hypot(q.body.x - s.x, q.body.z - s.z) < Math.max(260, p.stats.loud * 1.6)) this.send(q, { t: "shot", id: p.id, x: s.x, y: s.y, z: s.z, dx: s.dx, dy: s.dy, dz: s.dz, v, loud: p.stats.loud }); }
      if (o.landed > 11.5) this.hurt(p, null, (o.landed - 11.5) * 9.5, "a fall", p.body.x, p.body.z, false); if (!p.alive) return;
      if (p.body.heal >= 2.4) { p.body.heal = 0; p.pack.goods.dressings--; p.hp = Math.min(100, p.hp + 45); this.send(p, { t: "hp", hp: p.hp }); this.sendMe(p); }
      this.lend(p, c.btn);
    }
    if (!p.ws && !done) { step(p.body, { seq: 0, btn: BTN.crouch, mx: 0, mz: 0, yaw: p.body.yaw, pitch: 0, seen: 0 }, p.stats, this.world.space, this.out); this.out.shots.length = 0; }
  }
  /** Holding E beside somebody who is down. */
  private lend(p: Person, btn: number): void {
    if (!(btn & BTN.use) || p.downed) { p.helpT = 0; return; } const q = [...this.people.values()].find((m) => m !== p && m.alive && m.downed > 0 && Math.hypot(m.body.x - p.body.x, m.body.z - p.body.z) < 2.2 && Math.abs(m.body.y - p.body.y) < 1.5); if (!q) { p.helpT = 0; return; } p.helpT += 1 / 60; p.combat = Math.max(p.combat, 2);
    if (p.helpT >= HELP) { p.helpT = 0; q.downed = 0; q.hp = 40; this.send(q, { t: "hp", hp: q.hp }); this.around3(q, { t: "down", id: q.id, on: false, by: p.name }); if (!p.doc.helped.includes(q.key)) { p.doc.helped.push(q.key); this.teach(p); } p.last = `Got ${q.name} back up`; p.dirty = q.dirty = true; }
  }
  private around3(q: Person, m: ToPage): void { this.near(q.body.x, q.body.z, m); }
  private condition(p: Person): void {
    if (p.downed > 0) { p.downed -= 1 / TICK; if (p.downed <= 0 || !p.ws) this.die(p, p.hurtHow); return; }
    const water = this.world.terrain.water(p.body.x, p.body.z); if (p.body.swim && water < 112 && this.tick % 30 === 0) { p.hp -= 0.6; if (p.hp <= 0) { p.hurtBy = ""; this.die(p, "the cold water"); return; } this.send(p, { t: "hp", hp: p.hp }); }
    if (p.combat <= 0 && p.hp < (p.fire > 0 ? 80 : 60) && p.warm > COLD && this.tick % 30 === 0) { p.hp = Math.min(p.fire > 0 ? 80 : 60, p.hp + (p.fire > 0 ? 2 : 1)); this.send(p, { t: "hp", hp: p.hp }); }
    if (p.body.y < this.world.ground.at(p.body.x, p.body.z) - 40) this.die(p, "a fall");
  }
  /** Every third of a second: which cells are near, new ground, and the mark that feet leave. */
  private moved(p: Person): void {
    const ci = Math.floor(p.body.x / CELL), cj = Math.floor(p.body.z / CELL), want = new Set<string>(); for (let i = -SEE; i <= SEE; i++) for (let j = -SEE; j <= SEE; j++) want.add(`${ci + i},${cj + j}`);
    for (const k of p.cells) if (!want.has(k)) p.cells.delete(k); let sent = 0; for (const k of want) if (!p.cells.has(k)) { p.cells.add(k); this.sendCell(p, k); if (++sent > 24) break; }
    const k = `${ci},${cj}`; if (!p.doc.cells.includes(k) && p.doc.cells.length < 20000) { p.doc.cells.push(k); p.dirty = true; if (DEEDS.scout.steps.includes(p.doc.cells.length as never)) this.teach(p); this.send(p, { t: "me", me: { cells: [k] } }); }
    if (Math.hypot(p.body.x - SPAWN.x, p.body.z - SPAWN.z) > 90) p.away += 1 / 180; if (p.away > p.doc.longest) { const a = Math.floor(p.doc.longest); p.doc.longest = p.away; if (Math.floor(p.away) !== a) this.teach(p); }
    if (p.body.ground && Math.hypot(p.body.vx, p.body.vz) > 1) {
      const wi = Math.floor(p.body.x / WEAR), wj = Math.floor(p.body.z / WEAR), wk = `${wi},${wj}`;
      if (wk !== p.wearKey) { p.wearKey = wk; if (Math.abs(p.body.y - this.world.ground.at(p.body.x, p.body.z)) < 0.12) { const w = this.wear.get(wk) ?? { i: wi, j: wj, n: 0 }; w.n = Math.min(120, w.n + 1); this.wear.set(wk, w); this.dirtyWear.add(wk); }
        else if (this.world.space.support(p.body.x, p.body.z, p.body.y + 0.4, p.body.y - 0.4, this.hit) && this.hit.solid?.part) { const q = this.build.parts.get(this.hit.solid.part); if (q && q.kind === "deck" && q.owner !== p.key) { const o = this.byKey.get(q.owner); if (o) this.work(o, `used:${q.group}:${p.key.slice(0, 8)}`); } } }
    }
  }
  private sendCell(p: Person, k: string): void {
    const [i, j] = k.split(",").map(Number) as [number, number], parts = [...(this.partsIn.get(k) ?? [])].map((id) => this.build.parts.get(id)!), inside2 = (x: number, z: number): boolean => cellOf(x, z) === k; const wear: [number, number][] = [], per = CELL / WEAR; for (let b = 0; b < per; b++) for (let a = 0; a < per; a++) { const w = this.wear.get(`${i * per + a},${j * per + b}`); if (w && w.n >= 3) wear.push([b * per + a, Math.round(w.n)]); }
    const drops = [...this.drops.values()].filter((d) => inside2(d.x, d.z)).map(({ pack: _p, ...d }) => d), spent = [...this.world.site.caches, ...(this.world.finds.raise(Math.floor((i * CELL) / FIND), Math.floor((j * CELL) / FIND))?.site.caches ?? [])].filter((c) => inside2(c.x, c.z) && this.spent.has(c.id)).map((c) => c.id); if (parts.length || drops.length || spent.length || wear.length) this.send(p, { t: "cell", i, j, parts: parts.map((q) => ({ ...q, owner: q.owner === p.key ? "me" : "" })), drops, spent, wear });
  }

  // ---- Shots
  private fly(): void {
    const dt = 1 / TICK, sp = this.world.space, h = this.hit, keep: Bullet[] = [];
    for (const b of this.bullets) {
      if (b.by.gone) continue; b.vy -= 9.81 * dt; const v = Math.hypot(b.vx, b.vy, b.vz), drag = Math.max(0.2, 1 - v * dt * 0.00065); b.vx *= drag; b.vy *= drag; b.vz *= drag; const len = v * dt, dx = b.vx / (v * drag), dy = b.vy / (v * drag), dz = b.vz / (v * drag);
      const wall = sp.ray(b.x, b.y, b.z, dx, dy, dz, len, h), most = wall ? h.t : len; let who: Person | null = null, best = most, zone = 1;
      for (const q of this.people.values()) { if (q === b.by || !q.alive) continue; const p = this.at(q, b.behind), z = bodyHit(p, b.x, b.y, b.z, dx, dy, dz, best); if (z) { best = z.t; zone = z.zone; who = q; } }
      if (who) { const d = b.far + best, dmg = b.damage * falloff(b.by.stats, d) * zone, down = this.hurt(who, b.by, dmg, "", b.from.x, b.from.z, zone > 2, d); this.send(b.by, { t: "hit", id: who.id, head: zone > 2, down, dmg: Math.round(dmg) }); continue; }
      if (wall) { const id = h.solid?.part ?? 0, part = id ? this.build.parts.get(id) : undefined; if (part) this.strike(part, b.damage * (SPEC[part.kind].mat === MAT.wood ? 1 : 0.7), b.by); continue; }
      b.x += dx * len; b.y += dy * len; b.z += dz * len; b.far += len; b.age += dt; if (b.far < 1400 && b.age < 5) keep.push(b);
    }
    this.bullets = keep;
  }
  /** Where somebody was when the shooter saw them. */
  private at(q: Person, behind: number): Past { const l = q.past; return l[Math.max(0, l.length - 1 - behind)] ?? { tick: 0, x: q.body.x, y: q.body.y, z: q.body.z, crouch: q.body.crouch, lean: q.body.lean, yaw: q.body.yaw }; }
  hurt(p: Person, by: Person | null, dmg: number, how: string, fx: number, fz: number, head: boolean, d = 0): boolean {
    if (!p.alive) return false; if (by && by.squad && by.squad === p.squad) dmg *= 0.25; p.combat = FIGHTING; p.shelter = false; if (by) { by.combat = FIGHTING; by.shelter = false; p.hurtBy = by.key; } else p.hurtBy = ""; p.hurtHow = how || `${PART.get(by!.fit.barrel)!.name}${head ? ", to the head" : ""}, ${Math.round(d)} m`; p.hurtFrom = { x: fx, z: fz };
    const l = Math.hypot(fx - p.body.x, fz - p.body.z) || 1; if (p.downed > 0) { p.downed -= dmg * 0.35; if (p.downed <= 0) { this.die(p, p.hurtHow); return true; } return false; }
    p.hp -= dmg; p.body.heal = 0; this.send(p, { t: "hurt", hp: Math.max(0, p.hp), dx: (fx - p.body.x) / l, dz: (fz - p.body.z) / l, dmg: Math.round(dmg) }); if (p.hp > 0) return false;
    if (this.mates(p).some((q) => q.alive && !q.downed && Math.hypot(q.body.x - p.body.x, q.body.z - p.body.z) < 220)) { p.downed = BLEED; p.hp = 1; this.around3(p, { t: "down", id: p.id, on: true, ...(by ? { by: by.name } : {}) }); } else this.die(p, p.hurtHow); if (by) this.credit(by, p); return true;
  }
  private credit(by: Person, p: Person): void { by.doc.gun.downs++; by.last = `Won a fight with ${p.name}`; by.dirty = true; if (!by.doc.fought.includes(p.key)) { by.doc.fought.push(p.key); by.note(`Won a fight with ${p.name}`); this.teach(by); } }
  private die(p: Person, how: string): void {
    if (!p.alive) return; const b = p.body, by = this.byKey.get(p.hurtBy), pack = p.pack; pack.goods.rounds = b.reserve + b.ammo; const lost: string[] = []; for (const g of GOODS) if (pack.goods[g]) lost.push(`${pack.goods[g]} ${g}`); for (const s of SLOTS) { const q = p.pieces[s]; if (q) { pack.pieces.push(q); lost.push(PART.get(q.p)!.name); } } for (const q of pack.patterns) lost.push(`${PART.get(q)!.name} pattern`);
    p.alive = false; p.downed = 0; if (!emptyPack(pack)) this.drop(b.x, b.y, b.z, "pack", p.name, pack); const kept = [`${p.doc.gun.name || "Your receiver"}, ${p.doc.gun.serial}`, `${p.doc.known.length} known parts`, `${p.doc.saves.length} saved fits`, "Everything you built"];
    p.note(`Fell to ${by ? by.name : how}`); this.send(p, { t: "dead", by: by?.name ?? "", how, d: by ? Math.round(Math.hypot(p.hurtFrom.x - b.x, p.hurtFrom.z - b.z)) : 0, kept, lost, x: b.x, y: b.y, z: b.z, lived: Math.round((this.now() - p.since) / 1000), built: p.built, last: p.last }); this.around3(p, { t: "down", id: p.id, on: true, ...(by ? { by: by.name } : {}) });
    p.pack = newPack(); p.pieces = {}; p.fit = { ...STARTER_FIT }; p.body.reserve = 0; p.body.ammo = 0; p.doc.life = null; p.dirty = true; if (!p.ws) p.left = 0.01;
  }
  private tidy(): void { const t = this.now(); for (const [id, back] of this.spent) if (back < t) { this.spent.delete(id); this.dirtySpent.add(id); const c = this.cacheOf(id); if (c) this.near(c.x, c.z, { t: "cache", id, full: true }); } for (const [id, d] of this.drops) if (d.until < t) { this.drops.delete(id); this.dirtyDrops.delete(id); this.goneDrops.add(id); this.near(d.x, d.z, { t: "ungone", id }); } if (this.records.length > 400) this.flush(); }

  // ---- What each page is shown
  private show(p: Person): void {
    const poses: Pose[] = [], add: ToPage & { t: "who" } = { t: "who", add: [], gone: [] }, near = new Set<number>(), far = (this.tick + p.id) % 3 === 0;
    for (const q of this.people.values()) {
      if (q === p || !q.alive) continue; const d = Math.hypot(q.body.x - p.body.x, q.body.z - p.body.z), mate = !!p.squad && q.squad === p.squad; if (d > 420 && !(mate && d < 1500)) continue; near.add(q.id); if (!p.known.has(q.id)) { p.known.add(q.id); add.add.push({ id: q.id, name: q.name, serial: q.doc.gun.serial, fit: q.fit, squad: mate ? q.squad : "" }); }
      if (d > 160 && !far) continue; const b = q.body; let f = 0; if (b.ground) f |= POSE.ground; if (b.slide > 0) f |= POSE.slide; if (b.mt > 0) f |= POSE.climb; if (b.load > 0) f |= POSE.reload; if (q.downed > 0) f |= POSE.down; if (b.held & BTN.sprint && Math.hypot(b.vx, b.vz) > 4.2) f |= POSE.sprint; if (b.swim) f |= POSE.swim; if (b.held & BTN.stitch) f |= POSE.stitch; if (b.heal > 0) f |= POSE.heal; if (this.tick - q.fired < 3) f |= POSE.fire; poses.push({ id: q.id, x: b.x, y: b.y, z: b.z, yaw: b.yaw, pitch: b.pitch, vx: b.vx, vy: b.vy, vz: b.vz, crouch: b.crouch, lean: b.lean, ads: b.ads, flags: f });
    }
    for (const id of p.known) if (!near.has(id)) { p.known.delete(id); add.gone.push(id); } if (add.add.length || add.gone.length) this.send(p, add);
    if (p.ws?.readyState === 1 && p.ws.bufferedAmount < 262144) { const s = packSnap(this.tick, poses); p.bytes += s.byteLength; p.ws.send(s); if (p.alive && this.tick % 2 === 0) { const m = packSelf(p.lastSeq - p.queue.length, p.body); p.bytes += m.byteLength; p.ws.send(m); } }
  }

  // ---- Keeping it
  private savePerson(p: Person): void { p.keepLife(BODY_KEYS.map((k) => p.body[k])); this.store.savePlayer(p.key, p.doc.gun.serial, p.name, JSON.stringify(p.doc), this.now()); p.dirty = false; }
  /** Everything that changed since last time, in one piece. */
  flush(): void {
    this.store.all(() => {
      const s = this.store; for (const p of this.people.values()) { this.pack0(p); this.savePerson(p); }
      for (const id of this.goneParts) s.dropPart(id); for (const id of this.dirtyParts) { const p = this.build.parts.get(id); if (p) s.savePart(p); } for (const id of this.dirtyBoxes) { const b = this.boxes.get(id); if (b) s.saveBox(id, b); } for (const id of this.goneDrops) s.dropDrop(id); for (const id of this.dirtyDrops) { const d = this.drops.get(id); if (d) s.saveDrop(d); }
      for (const id of this.dirtySpent) s.saveSpent(id, this.spent.get(id) ?? null); for (const k of this.dirtyWear) { const [i, j] = k.split(",").map(Number) as [number, number]; s.saveWear(i, j, this.wear.get(k)?.n ?? 0); } for (const id of this.gonePlaces) s.dropPlace(id); for (const id of this.dirtyPlaces) { const g = this.places.get(id); if (g) s.savePlace(g); } for (const { grp, r } of this.records) s.record(grp, r); s.setMeta("next", String(this.nextThing));
    });
    for (const x of [this.goneParts, this.dirtyParts, this.dirtyBoxes, this.goneDrops, this.dirtyDrops, this.dirtySpent, this.dirtyWear, this.gonePlaces, this.dirtyPlaces]) x.clear(); this.records.length = 0; this.lastFlush = this.now();
  }
  private pack0(p: Person): void { if (p.alive) p.pack.goods.rounds = p.body.reserve; }
  metrics(): { p50: number; p95: number; p99: number; people: number; parts: number; bullets: number; drops: number } { const c = [...this.costs].sort((a, b) => a - b), q = (f: number): number => +(c[Math.floor(c.length * f)] ?? 0).toFixed(2); return { p50: q(0.5), p95: q(0.95), p99: q(0.99), people: this.people.size, parts: this.build.parts.size, bullets: this.bullets.length, drops: this.drops.size }; }
}

function inside(s: Solid, b: Body): boolean { const h = heightOf(b), m = s.m; for (const y of [RADIUS + 0.12, h / 2, h - RADIUS]) { const dx = b.x - s.x, dy = b.y + y - s.y, dz = b.z - s.z, lx = m ? dx * m[0]! + dy * m[1]! + dz * m[2]! : dx, ly = m ? dx * m[3]! + dy * m[4]! + dz * m[5]! : dy, lz = m ? dx * m[6]! + dy * m[7]! + dz * m[8]! : dz, ex = Math.max(0, Math.abs(lx) - s.hx), ey = Math.max(0, Math.abs(ly) - s.hy), ez = Math.max(0, Math.abs(lz) - s.hz); if (ex * ex + ey * ey + ez * ez < (RADIUS - 0.03) ** 2) return true; } return false; }
/** Head, chest and legs of somebody, met by a line. */
export function bodyHit(p: Past, x: number, y: number, z: number, dx: number, dy: number, dz: number, most: number): { t: number; zone: number } | null {
  const h = 1.8 - p.crouch * 0.64, lx = Math.cos(p.yaw) * p.lean * 0.42, lz = -Math.sin(p.yaw) * p.lean * 0.42; let best = most, zone = 0;
  const ball = (cx: number, cy: number, cz: number, r: number, k: number): void => { const ox = x - cx, oy = y - cy, oz = z - cz, b = ox * dx + oy * dy + oz * dz, c = ox * ox + oy * oy + oz * oz - r * r, q = b * b - c; if (q < 0) return; const t = -b - Math.sqrt(q); if (t > 0 && t < best) { best = t; zone = k; } };
  ball(p.x + lx, p.y + h - 0.14, p.z + lz, 0.135, 2.15); for (const f of [0.74, 0.62, 0.52]) ball(p.x + lx * f, p.y + h * f, p.z + lz * f, 0.225, 1); for (const f of [0.38, 0.24, 0.1]) ball(p.x, p.y + h * f, p.z, 0.16, 0.72); return zone ? { t: best, zone } : null;
}
