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
  /** Exploring: taps on my turn are not saved as my move. */
  explore: boolean;
  /** Show a position on the board screen. */
  goTo: (moves: readonly number[]) => void;
  /** Plays a move on the board without changing the repertoire. */
  play: (col: number) => void;
  /** Runs one change to the repertoire and saves the changed node. */
  apply: (change: () => NodeRecord) => void;
  /** Replaces the contents of the repertoire with an imported one. */
  replaceAll: (file: Repertoire) => Promise<void>;
}
