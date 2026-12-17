const GAME_CODES = new Set([
  "KeyW",
  "KeyA",
  "KeyS",
  "KeyD",
  "KeyJ",
  "KeyK",
  "KeyM",
  "KeyP",
  "KeyR",
  "KeyF",
  "Space",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Escape",
  "Enter",
  "ShiftLeft",
  "ShiftRight",
  "KeyQ",
  "KeyE",
  "Digit1",
  "Digit2",
  "Digit3",
  "Digit4",
  "Digit5",
]);

/** Hotbar slots from the number row, plus cycle sentinels. */
const WEAPON_KEYS: Record<string, number> = {
  Digit1: 1,
  Digit2: 2,
  Digit3: 3,
  Digit4: 4,
  Digit5: 5,
  KeyE: 6,
  KeyQ: 7,
};

export class Input {
  keys = new Set<string>();
  private forced: string[] | null = null;
  mouseX = 0;
  mouseY = 0;
  mouseDown = false;
  canvas: HTMLCanvasElement | null = null;
  touchMove = 0;
  touchJump = false;
  touchFire = false;
  touchDash = false;
  jumpQueued = false;
  fireHeld = false;
  dashQueued = false;
  pauseQueued = false;
  muteQueued = false;
  fullscreenQueued = false;
  confirmQueued = false;
  restartQueued = false;
  /** 0 = nothing, 1-5 = hotbar slot, 6 = next, 7 = previous. */
  private weaponQueued = 0;
  private padJump = false;
  private padDash = false;
  private pads: (Gamepad | null)[] = [];
  private rect = { left: 0, top: 0 };
  private unsubs: Array<() => void> = [];

  /** Sample gamepads once per frame instead of once per poll site per step. */
  beginFrame() {
    this.pads = typeof navigator !== "undefined" ? (navigator.getGamepads?.() ?? []) : [];
  }

  /** Re-read the canvas rect (call on resize; the layout is otherwise static). */
  refreshRect() {
    if (this.canvas) this.rect = this.canvas.getBoundingClientRect();
  }

  attach(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.rect = canvas.getBoundingClientRect();
    const onKeyDown = (e: KeyboardEvent) => {
      if (GAME_CODES.has(e.code)) e.preventDefault();
      this.keys.add(e.code);
      if (e.code === "Space" || e.code === "KeyW" || e.code === "ArrowUp") this.jumpQueued = true;
      if (e.code === "KeyJ" || e.code === "KeyK") this.fireHeld = true;
      if (e.code === "ShiftLeft" || e.code === "ShiftRight") this.dashQueued = true;
      if (e.code === "Escape" || e.code === "KeyP") this.pauseQueued = true;
      if (e.code === "KeyM") this.muteQueued = true;
      if (e.code === "KeyF") this.fullscreenQueued = true;
      if (e.code === "Enter") this.confirmQueued = true;
      if (e.code === "KeyR") this.restartQueued = true;
      const slot = WEAPON_KEYS[e.code];
      if (slot) this.weaponQueued = slot;
    };
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      this.weaponQueued = e.deltaY > 0 ? 6 : 7;
    };
    const onKeyUp = (e: KeyboardEvent) => {
      this.keys.delete(e.code);
      if (e.code === "KeyJ" || e.code === "KeyK") this.fireHeld = false;
    };
    const onBlur = () => {
      this.keys.clear();
      this.mouseDown = false;
      this.fireHeld = false;
    };
    const onPointerDown = (e: PointerEvent) => {
      this.refreshRect();
      if (e.pointerType === "mouse" && e.button === 0) {
        this.mouseDown = true;
        this.fireHeld = true;
      }
      this.updateMouse(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (e.pointerType === "mouse") {
        this.mouseDown = false;
        this.fireHeld = false;
      }
    };
    const onPointerMove = (e: PointerEvent) => this.updateMouse(e);

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onBlur);
    canvas.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("wheel", onWheel, { passive: false });

