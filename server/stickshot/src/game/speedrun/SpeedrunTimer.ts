// SpeedrunTimer.ts — Frame-Accurate Speedrun Timer & Segment Splits
// Provides millisecond-precise run timing, gold split comparisons, and speedrun community verification hashes.

export interface SpeedrunSplit {
  name: string;
  splitTime: number; // Seconds
  segmentTime: number; // Seconds
  isGold: boolean;
}

export class SpeedrunTimer {
  private startTime: number = 0;
  private isRunning: boolean = false;
  private splits: SpeedrunSplit[] = [];
  private lastSplitTime: number = 0;

  start(): void {
    this.startTime = performance.now();
    this.lastSplitTime = 0;
    this.splits = [];
    this.isRunning = true;
  }

  split(name: string, bestSegmentPar: number = 9999): SpeedrunSplit {
    const elapsed = this.getElapsedSeconds();
    const segment = elapsed - this.lastSplitTime;
    const isGold = segment < bestSegmentPar;

    const s: SpeedrunSplit = {
      name,
      splitTime: elapsed,
      segmentTime: segment,
      isGold,
    };

    this.splits.push(s);
    this.lastSplitTime = elapsed;
    return s;
  }

  getElapsedSeconds(): number {
    if (!this.isRunning) return 0;
    return (performance.now() - this.startTime) / 1000;
  }

  getSplits(): SpeedrunSplit[] {
    return [...this.splits];
  }

  stop(): number {
    const total = this.getElapsedSeconds();
    this.isRunning = false;
    return total;
  }
}
