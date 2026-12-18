// Unified driving input: keyboard, gamepad and touch, plus pointer look.
// The game loop calls read() once per frame; discrete actions (camera, pause,
// recover…) are delivered through onAction so menus stay out of the physics.
import { clamp } from './noise';

export interface DriveInput {
  steer: number;     // -1 .. 1
  throttle: number;  // 0 .. 1
  brake: number;     // 0 .. 1
  handbrake: boolean;
  boost: boolean;
}

export type InputAction = 'camera' | 'recover' | 'pause' | 'mute' | 'time' | 'newSeed' | 'ghost';

const STEER_KEYS = new Set(['KeyA', 'ArrowLeft', 'KeyD', 'ArrowRight']);
const PREVENT = new Set(['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

/** Text fields keep their keystrokes: no driving input, no preventDefault. */
function isEditable(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  const tag = el.tagName.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true;
}

export class InputManager {
  keys: Record<string, boolean> = {};
  touch = { left: false, right: false, gas: false, brake: false, hb: false };
  onAction: (a: InputAction) => void = () => {};
  private padPrev: boolean[] = [];
  private pad = { steer: 0, throttle: 0, brake: 0, handbrake: false };
  private look = { dx: 0, dy: 0 };
  private dragging = false;

  constructor() {
    if (typeof addEventListener === 'function') {
      addEventListener('keydown', (e: KeyboardEvent) => {
        if (isEditable(e.target)) return;
        if (PREVENT.has(e.code)) e.preventDefault();
        this.keys[e.code] = true;
        if (e.repeat) return;
        if (e.code === 'KeyC') this.onAction('camera');
        else if (e.code === 'KeyR') this.onAction('recover');
        else if (e.code === 'Escape') this.onAction('pause');
        else if (e.code === 'KeyM') this.onAction('mute');
        else if (e.code === 'KeyT') this.onAction('time');
        else if (e.code === 'KeyN') this.onAction('newSeed');
        else if (e.code === 'KeyG') this.onAction('ghost');
      });
      addEventListener('keyup', (e: KeyboardEvent) => { this.keys[e.code] = false; });
      addEventListener('blur', () => {
        this.keys = {};
        this.touch = { left: false, right: false, gas: false, brake: false, hb: false };
        this.dragging = false;
        this.look = { dx: 0, dy: 0 };
      });
    }
    this.bindTouch('tL', (v) => (this.touch.left = v));
    this.bindTouch('tR', (v) => (this.touch.right = v));
    this.bindTouch('tG', (v) => (this.touch.gas = v));
    this.bindTouch('tB', (v) => (this.touch.brake = v));
    this.bindTouch('tHB', (v) => (this.touch.hb = v));
  }

  /** Mouse / touch drag look on the 3D canvas. */
  attachLook(canvas: HTMLElement) {
    if (!canvas || !canvas.addEventListener) return;
    canvas.addEventListener('pointerdown', () => { this.dragging = true; });
    addEventListener('pointerup', () => { this.dragging = false; });
    addEventListener('pointermove', (e: PointerEvent) => {
      if (!this.dragging) return;
      this.look.dx += e.movementX || 0;
      this.look.dy += e.movementY || 0;
    });
  }

  /** Consume accumulated pointer-look deltas. */
  takeLook(): { dx: number; dy: number } {
    const out = this.look;
    this.look = { dx: 0, dy: 0 };
    return out;
  }

  private bindTouch(id: string, set: (v: boolean) => void) {
    const el = typeof document !== 'undefined' ? document.getElementById(id) : null;
    if (!el || !el.addEventListener) return;
    const on = (e: Event) => { e.preventDefault?.(); set(true); };
    const off = (e: Event) => { e.preventDefault?.(); set(false); };
    el.addEventListener('pointerdown', on);
    el.addEventListener('pointerup', off);
    el.addEventListener('pointercancel', off);
    el.addEventListener('pointerleave', off);
  }

  private pollPad() {
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    const gp = pads && pads[0];
    if (!gp) { this.pad = { steer: 0, throttle: 0, brake: 0, handbrake: false }; return; }
    const ax = gp.axes[0] ?? 0;
    let steer = Math.abs(ax) > 0.12 ? ax : 0;
    if (gp.buttons[14]?.pressed) steer -= 1;
    if (gp.buttons[15]?.pressed) steer += 1;
    const rt = gp.buttons[7]?.value ?? 0;
    const lt = gp.buttons[6]?.value ?? 0;
    const throttle = Math.max(rt, gp.buttons[0]?.pressed ? 1 : 0);
    const brake = Math.max(lt, gp.buttons[1]?.pressed ? 1 : 0);
    const handbrake = !!(gp.buttons[2]?.pressed || gp.buttons[5]?.pressed);
    this.pad = { steer: clamp(steer, -1, 1), throttle, brake, handbrake };
    const edge = (i: number) => {
      const pressed = !!gp.buttons[i]?.pressed;
      const was = this.padPrev[i];
      this.padPrev[i] = pressed;
      return pressed && !was;
    };
    if (edge(3)) this.onAction('camera');
    if (edge(8)) this.onAction('recover');
    if (edge(9)) this.onAction('pause');
    // keep unread button states fresh so a press while paused doesn't double-fire
    for (let i = 0; i < gp.buttons.length; i++) if (i !== 3 && i !== 8 && i !== 9) this.padPrev[i] = !!gp.buttons[i]?.pressed;
  }

  read(): DriveInput {
    this.pollPad();
    const k = this.keys;
    let steer = 0;
    if (k['KeyA'] || k['ArrowLeft'] || this.touch.left) steer -= 1;
    if (k['KeyD'] || k['ArrowRight'] || this.touch.right) steer += 1;
    steer += this.pad.steer;
    const throttle = Math.max(k['KeyW'] || k['ArrowUp'] || this.touch.gas ? 1 : 0, this.pad.throttle);
    const brake = Math.max(k['KeyS'] || k['ArrowDown'] || this.touch.brake ? 1 : 0, this.pad.brake);
    return {
      steer: clamp(steer, -1, 1),
      throttle: clamp(throttle, 0, 1),
      brake: clamp(brake, 0, 1),
      handbrake: !!(k['Space'] || this.touch.hb || this.pad.handbrake),
      boost: !!(k['ShiftLeft'] || k['ShiftRight']),
    };
  }
}
