/** Screen-relative bearing, clockwise from the top. World forward is negative Z. */
export function sector(dx: number, dz: number, yaw: number): number {
  return (Math.round((Math.atan2(dx, -dz) + yaw) * 4 / Math.PI) % 8 + 8) % 8;
}
const shots = new Set(["shot", "shotFar", "sniper", "sniperFar", "mini", "miniFar", "muffled", "arc", "thunk"]);
export function cueKind(name: string) {
  return name.startsWith("step_") ? "STEP" : shots.has(name) ? "SHOT" : "";
}
export function allowVoice(playing: number, ratio: number, foot: boolean) {
  // Reserve four voices for movement even in sustained automatic fire.
  return ratio < 1 && playing < (foot ? 32 : 28) && (foot || playing < 24 || ratio < 0.4);
}

interface Cue { x: number; z: number; time: number; strength: number; kind: string }
/** Only admitted sounds can register. One marker per octant, delayed exactly as the audio is. */
export class SoundCues {
  private cues: Cue[] = [];
  private markers: HTMLElement[] = [];
  private showing = false;
  private strongest = new Float32Array(8);
  add(name: string, x: number, z: number, time: number, gain: number) {
    const kind = cueKind(name);
    if (!kind || gain < 0.018) return;
    if (this.cues.length >= 32) this.cues.shift();
    this.cues.push({ kind, x, z, time, strength: Math.min(1, Math.sqrt(gain)) });
  }
  draw(now: number, x: number, z: number, yaw: number, enabled: boolean) {
    if (!enabled) this.cues.length = 0;
    if (!this.cues.length && !this.showing) return;
    this.showing = false;
    this.strongest.fill(0);
    for (let i = this.cues.length - 1; i >= 0; i--) {
      const cue = this.cues[i]!, age = now - cue.time;
      if (age < 0) continue;
      if (age >= 0.65) { this.cues.splice(i, 1); continue; }
      const k = sector(cue.x - x, cue.z - z, yaw);
      const opacity = (0.45 + 0.55 * cue.strength) * Math.min(1, (0.65 - age) * 4);
      if (opacity <= this.strongest[k]!) continue;
      this.strongest[k] = opacity;
      let el = this.markers[k];
      if (!el) {
        const hud = document.getElementById("hud"); if (!hud) continue;
        el = this.markers[k] = document.createElement("span");
        el.className = "sound-cue"; el.setAttribute("aria-hidden", "true");
        el.style.setProperty("--bearing", k * 45 + "deg"); hud.append(el);
      }
      if (el.dataset.kind !== cue.kind) { el.textContent = cue.kind; el.dataset.kind = cue.kind; }
      el.style.opacity = opacity.toFixed(2); this.showing = true;
    }
    this.markers.forEach((el, k) => { const hide = !this.strongest[k]; if (el.hidden !== hide) el.hidden = hide; });
  }
}
