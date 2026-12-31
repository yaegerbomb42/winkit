import { Structure, boxesOf, placeOf, type PieceRow, type Place, type WorldPhysics } from "@winkit/shared";

/** The place a row speaks of, or null when it makes no sense. */
export const placeIn = ([, kind, i, j, turn, h]: PieceRow): Place | null => placeOf({ kind, i, j, turn, h });

/** What stands in this match, as the server says. Prediction meets the same solids as the server does. */
export class Built {
  /** How it hangs together, to show where the next piece would go. What comes down is for the server to say, so here everything rests on the ground. */
  readonly structure = new Structure();
  /** Goes up whenever anything looks different. */ version = 0;
  private all = new Map<number, PieceRow>();
  constructor(private readonly phys: WorldPhysics) {}

  rows(): PieceRow[] { return [...this.all.values()]; }
  at(id: number): Place | undefined { return this.structure.at(id); }
  set(rows: readonly PieceRow[]): void { this.clear(); for (const r of rows) this.put(r); }
  put(row: PieceRow): void { const p = placeIn(row); if (!p) return; const id = row[0]; this.all.set(id, row); this.structure.put(id, p, true); this.phys.putPiece(id, boxesOf(p)); this.version++; }
  crack([id, crack]: readonly [id: number, crack: number]): void { const r = this.all.get(id); if (!r) return; this.all.set(id, [r[0], r[1], r[2], r[3], r[4], r[5], crack]); this.version++; }
  gone(ids: readonly number[]): void { this.structure.remove(ids); for (const id of ids) { this.all.delete(id); this.phys.removePiece(id); } this.version++; }
  clear(): void { this.all.clear(); this.structure.clear(); this.phys.clearPieces(); this.version++; }
}
