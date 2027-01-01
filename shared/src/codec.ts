import { SIM_FIELDS, type Command, type SimState } from "./sim";
import { clamp, wrapAngle } from "./math";
import type { Pose } from "./hitboxes";
import { NOISE_CELL, type Noise } from "./noise";
import { VEHICLES } from "./streaks";

/** Message ids for the binary channel. Everything low-rate goes through Colyseus state or JSON messages. */
export const MSG = { command: 1, snapshot: 2 } as const;

/** Growable little-endian writer, reused between messages. */
export class Writer {
  buf = new Uint8Array(4096); view = new DataView(this.buf.buffer); n = 0;
  reset() { this.n = 0; return this; }
  private need(k: number) {
    if (this.n + k <= this.buf.length) return;
    const b = new Uint8Array(this.buf.length * 2); b.set(this.buf); this.buf = b; this.view = new DataView(b.buffer);
  }
  u8(v: number) { this.need(1); this.view.setUint8(this.n, v); this.n += 1; }
  i8(v: number) { this.need(1); this.view.setInt8(this.n, v); this.n += 1; }
  u16(v: number) { this.need(2); this.view.setUint16(this.n, v, true); this.n += 2; }
  i16(v: number) { this.need(2); this.view.setInt16(this.n, clamp(Math.round(v), -32768, 32767), true); this.n += 2; }
  u32(v: number) { this.need(4); this.view.setUint32(this.n, v, true); this.n += 4; }
  f32(v: number) { this.need(4); this.view.setFloat32(this.n, v, true); this.n += 4; }
  f64(v: number) { this.need(8); this.view.setFloat64(this.n, v, true); this.n += 8; }
  /** Copy of the written bytes, safe to hand to a socket. */
  bytes() { return this.buf.slice(0, this.n); }
}
export class Reader {
  private view: DataView; n = 0;
  constructor(b: Uint8Array) { this.view = new DataView(b.buffer, b.byteOffset, b.byteLength); }
  get left() { return this.view.byteLength - this.n; }
  u8() { return this.view.getUint8(this.n++); }
  i8() { return this.view.getInt8(this.n++); }
  u16() { const v = this.view.getUint16(this.n, true); this.n += 2; return v; }
  i16() { const v = this.view.getInt16(this.n, true); this.n += 2; return v; }
  u32() { const v = this.view.getUint32(this.n, true); this.n += 4; return v; }
  f32() { const v = this.view.getFloat32(this.n, true); this.n += 4; return v; }
  f64() { const v = this.view.getFloat64(this.n, true); this.n += 8; return v; }
}

// ---- Commands (client -> server), 24 bytes

export const COMMAND_BYTES = 24;
export function writeCommand(w: Writer, c: Command) {
  w.u32(c.seq); w.u16(c.buttons); w.i8(Math.round(c.mx * 127)); w.i8(Math.round(c.my * 127));
  w.f32(c.yaw); w.f32(c.pitch); w.f64(c.view);
}
/** Rounds a command to what the wire can carry, so prediction uses exactly what the server will. */
export function quantizeCommand(c: Command) {
  c.mx = Math.round(clamp(c.mx, -1, 1) * 127) / 127; c.my = Math.round(clamp(c.my, -1, 1) * 127) / 127;
  c.yaw = Math.fround(c.yaw); c.pitch = Math.fround(clamp(c.pitch, -1.55, 1.55));
}
/** Returns null for anything malformed. Values are range-checked here, once. */
export function readCommand(b: Uint8Array): Command | null {
  if (b.byteLength !== COMMAND_BYTES) return null;
  const r = new Reader(b);
  const c: Command = { seq: r.u32(), buttons: r.u16(), mx: r.i8() / 127, my: r.i8() / 127, yaw: r.f32(), pitch: r.f32(), view: r.f64() };
  if (!Number.isFinite(c.yaw) || !Number.isFinite(c.pitch) || !Number.isFinite(c.view) || Math.abs(c.yaw) > 1e4) return null;
  c.mx = clamp(c.mx, -1, 1); c.my = clamp(c.my, -1, 1);
  c.pitch = clamp(c.pitch, Math.fround(-1.55), Math.fround(1.55));
  return c;
}

// ---- Snapshots (server -> client)

