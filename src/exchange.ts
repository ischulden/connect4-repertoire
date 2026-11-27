// Export and import of repertoires as one JSON file.
//
// File format, version 1 (also the target of the later Word import):
//
// {
//   "format": "connect4-repertoire",
//   "version": 1,
//   "exportedAt": "2026-11-27T10:00:00.000Z",
//   "repertoires": [{
//     "id": "…", "name": "First player", "side": "first",
//     "createdAt": "…", "updatedAt": "…",
//     "nodes": [
//       { "line": "", "move": 4, "note": "Centre." },
//       { "line": "4", "note": "…", "refuted": { "1": "Loses the centre." } },
//       { "line": "44", "winning": true, "note": "…" }
//     ]
//   }]
// }
//
// A node is identified by "line": any legal move order reaching its position,
// columns 1..7. "move" and the keys of "refuted" are columns on that same
// board, and notes should mention columns as seen on that board. The app works
// out the position key itself, so a file may use any move order and either
// mirror image; lines and columns are kept as written. Two entries for the
// same position are merged when they agree and rejected when they do not.
// Unknown fields are rejected, so a misspelt field cannot silently lose data.

import { Position, mirrorCol, textToMoves } from './game';
import { sidePlayer, type NodeRecord, type Repertoire, type Side } from './model';

export const FORMAT = 'connect4-repertoire';
export const VERSION = 1;

interface FileNode {
  line: string;
  note?: string;
  move?: number;
  winning?: boolean;
  refuted?: Record<string, string>;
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
  return data.repertoires.map((raw, i) => readRepertoire(raw, i));
}

const REPERTOIRE_FIELDS = ['id', 'name', 'side', 'createdAt', 'updatedAt', 'nodes'];
const NODE_FIELDS = ['line', 'note', 'move', 'winning', 'refuted', 'updatedAt'];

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

function readRepertoire(raw: unknown, index: number): Repertoire {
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
    const node = readNode(rawNode, rep.meta.side, `${where}, node ${i + 1}`, now);
    const existing = rep.nodes.get(node.key);
    rep.nodes.set(node.key, existing ? merge(existing, node) : node);
  });
  return rep;
}

function readNode(raw: unknown, side: Side, where: string, now: string): NodeRecord {
  if (!isObject(raw)) throw new ImportError(`${where}: not an object.`);
  if (typeof raw.line !== 'string') throw new ImportError(`${where}: "line" is missing.`);
  const at = `${where} (line "${raw.line}")`;
  checkFields(raw, NODE_FIELDS, at);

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
  if (raw.refuted !== undefined && raw.refuted !== null) {
    if (!isObject(raw.refuted)) throw new ImportError(`${at}: "refuted" must be an object.`);
    const entries = Object.entries(raw.refuted);
    if (entries.length > 0) {
      if (mine) throw new ImportError(`${at}: "refuted" is only allowed on the opponent's turn.`);
      const refuted: Record<string, string> = {};
      for (const [col, why] of entries) {
        if (typeof why !== 'string') {
          throw new ImportError(`${at}: the reason for reply ${col} must be text.`);
        }
        const symmetric = pos.orientation === 'symmetric';
        addRefuted(refuted, readCol(col, 'a refuted reply'), why, symmetric);
      }
      node.refuted = refuted;
    }
  }
  return node;
}

const joinText = (a: string, b: string): string =>
  !a.trim() || a === b ? b : !b.trim() ? a : `${a}\n${b}`;

/** On a symmetric board a reply and its mirror are one reply: keep one entry. */
function addRefuted(
  refuted: Record<string, string>,
  col: number,
  why: string,
  symmetric: boolean,
): void {
  const own = String(col);
  const other = String(mirrorCol(col - 1) + 1);
  const id = own in refuted || !symmetric || !(other in refuted) ? own : other;
  refuted[id] = id in refuted ? joinText(refuted[id], why) : why;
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
  const out: NodeRecord = {
    key: a.key,
    line: a.line,
    note: joinText(a.note, b.note),
    updatedAt: a.updatedAt > b.updatedAt ? a.updatedAt : b.updatedAt,
  };
  const move = a.move ?? bMove;
  if (move !== undefined) out.move = move;
  if (a.winning || b.winning) out.winning = true;
  if (a.refuted || b.refuted) {
    const refuted = { ...(a.refuted ?? {}) };
    for (const [col, why] of Object.entries(b.refuted ?? {})) {
      addRefuted(refuted, toA(Number(col)), why, symmetric);
    }
    out.refuted = refuted;
  }
  return out;
}
