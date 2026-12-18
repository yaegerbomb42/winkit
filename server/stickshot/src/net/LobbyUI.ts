/**
 * "Play Online" lobby: one "Join Online" button drops you into the first room
 * with a free spot (or starts a new one). A ?room= share link is optional and
 * needs no code typing or password. Shows who is in (up to 4, with slot
 * colours), copy the link, leave. Pure DOM, no framework; styles injected once.
 * All player-provided text goes in via textContent (never innerHTML).
 */

import { MAX_NAME_LENGTH, type RoomState } from '../../shared/protocol-v1.ts';

export type LobbyHandlers = {
  onJoin: (name: string, inviteCode?: string) => void;
  onLeave: () => void;
  onCopyLink: () => void;
};

const NAME_KEY = 'stickshot.mpName';

const CSS = `
#mp-modal{position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;background:rgba(8,10,16,.72);backdrop-filter:blur(4px)}
#mp-modal.hidden{display:none}
#mp-card{background:#12141f;border:1px solid rgba(255,255,255,.12);border-radius:18px;padding:26px;width:min(420px,92vw);display:flex;flex-direction:column;gap:14px;color:#ddd;font-family:inherit}
#mp-card h2{font-size:1.5rem;font-weight:900;letter-spacing:-.02em;color:#f3f0e8;display:flex;justify-content:space-between;align-items:center}
#mp-card .mp-kicker{font-size:.62rem;font-weight:700;text-transform:uppercase;letter-spacing:.25em;color:#666}
#mp-card label{font-size:.7rem;color:#888;text-transform:uppercase;letter-spacing:.12em;display:flex;flex-direction:column;gap:6px}
#mp-card input{height:42px;border-radius:10px;border:1px solid rgba(255,255,255,.15);background:rgba(0,0,0,.35);color:#f3f0e8;padding:0 12px;font-size:1rem;font-family:inherit}
#mp-card input.mp-code{text-transform:uppercase;letter-spacing:.4em;font-weight:800;text-align:center;font-size:1.2rem}
#mp-card .mp-row{display:flex;gap:8px}
#mp-card .mp-row>*{flex:1}
#mp-card button{height:44px;border-radius:10px;font-size:.85rem;font-weight:700;cursor:pointer;border:none;font-family:inherit}
#mp-card button:disabled{opacity:.5;cursor:default}
#mp-card .mp-primary{background:#f3f0e8;color:#12141f}
#mp-card .mp-secondary{background:rgba(255,255,255,.06);color:#ccc;border:1px solid rgba(255,255,255,.12)}
#mp-card .mp-danger{background:rgba(244,95,80,.15);color:#f45f50;border:1px solid rgba(244,95,80,.4)}
#mp-card .mp-x{height:32px;width:32px;background:transparent;color:#888;font-size:1.1rem}
#mp-card .mp-or{text-align:center;font-size:.7rem;color:#555;text-transform:uppercase;letter-spacing:.2em}
#mp-card .mp-note{font-size:.75rem;color:#777;line-height:1.5}
#mp-msg{font-size:.8rem;line-height:1.45;min-height:1.2em}
#mp-msg.error{color:#f6a35b}
#mp-msg.ok{color:#34d399}
#mp-msg.info{color:#9aa}
#mp-bigcode{font-size:2.6rem;font-weight:900;letter-spacing:.35em;text-align:center;color:#f3f0e8;padding:6px 0 0 .35em}
#mp-players{display:flex;flex-direction:column;gap:6px}
.mp-player{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:10px;background:rgba(0,0,0,.3);border:1px solid rgba(255,255,255,.08);font-size:.85rem}
.mp-player.empty{color:#555;border-style:dashed}
.mp-swatch{width:12px;height:12px;border-radius:50%;flex:none}
.mp-tag{margin-left:auto;font-size:.62rem;font-weight:700;text-transform:uppercase;letter-spacing:.12em;color:#888}
.mp-tag.warn{color:#fbbf24}
#mp-help{font-size:.75rem;color:#777;line-height:1.5}
`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}

export class LobbyUI {
  private root: HTMLDivElement;
  private home: HTMLDivElement;
  private room: HTMLDivElement;
  private msg: HTMLDivElement;
  private nameInput: HTMLInputElement;
  private joinBtn: HTMLButtonElement;
  private bigCode: HTMLDivElement;
  private players: HTMLDivElement;
  private help: HTMLDivElement;
  private pingEl: HTMLSpanElement;
  private inviteCode: string | null = null;
  private h: LobbyHandlers;

