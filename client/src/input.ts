import { actionFor } from "./controls";
import { BTN, clamp } from "@winkit/shared";
import { isTouch, settings } from "./settings";

const KEYS: Record<string, number> = {
  Space: BTN.jump, KeyC: BTN.crouch, ControlLeft: BTN.crouch, KeyR: BTN.reload, KeyF: BTN.pounce, KeyX: BTN.flash, KeyZ: BTN.mega, KeyG: BTN.shield, Digit1: BTN.pounce, Digit2: BTN.flash, Digit3: BTN.mega, Digit4: BTN.shield, KeyE: BTN.use, KeyT: BTN.swap,
};
const PAD: [number, number][] = [[7, BTN.fire], [6, BTN.ads], [0, BTN.jump], [1, BTN.crouch], [2, BTN.reload], [5, BTN.pounce], [4, BTN.flash], [3, BTN.mega], [11, BTN.shield], [10, BTN.sprint], [13, BTN.use], [12, BTN.swap]];
/** What the controller does instead while building. */
const BUILD_PAD: readonly [number, BuildAct][] = [[4, "prev"], [5, "next"], [2, "turn"]], PAD_BUILD = 1 << 14;
/** What building takes over: the trigger places, the rest is not for a hand that holds a plank. */
const NOT_BUILDING = BTN.fire | BTN.ads | BTN.reload;
const DOUBLE_TAP = 280;
/** Menu directions on the stick, in the bits above the pad's own buttons. */
const NAV = { up: 1 << 20, down: 1 << 21, left: 1 << 22, right: 1 << 23 };

/** While watching others: arrow keys and shoulder buttons go to the previous or next player. */
const WATCH_KEYS: Record<string, -1 | 1> = { ArrowLeft: -1, ArrowRight: 1 }, WATCH_PAD = { prev: 1 << 4, next: 1 << 5 };

/** Start or end building, choose piece `i`, the next or the previous one, or turn the one in hand. */
export type BuildAct = "toggle" | "pick" | "next" | "prev" | "turn";

/** Mouse and keyboard, gamepad and touch, merged into one command. Look applies the moment it happens. */
export class Input {
  yaw = 0; pitch = 0;
  /** Extra look multiplier while zoomed. */
  zoom = 1;
  locked = false; scoreboard = false; /** Full map, held open or toggled. */ map = false; /** Push to talk is down. */ talk = false; touching = false;
  usingPad = false;
  onMenu: (act: "up" | "down" | "left" | "right" | "ok" | "back") => void = () => {};
  /** Call in the next streak reward. */ onStreak: () => void = () => {}; /** Call in the class. */ onClass: () => void = () => {}; /** Buy the team back. */ onBuy: () => void = () => {}; /** Wants to look the weapon over. */ onInspect: () => void = () => {}; /** Wants to write to the others. */ onChat: () => void = () => {}; /** Points at something. */ onPing: () => void = () => {}; /** Throw a camera, or look through one. */ onLethal: (act: "throw" | "look") => void = () => {};
  /** Previous or next player, asked for while watching. */ onWatch: (dir: -1 | 1) => void = () => {};
  onBuild: (act: BuildAct, i?: number) => void = () => {};
  /** In build mode: the trigger is down as of the last tick, or went down and up again since somebody asked. */ private placing = false; private placed = false;
  takePlacing(): boolean { const was = this.placing || this.placed; this.placed = false; return was; }
  onLock: (on: boolean) => void = () => {}; onLook: (dx: number, dy: number) => void = () => {}; onGesture: () => void = () => {}; onEscape: () => void = () => {};
  private held = 0; private tapped = 0; private keys = new Set<string>(); private tac = false; private lastShift = 0; private adsOn = false; private crouchOn = false;
  private stick = { x: 0, y: 0 }; private touchBtn = 0; private padPrev = 0; private padTac = false;
  /** Whether game input is wanted at all (a match is on screen). */
  active = false;

