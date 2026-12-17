// Adaptive render quality: keeps 60 fps on a laptop by trading pixel ratio,
// shadow resolution and terrain draw distance. "auto" watches the frame time
// and steps down when the GPU is struggling, back up when there is headroom.
import * as THREE from 'three';
import type { SkyRig } from './sky';
import type { TerrainStream } from './terrain';

export type QualityLevel = 'auto' | 'high' | 'medium' | 'low';
export type ResolvedQuality = 'high' | 'medium' | 'low';

export class QualityManager {
  renderer: THREE.WebGLRenderer;
  sky: SkyRig;
  scene: THREE.Scene;
  terrain: TerrainStream | null;
  setting: QualityLevel = 'auto';
  resolved: ResolvedQuality = 'high';
  onResolved: (q: ResolvedQuality) => void = () => {};
  private ema = 16.7;
  private lowFor = 0;
  private highFor = 0;
  private cooldown = 0;

  constructor(renderer: THREE.WebGLRenderer, sky: SkyRig, scene: THREE.Scene, terrain: TerrainStream | null, initial: ResolvedQuality = 'high') {
    this.renderer = renderer;
    this.sky = sky;
    this.scene = scene;
    this.terrain = terrain;
    this.resolved = initial;
    this.apply(initial, true);
  }

  set(level: QualityLevel) {
    this.setting = level;
    // A manual change starts a fresh observation window: hysteresis counters
    // and a leftover cooldown from the previous setting must not carry over.
    this.lowFor = 0;
    this.highFor = 0;
    this.cooldown = 0;
    if (level === 'auto') { this.apply(this.resolved, true); return; }
    this.apply(level, true);
  }

  /** dt in seconds (uncapped frame delta). */
  update(dt: number) {
    const d = Math.min(dt, 0.1);
    const ms = Math.min(dt * 1000, 100);
    this.ema = this.ema * 0.95 + ms * 0.05;
    if (this.setting !== 'auto') return;
    if (this.cooldown > 0) { this.cooldown -= d; return; }
    if (this.ema > 23) { this.lowFor += d; this.highFor = 0; }
    else if (this.ema < 17) { this.highFor += d; this.lowFor = 0; }
    else { this.lowFor = Math.max(0, this.lowFor - d * 0.5); this.highFor = Math.max(0, this.highFor - d * 0.5); }

    if (this.lowFor > 3 && this.resolved !== 'low') {
      this.apply(this.resolved === 'high' ? 'medium' : 'low', false);
    } else if (this.highFor > 8 && this.resolved !== 'high') {
      this.apply(this.resolved === 'low' ? 'medium' : 'high', false);
    }
  }

  private apply(level: ResolvedQuality, manual: boolean) {
    const dpr = typeof devicePixelRatio === 'number' ? devicePixelRatio : 1;
    const pr = level === 'high' ? Math.min(dpr, 1.75) : level === 'medium' ? Math.min(dpr, 1.25) : 1;
    this.renderer.setPixelRatio(pr);
    if (typeof innerWidth === 'number' && typeof innerHeight === 'number') this.renderer.setSize(innerWidth, innerHeight, false);

    const shadows = level !== 'low';
    if (this.renderer.shadowMap.enabled !== shadows) {
      this.renderer.shadowMap.enabled = shadows;
      this.scene.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        if (!m) return;
        for (const mat of Array.isArray(m) ? m : [m]) mat.needsUpdate = true;
      });
    }
    const size = level === 'high' ? 2048 : 1024;
    if (this.sky.sun.shadow.mapSize.x !== size) {
      this.sky.sun.shadow.mapSize.set(size, size);
      this.sky.sun.shadow.map?.dispose?.();
      this.sky.sun.shadow.map = null as unknown as THREE.WebGLRenderTarget;
    }
    this.terrain?.setView(level === 'low' ? 2 : 3);
    this.resolved = level;
    if (!manual) { this.lowFor = 0; this.highFor = 0; this.cooldown = 10; }
    this.onResolved(level);
  }
}