    this.unsubs.push(() => window.removeEventListener("keydown", onKeyDown));
    this.unsubs.push(() => window.removeEventListener("keyup", onKeyUp));
    this.unsubs.push(() => window.removeEventListener("blur", onBlur));
    this.unsubs.push(() => document.removeEventListener("visibilitychange", onBlur));
    this.unsubs.push(() => canvas.removeEventListener("pointerdown", onPointerDown));
    this.unsubs.push(() => window.removeEventListener("pointerup", onPointerUp));
    this.unsubs.push(() => window.removeEventListener("pointercancel", onPointerUp));
    this.unsubs.push(() => canvas.removeEventListener("pointermove", onPointerMove));
    this.unsubs.push(() => canvas.removeEventListener("wheel", onWheel));
  }

  consumeWeapon() {
    const v = this.weaponQueued;
    this.weaponQueued = 0;
    return v;
  }

  /** Touch controls: cycle to the next weapon. */
  queueWeaponCycle() {
    this.weaponQueued = 6;
  }

  detach() {
    for (const u of this.unsubs) u();
    this.unsubs = [];
  }

  private updateMouse(e: PointerEvent) {
    if (!this.canvas) return;
    this.mouseX = e.clientX - this.rect.left;
    this.mouseY = e.clientY - this.rect.top;
  }

  setKeys(codes: string[]) {
    this.forced = codes;
  }

  clearForced() {
    this.forced = null;
  }

  private has(code: string) {
    if (this.forced) return this.forced.includes(code);
    return this.keys.has(code);
  }

  moveX() {
    let x = this.touchMove;
    if (this.has("KeyA") || this.has("ArrowLeft")) x -= 1;
    if (this.has("KeyD") || this.has("ArrowRight")) x += 1;
    const pads = this.pads;
    if (pads) {
      for (const p of pads) {
        if (!p) continue;
        const ax = p.axes[0] ?? 0;
        if (Math.abs(ax) > 0.2) x += ax;
        if (p.buttons[14]?.pressed) x -= 1;
        if (p.buttons[15]?.pressed) x += 1;
      }
    }
    return Math.max(-1, Math.min(1, x));
  }

  jumpHeld() {
    if (this.touchJump) return true;
    if (this.has("Space") || this.has("KeyW") || this.has("ArrowUp")) return true;
    const pads = this.pads;
    if (pads) {
      for (const p of pads) {
        if (p?.buttons[0]?.pressed) return true;
      }
    }
    return false;
  }

  consumeJump() {
    const pads = this.pads;
    if (pads) {
      for (const p of pads) {
        const pressed = !!p?.buttons[0]?.pressed;
        if (pressed && !this.padJump) this.jumpQueued = true;
        this.padJump = pressed;
        if (this.padJump) break;
      }
    }
    const v = this.jumpQueued;
    this.jumpQueued = false;
    return v;
  }

  consumeDash() {
    const pads = this.pads;
    if (pads) {
      for (const p of pads) {
        const pressed = !!(p?.buttons[1]?.pressed || p?.buttons[5]?.pressed);
        if (pressed && !this.padDash) this.dashQueued = true;
        this.padDash = pressed;
        if (this.padDash) break;
      }
    }
    if (this.touchDash) {
      this.dashQueued = true;
      this.touchDash = false;
    }
    const v = this.dashQueued;
    this.dashQueued = false;
    return v;
  }

  shooting() {
    if (this.touchFire || this.fireHeld || this.mouseDown) return true;
    if (this.has("KeyJ") || this.has("KeyK")) return true;
    const pads = this.pads;
    if (pads) {
      for (const p of pads) {
        if (p?.buttons[2]?.pressed || p?.buttons[7]?.pressed) return true;
      }
    }
    return false;
  }

  down() {
    if (this.has("KeyS") || this.has("ArrowDown")) return true;
    const pads = this.pads;
    if (pads) {
      for (const p of pads) {
        if (p?.buttons[13]?.pressed || (p && (p.axes[1] ?? 0) > 0.55)) return true;
      }
    }
    return false;
  }

  consumePause() {
    const v = this.pauseQueued;
    this.pauseQueued = false;
    return v;
  }

  consumeMute() {
    const v = this.muteQueued;
    this.muteQueued = false;
    return v;
  }

  consumeFullscreen() {
    const v = this.fullscreenQueued;
    this.fullscreenQueued = false;
    return v;
  }

  consumeConfirm() {
    const v = this.confirmQueued;
    this.confirmQueued = false;
    return v;
  }

  consumeRestart() {
    const v = this.restartQueued;
    this.restartQueued = false;
    return v;
  }
}