  private resetTouch?: () => void;
  constructor(private canvas: HTMLCanvasElement) {
    document.addEventListener("pointerlockchange", () => {
      this.locked = document.pointerLockElement === canvas;
      if (!this.locked) this.release();
      this.onLock(this.locked);
    });
    document.addEventListener("mousemove", (e) => {
      // Some browsers report a huge jump on the first events after locking.
      if (!this.locked || Math.abs(e.movementX) > 600 || Math.abs(e.movementY) > 600) return;
      this.look(e.movementX * 0.0021 * settings.sensitivity, e.movementY * 0.0021 * settings.sensitivity);
    });
    document.addEventListener("mousedown", (e) => { this.onGesture(); if (!this.locked) return; if (this.watching) { if (e.button === 0) this.onWatch(1); if (e.button === 2) this.onWatch(-1); return; } if (e.button === 0) this.press(BTN.fire, e.timeStamp); if (e.button === 1) { e.preventDefault(); this.onPing(); } if (e.button === 2) { if (this.building) this.onBuild("turn"); else this.pressAds(); } });
    document.addEventListener("mouseup", (e) => { if (e.button === 0) this.held &= ~BTN.fire; if (e.button === 2) this.held &= ~BTN.ads; });
    document.addEventListener("wheel", (e) => { if (!this.captured) return; e.preventDefault(); if (this.watching) return; if (this.building) this.onBuild(e.deltaY < 0 ? "prev" : "next"); else this.tap(BTN.swap, e.timeStamp); }, { passive: false });
    document.addEventListener("contextmenu", (e) => { if (this.active) e.preventDefault(); });
    addEventListener("keydown", (e) => this.key(e, true)); addEventListener("keyup", (e) => this.key(e, false));
    const lostFocus = () => {
      this.release();
      if (this.captured) this.unlock();
    };
    addEventListener("blur", lostFocus);
    document.addEventListener("visibilitychange", () => { if (document.hidden) lostFocus(); });
    document.addEventListener("pointerlockerror", () => {
      if (this.active && !this.locked) { this.release(); this.onLock(false); }
    });
    if (isTouch) this.buildTouch();
  }
  lock() {
    if (isTouch) { this.touching = true; this.onLock(true); return; }
    // Raw mouse input where the browser has it; plain pointer lock otherwise.
    const ask = (o?: object) => (this.canvas.requestPointerLock as (o?: object) => Promise<void> | undefined).call(this.canvas, o);
    const failed = () => { if (this.active && !this.locked) { this.release(); this.onLock(false); } };
    const fallback = (error: unknown) => {
      if (!(error instanceof Error) || error.name !== "NotSupportedError") return failed();
      try { ask()?.catch(failed); } catch { failed(); }
    };
    try { ask({ unadjustedMovement: true })?.catch(fallback); } catch (e) { fallback(e); }
  }
  unlock() { if (this.touching) { this.touching = false; this.release(); } if (document.pointerLockElement) document.exitPointerLock(); else if (isTouch) this.onLock(false); }
  get captured() { return this.locked || this.touching; }
  /** Looking over someone's shoulder: presses choose whom to watch and never reach the game. Nothing pressed carries over, either way. */
  get watching() { return this.spectate; }
  set watching(on: boolean) { if (on === this.spectate) return; this.spectate = on; this.held = this.tapped = this.touchBtn = this.urgent = 0; this.tac = this.adsOn = this.crouchOn = false; }
  private spectate = false;
  /** With a piece in hand instead of a gun. A trigger held across the change does nothing until it is let go. */
  get building(): boolean { return this.piece; }
  set building(on: boolean) { if (on === this.piece) return; this.piece = on; this.held &= ~NOT_BUILDING; this.tapped &= ~NOT_BUILDING; this.touchBtn &= ~NOT_BUILDING; this.padSpent |= this.padMenu; this.adsOn = this.placing = this.placed = false; }
  private piece = false;
  private look(dx: number, dy: number) {
    dx *= this.zoom; dy *= this.zoom * (settings.invertY ? -1 : 1);
    this.yaw -= dx; this.pitch = clamp(this.pitch - dy, -1.5, 1.5);
    if (Math.abs(this.yaw) > 1000) this.yaw %= Math.PI * 2;
    this.onLook(dx, dy);
  }
  /** An action was pressed since the last simulation tick, and when. The game answers it in this very frame. */
  urgent = 0;
  private press(b: number, at = performance.now()) { this.held |= b; this.tap(b, at); }
  /** For things that have no release, like the wheel: down for one tick only. */
  private tap(b: number, at: number) { this.tapped |= b; if (!this.urgent) this.urgent = at; }
  private pressAds() { if (settings.toggleAds) this.adsOn = !this.adsOn; else this.press(BTN.ads); }
  private release() { this.resetTouch?.(); this.touchBtn = 0; this.lastShift = -Infinity; this.crouchOn = this.map = this.placing = this.placed = false; this.held = this.tapped = this.urgent = 0; this.keys.clear(); this.tac = false; this.scoreboard = this.talk = false; this.adsOn = false; }
  /** Nothing is held any more, as when the keys go to a text box. */
  letGo(): void { this.release(); }
  /** Drops toggles, e.g. on respawn. */
  reset() { this.adsOn = this.crouchOn = false; this.tapped = 0; this.map = this.building = false; }
  private key(e: KeyboardEvent, down: boolean) {
    if (!this.active || e.target instanceof HTMLTextAreaElement || (e.target instanceof HTMLInputElement && e.target.type === "text")) return;
    if (e.target && e.target instanceof HTMLElement && e.target.closest(".binding-panel")) return;
    const code = actionFor(settings.bindings, e.code);
    if (code === "Tab") { e.preventDefault(); this.scoreboard = down; return; }
    if (code === "Enter" && down && !e.repeat && (this.captured || document.activeElement === document.body)) { e.preventDefault(); this.onChat(); return; }
    if (code === "KeyV") { this.talk = down; return; }
    if (code === "KeyM") { if (down && !e.repeat) this.map = !this.map; return; }
    if (code === "Escape" && down && !this.locked) { this.onEscape(); return; }
    if (!this.captured) return;
    if (code !== "F11" && code !== "F12" && !e.metaKey) e.preventDefault();
    if (e.repeat) return;
    if (down && this.watching) { const dir = WATCH_KEYS[code]; if (dir) { this.onWatch(dir); return; } }
    if (down) this.keys.add(code); else this.keys.delete(code);
    if (down && this.watching) return;
    if (code === "ShiftLeft" || code === "ShiftRight") {
      if (down) { const t = performance.now(); if (t - this.lastShift < DOUBLE_TAP) this.tac = true; this.lastShift = t; } else this.tac = false;
      return;
    }
    if (code === "KeyB") { if (down) this.onStreak(); return; } if (code === "KeyH") { if (down) this.onClass(); return; } if (code === "KeyJ") { if (down) this.onBuy(); return; }
    if (code === "KeyN" || code === "KeyK") { if (down) this.onLethal(code === "KeyN" ? "throw" : "look"); return; }
    if (code === "KeyI") { if (down) this.onInspect(); return; } if (code === "KeyY") { if (down) this.onPing(); return; }
    if (down && this.buildKey(code)) return;
    const b = KEYS[code]; if (!b) return;
    if (b === BTN.crouch && settings.toggleCrouch) { if (down) { this.crouchOn = !this.crouchOn; this.tapped |= this.crouchOn ? b : 0; } return; }
    if (down) this.press(b, e.timeStamp); else this.held &= ~b;
  }

