import * as THREE from "three";
import { CAMERA, DT, LETHALS, clamp, facing, flyCamera, stuck, type CameraRow, type LethalAct, type ServerMessages, type Vec3, type WorldPhysics } from "@winkit/shared";
import type { AudioSystem } from "./audio";
import { kitMaterial } from "./render/kit";
import { cameraShape } from "./render/trinkets";
import { isTouch } from "./settings";

/** What this needs from the game around it. */
export interface GadgetHost {
  readonly scene: THREE.Scene; readonly pbr: boolean; readonly audio: AudioSystem;
  phys(): WorldPhysics; me(): number; ask(act: LethalAct): void; look: { yaw: number; pitch: number }; explosion(p: Vec3, radius: number): void; notice(t: string): void;
}
interface Seen { row: CameraRow; acc: number; mesh: THREE.Mesh }
const ALONG = new THREE.Vector3(0, 0, 1), /** How far up and down a camera turns. */ TILT = 1.1, CAMERA_FOV = 96;
/** Smallest way from one heading to another. */
const turned = (from: number, to: number): number => Math.atan2(Math.sin(to - from), Math.cos(to - from));

/** The player's side of the third pocket: cameras on walls, looking through your own, and how sick a dart made you. */
export class Gadgets {
  readonly fov = CAMERA_FOV; pocket: ServerMessages["lethal"] = { kind: 0, left: 0 };
  private cams = new Map<number, Seen>(); private shape: THREE.BufferGeometry | null = null; private thrownAt = 0; private sickT = 0;
  /** The camera being looked through, which way it points by itself, and where the player was looking before. */
  private view: { id: number; yaw: number; pitch: number; back: { yaw: number; pitch: number } } | null = null;
  private readonly line = document.createElement("div"); private readonly frame = document.createElement("div"); private shown = "";
  constructor(private readonly h: GadgetHost) {
    this.line.className = "lethal"; this.line.hidden = true; this.frame.className = "camview"; this.frame.hidden = true;
    this.frame.innerHTML = `<b>Camera</b><p>${isTouch ? "Tap FIRE to blow it up, LOOK to leave" : "Click to blow it up &nbsp; <kbd>K</kbd> leave"}</p>`;
  }
  mount(hud: HTMLElement): void { hud.append(this.line, this.frame); }

  // ---- What the server says

  reset(rows: readonly CameraRow[] = []): void { this.leave(false); for (const id of [...this.cams.keys()]) this.drop(id); for (const r of rows) this.put(r); this.pocket = { kind: 0, left: 0 }; this.sickT = 0; }
  put(row: CameraRow): void {
    const old = this.cams.get(row.id), mesh = old?.mesh ?? new THREE.Mesh((this.shape ??= cameraShape()), kitMaterial(this.h.pbr, 0.8)); if (!old) { this.h.scene.add(mesh); if (row.owner !== this.h.me()) this.h.audio.at("axeThrow", row, 0.6, 25, 1.2); }
    this.cams.set(row.id, { row, acc: 0, mesh }); if (stuck(row)) { this.h.audio.at("arrowHit", row, 0.7, 25, 0.8); if (row.owner === this.h.me()) this.h.notice(isTouch ? "Camera is up. Tap LOOK" : "Camera is up. Press K to look"); }
  }
  gone(m: ServerMessages["camGone"]): void { if (this.view?.id === m.id) this.leave(false); this.drop(m.id); if (m.boom) this.h.explosion(m, CAMERA.radius); else this.h.audio.at("hit_metal", m, 0.6, 30); }
  private drop(id: number): void { const c = this.cams.get(id); if (c) this.h.scene.remove(c.mesh); this.cams.delete(id); }
  /** Poisoned for this long; 0 when a field kit got it out. */
  sicken(seconds: number): void { this.sickT = seconds; }
  get sick(): number { return Math.min(1, this.sickT); }

  // ---- What the player does

  /** My newest camera that has stuck to something. */
  private get mine(): CameraRow | undefined { return [...this.cams.values()].map((c) => c.row).filter((r) => r.owner === this.h.me() && stuck(r)).at(-1); }
  get looking(): boolean { return this.view !== null; }
  /** Where the body goes on looking while the eyes are elsewhere. */
  get body(): { yaw: number; pitch: number } { return this.view?.back ?? this.h.look; }
  throwOne(): void { if (this.view) { this.leave(); return; } if (!this.pocket.left) { this.h.audio.play("dry", 0.5); return; } this.thrownAt = this.h.look.yaw; this.h.ask("throw"); this.h.audio.play("axeThrow", 0.6, 1.2); }
  toggle(): void {
    if (this.view) { this.leave(); return; } const c = this.mine; if (!c) { this.h.audio.play("dry", 0.5); return; }
    const to = facing(c, this.thrownAt), { yaw, pitch } = this.h.look; this.view = { id: c.id, ...to, back: { yaw, pitch } }; Object.assign(this.h.look, to); this.h.ask("look"); this.h.audio.play("beep", 0.5, 1.4);
  }
  leave(tell = true): void { if (!this.view) return; Object.assign(this.h.look, this.view.back); this.view = null; if (tell) this.h.ask("leave"); }
  blow(): void { this.h.ask("blow"); }
  /** Where the camera looks from, with the view held to what it can turn to. */
  eye(): Vec3 | null {
    const v = this.view, c = v && this.cams.get(v.id)?.row; if (!v || !c) return null;
    this.h.look.yaw = v.yaw + clamp(turned(v.yaw, this.h.look.yaw), -CAMERA.turn, CAMERA.turn); this.h.look.pitch = clamp(this.h.look.pitch, -TILT, TILT); return c;
  }

  // ---- Every frame

  update(dt: number): void {
    this.sickT = Math.max(0, this.sickT - dt);
    for (const [id, c] of this.cams) {
      let { row, acc } = c; acc += dt; while (acc >= DT) { acc -= DT; if (!stuck(row)) row = flyCamera(row, this.h.phys()); } this.cams.set(id, { ...c, row, acc });
      c.mesh.position.set(row.x, row.y, row.z); c.mesh.visible = this.view?.id !== id; if (stuck(row)) c.mesh.quaternion.setFromUnitVectors(ALONG, new THREE.Vector3(row.nx, row.ny, row.nz)); else { c.mesh.rotation.x += dt * 11; c.mesh.rotation.y += dt * 7; }
    }
  }
  /** The corner of the screen that says what is left. Touches the page only when that changes. */
  draw(on: boolean): void {
    const n = on ? this.pocket.left : 0, up = on && !!this.mine, key = `${n}|${up}|${this.looking}|${on}`; if (key === this.shown) return; this.shown = key; this.frame.hidden = !this.looking || !on;
    this.line.hidden = (!n && !up) || this.looking; const name = LETHALS[this.pocket.kind]?.name ?? ""; this.line.innerHTML = `${n ? `<span><kbd>N</kbd>${name}<b>×${n}</b></span>` : ""}${up ? `<span class="up"><kbd>K</kbd>Look through it</span>` : ""}`;
    if (isTouch) { const show = (q: string, yes: boolean): void => { const e = document.querySelector<HTMLElement>(`#touch [data-l="${q}"]`); if (e) e.hidden = !yes; }; show("throw", n > 0 && !this.looking); show("look", up); }
  }
}
