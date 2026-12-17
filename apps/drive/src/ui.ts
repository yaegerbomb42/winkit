// Small DOM layer: HUD readouts, toasts, countdown and the menu screens.
// Everything is defensive so the headless smoke harness (stub elements) can
// boot the real main.ts without a browser.
import { formatTime } from './race';

export interface RaceHudView {
  cp: number; total: number; timeMs: number; progress: number;
  bestMs: number | null; split: string | null; splitGood: boolean; ghost: boolean;
}
export interface PositionView { name: string; you: boolean; finished: boolean; timeMs?: number | null; prog?: number; }
export interface LobbyPlayerView { name: string; you: boolean; host: boolean; ready: boolean; connected: boolean; }
export interface LobbyView {
  mode: string; online: boolean; connecting: boolean; code: string | null;
  players: LobbyPlayerView[]; isHost: boolean; seed: string; gates: number;
  status: string; statusKind: 'ok' | 'offline' | 'info';
  startEnabled: boolean; ready: boolean;
}
export interface ResultsView {
  kicker: string; timeMs: number; isBest: boolean; splits: number[];
  bestMs: number | null; list: PositionView[]; againLabel: string; showList: boolean;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

export class Ui {
  private els = new Map<string, HTMLElement>();
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private last: Record<string, string> = {};
  private currentScreen: string | null = null;
  private returnFocus: HTMLElement | null = null;

  el<T extends HTMLElement = HTMLElement>(id: string): T {
    let e = this.els.get(id);
    if (!e) { e = document.getElementById(id) as HTMLElement; if (e) this.els.set(id, e); }
    return e as T;
  }

  private text(id: string, value: string) {
    if (this.last[id] === value) return;
    this.last[id] = value;
    const e = this.el(id);
    if (e) e.textContent = value;
  }

  show(id: string) { this.el(id)?.classList.remove('hidden'); }
  hide(id: string) { this.el(id)?.classList.add('hidden'); }

  screen(name: 'home' | 'lobby' | 'pause' | 'settings' | 'results' | null) {
    const prev = this.currentScreen;
    for (const s of ['home', 'lobby', 'pause', 'settings', 'results']) {
      if (s === name) this.show(s); else this.hide(s);
    }
    this.currentScreen = name;
    if (prev === name) return;
    // Keep keyboard/AT focus inside the panel that just opened and hand it
    // back when the panel closes. No-op on the stub DOM used by the smoke test.
    const doc = typeof document !== 'undefined' ? document : null;
    if (!doc) return;
    const active = doc.activeElement as HTMLElement | null;
    if (name) {
      if (prev && active && active !== doc.body && !this.el(prev)?.contains?.(active)) this.returnFocus = active;
      // Don't steal focus on the very first paint of the home screen.
      if (name === 'home' && !prev) return;
      const target = this.el(name)?.querySelector?.(
        'button:not([disabled]):not(.hidden), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
      ) as HTMLElement | null;
      try { target?.focus?.(); } catch { /* stub DOM */ }
    } else if (this.returnFocus) {
      const back = this.returnFocus;
      this.returnFocus = null;
      try { if (!back.closest?.('.hidden')) back.focus?.(); } catch { /* stub DOM */ }
    }
  }

  hud(on: boolean) { if (on) this.show('hud'); else this.hide('hud'); }

  pauseButton(on: boolean) { if (on) this.show('pauseBtn'); else this.hide('pauseBtn'); }

  raceHud(view: RaceHudView | null) {
    if (!view) { this.hide('raceHud'); return; }
    this.show('raceHud');
    this.text('cpLabel', `CP ${Math.min(view.cp + 1, view.total)}/${view.total}`);
    this.text('raceTime', formatTime(view.timeMs));
    this.text('bestLine', view.bestMs != null ? `BEST ${formatTime(view.bestMs)}` : 'BEST --:--.--');
    const bar = this.el('raceProgress');
    if (bar) bar.style.width = `${Math.max(0, Math.min(1, view.progress)) * 100}%`;
    const split = this.el('splitLine');
    if (split) {
      split.textContent = view.split ?? '';
      split.classList.remove('good', 'bad');
      if (view.split) split.classList.add(view.splitGood ? 'good' : 'bad');
    }
    if (view.ghost) this.show('ghostLine'); else this.hide('ghostLine');
  }

  positions(list: PositionView[] | null) {
    if (!list || !list.length) { this.hide('posHud'); return; }
    this.show('posHud');
    const html = list.map((p, i) =>
      `<li class="${p.you ? 'me' : ''}${!p.finished && p.timeMs == null ? '' : ''}">` +
      `<span class="n">${i + 1}</span><span class="dot" style="background:${p.you ? '#ffb02e' : '#4db2ff'}"></span>` +
      `<span>${esc(p.name)}${p.you ? ' (you)' : ''}</span>` +
      `<span class="gap">${p.finished && p.timeMs != null ? formatTime(p.timeMs) : ''}</span></li>`).join('');
    const el = this.el('posList');
    if (el) el.innerHTML = html;
  }

