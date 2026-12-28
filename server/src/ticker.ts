import { TICK_RATE } from "@winkit/shared";

/**
 * One drift-corrected 60 Hz clock for every match in the process. `setInterval(16.67)` rounds to
 * whole milliseconds and slowly slips; scheduling against an absolute timeline does not.
 */
class Ticker {
  private rooms = new Set<() => void>();
  private next = 0;
  private timer: NodeJS.Timeout | null = null;
  // Measurements since the last read.
  private durations: number[] = []; private lateness: number[] = []; private skipped = 0; private ticks = 0; private since = performance.now();

  add(fn: () => void) {
    this.rooms.add(fn);
    if (!this.timer) { this.next = performance.now(); this.schedule(); }
    return () => { this.rooms.delete(fn); if (!this.rooms.size && this.timer) { clearTimeout(this.timer); this.timer = null; } };
  }
  private schedule() { this.timer = setTimeout(this.run, Math.max(0, this.next - performance.now())); }
  private run = () => {
    const step = 1000 / TICK_RATE;
    let now = performance.now();
    if (now < this.next - 0.5) { this.schedule(); return; }
    let n = 0;
    while (now >= this.next - 0.5 && n < 5) {
      this.lateness.push(now - this.next);
      const t = performance.now();
      for (const fn of this.rooms) fn();
      now = performance.now();
      this.durations.push(now - t); this.ticks++; this.next += step; n++;
    }
    if (now - this.next > step * 5) { // Stalled: drop the backlog rather than spiral.
      const lost = Math.floor((now - this.next) / step); this.skipped += lost; this.next += lost * step;
    }
    if (this.durations.length > 20000) { this.durations.splice(0, 10000); this.lateness.splice(0, 10000); }
    if (this.rooms.size) this.schedule(); else this.timer = null;
  };
  /** Returns and resets the figures gathered since the previous call. */
  read() {
    const q = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s.length ? +s[Math.min(s.length - 1, Math.floor(s.length * p))]!.toFixed(3) : 0; };
    const secs = (performance.now() - this.since) / 1000;
    const r = {
      seconds: +secs.toFixed(2), ticks: this.ticks, ticksPerSecond: +(this.ticks / secs).toFixed(2), skippedTicks: this.skipped,
      tickMs: { p50: q(this.durations, 0.5), p95: q(this.durations, 0.95), p99: q(this.durations, 0.99), max: q(this.durations, 1) },
      lateMs: { p50: q(this.lateness, 0.5), p99: q(this.lateness, 0.99), max: q(this.lateness, 1) },
      lateTicks: this.lateness.filter((l) => l > step60).length,
    };
    this.durations = []; this.lateness = []; this.ticks = 0; this.skipped = 0; this.since = performance.now();
    return r;
  }
}
const step60 = 1000 / TICK_RATE;
export const ticker = new Ticker();
export const traffic = { bytesOut: 0, messagesOut: 0, bytesIn: 0, messagesIn: 0 };
