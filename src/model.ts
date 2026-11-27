// The repertoire data model. Everything saved or exported is defined here.
//
// Conventions for stored data (and the export file):
// - columns are written 1..7, as the user sees them;
// - a node belongs to a position, not to a move order: it is found by the
//   position's canonical key (see game.ts), shared with the mirror position;
// - a node keeps the `line` it was first saved with, in the orientation the user
//   was looking at, and every column stored on it is relative to the board
//   reached by that line. Notes mention columns, so the orientation they were
//   written in must not be lost. Columns are mirrored only when the node is
//   read from the mirror-image board.

import {
  Position,
  mirrorCol,
  movesToText,
  textToMoves,
  type Orientation,
  type Player,
} from './game';

export type Side = 'first' | 'second';

/** Longest note on a position, and on one reply. The cloud's rules refuse a longer note. */
export const MAX_NOTE = 20_000;
export const MAX_REPLY_NOTE = 2_000;

export interface RepertoireMeta {
  id: string;
  name: string;
  /** The side the repertoire is built for. */
  side: Side;
  createdAt: string;
  updatedAt: string;
}

/** What is saved about one opponent reply. */
export interface ReplyRecord {
  /** Free text about the reply. For a refuted reply: why it loses easily. */
  note: string;
  /** The reply loses easily; it needs no further tree. */
  refuted?: boolean;
}

export interface NodeRecord {
  /** Canonical position key. Derived from `line`; never written to the export file. */
  key: string;
  /** The move order this position was first saved with, e.g. "4435". */
  line: string;
  /**
   * Free text. On my position: why the chosen move (or why the position is
   * winning). On an opponent position: about the replies in general.
   */
  note: string;
  /** My position only: the one chosen move, column 1..7 on the board of `line`. */
  move?: number;
  /**
   * My position only: the line ends here as won. With a `move`: "play this,
   * and it is an easy win from there"; the replies need no covering. Without
   * a `move`: the position itself is marked as winning.
   */
  winning?: boolean;
  /**
   * Opponent position only: what is saved per reply, by column ("1".."7" on
   * the board of `line`). On a symmetric board a reply and its mirror are one
   * reply and only one of the two columns is listed.
   * A reply that is not refuted is "continued" if its child position has
   * anything saved, otherwise "not looked at yet"; that is not stored.
   */
  replies?: Record<string, ReplyRecord>;
  /** ISO time of the last change; lets a later cloud sync keep the newer copy. */
  updatedAt: string;
}

/**
 * Brings a node saved by an earlier version of the app up to date.
 * Version 1 kept refuted replies as `refuted: { column: reason }`.
 */
export function upgradeNode(stored: NodeRecord & { refuted?: Record<string, string> }): NodeRecord {
  if (stored.refuted === undefined) return stored;
  const { refuted, ...node } = stored;
  const replies: Record<string, ReplyRecord> = { ...(node.replies ?? {}) };
  for (const [col, why] of Object.entries(refuted)) {
    replies[col] = { note: replies[col]?.note || why, refuted: true };
  }
  return Object.keys(replies).length > 0 ? { ...node, replies } : node;
}

export interface Repertoire {
  meta: RepertoireMeta;
  nodes: Map<string, NodeRecord>;
}

export const sidePlayer = (side: Side): Player => (side === 'first' ? 1 : 2);

export const isMine = (rep: Repertoire, pos: Position): boolean =>
  pos.toMove === sidePlayer(rep.meta.side);

export function newRepertoire(name: string, side: Side): Repertoire {
  const now = new Date().toISOString();
  return {
    meta: { id: newId(), name, side, createdAt: now, updatedAt: now },
    nodes: new Map(),
  };
}

