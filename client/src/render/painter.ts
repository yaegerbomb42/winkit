import { paint, type Painted } from "./painted";

/* Runs as a worker: paints one surface and hands its pixels over without copying them. */
export interface PaintRequest { name: Painted; size: number }
interface Host { onmessage: ((e: MessageEvent<PaintRequest>) => void) | null; postMessage(message: unknown, transfer: Transferable[]): void }
const host = self as unknown as Host;
host.onmessage = (e) => { const p = paint(e.data.name, e.data.size); host.postMessage(p, [p.colour.buffer, p.normal.buffer, p.rough.buffer]); };
