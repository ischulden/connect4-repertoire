// The screen's side of the solver: asks the worker for the scores of the
// position on the board, remembers finished answers per position, and drops
// answers for positions the user has already left.

import { COLS, Position } from '../game';
import type { ColumnScores } from './engine';
import type { BookState, FromWorker, ToWorker } from './messages';

export type { BookState };

export interface Evaluation {
  /** The position these scores belong to. Never show them under another board. */
  pos: Position;
  /** ready: every score is known. computing: some are still coming. */
  state: 'computing' | 'ready' | 'unavailable';
  /**
   * Per column of the board as displayed: a score, null for a full column,
   * undefined while it is being computed.
   */
  scores: (number | null | undefined)[];
  /** Why there are no scores, when unavailable. */
  reason?: string;
}

const pending = (pos: Position): Evaluation => ({
  pos,
  state: 'computing',
  scores: new Array(COLS).fill(undefined),
});

export class SolverClient {
  private worker: Worker | null = null;
  /** Finished answers, per canonical position, in the canonical orientation. */
  private cache = new Map<string, ColumnScores>();
  private nextId = 1;
  private currentId = 0;
  private currentPos: Position | null = null;

  evaluation: Evaluation | null = null;
  book: BookState = { state: 'idle' };

  /** `bookUrl` is absolute; `onChange` is called whenever `evaluation` or `book` changes. */
  constructor(
    private bookUrl: string,
    private onChange: () => void,
  ) {}

  private send(message: ToWorker): void {
    if (!this.worker) {
      this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (event: MessageEvent<FromWorker>) => this.receive(event.data);
      this.worker.onerror = () => {
        if (this.evaluation?.state === 'computing') {
          this.evaluation = {
            pos: this.evaluation.pos,
            state: 'unavailable',
            scores: [],
            reason: 'The solver could not start.',
          };
          this.onChange();
        }
      };
      this.worker.postMessage({ type: 'start', bookUrl: this.bookUrl } satisfies ToWorker);
    }
    this.worker.postMessage(message);
  }

  /**
   * The evaluation of exactly this board, or null. The answer for another
   * position (the one shown a moment ago) is never returned.
   */
  evaluationOf(pos: Position): Evaluation | null {
    return this.evaluation?.pos === pos ? this.evaluation : null;
  }

  /** Asks for the scores of `pos`; replaces any earlier request. */
  analyse(pos: Position): void {
    this.currentPos = pos;
    this.currentId = 0;
    if (pos.isOver) {
      this.evaluation = null;
      this.send({ type: 'cancel' });
    } else {
      const known = this.cache.get(pos.key);
      if (known) {
        this.evaluation = { pos, state: 'ready', scores: oriented(known, pos) };
        this.send({ type: 'cancel' });
      } else {
        this.currentId = this.nextId++;
        this.evaluation = pending(pos);
        this.send({ type: 'analyse', id: this.currentId, moves: [...pos.moves] });
      }
    }
    this.onChange();
  }

  /** Stops any work; nothing is shown until the next `analyse`. */
  stop(): void {
    this.currentId = 0;
    this.currentPos = null;
    this.evaluation = null;
    this.worker?.postMessage({ type: 'cancel' } satisfies ToWorker);
    this.onChange();
  }

  private receive(message: FromWorker): void {
    if (message.type === 'book') {
      const { type: _type, ...state } = message;
      this.book = state;
    } else {
      // An answer for a position the user has left is ignored.
      if (message.id !== this.currentId || !this.currentPos || !this.evaluation) return;
      if (message.type === 'score') {
        const scores = [...this.evaluation.scores];
        scores[message.col] = message.score;
        this.evaluation = { pos: this.currentPos, state: 'computing', scores };
      } else if (message.type === 'done') {
        this.cache.set(this.currentPos.key, oriented(message.scores, this.currentPos));
        this.evaluation = { pos: this.currentPos, state: 'ready', scores: message.scores };
      } else {
        this.evaluation = {
          pos: this.currentPos,
          state: 'unavailable',
          scores: [],
          reason: message.reason,
        };
      }
    }
    this.onChange();
  }
}

/**
 * Scores between the board as displayed and the canonical orientation they
 * are remembered in: reversed when the board is the mirror image. (The same
 * operation both ways.)
 */
export function oriented(scores: ColumnScores, pos: Position): ColumnScores {
  return pos.orientation === 'mirrored' ? [...scores].reverse() : [...scores];
}