function newId(): string {
  // crypto.randomUUID needs a secure context, which a phone on the LAN does not have.
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** A node "has content" when the user saved anything on it. */
export function hasContent(node: NodeRecord | undefined): boolean {
  if (!node) return false;
  return (
    node.note.trim() !== '' ||
    node.move !== undefined ||
    node.winning === true ||
    (node.replies !== undefined && Object.keys(node.replies).length > 0)
  );
}

// ---- Reading a node from the point of view of a board on screen ----

const lineOrientations = new Map<string, Orientation>();

function lineOrientation(line: string): Orientation {
  let o = lineOrientations.get(line);
  if (!o) {
    o = Position.fromMoves(textToMoves(line)).orientation;
    lineOrientations.set(line, o);
  }
  return o;
}

/** Is the board on screen the mirror image of the board the node was saved on? */
export function isFlipped(node: NodeRecord, pos: Position): boolean {
  return pos.orientation !== 'symmetric' && pos.orientation !== lineOrientation(node.line);
}

/** A column index on the screen board <-> the same column on the node's board. */
const flipCol = (node: NodeRecord, pos: Position, col: number): number =>
  isFlipped(node, pos) ? mirrorCol(col) : col;

/** The chosen move as a column index (0..6) on this board, or null. */
export function chosenMove(rep: Repertoire, pos: Position): number | null {
  const node = rep.nodes.get(pos.key);
  if (!node || node.move === undefined) return null;
  const col = flipCol(node, pos, node.move - 1);
  return pos.canPlay(col) ? col : null;
}

/** Is `col` (on this board) the chosen move? On a symmetric board its mirror counts too. */
export function isChosenMove(rep: Repertoire, pos: Position, col: number): boolean {
  const chosen = chosenMove(rep, pos);
  if (chosen === null) return false;
  return col === chosen || (pos.orientation === 'symmetric' && mirrorCol(col) === chosen);
}

/** The stored id of a reply, looking at the mirror column too on a symmetric board. */
function replyId(node: NodeRecord, pos: Position, col: number): string | null {
  const own = String(flipCol(node, pos, col) + 1);
  if (node.replies?.[own] !== undefined) return own;
  if (pos.orientation === 'symmetric') {
    const other = String(mirrorCol(col) + 1);
    if (node.replies?.[other] !== undefined) return other;
  }
  return null;
}

/** What is saved about a reply (column index on this board). */
export function replyRecord(rep: Repertoire, pos: Position, col: number): ReplyRecord {
  const node = rep.nodes.get(pos.key);
  const id = node ? replyId(node, pos, col) : null;
  return id === null ? { note: '' } : { ...node!.replies![id] };
}

// ---- Changing a node. Each returns the new record; the caller saves it. ----

function baseNode(rep: Repertoire, pos: Position): NodeRecord {
  const existing = rep.nodes.get(pos.key);
  if (existing) return { ...existing };
  return { key: pos.key, line: movesToText(pos.moves), note: '', updatedAt: '' };
}

function commit(rep: Repertoire, node: NodeRecord): NodeRecord {
  // Only the node's own time changes: the header's time is for header changes
  // (name, side), so sync can merge the two separately.
  node.updatedAt = stampAfter(rep.nodes.get(node.key)?.updatedAt);
  rep.nodes.set(node.key, node);
  return node;
}

export function setNote(rep: Repertoire, pos: Position, note: string): NodeRecord {
  const node = baseNode(rep, pos);
  node.note = note;
  return commit(rep, node);
}

/**
 * `col` is a column index on this board, or null to clear the choice.
 * An "easy win" mark belongs to the move it was given to: replacing or
 * clearing that move takes the mark away.
 */
export function setMove(rep: Repertoire, pos: Position, col: number | null): NodeRecord {
  if (!isMine(rep, pos)) throw new Error('A move can only be chosen on my own turn');
  if (col !== null && !pos.canPlay(col)) throw new Error(`Column ${col + 1} cannot be played here`);
  const node = baseNode(rep, pos);
  const same = col !== null && isChosenMove(rep, pos, col);
  if (node.move !== undefined && !same) delete node.winning;
  if (col === null) delete node.move;
  else if (!same) node.move = flipCol(node, pos, col) + 1;
  return commit(rep, node);
}

export function setWinning(rep: Repertoire, pos: Position, winning: boolean): NodeRecord {
  if (!isMine(rep, pos)) throw new Error('Only my own position can be marked as winning');
  if (pos.isOver) throw new Error('The game is already over here');
  const node = baseNode(rep, pos);
  if (winning) node.winning = true;
  else delete node.winning;
  return commit(rep, node);
}

/** Changes the note and/or the refuted mark of one reply (column index on this board). */
export function setReply(
  rep: Repertoire,
  pos: Position,
  col: number,
  change: Partial<ReplyRecord>,
): NodeRecord {
  if (isMine(rep, pos)) throw new Error('Only an opponent reply can carry this');
  if (!pos.canPlay(col)) throw new Error(`Column ${col + 1} cannot be played here`);
  const node = baseNode(rep, pos);
  const replies = { ...(node.replies ?? {}) };
  const existing = replyId(node, pos, col);
  const id = existing ?? String(flipCol(node, pos, col) + 1);
  const next: ReplyRecord = { note: '', ...(existing !== null ? replies[existing] : {}) };
  // Only what the caller really gave changes; the rest is kept.
  if (change.note !== undefined) next.note = change.note;
  if (change.refuted !== undefined) next.refuted = change.refuted;
  if (!next.refuted) delete next.refuted;
  if (next.note === '' && !next.refuted) delete replies[id];
  else replies[id] = next;
  if (Object.keys(replies).length > 0) node.replies = replies;
  else delete node.replies;
  return commit(rep, node);
}

/** The position a node's line leads to. */
export function nodePosition(node: NodeRecord): Position {
  return Position.fromMoves(textToMoves(node.line));
}

/**
 * The time to stamp on a change made now: the clock, but always later than
 * the version being changed, so an edit made after seeing a newer version
 * from another device wins over it even if this device's clock runs behind.
 */
export function stampAfter(previous: string | undefined, now: Date = new Date()): string {
  const clock = now.toISOString();
  if (!previous || clock > previous) return clock;
  const time = Date.parse(previous);
  return Number.isNaN(time) ? clock : new Date(time + 1).toISOString();
}
