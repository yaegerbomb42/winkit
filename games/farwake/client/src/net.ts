import { packCommands, PROTOCOL, readSelf, readSnap, WS_PATH, type Pose, type ToPage, type ToServer } from "../../shared/src/protocol.ts";
import type { Body, Command } from "../../shared/src/sim.ts";

/** The pass is all that says who somebody is. It never leaves this browser except to the game server, which keeps only a fingerprint. */
const KEY = "farwake.pass";
export function pass(): string { let t = localStorage.getItem(KEY); if (!t || !/^[A-Za-z0-9_-]{22,64}$/.test(t)) { t = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, ""); localStorage.setItem(KEY, t); } return t; }
export function usePass(t: string): boolean { const c = t.trim(); if (!/^[A-Za-z0-9_-]{22,64}$/.test(c)) return false; localStorage.setItem(KEY, c); return true; }

export type Link = "off" | "joining" | "on" | "lost" | "refused";
export class Net {
  private ws: WebSocket | null = null; link: Link = "off"; onMessage: (m: ToPage) => void = () => {}; onSnap: (tick: number, poses: Pose[]) => void = () => {}; onSelf: (seq: number, v: DataView) => void = () => {}; onLink: (l: Link, why: string) => void = () => {}; private tries = 0; private again = 0; private hello: ToServer | null = null; private why = ""; bytesIn = 0; ping = 0; private clock = 0; private stay = true;
  constructor(private base: string) {}
  join(name: string, squad?: string): void { this.stay = true; this.hello = { t: "hello", v: PROTOCOL, token: pass(), name, ...(squad ? { squad } : {}) }; this.open(); }
  private set(l: Link, why = ""): void { this.link = l; this.onLink(l, why); }
  private open(): void {
    clearTimeout(this.again); this.why = ""; if (this.link !== "lost") this.set("joining"); const ws = (this.ws = new WebSocket(this.base + WS_PATH)); ws.binaryType = "arraybuffer"; const slow = window.setTimeout(() => ws.close(), 9000);
    ws.onopen = () => ws.send(JSON.stringify(this.hello));
    ws.onmessage = (e: MessageEvent<string | ArrayBuffer>) => {
      if (ws !== this.ws) return; if (typeof e.data !== "string") { this.bytesIn += e.data.byteLength; const v = new DataView(e.data); if (v.getUint8(0) === 2) { const s = readSnap(v); this.onSnap(s.tick, s.poses); } else this.onSelf(v.getUint32(4, true), v); return; }
      this.bytesIn += e.data.length; const m = JSON.parse(e.data) as ToPage; if (m.t === "welcome") { clearTimeout(slow); this.tries = 0; this.set("on"); clearInterval(this.clock); this.clock = window.setInterval(() => this.send({ t: "clock", at: performance.now() }), 2000); } if (m.t === "clock") this.ping = this.ping ? this.ping * 0.7 + (performance.now() - m.at) * 0.3 : performance.now() - m.at; if (m.t === "refused") { this.stay = false; this.why = m.why; this.set("refused", m.why); } if (m.t === "bye") { this.why = m.why; if (/another tab/.test(m.why)) { this.stay = false; this.set("refused", m.why); } } this.onMessage(m);
    };
    ws.onclose = () => { clearTimeout(slow); clearInterval(this.clock); if (ws !== this.ws) return; this.ws = null; if (!this.stay) return; this.tries++; this.set("lost", this.why || (this.tries > 1 ? "The world can't be reached." : "The connection dropped.")); this.again = window.setTimeout(() => this.open(), Math.min(8000, 400 * 1.8 ** this.tries)); };
  }
  retry(): void { this.tries = 0; if (!this.ws) this.open(); }
  send(m: ToServer): void { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(m)); }
  commands(l: Command[]): void { if (this.ws?.readyState === 1 && l.length) this.ws.send(packCommands(l)); }
  leave(): void { this.stay = false; clearTimeout(this.again); clearInterval(this.clock); this.send({ t: "leave" }); const w = this.ws; this.ws = null; w?.close(1000); this.link = "off"; }
}
export { readSelf }; export type { Body };
