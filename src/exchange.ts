// Export and import of repertoires as one JSON file.
//
// File format, version 2 (also the target of the later Word import):
//
// {
//   "format": "connect4-repertoire",
//   "version": 2,
//   "exportedAt": "2026-11-27T10:00:00.000Z",
//   "repertoires": [{
//     "id": "…", "name": "First player", "side": "first",
//     "createdAt": "…", "updatedAt": "…",
//     "nodes": [
//       { "line": "", "move": 4, "note": "Centre." },
//       { "line": "4", "note": "…", "replies": {
//           "1": { "note": "Loses the centre.", "refuted": true },
//           "3": { "note": "The main line." } } },
//       { "line": "43", "move": 4, "winning": true, "note": "Easy win after this." },
//       { "line": "44", "winning": true, "note": "Winning whatever I play." }
//     ]
//   }]
// }
//
// A node is identified by "line": any legal move order reaching its position,
// columns 1..7. "move" and the keys of "replies" are columns on that same
// board, and notes should mention columns as seen on that board. The app works
// out the position key itself, so a file may use any move order and either
// mirror image; lines and columns are kept as written. Two entries for the
// same position are merged when they agree and rejected when they do not.
// Unknown fields are rejected, so a misspelt field cannot silently lose data.
//
// "winning" ends the line: with a "move" it means "play this, then it is an
// easy win"; without one, the position itself is winning.
//
// Version 1 files are still read. They had, instead of "replies",
// "refuted": { "1": "Loses the centre." } (refuted replies only).

import { Position, mirrorCol, textToMoves } from './game';
import {
  MAX_NOTE,
  MAX_REPLY_NOTE,
  sidePlayer,
  type NodeRecord,
  type ReplyRecord,
  type Repertoire,
  type Side,
} from './model';

export const FORMAT = 'connect4-repertoire';
export const VERSION = 2;

interface FileNode {
  line: string;
  note?: string;
  move?: number;
  winning?: boolean;
  replies?: Record<string, ReplyRecord>;
  updatedAt?: string;
}

interface FileRepertoire {
  id?: string;
  name: string;
  side: Side;
  createdAt?: string;
  updatedAt?: string;
  nodes: FileNode[];
}

export interface RepertoireFile {
  format: typeof FORMAT;
  version: number;
  exportedAt: string;
  repertoires: FileRepertoire[];
}

export function exportFile(reps: Repertoire[]): RepertoireFile {
  return {
    format: FORMAT,
    version: VERSION,
    exportedAt: new Date().toISOString(),
    repertoires: reps.map((rep) => ({
      ...rep.meta,
      nodes: [...rep.nodes.values()]
        .sort((a, b) => a.line.length - b.line.length || a.line.localeCompare(b.line))
        .map(({ key: _key, ...rest }) => rest),
    })),
  };
}

export class ImportError extends Error {}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Parses and checks a file. Throws ImportError with a message fit for the user. */
export function importFile(text: string): Repertoire[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ImportError('This is not a JSON file.');
  }
  if (!isObject(data) || data.format !== FORMAT) {
    throw new ImportError('This is not a Connect 4 repertoire file.');
  }
  if (typeof data.version !== 'number' || !Number.isInteger(data.version) || data.version < 1) {
    throw new ImportError('The file has no valid "version".');
  }
  if (data.version > VERSION) {
    throw new ImportError(
      `The file is version ${String(data.version)}; this app reads up to version ${VERSION}.`,
    );
  }
  if (!Array.isArray(data.repertoires) || data.repertoires.length === 0) {
    throw new ImportError('The file holds no repertoire.');
  }
  const version = data.version;
  return data.repertoires.map((raw, i) => readRepertoire(raw, i, version));
}

const REPERTOIRE_FIELDS = ['id', 'name', 'side', 'createdAt', 'updatedAt', 'nodes'];
const NODE_FIELDS = ['line', 'note', 'move', 'winning', 'replies', 'updatedAt'];
const NODE_FIELDS_V1 = ['line', 'note', 'move', 'winning', 'refuted', 'updatedAt'];
const REPLY_FIELDS = ['note', 'refuted'];

function checkFields(raw: Record<string, unknown>, known: string[], where: string): void {
  const unknown = Object.keys(raw).filter((k) => !known.includes(k));
  if (unknown.length > 0) {
    throw new ImportError(`${where}: unknown field "${unknown[0]}".`);
  }
}