/** Entity flags, chosen so remote animation and audio need nothing else. */
export const FL = {
  grounded: 1, slide: 2, mantle: 4, climb: 8, ads: 16, reload: 32, sprint: 64, limp: 128,
  flash: 256, mega: 512, protected: 1024, shield: 2048, crouch: 4096, atv: 8192, car: 16384, juggernaut: 32768,
  /** Falling from a plane, and doing so under a parachute. */ dive: 65536, chute: 1 << 19, /** Leaning on it. */ horn: 131072, /** Steps that carry less far. */ quiet: 1 << 22,
  /** Third part of the vehicle's number, see rideFlags. */ truck: 1 << 18,
} as const;
export interface EntitySample extends Pose { id: number; flags: number; weapon: number; /** What is on that weapon, packed. */ fit?: number; /** Which way their vehicle points, when they are in one. */ head?: number }
const RIDING = FL.atv | FL.car | FL.truck;
/** Which vehicle, spread over three flags: the number of its kind in binary. */
export const rideFlags = (kind: number): number => (kind & 1 ? FL.atv : 0) | (kind & 2 ? FL.car : 0) | (kind & 4 ? FL.truck : 0);
/** Is this one of somebody's flags? */
export const flagged = (flags: number, flag: number): boolean => (flags & flag) !== 0;
export const rideOf = (flags: number): number => (flags & FL.atv ? 1 : 0) + (flags & FL.car ? 2 : 0) + (flags & FL.truck ? 4 : 0);
/** Set on the weapon's number when two bytes about its attachments follow. A bare gun costs nothing extra. */
const FITTED = 128;
export const ENTITY_BYTES = 17;
/** Steps per metre: 8 mm, and room for a map 500 m across. */
const POS = 130, ANG = 32768 / Math.PI;

export function writeEntity(w: Writer, e: EntitySample) {
  w.u8(e.id); w.u16(e.flags & 0xffff); w.u8(e.flags >>> 16);
  w.i16(e.x * POS); w.i16(e.y * POS); w.i16(e.z * POS);
  w.i16(Math.atan2(Math.sin(e.yaw), Math.cos(e.yaw)) * ANG); w.i16(e.pitch * ANG);
  w.u8(clamp(Math.round(e.eye * 120), 0, 255)); w.u8(e.weapon | (e.fit ? FITTED : 0)); w.u8(clamp(Math.round((e.size - 1) * 60), 0, 255));
  if (e.fit) w.u16(e.fit);
  if (e.flags & RIDING) w.i16(wrapAngle(e.head ?? e.yaw) * ANG);
}
export function readEntity(r: Reader): EntitySample {
  const id = r.u8(), flags = r.u16() | (r.u8() << 16), x = r.i16() / POS, y = r.i16() / POS, z = r.i16() / POS;
  const yaw = r.i16() / ANG, pitch = r.i16() / ANG, eye = r.u8() / 120, carried = r.u8(), size = 1 + r.u8() / 60;
  return { id, flags, x, y, z, yaw, pitch, eye, weapon: carried & ~FITTED, size, fit: carried & FITTED ? r.u16() : 0, ...(flags & RIDING ? { head: r.i16() / ANG } : {}) };
}

export function writeSim(w: Writer, s: SimState) { for (const f of SIM_FIELDS) w.f32(s[f]); }
export function readSim(r: Reader): SimState {
  const s = {} as SimState;
  for (const f of SIM_FIELDS) s[f] = r.f32();
  return s;
}
/** Fields that would visibly diverge if prediction were wrong, with the error tolerated for each. */
const TOLERANCE: Partial<Record<keyof SimState, number>> = {
  x: 0.004, y: 0.004, z: 0.004, vx: 0.03, vy: 0.03, vz: 0.03, eye: 0.02, mode: 0, crouched: 0, grounded: 0,
  leg: 0.01, legFloor: 0.01, ammo: 0, reload: 0.02, pounceCd: 0.05, hasPounce: 0, hasFlash: 0, hasMega: 0, hasShield: 0, flashT: 0.05, megaT: 0.05, shieldT: 0.05, size: 0.01, spin: 0.05, recP: 0.0005, recY: 0.0005, tac: 0.05, ads: 0.02,
  shots: 0, weapon: 0, holster: 0, holsterAmmo: 0, holsterCd: 0.05, fit: 0, holsterFit: 0, volley: 0, perks: 0, ride: 0, wheel: 0.02, skid: 0.05, doubleT: 0.05, juggT: 0.1, uavT: 0.1, droneT: 0.1, jamT: 0.1,
};
/** The same for the heading of a vehicle, in radians. */
const HEADING = 0.01;
const CHECK = Object.entries(TOLERANCE) as [keyof SimState, number][];
export function simDiffers(a: SimState, b: SimState): boolean {
  for (const [f, tol] of CHECK) if (Math.abs(a[f] - b[f]) > tol) return true;
  const turn = a.rideYaw - b.rideYaw; if (Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) > HEADING) return true; // Due south is both +π and -π
  return false;
}

