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

export interface RepertoireMeta {
  id: string;
  name: string;
  /** The side the repertoire is built for. */
  side: Side;
  createdAt: string;
  updatedAt: string;
}

export interface NodeRecord {
  /** Canonical position key. Derived from `line`; never written to the export file. */
  key: string;
  /** The move order this position was first saved with, e.g. "4435". */
  line: string;
  /** Free text. On my position: why the move. On an opponent position: about the replies. */
  note: string;
  /** My position only: the one chosen move, column 1..7 on the board of `line`. */
  move?: number;
  /** My position only: marked as winning; the line ends here. */
  winning?: boolean;
  /**
   * Opponent position only: replies that lose easily, column ("1".."7" on the
   * board of `line`) -> why. On a symmetric board a reply and its mirror are
   * one reply and only one of the two columns is listed.
   * A reply that is not listed here is "continued" if its child position has
   * anything saved, otherwise "not looked at yet".
   */
  refuted?: Record<string, string>;
  /** ISO time of the last change; lets a later cloud sync keep the newer copy. */
  updatedAt: string;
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
    (node.refuted !== undefined && Object.keys(node.refuted).length > 0)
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
function refutedId(node: NodeRecord, pos: Position, col: number): string | null {
  const own = String(flipCol(node, pos, col) + 1);
  if (node.refuted?.[own] !== undefined) return own;
  if (pos.orientation === 'symmetric') {
    const other = String(mirrorCol(col) + 1);
    if (node.refuted?.[other] !== undefined) return other;
  }
  return null;
}

/** The refutation text of a reply (column index on this board), or null if not refuted. */
export function refutation(rep: Repertoire, pos: Position, col: number): string | null {
  const node = rep.nodes.get(pos.key);
  if (!node) return null;
  const id = refutedId(node, pos, col);
  return id === null ? null : node.refuted![id];
}

// ---- Changing a node. Each returns the new record; the caller saves it. ----

function baseNode(rep: Repertoire, pos: Position): NodeRecord {
  const existing = rep.nodes.get(pos.key);
  if (existing) return { ...existing };
  return { key: pos.key, line: movesToText(pos.moves), note: '', updatedAt: '' };
}

function commit(rep: Repertoire, node: NodeRecord): NodeRecord {
  // Only the node's own time changes: the header's time is for header changes
  // (name, side), so a later sync can merge the two separately.
  node.updatedAt = new Date().toISOString();
  rep.nodes.set(node.key, node);
  return node;
}

export function setNote(rep: Repertoire, pos: Position, note: string): NodeRecord {
  const node = baseNode(rep, pos);
  node.note = note;
  return commit(rep, node);
}

/** `col` is a column index on this board, or null to clear the choice. */
export function setMove(rep: Repertoire, pos: Position, col: number | null): NodeRecord {
  if (!isMine(rep, pos)) throw new Error('A move can only be chosen on my own turn');
  const node = baseNode(rep, pos);
  if (col === null) {
    delete node.move;
  } else {
    if (!pos.canPlay(col)) throw new Error(`Column ${col + 1} cannot be played here`);
    node.move = flipCol(node, pos, col) + 1;
  }
  return commit(rep, node);
}

export function setWinning(rep: Repertoire, pos: Position, winning: boolean): NodeRecord {
  if (!isMine(rep, pos)) throw new Error('Only my own position can be marked as winning');
  const node = baseNode(rep, pos);
  if (winning) node.winning = true;
  else delete node.winning;
  return commit(rep, node);
}

/** `text` null removes the refutation; an empty string is a refutation without a reason. */
export function setRefuted(
  rep: Repertoire,
  pos: Position,
  col: number,
  text: string | null,
): NodeRecord {
  if (isMine(rep, pos)) throw new Error('Only an opponent reply can be refuted');
  if (!pos.canPlay(col)) throw new Error(`Column ${col + 1} cannot be played here`);
  const node = baseNode(rep, pos);
  const refuted = { ...(node.refuted ?? {}) };
  const existing = refutedId(node, pos, col);
  if (existing !== null) delete refuted[existing];
  if (text !== null) refuted[String(flipCol(node, pos, col) + 1)] = text;
  if (Object.keys(refuted).length > 0) node.refuted = refuted;
  else delete node.refuted;
  return commit(rep, node);
}

/** The position a node's line leads to. */
export function nodePosition(node: NodeRecord): Position {
  return Position.fromMoves(textToMoves(node.line));
}
