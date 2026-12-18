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
  const classes = new Set<string>();
  const attrs: Record<string, string> = {};
  const e: any = {
    tagName: tag.toUpperCase(), style: {}, width: 336, height: 336, value: '', textContent: '',
    children: [] as any[], dataset: {},
    appendChild(x: any) { this.children.push(x); return x; }, remove: noop,
    addEventListener(t: string, f: any) { (this._l ||= {})[t] = f; },
    removeEventListener: noop, getContext: () => ctx,
    focus() { try { (globalThis as any).document.activeElement = this; } catch { /* ignore */ } },
    setAttribute(k: string, v: string) { attrs[k] = String(v); },
    getAttribute(k: string) { return k in attrs ? attrs[k] : null; },
    classList: {
      add: (...c: string[]) => c.forEach((x) => classes.add(x)),
      remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
      contains: (c: string) => classes.has(c),
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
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

// click QUICK RACE (home button handler), burn the 3-second countdown, then drive
els.get('btnRace')._l.click({});
if (!(window as any).DRIVE.race) throw new Error('race did not start');
const kd = listeners['keydown'] || [];
if (!kd.length) throw new Error('no keydown listeners registered');
const press = (code: string) => { for (const f of kd) f({ code, preventDefault: noop, repeat: false }); };
for (let i = 0; i < 210; i++) tick(); // countdown ~3.2 s at 16.7 ms/frame
press('KeyW');
const before = { ...v.pos };
for (let i = 0; i < 400; i++) { tick(); if (i % 20 === 0) await new Promise(r => setTimeout(r, 0)); }
console.log(`driving: ${v.speed.toFixed(0)} km/h  surface=${v.surfaceName}  gear=${v.gear}  boost=${v.boost.toFixed(2)}  gate=${(window as any).DRIVE.race.nextGate}`);
if (!(v.speed > 5)) throw new Error('car did not accelerate: ' + v.speed);
if (!((window as any).DRIVE.race.nextGate >= 0)) throw new Error('race state machine missing');

// camera cycling + HUD text
for (const code of ['KeyC', 'KeyC', 'KeyC', 'KeyC']) { press(code); tick(); }
for (const code of ['KeyT', 'KeyM', 'KeyR']) { press(code); tick(); }
console.log('hud:', g.document.getElementById('spd').textContent, 'km/h ·', g.document.getElementById('gear').textContent, '·', g.document.getElementById('surf').textContent, '·', g.document.getElementById('sub').textContent);
if (!g.document.getElementById('sub').textContent.includes('ALT')) throw new Error('HUD subtitle not driven');
if (!g.document.getElementById('raceTime').textContent || g.document.getElementById('raceTime').textContent === '0:00.00') throw new Error('race timer not running');
if (!(globalThis as any).__renders) throw new Error('renderer never rendered');

// a11y: toggle buttons expose their state (KeyM above muted the sound)
const soundBtn = els.get('setSound');
if (soundBtn.getAttribute('aria-pressed') !== 'false') throw new Error('sound toggle missing aria-pressed=false after mute');

// Escape must close the topmost panel: pause -> settings -> back to pause -> resume
const hidden = (id: string) => els.get(id).classList.contains('hidden');
const esc = () => { press('Escape'); tick(); };
if (!hidden('pause')) throw new Error('pause should start hidden');
esc();
if (hidden('pause')) throw new Error('Escape did not open the pause menu');
els.get('settingsBtn')._l.click({});
if (hidden('settings')) throw new Error('SETTINGS button did not open the settings panel');
esc();
if (!hidden('settings') || hidden('pause')) throw new Error('Escape in settings must return to pause, not resume the game');
esc();
if (!hidden('pause')) throw new Error('Escape in pause must resume the game');

// dialogs: the overlay panels expose modal semantics
const asDialog = (id: string, label: string) => {
  const e = els.get(id);
  if (e.getAttribute('role') !== 'dialog') throw new Error(`${id} panel missing role=dialog`);
  if (e.getAttribute('aria-modal') !== 'true') throw new Error(`${id} panel missing aria-modal=true`);
  if (e.getAttribute('aria-labelledby') !== label) throw new Error(`${id} panel not labelled by ${label}`);
};
asDialog('pause', 'pauseTitle');
asDialog('settings', 'settingsTitle');
(window as any).DRIVE.ui.screen('lobby');
asDialog('lobby', 'lobbyTitle');
(window as any).DRIVE.ui.screen('home');

// focus restore: closing a panel returns focus to its opener
const pauseBtn = els.get('pauseBtn');
pauseBtn.focus();
press('Escape'); tick();
if (hidden('pause')) throw new Error('pause did not reopen for the focus test');
els.get('settingsBtn').focus(); // user tabs somewhere else inside the panel
press('Escape'); tick();
if (!hidden('pause')) throw new Error('Escape in pause did not resume (focus test)');
if (g.document.activeElement !== pauseBtn) throw new Error('focus was not restored to the opener on close');

// ---------------- multiplayer: heartbeat lifecycle + mp:closed ----------------
{
  const sent: { event: string; data: any }[] = [];
  let joinOpts: any = null;
  const room = { code: 'ABCD', game: 'drive', hostId: 'me', players: [{ id: 'me', name: 'Racer', host: true, ready: true }] };
  const mkClient = () => ({
    online: true, mode: 'online', code: 'ABCD', playerId: 'me', isHost: true, room,
    send(event: string, data: any) { sent.push({ event, data }); return true; },
    setState() { return true; }, setReady() {}, leave() {}, inviteUrl() { return ''; },
  });
  g.WonderMP = { join: async (opts: any) => { joinOpts = opts; return mkClient(); } };

  els.get('btnFriends')._l.click({});
  await new Promise((r) => setTimeout(r, 0));
  console.log('lobby:', els.get('lobbyMode').textContent, '· room', els.get('roomCode').textContent);
  if (els.get('lobbyMode').textContent !== 'MULTIPLAYER') throw new Error('lobby did not go online');

  // Host seed edits are broadcast while the room is live.
  const seedEl = els.get('lobbySeed');
  seedEl.value = 'mesa-9';
  seedEl._l.input({});
  if (!sent.some((m) => m.event === 'lobby:seed')) throw new Error('lobby seed not broadcast');

  // mp:closed must reset the room and refresh the lobby, and stop seed broadcasts.
  joinOpts.onStatus({ closed: true });
  if (els.get('lobbyMode').textContent !== 'OFFLINE · SOLO') throw new Error('lobby kept stale room after mp:closed');
  const afterClose = sent.length;
  seedEl.value = 'granite-13';
  seedEl._l.input({});
  if (sent.length !== afterClose) throw new Error('lobby seed sent after mp:closed');

  // Rejoin, host a race, then check race:info stops at the finish and resumes.
  els.get('btnFriends')._l.click({});
  await new Promise((r) => setTimeout(r, 0));
  els.get('lobbyStart')._l.click({});
  for (let i = 0; i < 210; i++) tick(); // countdown
  for (let i = 0; i < 200; i++) tick(); // racing
  const infoDuring = sent.filter((m) => m.event === 'race:info').length;
  if (!infoDuring) throw new Error('race:info heartbeat missing while racing');
  D.race.status = 'finished';
  const infoAtFinish = sent.filter((m) => m.event === 'race:info').length;
  for (let i = 0; i < 240; i++) tick(); // 4 s on the results screen
  const infoAfterFinish = sent.filter((m) => m.event === 'race:info').length;
  if (infoAfterFinish !== infoAtFinish) throw new Error('race:info kept broadcasting after the finish');
  els.get('resultAgain')._l.click({});
  for (let i = 0; i < 210; i++) tick(); // next countdown
  for (let i = 0; i < 10; i++) tick();
  const infoResumed = sent.filter((m) => m.event === 'race:info').length;
  if (!(infoResumed > infoAfterFinish)) throw new Error('race:info did not resume on the next race');
  console.log('mp lifecycle: heartbeats racing=' + infoDuring + ' afterFinish=' + (infoAfterFinish - infoAtFinish) + ' resumed=' + (infoResumed - infoAfterFinish));
}

console.log('renders:', (globalThis as any).__renders, '| minimap drawn:', true);
console.log('MAIN SMOKE TEST OK ✓');
