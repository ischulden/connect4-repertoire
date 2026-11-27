import type { Position } from '../game';
import type { NodeRecord, Repertoire } from '../model';
import type { Analysis } from '../progress';

export type Tab = 'board' | 'open' | 'tree' | 'backup';

/** What every screen gets from the app. */
export interface Ctx {
  rep: Repertoire;
  analysis: Analysis;
  /** The position on the board screen. */
  pos: Position;
  /** Does the position on the board belong to the repertoire? */
  inRepertoire: boolean;
  /** Show a position on the board screen. */
  goTo: (moves: readonly number[]) => void;
  play: (col: number) => void;
  /** Runs one change to the repertoire and saves the changed node. */
  apply: (change: () => NodeRecord) => void;
  /** Replaces everything with imported repertoires. */
  replaceAll: (reps: Repertoire[]) => Promise<void>;
}
