// ExpeditionUI.ts — DOM interstitial screens for the expedition run loop:
// augmentation draft, merchant, sector map, boss victory, run defeat.
//
// Renders into the game's existing overlay elements (main.ts owns them).
// The engine pauses the sim while a screen is up; main.ts resumes it when
// the screen closes. No canvas work here — pure DOM, no assets.

import type { AugmentationDef } from '../augmentations/AugmentationRegistry.ts';
import { MERCHANT_ITEMS, type ExpeditionEngine, type MerchantBuyResult } from './ExpeditionEngine.ts';
import type { ExpeditionNode } from './RoomGraph.ts';
import { getSectorHazard } from '../environment/SectorHazards.ts';

export interface ExpeditionOverlayElements {
  overlay: HTMLElement;
  kicker: HTMLElement;
  title: HTMLElement;
  body: HTMLElement;
  btns: HTMLElement;
  stars: HTMLElement;
  rows: HTMLElement;
}

export interface ExpeditionBankedResult {
  credits: number;
  research: number;
  bossCores?: number;
}

const CATEGORY_LABELS: Record<string, string> = {
  start: 'Staging',
  combat: 'Combat',
  sniper_gauntlet: 'Sniper Gauntlet',
  platform_challenge: 'Platform Challenge',
  explosive_challenge: 'Explosive Challenge',
  treasure_vault: 'Treasure Vault',
  weapon_lab: 'Weapon Lab',
  elite: 'Elite',
  boss: 'Boss Arena',
  medical_station: 'Medical Station',
  merchant: 'Merchant',
  secret_room: 'Secret Room',
  survival_arena: 'Survival Arena',
  rescue_room: 'Rescue',
  puzzle_room: 'Puzzle Room',
  extraction: 'Extraction',
};

function categoryLabel(category: string): string {
  return CATEGORY_LABELS[category] ?? category;
}

export class ExpeditionUI {
  private els: ExpeditionOverlayElements;
  private showing = false;
  private lastMessage = '';

  constructor(els: ExpeditionOverlayElements) {
    this.els = els;
  }

  /** True while an interstitial owns the overlay (sim paused). */
  isShowing(): boolean {
    return this.showing;
  }

  /** Hide the overlay and hand it back to the campaign screens. */
  hide(): void {
    this.showing = false;
    this.els.overlay.classList.add('hidden');
    this.els.body.innerHTML = '';
    this.els.btns.innerHTML = '';
  }

  /** Pick 1 of 3 drafted augmentations after clearing a combat room. */
  showDraft(options: AugmentationDef[], onPick: (augmentId: string) => void): void {
    this.open('Augmentation Draft', 'Choose an augmentation');
    this.els.body.textContent = 'Room cleared. The Fracture Zone offers a choice — take one.';
    const list = document.createElement('div');
    list.style.cssText = 'display:flex;flex-direction:column;gap:6px;margin-top:10px';
    for (const aug of options) {
      const b = document.createElement('button');
      b.className = 'overlay-btn secondary';
      b.style.cssText = 'text-align:left;padding:10px 12px';
      const nameEl = document.createElement('b');
      nameEl.textContent = `${aug.name} · ${aug.rarity}`;
      const descEl = document.createElement('div');
      descEl.style.cssText = 'font-size:0.8rem;color:#aaa;margin-top:2px';
      descEl.textContent = aug.description;
      b.appendChild(nameEl);
      b.appendChild(descEl);
      b.addEventListener('click', () => onPick(aug.id));
      list.appendChild(b);
    }
    this.els.body.appendChild(list);
  }

