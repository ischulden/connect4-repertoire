import { COLS, ROWS, Position } from '../game';

interface BoardProps {
  pos: Position;
  onPlay: (col: number) => void;
  /** Columns to mark as the repertoire's chosen move. */
  chosen?: number[];
  /**
   * Solver score per column, for the player to move: null for a full column,
   * undefined while it is being computed. Leave the prop out to hide the row.
   */
  scores?: (number | null | undefined)[];
  /** Columns whose move leads to a board that is already solved. */
  solved?: number[];
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

export function Board({ pos, onPlay, chosen = [], scores, solved = [] }: BoardProps) {
  const last = pos.moves.length > 0 ? pos.moves[pos.moves.length - 1] : -1;
  const lastRow = last >= 0 ? pos.columns[last].length - 1 : -1;
  const win = pos.winningCells();
  return (
    <div class="board-wrap">
      <div class="board">
        {range(COLS).map((c) => (
          <button
            key={c}
            class={`col${chosen.includes(c) ? ' chosen' : ''}`}
            disabled={!pos.canPlay(c)}
            onClick={() => onPlay(c)}
            aria-label={`Play column ${c + 1}`}
          >
            {range(ROWS).map((r) => {
              const v = pos.cell(c, r);
              const cls = [
                'cell',
                v === 1 ? 'p1' : v === 2 ? 'p2' : '',
                c === last && r === lastRow ? 'last' : '',
                win.has(`${c},${r}`) ? 'win' : '',
              ].join(' ');
              return <span key={r} class={cls} />;
            })}
          </button>
        ))}
      </div>
      <div class="col-labels" aria-hidden="true">
        {range(COLS).map((c) => (
          <span
            key={c}
            class={[chosen.includes(c) ? 'chosen' : '', solved.includes(c) ? 'solved' : ''].join(' ')}
          >
            {c + 1}
            {solved.includes(c) ? ' ✓' : ''}
          </span>
        ))}
      </div>
      {scores && (
        <div class="col-scores">
          {range(COLS).map((c) => {
            // A full column never gets a score, so it shows nothing even while computing.
            const s = pos.canPlay(c) || pos.isOver ? scores[c] : null;
            const cls =
              s === undefined ? 'pending' : s === null ? '' : s > 0 ? 'plus' : s < 0 ? 'minus' : 'zero';
            return (
              <span key={c} class={cls}>
                {s === undefined ? '…' : s === null ? '' : s > 0 ? `+${s}` : s}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** A small, static picture of a position. */
export function MiniBoard({ pos }: { pos: Position }) {
  return (
    <svg class="mini" viewBox="0 0 70 60" role="img" aria-label="Board">
      <rect width="70" height="60" rx="4" class="mini-bg" />
      {range(COLS).map((c) =>
        range(ROWS).map((r) => {
          const v = pos.cell(c, r);
          return (
            <circle
              key={`${c}-${r}`}
              cx={5 + c * 10}
              cy={55 - r * 10}
              r="4"
              class={v === 1 ? 'p1' : v === 2 ? 'p2' : 'hole'}
            />
          );
        }),
      )}
    </svg>
  );
}
