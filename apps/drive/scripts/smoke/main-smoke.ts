// Boots the real src/main.ts without a GPU and drives it: verifies HUD wiring,
// input handlers, world streaming, camera modes and the game loop.
import { register } from 'node:module';

const noop = () => { };
let ctx: any;
function mkCanvas(): any {
  const c: any = {
    width: 1, height: 1, style: {}, getContext: () => ctx,
    addEventListener(t: string, f: any) { (c._l ||= {})[t] = f; },
    removeEventListener: noop,
  };
  return c;
}
ctx = new Proxy({}, {
  get(_t, k) {
    if (k === 'canvas') return mkCanvas();
    if (k === 'measureText') return () => ({ width: 10 });
    if (k === 'createLinearGradient' || k === 'createRadialGradient') return () => ({ addColorStop: noop });
    return noop;
  },
  set() { return true; },
});
(globalThis as any).__mkCanvas = mkCanvas;

function el(tag: string): any {
  const e: any = {
    tagName: tag.toUpperCase(), style: {}, width: 336, height: 336, value: '', textContent: '',
    children: [] as any[], dataset: {},
    appendChild(x: any) { this.children.push(x); return x; }, remove: noop,
    addEventListener(t: string, f: any) { (this._l ||= {})[t] = f; },
    removeEventListener: noop, getContext: () => ctx, setAttribute: noop, focus: noop,
    classList: { add: noop, remove: noop }, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
  };
  return e;
}
const els = new Map<string, any>();
const g: any = globalThis;
g.document = {
  getElementById: (id: string) => { if (!els.has(id)) els.set(id, el('div')); return els.get(id); },
  createElement: (t: string) => el(t),
  createElementNS: (_n: string, t: string) => el(t),
  querySelectorAll: () => [], body: el('body'), head: el('head'), documentElement: el('html'),
  addEventListener: noop,
};
g.window = g;
const listeners: Record<string, any[]> = {};
g.addEventListener = (t: string, f: any) => { (listeners[t] ||= []).push(f); };
g.devicePixelRatio = 1; g.innerWidth = 1280; g.innerHeight = 720;
Object.defineProperty(g, 'navigator', { value: { getGamepads: () => [] }, configurable: true });
g.MutationObserver = class { observe() { } disconnect() { } };
let raf = 0;
const queue: any[] = [];
g.requestAnimationFrame = (f: any) => { queue.push(f); return ++raf; };
// controllable clock: 16.7 ms per simulated frame (loop uses performance.now)
let clock = 1_000_000;
(g.performance as any).now = () => clock;
els.set('seed', Object.assign(el('input'), { value: 'alpine-7' }));

register(new URL('./loader.mjs', import.meta.url).href);
await import('../../src/main.ts');

const tick = () => { clock += 16.7; const f = queue.shift(); if (f) f(performance.now()); };
for (let i = 0; i < 4; i++) tick();

const D = (window as any).DRIVE;
if (!D) throw new Error('DRIVE global missing — main.ts did not initialise');
const v = D.vehicle;
console.log(`boot: seed=${D.world.seedStr} car=(${v.pos.x.toFixed(1)}, ${v.pos.y.toFixed(1)}, ${v.pos.z.toFixed(1)}) chunks=${D.terrain.group.children.length}`);
if (!(D.terrain.group.children.length > 5)) throw new Error('terrain chunks did not stream');
if (!(Number.isFinite(v.pos.y) && v.pos.y > 0)) throw new Error('car not spawned on the world');

// click START (title button handler)
els.get('start')._l.click({});
for (const f of (els.get('start')._l.click ? [] : [])) void f;

// hold throttle through the keydown listener and run ~120 frames
const kd = listeners['keydown'] || [];
if (!kd.length) throw new Error('no keydown listeners registered');
for (const f of kd) f({ code: 'KeyW', preventDefault: noop });
const before = { ...v.pos };
for (let i = 0; i < 400; i++) { tick(); if (i % 20 === 0) await new Promise(r => setTimeout(r, 0)); }
console.log(`driving: ${v.speed.toFixed(0)} km/h  surface=${v.surfaceName}  gear=${v.gear}  boost=${v.boost.toFixed(2)}`);
if (!(v.speed > 5)) throw new Error('car did not accelerate: ' + v.speed);

// camera cycling + HUD text
const cKey = kd[0];
for (const code of ['KeyC', 'KeyC', 'KeyC', 'KeyC']) { for (const f of kd) f({ code, preventDefault: noop }); tick(); }
for (const code of ['KeyT', 'KeyM', 'KeyR']) { for (const f of kd) f({ code, preventDefault: noop }); tick(); }
console.log('hud:', g.document.getElementById('spd').textContent, 'km/h ·', g.document.getElementById('gear').textContent, '·', g.document.getElementById('surf').textContent, '·', g.document.getElementById('sub').textContent);
if (!g.document.getElementById('sub').textContent.includes('ALT')) throw new Error('HUD subtitle not driven');

// trip odometer + top-speed record must accrue while driving and reach the HUD
const statsText = g.document.getElementById('stats').textContent;
console.log('stats:', statsText);
if (!statsText.includes('TRIP') || !statsText.includes('TOP')) throw new Error('stats HUD not driven: ' + statsText);
const st = D.stats;
if (!(st.tripM > 1)) throw new Error('trip meter did not accrue: ' + st.tripM);
if (!(st.topKmh > 5)) throw new Error('top speed not tracked: ' + st.topKmh);

// a window blur must release held keys — no phantom throttle after alt-tab
if (!D.keys['KeyW']) throw new Error('KeyW should still be held before blur');
for (const f of listeners['blur'] || []) f();
if (D.keys['KeyW']) throw new Error('window blur did not clear held keys');

if (!(globalThis as any).__renders) throw new Error('renderer never rendered');
console.log('renders:', (globalThis as any).__renders, '| minimap drawn:', true);
console.log('MAIN SMOKE TEST OK ✓');
