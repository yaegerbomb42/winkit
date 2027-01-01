import type { Fit } from "./gun.ts";
import type { Pack } from "./items.ts";
import { BODY_KEYS, type Body, type Command } from "./sim.ts";
import type { Anchor, Part, Shape } from "./stitch.ts";

/** Raise with every change to what goes over the wire. A page and a server of different versions part politely. */
export const PROTOCOL = 2, TICK = 30, STEPS = 2, CELL = 64, SEE = 3; // 60 steps a second, two to a tick; cells of 64 m, three out each way
export const WS_PATH = "/farwake/ws";

export type Where = "frontier" | "wild" | "squad" | "shelter";
export type ToServer =
  | { t: "hello"; v: number; token: string; name: string; squad?: string }
  | { t: "enter"; where: Where }
  | { t: "stitch"; n: number; a: Anchor; b: Anchor; shape: Shape; yaw: number }
  | { t: "use"; kind: "cache" | "drop" | "door" | "hoist" | "breaker" | "pattern" | "mend" | "salvage" | "rest" | "feed" | "signal"; id: number }
  | { t: "box"; id: number; put: boolean; good?: string }
  | { t: "fit"; fit: Fit } | { t: "make"; part: string } | { t: "study"; part: string } | { t: "learn" }
  | { t: "saveFit"; name: string; fit: Fit | null }
  | { t: "gunName"; name: string } | { t: "name"; group: number; name: string } | { t: "look"; group: number }
  | { t: "squad"; do: "make" | "join" | "leave"; code?: string }
  | { t: "ping"; x: number; y: number; z: number; kind: "go" | "danger" | "build" }
  | { t: "voice"; to: number; data: unknown }
  | { t: "report"; who: string; what: string }
  | { t: "clock"; at: number } | { t: "leave" };

export interface Who { id: number; name: string; serial: string; fit: Fit; squad: string }
export interface Drop { id: number; x: number; y: number; z: number; what: "pack" | "pattern"; from: string; until: number }
export interface EventState { phase: "quiet" | "called" | "power" | "open"; hoist: number; breaker: number; until: number; held: number; need: number; pattern: boolean; power: boolean; /** The blast door is shut. */ shut: boolean }
/** A sealed crate somewhere away from the station. Opening it takes a while, and everybody hears where. */
export interface Signal { id: number; x: number; y: number; z: number; name: string; phase: "called" | "working"; held: number; need: number; until: number }
export interface Record0 { at: number; kind: string; who: string; x: number; z: number; text: string }
export interface GunLife { serial: string; name: string; made: number; lives: number; shots: number; downs: number; built: number; cells: number; fits: number; notes: { at: number; text: string }[] }
export interface Me { known: string[]; deeds: Record<string, number>; saves: { name: string; fit: Fit }[]; gun: GunLife; fit: Fit; pack: Pack; cells: string[] }
export type ToPage =
  | { t: "welcome"; v: number; id: number; seed: number; gen: number; tick: number; me: Me; cells: { i: number; j: number; people: number }[]; people: number; event: EventState; signal: Signal | null; code: string; /** Still out there from before. */ alive: boolean; /** Has a bedroll standing somewhere. */ cot: boolean; boot: string }
  | { t: "refused"; why: string; code: "version" | "full" | "name" | "bad" }
  | { t: "enter"; body: number[]; hp: number; first: boolean; tick: number }
  | { t: "who"; add: Who[]; gone: number[] }
  | { t: "cell"; i: number; j: number; parts: Part[]; drops: Drop[]; spent: number[]; wear: [number, number][] }
  | { t: "part"; p: Part; n?: number; by: number } | { t: "gone"; ids: number[]; why: "shot" | "fell" | "salvage"; x: number; y: number; z: number }
  | { t: "crack"; id: number; hp: number } | { t: "door"; id: number; open: boolean }
  | { t: "no"; n: number; why: string }
  | { t: "drop"; d: Drop } | { t: "ungone"; id: number } | { t: "cache"; id: number; full: boolean }
  | { t: "shot"; id: number; x: number; y: number; z: number; dx: number; dy: number; dz: number; v: number; loud: number }
  | { t: "hit"; id: number; head: boolean; down: boolean; dmg: number } | { t: "hurt"; hp: number; dx: number; dz: number; dmg: number }
  | { t: "hp"; hp: number } | { t: "down"; id: number; on: boolean; by?: string }
  | { t: "me"; me: Partial<Me> } | { t: "box"; id: number; pack: Pack }
  | { t: "dead"; by: string; how: string; d: number; kept: string[]; lost: string[]; x: number; y: number; z: number; lived: number; built: number; last: string }
  | { t: "event"; e: EventState } | { t: "say"; kind: "radio" | "note" | "learn" | "warn"; text: string }
  | { t: "signal"; s: Signal | null } | { t: "warm"; warm: number; wet: number; fire: boolean }
  | { t: "squad"; code: string; mates: { id: number; name: string; hp: number; x: number; y: number; z: number; down: boolean }[] }
  | { t: "ping"; from: string; x: number; y: number; z: number; kind: string } | { t: "story"; group: number; name: string; by: string; parts: number; since: number; records: Record0[] }
  | { t: "records"; list: Record0[]; places: { group: number; name: string; x: number; z: number; by: string }[] }
  | { t: "voice"; from: number; data: unknown } | { t: "clock"; at: number; tick: number } | { t: "bye"; why: string };

