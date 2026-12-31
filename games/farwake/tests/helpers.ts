import { WebSocket } from "ws";
import { packCommands, PROTOCOL, readSelf, readSnap, WS_PATH, type Pose, type ToPage, type ToServer } from "../shared/src/protocol.ts";
import { newBody, type Body, type Command } from "../shared/src/sim.ts";

/** A player made of nothing but a socket. */
export class Puppet {
  ws!: WebSocket; id = 0; said: ToPage[] = []; body: Body = newBody(0, 0, 0); ack = 0; tick = 0; poses = new Map<number, Pose>(); seq = 0; bytes = 0; closed = 0;
  constructor(readonly token = Array.from({ length: 32 }, () => "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(Math.random() * 36)]).join(""), readonly name = "Tester") {}
  async join(port: number, squad?: string): Promise<this> {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}${WS_PATH}`); this.ws.binaryType = "arraybuffer"; this.closed = 0;
    this.ws.on("message", (d, bin) => { this.bytes += (d as Buffer).length ?? (d as ArrayBuffer).byteLength; if (bin) { const v = new DataView(d as unknown as ArrayBuffer); if (v.getUint8(0) === 2) { const s = readSnap(v); this.tick = s.tick; for (const p of s.poses) this.poses.set(p.id, p); } else this.ack = readSelf(v, this.body); } else { const m = JSON.parse(Buffer.from(d as ArrayBuffer).toString()) as ToPage; if (m.t === "welcome") this.id = m.id; this.said.push(m); } });
    this.ws.on("close", (c) => { this.closed = c; }); await new Promise((ok, bad) => { this.ws.once("open", ok); this.ws.once("error", bad); }); this.tell({ t: "hello", v: PROTOCOL, token: this.token, name: this.name, ...(squad ? { squad } : {}) }); await this.wait("welcome"); return this;
  }
  tell(m: ToServer): void { this.ws.send(JSON.stringify(m)); }
  find<T extends ToPage["t"]>(t: T, f: (m: Extract<ToPage, { t: T }>) => boolean = () => true): Extract<ToPage, { t: T }> | undefined { return this.said.findLast((m) => m.t === t && f(m as never)) as never; }
  async wait<T extends ToPage["t"]>(t: T, f: (m: Extract<ToPage, { t: T }>) => boolean = () => true, ms = 4000): Promise<Extract<ToPage, { t: T }>> { const end = Date.now() + ms; for (;;) { const m = this.find(t, f); if (m) return m; if (Date.now() > end) throw new Error(`${this.name} waited for ${t}`); await sleep(10); } }
  async enter(where: "frontier" | "wild" | "squad" | "shelter" = "frontier"): Promise<void> { this.tell({ t: "enter", where }); const m = await this.wait("enter"); readBody(m.body, this.body); }
  act(btn: number, o: Partial<Command> = {}, n = 2): void { const l: Command[] = []; for (let i = 0; i < n; i++) l.push({ seq: ++this.seq, btn, mx: 0, mz: 0, yaw: this.body.yaw, pitch: this.body.pitch, seen: this.tick, ...o }); this.ws.send(packCommands(l)); }
}
import { BODY_KEYS } from "../shared/src/sim.ts";
const readBody = (from: number[], to: Body): void => BODY_KEYS.forEach((k, i) => { to[k] = from[i]!; });
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** Puts somebody somewhere, for tests only: the server has no such message. */
export function place(b: Body, x: number, y: number, z: number, yaw = 0): void { b.x = x; b.y = y; b.z = z; b.vx = b.vy = b.vz = 0; b.yaw = yaw; b.ground = 1; }
