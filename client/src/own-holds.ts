import { MODE, MOVE, clamp, type Ladder, type SimState, type Vec3, type WorldPhysics } from "@winkit/shared";
import { edgeAhead, grasp, handApart, ladderHere, onRungs, oneHanded, rung, slidingDown, type Edge } from "./footholds";

/** Where one of my hands holds on in the world, and how firmly from 0 to 1. */
export interface HandHold { at: Vec3; k: number }
const hand = (): HandHold => ({ at: { x: 0, y: 0, z: 0 }, k: 0 });
/** Metres in front of the rungs or behind an edge at which a palm rests. */
const PALM = 0.03;
/** Metres over the feet at which the hands run down a ladder, and from the middle of an edge to a palm on it. */
const SLIDE = 1.6, APART = 0.15;

/** What my own hands hold on to in first person, and how the view leans with them. */
export class OwnHolds {
  readonly left = hand(); readonly right = hand();
  /** Radians to add to the roll of the view. Only the roll: shots must go where the crosshair is. */
  roll = 0;
  private ladder: Ladder | null = null; private edge: Edge | null = null; private over = false; private single = false;

  /** `at` is where I am drawn. */
  update(s: SimState, at: Vec3, w: WorldPhysics, dt: number): void {
    const climbing = s.mode === MODE.climb, over = s.mode === MODE.mantle, ease = (r: number): number => 1 - Math.exp(-r * dt);
    if (climbing) { this.ladder = ladderHere(w.ladders, at.x, at.y, at.z) ?? this.ladder; this.edge = null; }
    if (over && !this.over) this.begin(s, w);
    this.over = over;
    const l = climbing ? this.ladder : null, e = over ? this.edge : null, firm = e ? grasp(e, at.x, at.z) : 0;
    if (l) { this.onLadder(this.left, l, at.y, -1, s.vy); this.onLadder(this.right, l, at.y, 1, s.vy); }
    if (e) for (const [h, side] of [[this.left, -1], [this.right, 1]] as const) { h.at.x = e.x + e.ax * PALM - e.az * side * APART; h.at.y = e.y + PALM; h.at.z = e.z + e.az * PALM + e.ax * side * APART; }
    const left = l ? 1 : firm, right = this.single && e ? 0 : left; this.left.k += (left - this.left.k) * ease(16); this.right.k += (right - this.right.k) * ease(16);
    // The body swings to the hand that holds, and tips over as it goes over
    const pace = clamp(s.vy / MOVE.climb, -1, 1), lean = l ? Math.sin((at.y / 0.8) * Math.PI * 2) * 0.011 * Math.abs(pace) * (1 - slidingDown(s.vy)) : 0, half = over ? Math.sin(clamp(s.modeT / Math.max(s.mdur, 0.01), 0, 1) * Math.PI) : 0;
    this.roll += (lean + half * (this.single ? 0.045 : 0.02) - this.roll) * ease(14);
  }
  private begin(s: SimState, w: WorldPhysics): void {
    const v = Math.hypot(s.vx, s.vz) || 1, off = this.ladder && Math.hypot(this.ladder.x0 - s.fx, this.ladder.z0 - s.fz) < 2; this.ladder = null;
    this.edge = off ? null : edgeAhead(w, s.fx, s.fy, s.fz, s.vx / v, s.vz / v); this.single = !!this.edge && oneHanded(this.edge, v);
  }
  private onLadder(h: HandHold, l: Ladder, y: number, side: number, vy: number): void {
    const r = rung(l, y, false, side > 0), slide = slidingDown(vy), n = PALM + r.off * 0.1 * (1 - slide);
    onRungs(l, side * handApart(slide), r.y + (y + SLIDE - r.y) * slide, h.at); h.at.x += l.nx * n; h.at.z += l.nz * n;
  }
}