// ---- Hot messages are bytes
export const OP_CMD = 1, OP_SNAP = 2, OP_SELF = 3;
export function packCommands(list: Command[]): ArrayBuffer {
  const v = new DataView(new ArrayBuffer(2 + list.length * 20)); v.setUint8(0, OP_CMD); v.setUint8(1, list.length); let o = 2;
  for (const c of list) { v.setUint32(o, c.seq, true); v.setUint16(o + 4, c.btn, true); v.setInt8(o + 6, c.mx); v.setInt8(o + 7, c.mz); v.setFloat32(o + 8, c.yaw, true); v.setFloat32(o + 12, c.pitch, true); v.setUint32(o + 16, c.seen, true); o += 20; }
  return v.buffer;
}
export function readCommands(v: DataView): Command[] | null {
  const n = v.getUint8(1); if (n > 16 || v.byteLength !== 2 + n * 20) return null; const out: Command[] = [];
  for (let i = 0, o = 2; i < n; i++, o += 20) { const yaw = v.getFloat32(o + 8, true), pitch = v.getFloat32(o + 12, true); if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return null; out.push({ seq: v.getUint32(o, true), btn: v.getUint16(o + 4, true), mx: Math.max(-127, v.getInt8(o + 6)), mz: Math.max(-127, v.getInt8(o + 7)), yaw, pitch, seen: v.getUint32(o + 16, true) }); }
  return out;
}
/** What goes over the wire has 32 bits; the page must predict with the same numbers. */
export const wire = (c: Command): Command => ({ ...c, yaw: Math.fround(c.yaw), pitch: Math.fround(c.pitch) });
export const POSE = { ground: 1, slide: 2, climb: 4, reload: 8, down: 16, sprint: 32, swim: 64, stitch: 128, heal: 256, fire: 512 } as const;
export interface Pose { id: number; x: number; y: number; z: number; yaw: number; pitch: number; vx: number; vy: number; vz: number; crouch: number; lean: number; ads: number; flags: number }
const ROW = 27;
export function packSnap(tick: number, poses: Pose[]): ArrayBuffer {
  const v = new DataView(new ArrayBuffer(7 + poses.length * ROW)); v.setUint8(0, OP_SNAP); v.setUint32(1, tick, true); v.setUint16(5, poses.length, true); let o = 7; const b = (n: number): number => Math.max(-127, Math.min(127, Math.round(n)));
  for (const p of poses) { v.setUint16(o, p.id, true); v.setInt32(o + 2, Math.round(p.x * 100), true); v.setInt32(o + 6, Math.round(p.y * 100), true); v.setInt32(o + 10, Math.round(p.z * 100), true); v.setInt16(o + 14, Math.round((((p.yaw + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI) * 10000), true); v.setInt16(o + 16, Math.round(p.pitch * 10000), true); v.setInt8(o + 18, b(p.vx * 8)); v.setInt8(o + 19, b(p.vy * 6)); v.setInt8(o + 20, b(p.vz * 8)); v.setInt8(o + 21, b(p.lean * 127)); v.setUint8(o + 22, Math.round(p.crouch * 255)); v.setUint8(o + 23, Math.round(p.ads * 255)); v.setUint16(o + 24, p.flags, true); v.setUint8(o + 26, 0); o += ROW; }
  return v.buffer;
}
export function readSnap(v: DataView): { tick: number; poses: Pose[] } {
  const poses: Pose[] = [], n = v.getUint16(5, true); for (let i = 0, o = 7; i < n; i++, o += ROW) poses.push({ id: v.getUint16(o, true), x: v.getInt32(o + 2, true) / 100, y: v.getInt32(o + 6, true) / 100, z: v.getInt32(o + 10, true) / 100, yaw: v.getInt16(o + 14, true) / 10000, pitch: v.getInt16(o + 16, true) / 10000, vx: v.getInt8(o + 18) / 8, vy: v.getInt8(o + 19) / 6, vz: v.getInt8(o + 20) / 8, lean: v.getInt8(o + 21) / 127, crouch: v.getUint8(o + 22) / 255, ads: v.getUint8(o + 23) / 255, flags: v.getUint16(o + 24, true) }); return { tick: v.getUint32(1, true), poses };
}
export function packSelf(seq: number, s: Body): ArrayBuffer { const v = new DataView(new ArrayBuffer(8 + BODY_KEYS.length * 8)); v.setUint8(0, OP_SELF); v.setUint32(4, seq, true); BODY_KEYS.forEach((k, i) => v.setFloat64(8 + i * 8, s[k], true)); return v.buffer; }
export function readSelf(v: DataView, into: Body): number { BODY_KEYS.forEach((k, i) => { into[k] = v.getFloat64(8 + i * 8, true); }); return v.getUint32(4, true); }