  constructor(h: LobbyHandlers) {
    this.h = h;
    if (!document.getElementById('mp-style')) {
      const st = el('style', { id: 'mp-style' });
      st.textContent = CSS;
      document.head.appendChild(st);
    }
    this.root = el('div', { id: 'mp-modal', class: 'hidden', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Play online' });
    const card = el('div', { id: 'mp-card' });
    const head = el('h2');
    head.append(el('span', {}, 'Play Online'));
    const x = el('button', { class: 'mp-x', 'aria-label': 'Close', title: 'Close' }, '✕');
    x.addEventListener('click', () => this.close());
    head.append(x);
    card.append(el('div', { class: 'mp-kicker' }, 'Co-op · up to 4 players · jump right in'), head);

    // Home: name + one button. No codes, no passwords, no waiting.
    this.home = el('div');
    this.home.style.cssText = 'display:flex;flex-direction:column;gap:12px';
    const nameLbl = el('label', {}, 'Your name');
    this.nameInput = el('input', { maxlength: String(MAX_NAME_LENGTH), placeholder: 'Player', autocomplete: 'nickname', id: 'mp-name' });
    try { this.nameInput.value = localStorage.getItem(NAME_KEY) ?? ''; } catch { /* ignore */ }
    nameLbl.append(this.nameInput);
    this.joinBtn = el('button', { class: 'mp-primary', id: 'mp-join' }, 'Join Online');
    const doJoin = () => this.h.onJoin(this.name(), this.inviteCode ?? undefined);
    this.joinBtn.addEventListener('click', doJoin);
    this.nameInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') doJoin();
    });
    this.home.append(
      nameLbl,
      this.joinBtn,
      el('div', { class: 'mp-note' }, 'You start right away — friends can drop in any time, up to 4 players.'),
    );

    // Room view
    this.room = el('div');
    this.room.style.cssText = 'display:none;flex-direction:column;gap:12px';
    this.bigCode = el('div', { id: 'mp-bigcode' });
    const copy = el('button', { class: 'mp-secondary', id: 'mp-copy' }, 'Copy invite link');
    copy.addEventListener('click', () => this.h.onCopyLink());
    this.players = el('div', { id: 'mp-players' });
    this.help = el('div', { id: 'mp-help' });
    const leave = el('button', { class: 'mp-danger', id: 'mp-leave' }, 'Leave room');
    leave.addEventListener('click', () => this.h.onLeave());
    const back = el('button', { class: 'mp-primary', id: 'mp-play' }, 'Play');
    back.addEventListener('click', () => this.close());
    const btnRow = el('div', { class: 'mp-row' });
    btnRow.append(leave, back);
    const codeHead = el('div', { class: 'mp-kicker' }, 'Room code ');
    this.pingEl = el('span');
    codeHead.append(this.pingEl);
    this.room.append(codeHead, this.bigCode, copy, this.players, this.help, btnRow);

    this.msg = el('div', { id: 'mp-msg', role: 'status', 'aria-live': 'polite' });
    card.append(this.home, this.room, this.msg);
    this.root.append(card);
    this.root.addEventListener('click', (e) => { if (e.target === this.root) this.close(); });
    // Keep game hotkeys from firing while the dialog is open.
    this.root.addEventListener('keydown', (e) => { if (e.key === 'Escape') this.close(); e.stopPropagation(); });
    document.body.append(this.root);
  }

  get isOpen(): boolean {
    return !this.root.classList.contains('hidden');
  }

  open(inviteCode?: string) {
    this.root.classList.remove('hidden');
    this.inviteCode = inviteCode ?? null;
    if (inviteCode) {
      this.message(`Invite link: you'll join room ${inviteCode}. Just press Join Online.`, 'info');
    }
    if (this.home.style.display !== 'none') setTimeout(() => this.nameInput.focus(), 0);
  }

  close() {
    this.root.classList.add('hidden');
  }

  setBusy(busy: boolean, label?: string) {
    this.joinBtn.disabled = busy;
    if (label) this.message(label, 'info');
  }

  message(text: string, kind: 'info' | 'error' | 'ok' = 'info') {
    this.msg.textContent = text;
    this.msg.className = kind;
  }

  setPing(ms: number | null) {
    this.pingEl.textContent = ms == null ? '' : `· ${ms} ms`;
  }

  showHome() {
    this.home.style.display = 'flex';
    this.room.style.display = 'none';
    this.setPing(null);
  }

  showRoom(state: RoomState, mySlot: number, amHost: boolean) {
    this.home.style.display = 'none';
    this.room.style.display = 'flex';
    this.bigCode.textContent = state.code;
    this.players.replaceChildren();
    for (let slot = 0; slot < state.max; slot++) {
      const p = state.players.find((x) => x.slot === slot);
      const row = el('div', { class: `mp-player${p ? '' : ' empty'}` });
      const sw = el('span', { class: 'mp-swatch' });
      sw.style.background = p ? p.color : 'transparent';
      if (!p) sw.style.border = '1px dashed #444';
      row.append(sw, el('span', {}, p ? p.name : 'Open slot'));
      const tags: string[] = [];
      if (p?.host) tags.push('host');
      if (p && p.slot === mySlot) tags.push('you');
      const tag = el('span', { class: `mp-tag${p && !p.connected ? ' warn' : ''}` }, p && !p.connected ? 'reconnecting…' : tags.join(' · '));
      row.append(tag);
      this.players.append(row);
    }
    const n = state.players.length;
    this.help.textContent = amHost
      ? `You're playing now — no need to wait. Copy the invite link for friends; they drop into a free slot mid-match (${n}/${state.max}).`
      : `You're in! The host runs the mission; you control your coloured stick with A/D, W/Space, Shift and mouse (or J).`;
  }

  name(): string {
    const n = this.nameInput.value.trim().slice(0, MAX_NAME_LENGTH) || 'Player';
    try { localStorage.setItem(NAME_KEY, n); } catch { /* ignore */ }
    return n;
  }
}
