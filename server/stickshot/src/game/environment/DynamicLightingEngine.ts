// DynamicLightingEngine.ts — High-Contrast Noir Procedural 2D Lighting & Muzzle Flash Bloom
// Computes radial visibility circles, muzzle flash intensity, lantern glows, and shadows without external textures.

import type { Rect } from "../types.ts";
import type { Cam } from "../draw.ts";

export interface LightSource {
  x: number;
  y: number;
  radius: number;
  color: string;
  intensity: number; // 0.0 to 1.0
  flicker?: number;
}

export class DynamicLightingEngine {
  private lights: LightSource[] = [];
  // Pooled light objects: addLight copies the caller's literal into a
  // reused slot instead of keeping the fresh object, and clearLights
  // rewinds both arrays instead of discarding them — render() runs every
  // frame, so per-frame light literals were pure garbage.
  private lightPool: LightSource[] = [];
  private poolCursor = 0;
  // Radial gradients cached in translated (light-local) space, keyed by
  // rounded radius + intensity: a gradient's geometry is position-free
  // once the context is translated to the light, so one cached gradient
  // serves every light with the same radius/intensity instead of one
  // createRadialGradient per light per frame. Bounded; clearing the cache
  // only costs a rebuild, never correctness.
  private gradientCache = new Map<string, CanvasGradient>();
  private shadowFill = "";
  private shadowAlpha = -1;

  addLight(source: LightSource): void {
    let slot = this.lightPool[this.poolCursor];
    if (!slot) {
      slot = { x: 0, y: 0, radius: 0, color: "", intensity: 0 };
      this.lightPool.push(slot);
    }
    this.poolCursor++;
    slot.x = source.x;
    slot.y = source.y;
    slot.radius = source.radius;
    slot.color = source.color;
    slot.intensity = source.intensity;
    slot.flicker = source.flicker;
    this.lights.push(slot);
  }

  clearLights(): void {
    this.lights.length = 0;
    this.poolCursor = 0;
  }

  renderLightingMask(
    ctx: CanvasRenderingContext2D,
    cam: Cam,
    ambientLight: number = 0.75,
    t: number = 0
  ): void {
    // If ambient light is bright, skip heavy shadow mask
    if (ambientLight >= 0.95) return;

    ctx.save();
    // Fill screen with shadow darkness
    const alpha = Math.max(0, 1 - ambientLight);
    if (alpha !== this.shadowAlpha) {
      this.shadowAlpha = alpha;
      this.shadowFill = `rgba(5, 7, 12, ${alpha})`;
    }
    ctx.fillStyle = this.shadowFill;
    ctx.fillRect(0, 0, cam.w, cam.h);

    // Carve out light circles using destination-out blend mode
    ctx.globalCompositeOperation = "destination-out";

    for (const light of this.lights) {
      const lx = light.x - cam.x;
      const ly = light.y - cam.y;

      // Skip offscreen lights
      if (lx + light.radius < 0 || lx - light.radius > cam.w || ly + light.radius < 0 || ly - light.radius > cam.h) {
        continue;
      }

      const flicker = light.flicker ? Math.sin(t * 12 + light.flicker) * 0.08 : 0;
      const rad = Math.max(10, light.radius * (1 + flicker));
      // Radius is rounded to whole pixels for the cache key: flicker moves
      // it by a few pixels per frame, and a sub-pixel radius difference is
      // invisible — the drawn radius uses the rounded value.
      const radKey = Math.round(rad);
      const intKey = Math.round(light.intensity * 100);
      const key = `${radKey}|${intKey}`;
      let grad = this.gradientCache.get(key);
      if (!grad) {
        if (this.gradientCache.size >= 128) this.gradientCache.clear();
        grad = ctx.createRadialGradient(0, 0, 0, 0, 0, radKey);
        grad.addColorStop(0, `rgba(0, 0, 0, ${light.intensity})`);
        grad.addColorStop(1, "rgba(0, 0, 0, 0)");
        this.gradientCache.set(key, grad);
      }

      // Draw in light-local space so the cached gradient lines up.
      ctx.save();
      ctx.translate(lx, ly);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, radKey, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    ctx.restore();
  }

  getActiveLightCount(): number {
    return this.lights.length;
  }
}
