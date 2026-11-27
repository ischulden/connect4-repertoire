import type { ColumnScores } from './engine';

export type ToWorker =
  | { type: 'start'; bookUrl: string }
  | { type: 'analyse'; id: number; moves: number[] }
  | { type: 'cancel' };

export type BookState =
  | { state: 'idle' }
  | { state: 'loading'; loaded: number; total: number }
  | { state: 'ready'; depth: number }
  | { state: 'failed'; message: string };

export type FromWorker =
  | ({ type: 'book' } & Exclude<BookState, { state: 'idle' }>)
  | { type: 'score'; id: number; col: number; score: number }
  | { type: 'done'; id: number; scores: ColumnScores }
  | { type: 'unavailable'; id: number; reason: string };