/** Times are compared as text by a later sync, so they must all be ISO in UTC. */
function readTime(value: unknown, fallback: string, where: string): string {
  if (value === undefined || value === null || value === '') return fallback;
  const time = typeof value === 'string' ? new Date(value) : new Date(NaN);
  if (Number.isNaN(time.getTime())) {
    throw new ImportError(`${where}: "${String(value)}" is not a date.`);
  }
  return time.toISOString();
}

function readRepertoire(raw: unknown, index: number, version: number): Repertoire {
  const where = `Repertoire ${index + 1}`;
  if (!isObject(raw)) throw new ImportError(`${where}: not an object.`);
  checkFields(raw, REPERTOIRE_FIELDS, where);
  if (raw.side !== 'first' && raw.side !== 'second') {
    throw new ImportError(`${where}: "side" must be "first" or "second".`);
  }
  if (!Array.isArray(raw.nodes)) throw new ImportError(`${where}: "nodes" is missing.`);
  const now = new Date().toISOString();
  const text = (v: unknown, fallback: string) => (typeof v === 'string' && v ? v : fallback);
  const rep: Repertoire = {
    meta: {
      id: text(raw.id, `imported-${Date.now()}-${index}`),
      name: text(raw.name, raw.side === 'first' ? 'First player' : 'Second player'),
      side: raw.side,
      createdAt: readTime(raw.createdAt, now, where),
      updatedAt: readTime(raw.updatedAt, now, where),
    },
    nodes: new Map(),
  };
  raw.nodes.forEach((rawNode, i) => {
    const node = readNode(rawNode, rep.meta.side, `${where}, node ${i + 1}`, now, version);
    const existing = rep.nodes.get(node.key);
    rep.nodes.set(node.key, existing ? merge(existing, node) : node);
  });
  return rep;
}

function readNode(
  raw: unknown,
  side: Side,
  where: string,
  now: string,
  version: number,
): NodeRecord {
  if (!isObject(raw)) throw new ImportError(`${where}: not an object.`);
  if (typeof raw.line !== 'string') throw new ImportError(`${where}: "line" is missing.`);
  const at = `${where} (line "${raw.line}")`;
  checkFields(raw, version === 1 ? NODE_FIELDS_V1 : NODE_FIELDS, at);

  let pos: Position;
  try {
    pos = Position.fromMoves(textToMoves(raw.line));
  } catch (e) {
    throw new ImportError(`${at}: ${(e as Error).message}.`);
  }
  const mine = pos.toMove === sidePlayer(side);

  const node: NodeRecord = {
    key: pos.key,
    line: raw.line,
    note: '',
    updatedAt: readTime(raw.updatedAt, now, at),
  };

  if (raw.note !== undefined) {
    if (typeof raw.note !== 'string') throw new ImportError(`${at}: "note" must be text.`);
    if (raw.note.length > MAX_NOTE) {
      throw new ImportError(`${at}: the note is longer than ${MAX_NOTE} characters.`);
    }
    node.note = raw.note;
  }

  const readCol = (value: unknown, what: string): number => {
    const n = typeof value === 'string' ? Number(value) : value;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 7) {
      throw new ImportError(`${at}: ${what} must be a column 1-7.`);
    }
    if (!pos.canPlay(n - 1)) {
      throw new ImportError(`${at}: ${what} ${n} cannot be played in this position.`);
    }
    return n;
  };

  if (raw.move !== undefined && raw.move !== null) {
    if (!mine) throw new ImportError(`${at}: "move" is only allowed on the repertoire's own turn.`);
    node.move = readCol(raw.move, '"move"');
  }
  if (raw.winning !== undefined && raw.winning !== false) {
    if (raw.winning !== true) throw new ImportError(`${at}: "winning" must be true or false.`);
    if (!mine) {
      throw new ImportError(`${at}: "winning" is only allowed on the repertoire's own turn.`);
    }
    if (pos.isOver) throw new ImportError(`${at}: the game is already over here.`);
    node.winning = true;
  }
  // Version 1: "refuted": { column: reason }. Version 2: "replies": { column: { note, refuted } }.
  const field = version === 1 ? 'refuted' : 'replies';
  const rawReplies = raw[field];
  if (rawReplies !== undefined && rawReplies !== null) {
    if (!isObject(rawReplies)) throw new ImportError(`${at}: "${field}" must be an object.`);
    const entries = Object.entries(rawReplies);
    if (entries.length > 0) {
      if (mine) throw new ImportError(`${at}: "${field}" is only allowed on the opponent's turn.`);
      const symmetric = pos.orientation === 'symmetric';
      const replies: Record<string, ReplyRecord> = {};
      for (const [col, value] of entries) {
        const id = readCol(col, 'a reply');
        addReply(replies, id, readReply(value, version, `${at}, reply ${col}`), symmetric);
      }
      if (Object.keys(replies).length > 0) node.replies = replies;
    }
  }
  return node;
}