export interface Snapshot {
  tick: number; ack: number; health: number; /** How much of the health is what is left of a Shield. */ shield: number; alive: boolean; protectedT: number;
  self: SimState | null; entities: EntitySample[]; shots: ShotEvent[]; noises: Noise[];
}
/** A shot fired by someone else: where it ended and on what. `chain` marks a bounce that starts where the one before it ended. */
export interface ShotEvent { id: number; chain: boolean; x: number; y: number; z: number; nx: number; ny: number; nz: number; surface: number }
/** Surface codes beyond the material list. */
export const SURFACE_BODY = 254, SURFACE_NONE = 255;
export function writeShot(w: Writer, s: ShotEvent) {
  w.u8(s.id | (s.chain ? 128 : 0)); w.i16(s.x * POS); w.i16(s.y * POS); w.i16(s.z * POS);
  w.i8(Math.round(s.nx * 127)); w.i8(Math.round(s.ny * 127)); w.i8(Math.round(s.nz * 127)); w.u8(s.surface);
}
/** Five bytes. The place is rounded here, so the exact one never leaves the server. */
export function writeNoise(w: Writer, n: Noise): void {
  w.u8(n.kind); w.u8(n.id); for (const v of [n.x, n.y, n.z]) w.i8(clamp(Math.round(v / NOISE_CELL), -128, 127));
}
export function readNoise(r: Reader): Noise {
  return { kind: r.u8(), id: r.u8(), x: r.i8() * NOISE_CELL, y: r.i8() * NOISE_CELL, z: r.i8() * NOISE_CELL };
}
export function readSnapshot(b: Uint8Array): Snapshot {
  const r = new Reader(b);
  const tick = r.u32(), ack = r.u32(), health = r.u16(), shield = r.u8(), bits = r.u8(), protectedT = r.u8() / 100;
  const self = bits & 2 ? readSim(r) : null;
  const entities: EntitySample[] = [];
  for (let n = r.u8(); n > 0; n--) entities.push(readEntity(r));
  const shots: ShotEvent[] = [];
  for (let n = r.u8(); n > 0; n--) { const id = r.u8(); shots.push({ id: id & 127, chain: id > 127, x: r.i16() / POS, y: r.i16() / POS, z: r.i16() / POS, nx: r.i8() / 127, ny: r.i8() / 127, nz: r.i8() / 127, surface: r.u8() }); }
  const noises: Noise[] = [];
  for (let n = r.u8(); n > 0; n--) noises.push(readNoise(r));
  return { tick, ack, health, shield, alive: (bits & 1) !== 0, protectedT, self, entities, shots, noises };
}
export function writeSnapshotHead(w: Writer, tick: number, ack: number, health: number, shield: number, alive: boolean, protectedT: number, self: SimState | null) {
  w.reset(); w.u32(tick); w.u32(ack); w.u16(Math.ceil(health)); w.u8(clamp(Math.ceil(shield), 0, 255)); w.u8((alive ? 1 : 0) | (self ? 2 : 0)); w.u8(clamp(Math.round(protectedT * 100), 0, 255));
  if (self) writeSim(w, self);
}
/** Moves a pose from the middle of a vehicle to where its driver sits: in a truck that is well in front. */
export function inSeat(e: EntitySample): EntitySample { const sit = VEHICLES[rideOf(e.flags)]?.sit ?? 0, head = e.head ?? 0; if (sit) { e.x -= Math.sin(head) * sit; e.z -= Math.cos(head) * sit; } return e; }