  /** Whether a key was meant for building. */
  private buildKey(code: string): boolean {
    if (code === "KeyQ") { this.onBuild("toggle"); return true; } if (!this.building) return false;
    if (code === "KeyR") { this.onBuild("turn"); return true; }
    const n = /^Digit([1-9])$/.exec(code); if (n) this.onBuild("pick", Number(n[1]) - 1); return n !== null;
  }

  /** Reads everything once per simulation tick. Taps shorter than a tick still register. */
  sample(dt: number): { buttons: number; mx: number; my: number } {
    const playing = this.captured, k = (c: string) => (this.keys.has(c) ? 1 : 0); // Asked first: reading the pad may confirm a menu and capture, and that press belongs to the menu
    let mx = k("KeyD") + k("ArrowRight") - k("KeyA") - k("ArrowLeft"), my = k("KeyW") + k("ArrowUp") - k("KeyS") - k("ArrowDown");
    let b = this.held | this.tapped | this.touchBtn;
    if (k("ShiftLeft") || k("ShiftRight")) b |= BTN.sprint | (this.tac ? BTN.tac : 0);
    if (this.adsOn) b |= BTN.ads;
    if (this.crouchOn) { b |= BTN.crouch; if (b & (BTN.sprint | BTN.jump)) this.crouchOn = false; }
    this.tapped = this.urgent = 0;
    if (this.stick.x || this.stick.y) { mx += this.stick.x; my += this.stick.y; if (this.stick.y > 0.92) b |= BTN.sprint; }
    const pad = this.readPad(dt, playing); if (!playing || this.watching) return { buttons: 0, mx: 0, my: 0 };
    if (pad) { mx += pad.mx; my += pad.my; b |= pad.b; this.usingPad = true; }
    this.placing = this.building && (b & BTN.fire) !== 0; this.placed ||= this.placing; if (this.building) b &= ~NOT_BUILDING;
    return { buttons: b, mx: clamp(mx, -1, 1), my: clamp(my, -1, 1) };
  }
  private readPad(dt: number, playing: boolean) {
    const p = navigator.getGamepads?.().find((g) => g?.connected && (g.mapping === "standard" || g.mapping === "")); if (!p) { if (this.padMenu & (1 << 8)) this.scoreboard = false; this.usingPad = this.padTac = false; this.padPrev = this.padMenu = this.padSpent = 0; return null; }
    const dead = (x: number, y: number) => { const l = Math.hypot(x, y); if (l < 0.16) return [0, 0] as const; const s = Math.min(1, (l - 0.16) / 0.8) / l; return [x * s, y * s] as const; };
    const [lx, ly] = dead(p.axes[0] ?? 0, p.axes[1] ?? 0), [rx, ry] = dead(p.axes[2] ?? 0, p.axes[3] ?? 0), mag = Math.hypot(rx, ry), curve = (0.32 + 0.68 * mag * mag) * 3.6 * dt * settings.sensitivity;
    if (playing && mag) this.look(rx * curve, ry * curve * 0.72);
    this.scoreboard = !!p.buttons[8]?.pressed || this.keys.has("Tab");
    let down = 0; for (let i = 0; i < 16; i++) if (p.buttons[i]?.pressed) down |= 1 << i;
    this.padSpent = playing && !this.watching ? this.padSpent & down : down;
    const fresh = down & ~this.padMenu;
    this.padNavigate(down, p.axes[0] ?? 0, p.axes[1] ?? 0, !playing);
    if (!playing) { this.padPrev = 0; return null; }
    if (this.watching) { this.padPrev = 0; this.usingPad = true; if (fresh & WATCH_PAD.next) this.onWatch(1); if (fresh & WATCH_PAD.prev) this.onWatch(-1); return null; }
    if (fresh & (1 << 9)) this.onStreak(); if (fresh & (1 << 15)) this.onClass(); // Start, D-pad right
    if (fresh & PAD_BUILD) this.onBuild("toggle"); if (this.building) for (const [i, act] of BUILD_PAD) if (fresh & (1 << i)) this.onBuild(act);
    const live = down & ~this.padSpent & ~(this.building ? BUILD_PAD.reduce((m, [i]) => m | (1 << i), 0) : 0);
    let b = 0; for (const [i, bit] of PAD) if (live & (1 << i)) b |= bit;
    if (b & BTN.sprint && !(this.padPrev & BTN.sprint)) { const t = performance.now(); this.padTac = t - this.lastShift < 400; this.lastShift = t; }
    if ((b & BTN.use) && !(this.padPrev & BTN.use)) this.urgent ||= performance.now();
    if ((b & BTN.swap) && !(this.padPrev & BTN.swap)) this.urgent ||= performance.now();
    this.padPrev = b;
    if (this.padTac && ly < -0.5) b |= BTN.tac;
    this.usingPad = true;
    return b || lx || ly || mag ? { mx: lx, my: -ly, b } : null;
  }
  /** What was down last time, for menus. */ private padMenu = 0;
  /** Buttons held since a menu was open. They do nothing in the game until let go. */ private padSpent = 0;
  private padNavigate(down: number, x: number, y: number, open: boolean) {
    if (y < -0.7) down |= NAV.up; if (y > 0.7) down |= NAV.down; if (x < -0.7) down |= NAV.left; if (x > 0.7) down |= NAV.right;
    const fresh = down & ~this.padMenu; this.padMenu = down; if (!open) return;
    if (fresh & (1 << 12 | NAV.up)) this.onMenu("up"); if (fresh & (1 << 13 | NAV.down)) this.onMenu("down");
    if (fresh & (1 << 14 | NAV.left)) this.onMenu("left"); if (fresh & (1 << 15 | NAV.right)) this.onMenu("right");
    if (fresh & 1) this.onMenu("ok"); if (fresh & (1 << 1 | 1 << 9)) this.onMenu("back");
  }

