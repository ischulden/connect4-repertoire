import { useState } from 'preact/hooks';
import { Position, movesToText } from '../game';
import { MiniBoard } from './Board';
import type { Ctx } from './context';

const PAGE = 40;

export function lineText(moves: readonly number[]): string {
  return moves.length === 0 ? 'Start' : movesToText(moves).split('').join(' ');
}

/** The positions still to analyse, each as a small board. */
export function OpenList({ ctx, onPick }: { ctx: Ctx; onPick: (moves: number[]) => void }) {
  const [shown, setShown] = useState(PAGE);
  const { open, done, total } = ctx.analysis;

  if (open.length === 0) {
    return (
      <div class="screen">
        <p class="empty-state">Nothing open. Every line ends in a win or a refutation.</p>
      </div>
    );
  }
  return (
    <div class="screen">
      <p class="summary">
        {open.length} open {open.length === 1 ? 'position' : 'positions'} · {done} of {total} done
      </p>
      <div class="open-grid">
        {open.slice(0, shown).map((n) => (
          <button key={n.key} class="open-card" onClick={() => onPick(n.path)}>
            <MiniBoard pos={Position.fromMoves(n.path)} />
            <span class="line">{lineText(n.path)}</span>
            {n.state === 'lost' && <span class="chip warn">Lost here</span>}
            {n.state === 'draw' && <span class="chip warn">Draw</span>}
          </button>
        ))}
      </div>
      {open.length > shown && (
        <button class="wide" onClick={() => setShown(shown + PAGE)}>
          Show more ({open.length - shown} left)
        </button>
      )}
    </div>
  );
}