  /** Field merchant: spend run credits on healing, armor, or a random aug. */
  showMerchant(
    run: ExpeditionEngine,
    onBuy: (itemId: string) => MerchantBuyResult,
    onLeave: () => void,
  ): void {
    const state = run.run;
    if (!state) return;
    this.open('Merchant', 'Field Merchant');
    const wallet = document.createElement('div');
    wallet.style.cssText = 'background:rgba(0,0,0,0.3);padding:8px 12px;border-radius:8px;font-size:0.85rem;margin-bottom:10px';
    wallet.textContent =
      `Credits: ${state.creditsEarned}¢ · HP ${state.currentHealth}/${state.maxHealth} · Armor ${state.currentArmor}/${state.maxArmor}` +
      (this.lastMessage ? ` — ${this.lastMessage}` : '');
    this.els.body.appendChild(wallet);
    for (const item of MERCHANT_ITEMS) {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 10px;border:1px solid rgba(255,255,255,.1);border-radius:8px;background:rgba(0,0,0,.3);margin-bottom:6px';
      const info = document.createElement('div');
      info.style.cssText = 'font-size:0.85rem;text-align:left';
      info.textContent = `${item.name} — ${item.desc}`;
      const buy = document.createElement('button');
      buy.className = 'overlay-btn primary';
      buy.style.cssText = 'flex-shrink:0;padding:6px 12px';
      buy.textContent = `Buy · ${item.cost}¢`;
      const broke = state.creditsEarned < item.cost;
      const full =
        (item.id === 'heal' && state.currentHealth >= state.maxHealth) ||
        (item.id === 'armor' && state.currentArmor >= state.maxArmor);
      buy.disabled = broke || full;
      buy.addEventListener('click', () => {
        const result = onBuy(item.id);
        this.lastMessage = result.message;
        this.showMerchant(run, onBuy, onLeave);
      });
      row.appendChild(info);
      row.appendChild(buy);
      this.els.body.appendChild(row);
    }
    this.mkBtn('Leave merchant →', 'secondary', onLeave);
  }

  /** Choose the next sector node from the current room's exits. */
  showMap(run: ExpeditionEngine, onPick: (nodeId: string) => void): void {
    this.lastMessage = '';
    this.open('Sector Map', 'Choose the next node');
    const current = run.getCurrentRoom();
    const exits = run.getAvailableExits();
    const state = run.run;
    const summary = document.createElement('div');
    summary.style.cssText = 'background:rgba(0,0,0,0.3);padding:8px 12px;border-radius:8px;font-size:0.85rem;margin-bottom:10px';
    summary.textContent = current
      ? `Floor ${current.floor} · ${categoryLabel(current.category)} — ${current.template.name}` +
        (state ? ` · ${state.creditsEarned}¢ · ${Object.keys(state.activeAugmentations).length} augments` : '')
      : 'No active run.';
    this.els.body.appendChild(summary);
    if (exits.length === 0) {
      const none = document.createElement('div');
      none.textContent = 'No exits from this node — the run cannot continue.';
      this.els.body.appendChild(none);
      return;
    }
    const list = document.createElement('div');
    list.style.cssText = 'display:flex;flex-direction:column;gap:6px;margin-top:4px';
    for (const node of exits) {
      const hazard = node.hazardId ? getSectorHazard(node.hazardId) : undefined;
      const label =
        `Floor ${node.floor} · ${categoryLabel(node.category)} — ${node.template.name}` +
        (hazard ? ` · ⚠ ${hazard.name}` : '');
      const b = document.createElement('button');
      b.className = 'overlay-btn secondary';
      b.style.cssText = 'text-align:left;padding:10px 12px';
      b.textContent = label;
      b.addEventListener('click', () => onPick(node.id));
      list.appendChild(b);
    }
    this.els.body.appendChild(list);
  }

  /** Run ended in defeat: bank what was earned and go home. */
  showDefeat(result: ExpeditionBankedResult, onExit: () => void): void {
    this.open('Run Over', 'The Fracture Zone takes another.');
    this.els.body.textContent =
      `Banked ${result.credits}¢ credits and ${result.research} research data from the run. ` +
      'The graph reshuffles — try a different route next time.';
    this.mkBtn('Return to Title', 'primary', onExit);
  }

  private open(kicker: string, title: string): void {
    this.showing = true;
    this.els.overlay.classList.remove('hidden');
    this.els.stars.style.display = 'none';
    this.els.rows.style.display = 'none';
    this.els.kicker.textContent = kicker;
    this.els.title.textContent = title;
    this.els.body.innerHTML = '';
    this.els.btns.innerHTML = '';
  }

  private mkBtn(label: string, cls: string, cb: () => void): HTMLButtonElement {
    const b = document.createElement('button');
    b.className = `overlay-btn ${cls}`;
    b.textContent = label;
    b.addEventListener('click', cb);
    this.els.btns.appendChild(b);
    return b;
  }
}