  // ---- Touch: left thumb moves, right side looks, buttons sit under the right thumb
  private buildTouch() {
    const root = document.getElementById("touch")!; let move = -1, look = -1, ox = 0, oy = 0, px = 0, py = 0;
    let knob!: HTMLElement; // The HUD fills #touch after this runs.
    this.resetTouch = () => {
      move = look = -1; this.stick.x = this.stick.y = 0;
      if (knob) knob.style.opacity = "0";
      root.querySelectorAll("[data-b].on").forEach(b => b.classList.remove("on"));
    };
    root.addEventListener("pointerdown", (e) => {
      this.onGesture(); if (!this.captured) return; knob = root.querySelector<HTMLElement>(".knob")!;
      const w = (e.target as HTMLElement).closest<HTMLElement>("[data-w]"); if (w) { if (this.watching) this.onWatch(w.dataset.w === "1" ? 1 : -1); return; }
      const g = (e.target as HTMLElement).closest<HTMLElement>("[data-g]"); if (g) { const [act, i] = g.dataset.g!.split(":"); this.onBuild(act as BuildAct, i === undefined ? undefined : Number(i)); return; }
      if ((e.target as HTMLElement).closest("[data-s]")) { this.onStreak(); return; } if ((e.target as HTMLElement).closest("[data-k]")) { this.onClass(); return; } if ((e.target as HTMLElement).closest("[data-p]")) { this.onPing(); return; } if ((e.target as HTMLElement).closest("[data-m]")) { this.map = !this.map; return; } if ((e.target as HTMLElement).closest("[data-j]")) { this.onBuy(); return; } const l = (e.target as HTMLElement).closest<HTMLElement>("[data-l]"); if (l) { this.onLethal(l.dataset.l === "throw" ? "throw" : "look"); return; }
      const b = (e.target as HTMLElement).closest<HTMLElement>("[data-b]");
      if (b && this.building && Number(b.dataset.b) === BTN.ads) { this.onBuild("turn"); return; }
      if (b) { this.touchBtn |= Number(b.dataset.b); this.tapped |= Number(b.dataset.b); this.urgent ||= performance.now(); b.classList.add("on"); if (Number(b.dataset.b) === BTN.fire && look < 0) { look = e.pointerId; px = e.clientX; py = e.clientY; } b.setPointerCapture(e.pointerId); return; }
      if ((settings.leftHanded ? innerWidth - e.clientX : e.clientX) < innerWidth * 0.42 && move < 0) { move = e.pointerId; ox = e.clientX; oy = e.clientY; knob.style.cssText = `left:${ox}px;top:${oy}px;opacity:1`; }
      else if (look < 0) { look = e.pointerId; px = e.clientX; py = e.clientY; }
    });
    addEventListener("pointermove", (e) => {
      if (e.pointerId === move) { const dx = (e.clientX - ox) / 52, dy = (e.clientY - oy) / 52, l = Math.max(1, Math.hypot(dx, dy)); this.stick.x = dx / l; this.stick.y = -dy / l; knob.style.left = `${ox + (dx / l) * 52}px`; knob.style.top = `${oy + (dy / l) * 52}px`; }
      if (e.pointerId === look) { this.look((e.clientX - px) * 0.0052 * settings.sensitivity, (e.clientY - py) * 0.0046 * settings.sensitivity); px = e.clientX; py = e.clientY; }
    });
    const up = (e: PointerEvent) => {
      const b = (e.target as HTMLElement).closest?.<HTMLElement>("[data-b]"); if (b) { this.touchBtn &= ~Number(b.dataset.b); b.classList.remove("on"); }
      if (e.pointerId === move) { move = -1; this.stick.x = this.stick.y = 0; knob.style.opacity = "0"; } if (e.pointerId === look) look = -1;
    };
    addEventListener("pointerup", up); addEventListener("pointercancel", up);
  }
}
