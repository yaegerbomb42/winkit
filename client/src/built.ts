import { boxesOf, placeOf, type PieceRow, type WorldPhysics } from "@winkit/shared";

/** What stands in this match, as the server says. Prediction meets the same solids as the server does. */
export class Built {
  constructor(private readonly phys: WorldPhysics) {}

  set(rows: readonly PieceRow[]): void { this.clear(); for (const r of rows) this.put(r); }
  put([id, kind, i, j, turn, h]: PieceRow): void { const p = placeOf({ kind, i, j, turn, h }); if (p) this.phys.putPiece(id, boxesOf(p)); }
  gone(ids: readonly number[]): void { for (const id of ids) this.phys.removePiece(id); }
  clear(): void { this.phys.clearPieces(); }
}
