// MultiplayerReconciliation.ts — Deterministic Client Prediction & State Reconciliation
// Synchronizes client prediction physics with server state snapshots to eliminate jitter in Co-Op multiplayer.

export interface PlayerPhysicsSnapshot {
  x: number;
  y: number;
  vx: number;
  vy: number;
  facing: number;
  sequenceNumber: number;
}

export class MultiplayerReconciliation {
  private history: PlayerPhysicsSnapshot[] = [];

  recordLocalState(state: PlayerPhysicsSnapshot): void {
    this.history.push(state);
    if (this.history.length > 60) {
      this.history.shift(); // keep 1 second of inputs at 60 FPS
    }
  }

  reconcileWithServer(
    serverSnapshot: { x: number; y: number; vx: number; vy: number; lastAckSequence: number }
  ): { correctedX: number; correctedY: number; desyncDetected: boolean } {
    // Find matching local state for the acknowledged sequence
    const match = this.history.find((s) => s.sequenceNumber === serverSnapshot.lastAckSequence);
    if (!match) {
      return { correctedX: serverSnapshot.x, correctedY: serverSnapshot.y, desyncDetected: false };
    }

    const errDist = Math.hypot(match.x - serverSnapshot.x, match.y - serverSnapshot.y);
    const desyncDetected = errDist > 5.0; // 5px threshold

    // Clear acknowledged history
    this.history = this.history.filter((s) => s.sequenceNumber > serverSnapshot.lastAckSequence);

    return {
      correctedX: serverSnapshot.x,
      correctedY: serverSnapshot.y,
      desyncDetected,
    };
  }

  getPendingInputCount(): number {
    return this.history.length;
  }
}
