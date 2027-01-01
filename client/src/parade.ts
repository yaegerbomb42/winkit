import type { EntitySample, WorldPhysics } from "@winkit/shared";
import type { AudioSystem } from "./audio";
import { finishOf } from "./finish";
import { MARCH, cheerAt, lensAt, marchAt, planMarch, type March } from "./march";
import type { Soldier } from "./render/soldier";
import type { View } from "./render/view";

/** Seconds between two bursts of gold, and where those who won with them stand: to the side and back, in metres. */
const GOLD_EVERY = 0.9, FLANKS = [[0, 0], [-1.3, 0.9], [1.3, 0.9], [0, 1.9]] as const;
const TAU = Math.PI * 2, FOV = 48;
export interface Paraders { /** The winner first, then whoever is still up beside them. */ stage: readonly EntitySample[]; dress: (s: Soldier, id: number) => void; pose: (id: number) => number; calm: boolean }

/** The winner walks, the camera comes round to face them, gold goes up. Seen by everybody, wherever the match ended. */
export class Parade {
  private show: Paraders | null = null; private march: March = { yaw: 0, length: 0 }; private t = 0; private burst = 0; private done: () => void = () => {};
  constructor(private view: View, public phys: WorldPhysics, private audio: AudioSystem) {}
  get playing(): boolean { return this.show !== null; }
  get seconds(): number { return this.t; }
  play(show: Paraders, done: () => void): void { const w = show.stage[0]; if (!w) { done(); return; } this.view.clearPeople(); this.view.loose.glow(false); this.show = show; this.march = planMarch(this.phys, w, w.yaw); this.t = this.burst = 0; this.done = done; }
  /** Ends it, and goes on to what follows. */
  stop(): void { if (!this.show) return; this.drop(); this.done(); }
  /** Ends it with nothing to follow: the next match is on. */
  drop(): void { if (this.show) this.view.loose.glow(true); this.show = null; this.view.clearPeople(); }

  /** `clock` is the time that really passed, see KillCam.update. */
  update(dt: number, clock = dt): void {
    const s = this.show, w = s?.stage[0]; if (!s || !w) return; this.t += clock; if (this.t >= MARCH.seconds) { this.stop(); return; }
    const at = marchAt(this.phys, w, this.march, this.t); s.stage.slice(0, FLANKS.length).forEach((e, i) => this.stand(s, e, i, at, dt)); this.gold(at, s.calm);
    const { pos, look } = lensAt(this.phys, at, this.march.yaw, this.t, w.size), cam = this.view.camera;
    cam.position.set(pos.x, pos.y, pos.z); cam.up.set(0, 1, 0); cam.lookAt(look.x, look.y, look.z); cam.updateMatrixWorld(); this.view.setFov(FOV); this.audio.listener(cam.position, cam.rotation.y, cam.rotation.x);
  }
  private stand(s: Paraders, e: EntitySample, i: number, at: { x: number; y: number; z: number }, dt: number): void {
    const [side, back] = FLANKS[i]!, { yaw } = this.march, c = Math.cos(yaw), n = Math.sin(yaw), a = this.view.actor(e.id, e.weapon).soldier;
    a.root.visible = true; s.dress(a, e.id); a.update({ ...e, x: at.x + c * side + n * back, y: at.y, z: at.z - n * side + c * back, yaw, pitch: cheerAt(this.t, i), head: yaw }, dt, null, this.phys);
    if (this.t > MARCH.walk || this.march.length < 1) a.strike(s.pose(e.id), this.t);
  }
  private gold(at: { x: number; y: number; z: number }, calm: boolean): void {
    if (this.t < this.burst) return; this.burst = this.t + GOLD_EVERY * (calm ? 3 : 1); const a = Math.random() * TAU, p = { x: at.x + Math.cos(a) * 1.9, y: at.y + 0.4, z: at.z + Math.sin(a) * 1.9 };
    this.view.effects.finish(p, 0, 1, { ...finishOf({ weapon: 0, distance: 0, region: 0 }, 1, 3, calm), rings: 0 });
  }
}
