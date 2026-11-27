// Connect 4 rules on the standard 7x6 board, and the canonical position key.
// Columns are 0..6 in code and 1..7 everywhere the user (or the export file) sees them.

export const COLS = 7;
export const ROWS = 6;

/** 1 = first player, 2 = second player. */
export type Player = 1 | 2;

/** How a position relates to its canonical (key) orientation. */
export type Orientation = 'same' | 'mirrored' | 'symmetric';

const DIRECTIONS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [0, 1],
  [1, 1],
  [1, -1],
];

export const mirrorCol = (col: number): number => COLS - 1 - col;

export class Position {
  /** Moves played from the empty board, as column indexes. */
  readonly moves: readonly number[];
  /** columns[c] holds the discs of column c from the bottom up. */
  readonly columns: readonly (readonly Player[])[];
  /** The player who has four in a row, or 0. */
  readonly winner: 0 | Player;

  private cachedKey?: string;
  private cachedOrientation?: Orientation;

  private constructor(
    moves: readonly number[],
    columns: readonly (readonly Player[])[],
    winner: 0 | Player,
  ) {
    this.moves = moves;
    this.columns = columns;
    this.winner = winner;
  }

  static empty(): Position {
    return new Position(
      [],
      Array.from({ length: COLS }, () => []),
      0,
    );
  }

  /** Throws if any move is illegal. */
  static fromMoves(moves: readonly number[]): Position {
    let pos = Position.empty();
    for (const col of moves) pos = pos.play(col);
    return pos;
  }

  get ply(): number {
    return this.moves.length;
  }

  get toMove(): Player {
    return this.ply % 2 === 0 ? 1 : 2;
  }

  get isFull(): boolean {
    return this.ply === COLS * ROWS;
  }

  /** Won or drawn: no more moves. */
  get isOver(): boolean {
    return this.winner !== 0 || this.isFull;
  }

  cell(col: number, row: number): 0 | Player {
    return this.columns[col][row] ?? 0;
  }

  canPlay(col: number): boolean {
    return (
      Number.isInteger(col) &&
      col >= 0 &&
      col < COLS &&
      !this.isOver &&
      this.columns[col].length < ROWS
    );
  }

  legalMoves(): number[] {
    const out: number[] = [];
    for (let c = 0; c < COLS; c++) if (this.canPlay(c)) out.push(c);
    return out;
  }

  play(col: number): Position {
    if (!this.canPlay(col)) {
      throw new Error(`Illegal move: column ${col + 1} after "${movesToText(this.moves)}"`);
    }
    const player = this.toMove;
    const columns = this.columns.map((c, i) => (i === col ? [...c, player] : c));
    const row = columns[col].length - 1;
    const won = hasFourThrough(columns, col, row, player);
    return new Position([...this.moves, col], columns, won ? player : 0);
  }

  /** The cells of the winning four(s), as "col,row" strings; empty if nobody won. */
  winningCells(): Set<string> {
    const out = new Set<string>();
    if (!this.winner) return out;
    for (let c = 0; c < COLS; c++) {
      for (let r = 0; r < this.columns[c].length; r++) {
        if (this.columns[c][r] !== this.winner) continue;
        for (const [dc, dr] of DIRECTIONS) {
          const cells: string[] = [];
          for (let i = 0; i < 4; i++) {
            const cc = c + dc * i;
            const rr = r + dr * i;
            if (cc < 0 || cc >= COLS || rr < 0 || rr >= ROWS) break;
            if (this.columns[cc][rr] !== this.winner) break;
            cells.push(`${cc},${rr}`);
          }
          if (cells.length === 4) cells.forEach((x) => out.add(x));
        }
      }
    }
    return out;
  }

  /**
   * Canonical key: the same for every move order reaching this board, and the
   * same for a board and its left-right mirror.
   * Format: the seven columns left to right, each written bottom-up with
   * "1"/"2", joined by "-" (safe as a cloud database id). Of the board and its
   * mirror, the smaller string wins.
   */
  get key(): string {
    if (this.cachedKey === undefined) this.computeKey();
    return this.cachedKey!;
  }

  get orientation(): Orientation {
    if (this.cachedOrientation === undefined) this.computeKey();
    return this.cachedOrientation!;
  }

  private computeKey(): void {
    const parts = this.columns.map((c) => c.join(''));
    const own = parts.join('-');
    const mirrored = [...parts].reverse().join('-');
    if (own === mirrored) {
      this.cachedKey = own;
      this.cachedOrientation = 'symmetric';
    } else if (own < mirrored) {
      this.cachedKey = own;
      this.cachedOrientation = 'same';
    } else {
      this.cachedKey = mirrored;
      this.cachedOrientation = 'mirrored';
    }
  }

  /**
   * Legal moves that lead to different positions: on a symmetric board only
   * the left half and the centre.
   */
  distinctMoves(): number[] {
    const legal = this.legalMoves();
    if (this.orientation !== 'symmetric') return legal;
    return legal.filter((c) => c <= mirrorCol(c));
  }
}

function hasFourThrough(
  columns: readonly (readonly Player[])[],
  col: number,
  row: number,
  player: Player,
): boolean {
  const at = (c: number, r: number) =>
    c >= 0 && c < COLS && r >= 0 && r < ROWS && columns[c][r] === player;
  for (const [dc, dr] of DIRECTIONS) {
    let count = 1;
    for (let i = 1; at(col + dc * i, row + dr * i); i++) count++;
    for (let i = 1; at(col - dc * i, row - dr * i); i++) count++;
    if (count >= 4) return true;
  }
  return false;
}

/** [3, 3, 2] -> "443" (columns shown 1..7). */
export function movesToText(moves: readonly number[]): string {
  return moves.map((c) => c + 1).join('');
}

/** "443" -> [3, 3, 2]. Throws on anything but digits 1..7. Legality is not checked. */
export function textToMoves(text: string): number[] {
  if (!/^[1-7]*$/.test(text)) {
    throw new Error(`"${text}" is not a move list (digits 1-7 only)`);
  }
  return [...text].map((ch) => Number(ch) - 1);
}