function readReply(value: unknown, version: number, where: string): ReplyRecord {
  if (version === 1) {
    if (typeof value !== 'string') throw new ImportError(`${where}: the reason must be text.`);
    return { note: value, refuted: true };
  }
  if (!isObject(value)) throw new ImportError(`${where}: must be an object.`);
  checkFields(value, REPLY_FIELDS, where);
  if (value.note !== undefined && typeof value.note !== 'string') {
    throw new ImportError(`${where}: "note" must be text.`);
  }
  if (value.refuted !== undefined && typeof value.refuted !== 'boolean') {
    throw new ImportError(`${where}: "refuted" must be true or false.`);
  }
  const reply: ReplyRecord = { note: value.note ?? '' };
  if (reply.note.length > MAX_REPLY_NOTE) {
    throw new ImportError(`${where}: the note is longer than ${MAX_REPLY_NOTE} characters.`);
  }
  if (value.refuted) reply.refuted = true;
  return reply;
}

const joinText = (a: string, b: string): string =>
  !a.trim() || a === b ? b : !b.trim() ? a : `${a}\n${b}`;

/** On a symmetric board a reply and its mirror are one reply: keep one entry. */
function addReply(
  replies: Record<string, ReplyRecord>,
  col: number,
  reply: ReplyRecord,
  symmetric: boolean,
): void {
  if (reply.note === '' && !reply.refuted) return;
  const own = String(col);
  const other = String(mirrorCol(col - 1) + 1);
  const id = own in replies || !symmetric || !(other in replies) ? own : other;
  const before = replies[id];
  const merged: ReplyRecord = { note: before ? joinText(before.note, reply.note) : reply.note };
  if (before?.refuted || reply.refuted) merged.refuted = true;
  replies[id] = merged;
}

/**
 * Two file entries for the same position (other move order, or the mirror).
 * The first entry's line and orientation are kept.
 */
function merge(a: NodeRecord, b: NodeRecord): NodeRecord {
  const posA = Position.fromMoves(textToMoves(a.line));
  const posB = Position.fromMoves(textToMoves(b.line));
  const symmetric = posA.orientation === 'symmetric';
  const flipped = posA.orientation !== posB.orientation;
  // A column of entry b, as seen on entry a's board.
  const toA = (col: number) => (flipped ? mirrorCol(col - 1) + 1 : col);

  const bMove = b.move === undefined ? undefined : toA(b.move);
  const sameMove =
    a.move === bMove || (symmetric && bMove !== undefined && a.move === mirrorCol(bMove - 1) + 1);
  if (a.move !== undefined && bMove !== undefined && !sameMove) {
    throw new ImportError(
      `Lines "${a.line}" and "${b.line}" are the same position but choose different moves.`,
    );
  }
  // "winning" says something about the entry's own move (or its lack of one),
  // so it cannot be carried over to an entry that decided differently.
  const decided = (n: NodeRecord) => n.move !== undefined || n.winning === true;
  if (decided(a) && decided(b)) {
    if ((a.winning === true) !== (b.winning === true) || (a.move === undefined) !== (bMove === undefined)) {
      throw new ImportError(
        `Lines "${a.line}" and "${b.line}" are the same position but disagree on move and "winning".`,
      );
    }
  }
  const out: NodeRecord = {
    key: a.key,
    line: a.line,
    note: joinText(a.note, b.note),
    updatedAt: a.updatedAt > b.updatedAt ? a.updatedAt : b.updatedAt,
  };
  const move = a.move ?? bMove;
  if (move !== undefined) out.move = move;
  if (a.winning || b.winning) out.winning = true;
  if (a.replies || b.replies) {
    const replies = { ...(a.replies ?? {}) };
    for (const [col, reply] of Object.entries(b.replies ?? {})) {
      addReply(replies, toA(Number(col)), reply, symmetric);
    }
    out.replies = replies;
  }
  return out;
}
