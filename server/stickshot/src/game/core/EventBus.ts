// EventBus.ts — Decoupled pub/sub event system for StickShot: Fracture Protocol
// Allows combat, augmentations, achievements, telemetry, and audio to react to game events cleanly.

export type GameEventMap = {
  'player:hit': { damage: number; source: string; isCrit: boolean };
  'enemy:damage': { x: number; y: number; damage: number; head: boolean; weaponId: string };
  'player:leech': { amount: number; x: number; y: number };
  'scenery:destroyed': { type: string; x: number; y: number; detonated: boolean };
  'player:heal': { amount: number };
  'player:kill': { enemyKind: string; isHeadshot: boolean; weaponId: string; x: number; y: number };
  'player:dash': { x: number; y: number; facing: number };
  'player:jump': { isWallJump: boolean; x: number; y: number };
  'weapon:fire': { weaponId: string; x: number; y: number; dirX: number; dirY: number };
  'boss:phase_change': { bossId: string; phase: number };
  'boss:death': { bossId: string };
  'expedition:room_clear': { roomId: string; roomType: string };
  'expedition:extract': { floorsCleared: number; creditsEarned: number };
  'challenge:completed': { challengeId: string; score: number; medal: string; newRecord: boolean };
  'endless:wave_start': { wave: number; isBoss: boolean; enemyCount: number };
  'endless:score_update': { score: number; totalKills: number };
  'lore:unlocked': { id: string; title: string; speaker: string };
  'boss:defeat': { bossId: string };
  'achievement:unlocked': { id: string; title: string; credits: number };
};

export type EventKey = keyof GameEventMap;
export type EventListener<K extends EventKey> = (data: GameEventMap[K]) => void;

class EventBusInstance {
  // Listeners are stored erased to the union payload: a listener for one
  // event accepts that event's payload, and the union covers every event.
  // The generic K cannot be proven assignable to the union, so `erase`
  // is the single containment point for that cast.
  private listeners: Map<string, Set<(data: GameEventMap[EventKey]) => void>> = new Map();

  private static erase<K extends EventKey>(
    listener: EventListener<K>,
  ): (data: GameEventMap[EventKey]) => void {
    return listener as unknown as (data: GameEventMap[EventKey]) => void;
  }

  on<K extends EventKey>(event: K, listener: EventListener<K>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(EventBusInstance.erase(listener));
    return () => this.off(event, listener);
  }

  off<K extends EventKey>(event: K, listener: EventListener<K>): void {
    const set = this.listeners.get(event);
    if (set) {
      set.delete(EventBusInstance.erase(listener));
    }
  }

  emit<K extends EventKey>(event: K, data: GameEventMap[K]): void {
    const set = this.listeners.get(event);
    if (set) {
      for (const listener of set) {
        try {
          listener(data);
        } catch (err) {
          console.error(`[EventBus] Error in listener for event "${event}":`, err);
        }
      }
    }
  }

  clear(): void {
    this.listeners.clear();
  }
}

export const EventBus = new EventBusInstance();
