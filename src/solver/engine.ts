// A thin wrapper around the WebAssembly solver (assembly/solver.ts), plus the
// per-move analysis built on it. Used by the worker and by the tests.

import { COLS, Position, mirrorCol } from '../game';

interface Exports {
  memory: WebAssembly.Memory;
  init(): void;
  bookAlloc(bytes: number): number;
  bookSet(ptr: number, bytes: number): number;
  movesPtr(): number;
  begin(count: number): number;
  step(budget: number): number;
  score(): number;
  inBook(): number;
}

export class Engine {
  /** Depth (number of discs) up to which the loaded book may hold a position; -1 without a book. */
  bookDepth = -1;

  private constructor(private x: Exports) {}

  static async create(wasm: BufferSource): Promise<Engine> {
    const { instance } = await WebAssembly.instantiate(wasm, {
      env: {
        abort() {
          throw new Error('The solver stopped unexpectedly');
        },
      },
    });
    const x = instance.exports as unknown as Exports;
    x.init();
    return new Engine(x);
  }

  /** Gives the solver an opening-book file. Throws if it is not a usable 7x6 book. */
  loadBook(file: Uint8Array): void {
    const ptr = this.x.bookAlloc(file.length);
    new Uint8Array(this.x.memory.buffer, ptr, file.length).set(file);
    const depth = this.x.bookSet(ptr, file.length);
    if (depth < 0) throw new Error('The opening book file is not valid');
    this.bookDepth = depth;
  }

  /**
   * Starts solving a position (moves as column indexes). Returns true if the
   * score is known at once; otherwise call `step` until it returns true.
   */
  begin(moves: readonly number[]): boolean {
    new Uint8Array(this.x.memory.buffer, this.x.movesPtr(), 64).set(moves);
    const r = this.x.begin(moves.length);
    if (r < 0) throw new Error('Not a legal unfinished game');
    return r === 1;
  }

  /** Works for at most `budget` search nodes. True when the score is ready. */
  step(budget: number): boolean {
    return this.x.step(budget) === 1;
  }

  /** The score of the position given to `begin`, for the player to move there. */
  score(): number {
    return this.x.score();
  }

  /** Solves without pausing. For tests and tools. */
  solve(moves: readonly number[]): number {
    if (!this.begin(moves)) while (!this.step(1_000_000_000));
    return this.score();
  }
}

/** A column's score, or null when the column cannot be played. */
export type ColumnScores = (number | null)[];

/**
 * What it takes to score each column of a position, for the player to move:
 * a number when it is known without searching, 'solve' when the position
 * after the move must be solved, null when the column is full.
 *
 * Scores are those of connect4.gamesolver.org: positive = the player to move
 * wins, and the number counts how many discs they would have left at the end
 * plus one (so bigger is an earlier win); 0 = draw; negative = loses.
 */
export function plan(pos: Position): (number | null | 'solve')[] {
  return Array.from({ length: COLS }, (_, col) => {
    if (!pos.canPlay(col)) return null;
    const after = pos.play(col);
    if (after.winner !== 0) return Math.floor((COLS * 6 + 1 - pos.ply) / 2);
    if (after.isFull) return 0;
    return 'solve';
  });
}

/**
 * Scores every column of `pos`, as displayed (column 0 is the left column of
 * this board, whatever its mirror image looks like).
 *
 * `onScore` is called as each column gets its score. `pause` is awaited
 * between slices of work; if it resolves to false the analysis stops and the
 * function returns null.
 */
export async function analysePosition(
  engine: Engine,
  pos: Position,
  onScore: (col: number, score: number) => void,
  pause: () => Promise<boolean>,
  budget = 300_000,
): Promise<ColumnScores | null> {
  const steps = plan(pos);
  const scores: ColumnScores = steps.map((s) => (typeof s === 'number' ? s : null));
  steps.forEach((s, col) => typeof s === 'number' && onScore(col, s));

  const symmetric = pos.orientation === 'symmetric';
  // Centre columns first: they are the ones looked at first.
  const order = [3, 2, 4, 1, 5, 0, 6];
  for (const col of order) {
    if (steps[col] !== 'solve') continue;
    if (symmetric && col > mirrorCol(col)) {
      // Same position as the mirror column, already solved.
      const twin = scores[mirrorCol(col)];
      if (twin !== null) {
        scores[col] = twin;
        onScore(col, twin);
        continue;
      }
    }
    if (!engine.begin([...pos.moves, col])) {
      while (!engine.step(budget)) {
        if (!(await pause())) return null;
      }
    }
    // The solver scores the position for the opponent, who moves next.
    const score = -engine.score() || 0;
    scores[col] = score;
    onScore(col, score);
  }
  return scores;
}
