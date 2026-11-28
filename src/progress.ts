// Computed progress: which positions belong to the repertoire, and which are done.
//
// Rules (from SPEC.md):
// - my position is done when it is marked winning (with or without a chosen
//   move: "easy win from here"), or its chosen move leads to a done opponent
//   position;
// - an opponent position is done when every legal reply is refuted or leads to
//   a done position;
// - anything else is open.
// A finished game counts as done only if the repertoire's side won it.

import { Position } from './game';
import { chosenMove, hasContent, isMine, replyRecord, sidePlayer, type Repertoire } from './model';

export type NodeState =
  | 'winning' // my position, marked as winning; with or without a chosen move
  | 'chosen' // my position with a chosen move
  | 'unchosen' // my position, nothing decided yet: this is the work to do
  | 'replies' // opponent position
  | 'won' // game over, my side won
  | 'lost' // game over, the opponent won
  | 'draw'; // game over, board full

export interface NodeInfo {
  key: string;
  /** The first path found to this position (moves as column indexes). */
  path: number[];
  mine: boolean;
  state: NodeState;
  done: boolean;
}

export interface Analysis {
  /** Every position that belongs to the repertoire, by key, in tree order. */
  info: Map<string, NodeInfo>;
  /** The positions that need the user's attention, shallowest first. */
  open: NodeInfo[];
  total: number;
  done: number;
}

export type ReplyState = 'new' | 'refuted' | 'continued';

export interface Reply {
  /** Column index on the board it was asked for. */
  col: number;
  state: ReplyState;
  /** The note on the reply; for a refuted reply, why it loses. */
  note: string;
  child: Position;
}

/** The distinct replies on an opponent position, with their states. */
export function replies(rep: Repertoire, pos: Position): Reply[] {
  return pos.distinctMoves().map((col) => {
    const child = pos.play(col);
    const record = replyRecord(rep, pos, col);
    const state: ReplyState = record.refuted
      ? 'refuted'
      : hasContent(rep.nodes.get(child.key))
        ? 'continued'
        : 'new';
    return { col, state, note: record.note, child };
  });
}

/**
 * A place where work is missing, for its own reason and not because of
 * something below it:
 * - 'replies': an opponent position with replies nobody has looked at;
 * - 'move': a position of mine that has a note but no chosen move;
 * - 'lost' / 'draw': a line that ends badly, so an earlier move must change.
 */
export interface OpenRoot {
  key: string;
  path: number[];
  kind: 'replies' | 'move' | 'lost' | 'draw';
  /** For 'replies': the unanswered replies, as column indexes on `path`'s board. */
  missing: number[];
}

/**
 * The roots of the open work in an analysis. Several unanswered replies to one
 * opponent position are one root, since they are solved in one place.
 */
export function openRoots(rep: Repertoire, analysis: Analysis): OpenRoot[] {
  const roots = new Map<string, OpenRoot>();
  for (const n of analysis.open) {
    const parentPath = n.path.slice(0, -1);
    const parent = n.path.length > 0 ? Position.fromMoves(parentPath) : null;
    const untouched = n.state === 'unchosen' && !hasContent(rep.nodes.get(n.key));
    // An untouched position of mine is the opponent's unanswered reply: the
    // work belongs to the opponent position above it, if that one is in view.
    if (untouched && parent && analysis.info.has(parent.key)) {
      let root = roots.get(parent.key);
      if (!root) {
        root = { key: parent.key, path: parentPath, kind: 'replies', missing: [] };
        roots.set(parent.key, root);
      }
      root.missing.push(n.path[n.path.length - 1]);
    } else {
      const kind = n.state === 'lost' ? 'lost' : n.state === 'draw' ? 'draw' : 'move';
      roots.set(n.key, { key: n.key, path: n.path, kind, missing: [] });
    }
  }
  for (const r of roots.values()) r.missing.sort((a, b) => a - b);
  return [...roots.values()].sort((a, b) => a.path.length - b.path.length);
}

/**
 * Works out progress for the whole repertoire, or with `start` for the part of
 * it at and below one position.
 */
export function analyse(rep: Repertoire, start: Position = Position.empty()): Analysis {
  const info = new Map<string, NodeInfo>();
  const me = sidePlayer(rep.meta.side);

  const visit = (pos: Position): boolean => {
    const seen = info.get(pos.key);
    // Stone count only grows, so there are no cycles: a seen node is finished.
    if (seen) return seen.done;

    const entry: NodeInfo = {
      key: pos.key,
      path: [...pos.moves],
      mine: isMine(rep, pos),
      state: 'unchosen',
      done: false,
    };
    info.set(pos.key, entry);

    if (pos.winner !== 0) {
      entry.state = pos.winner === me ? 'won' : 'lost';
      entry.done = pos.winner === me;
    } else if (pos.isFull) {
      entry.state = 'draw';
    } else if (entry.mine) {
      const node = rep.nodes.get(pos.key);
      const move = chosenMove(rep, pos);
      if (node?.winning) {
        entry.state = 'winning';
        entry.done = true;
      } else if (move !== null) {
        entry.state = 'chosen';
        entry.done = visit(pos.play(move));
      }
    } else {
      entry.state = 'replies';
      let all = true;
      for (const reply of replies(rep, pos)) {
        if (reply.state === 'refuted') continue;
        // No short-circuit: every reply must be visited to be counted.
        if (!visit(reply.child)) all = false;
      }
      entry.done = all;
    }
    return entry.done;
  };

  visit(start);

  const all = [...info.values()];
  const open = all
    .filter((n) => n.state === 'unchosen' || n.state === 'lost' || n.state === 'draw')
    .sort((a, b) => a.path.length - b.path.length);
  return { info, open, total: all.length, done: all.filter((n) => n.done).length };
}