  toast(text: string, ms = 2000) {
    const el = this.el('msg');
    if (!el) return;
    el.textContent = text;
    el.style.opacity = '1';
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { el.style.opacity = '0'; }, ms);
  }

  countdown(text: string | null) {
    const el = this.el('countdown');
    if (!el) return;
    if (text == null) { el.textContent = ''; el.classList.remove('go'); return; }
    el.textContent = text;
    if (text === 'GO!') el.classList.add('go'); else el.classList.remove('go');
  }

  lobby(view: LobbyView) {
    this.text('lobbyMode', view.mode);
    if (view.code) { this.show('roomRow'); this.text('roomCode', view.code); } else this.hide('roomRow');
    const list = this.el('playerList');
    if (list) {
      list.innerHTML = view.players.map((p) =>
        `<li class="${p.you ? 'you' : ''}">` +
        `<span class="dot" style="background:${p.connected ? (p.ready || p.host ? '#37d67a' : '#ffb02e') : '#666'}"></span>` +
        `<span>${esc(p.name)}${p.you ? ' (you)' : ''}</span>` +
        `${p.host ? '<span class="tag host">HOST</span>' : p.ready ? '<span class="tag ready">READY</span>' : '<span class="tag wait">WAITING</span>'}` +
        `</li>`).join('') || '<li>No players yet</li>';
    }
    this.text('lobbyCount', `(${view.players.length})`);
    this.text('lobbyGates', String(view.gates));
    const seed = this.el('lobbySeed') as HTMLInputElement | null;
    if (seed) {
      if (document.activeElement !== seed) seed.value = view.seed;
      seed.disabled = !view.isHost && view.online;
    }
    const status = this.el('lobbyStatus');
    if (status) {
      status.innerHTML = view.status;
      status.classList.remove('offline');
      if (view.statusKind === 'offline') status.classList.add('offline');
    }
    // ready / start buttons
    const ready = this.el('readyBtn');
    if (ready) {
      if (view.online && !view.isHost) this.show('readyBtn'); else this.hide('readyBtn');
      ready.textContent = view.ready ? 'READY ✓' : 'READY';
      ready.classList.remove('secondary');
      if (view.ready) ready.classList.remove('secondary'); else ready.classList.add('secondary');
    }
    const start = this.el('lobbyStart') as HTMLButtonElement | null;
    if (start) {
      if (view.online && view.isHost) this.show('lobbyStart'); else this.hide('lobbyStart');
      start.disabled = !view.startEnabled;
      start.textContent = view.startEnabled ? 'START RACE' : 'WAITING FOR READY';
    }
    const solo = this.el('lobbySolo') as HTMLButtonElement | null;
    if (solo) { if (!view.online && !view.connecting) this.show('lobbySolo'); else this.hide('lobbySolo'); }
  }

  results(view: ResultsView) {
    this.text('resultKicker', view.kicker);
    this.text('resultTime', formatTime(view.timeMs));
    const best = this.el('resultBest');
    if (best) {
      best.textContent = view.isBest ? 'NEW BEST!' : view.bestMs != null ? `BEST ${formatTime(view.bestMs)}` : '';
      if (view.isBest) best.classList.remove('normal'); else best.classList.add('normal');
    }
    const splits = this.el('resultSplits');
    if (splits) splits.innerHTML = view.splits.map((s, i) => `<span>CP${i + 1} ${formatTime(s)}</span>`).join('');
    const list = this.el('resultList');
    if (list) {
      if (!view.showList) list.innerHTML = '';
      else list.innerHTML = view.list.map((p, i) =>
        `<li class="${p.you ? 'me' : ''}${!p.finished ? ' dnf' : ''}">` +
        `<span class="n">${i + 1}</span><span>${esc(p.name)}${p.you ? ' (you)' : ''}</span>` +
        `<span class="t">${p.finished && p.timeMs != null ? formatTime(p.timeMs) : 'RACING…'}</span></li>`).join('');
    }
    const again = this.el('resultAgain') as HTMLButtonElement | null;
    if (again) again.textContent = view.againLabel;
  }

  touch(on: boolean) { if (on) this.show('touch'); else this.hide('touch'); }

  loading(text: string | null) {
    const el = this.el('loading');
    if (!el) return;
    if (text == null) { el.style.display = 'none'; return; }
    el.style.display = 'block';
    el.textContent = text;
  }

  setToggle(id: string, on: boolean, label?: string) {
    const b = this.el(id);
    if (!b) return;
    if (on) b.classList.add('on'); else b.classList.remove('on');
    b.setAttribute?.('aria-pressed', on ? 'true' : 'false');
    if (label != null) b.textContent = label;
  }

  setSeg(containerId: string, attr: string, value: string) {
    if (typeof document === 'undefined' || !document.querySelectorAll) return;
    const buttons = document.querySelectorAll(`#${containerId} button`);
    buttons.forEach((b) => {
      const el = b as HTMLElement;
      const on = el.dataset?.[attr] === value;
      if (on) el.classList.add('on'); else el.classList.remove('on');
      el.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
}
