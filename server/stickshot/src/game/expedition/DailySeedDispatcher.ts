// DailySeedDispatcher.ts — Deterministic Daily Challenge & Global Expedition Seeds
// Computes daily UTC run seeds, leaderboard seed hashes, and daily modifier rotations.

export interface DailySeedChallenge {
  dateKey: string; // "YYYY-MM-DD"
  seed: number;
  modifier: string;
  bonusCreditsMultiplier: number;
}

export class DailySeedDispatcher {
  static getDailyChallenge(timestamp: number = Date.now()): DailySeedChallenge {
    const d = new Date(timestamp);
    const dateKey = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(
      d.getUTCDate()
    ).padStart(2, "0")}`;

    // Hash date string to integer seed
    let hash = 0;
    for (let i = 0; i < dateKey.length; i++) {
      hash = (hash << 5) - hash + dateKey.charCodeAt(i);
      hash |= 0;
    }
    const seed = Math.abs(hash);

    const modifiers = ["headshots_only", "one_bullet", "flawless", "speedrun", "gravity_shift", "volatile_mobs"];
    const modifier = modifiers[seed % modifiers.length];

    return {
      dateKey,
      seed,
      modifier,
      bonusCreditsMultiplier: 1.5,
    };
  }
}
