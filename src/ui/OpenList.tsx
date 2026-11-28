import { useMemo, useState } from 'preact/hooks';
import { Position, mirrorCol, movesToText } from '../game';
import { analyse, openRoots, type OpenRoot } from '../progress';
import { MiniBoard } from './Board';
import type { Ctx } from './context';

const PAGE = 40;

export function lineText(moves: readonly number[]): string {
  return moves.length === 0 ? 'Start' : movesToText(moves).split('').join(' ');
}

/** "2, 5" or, on a symmetric board, "1 / 7, 2 / 6". */
function repliesText(root: OpenRoot): string {
  const symmetric = Position.fromMoves(root.path).orientation === 'symmetric';
  return root.missing
    .map((col) =>
      symmetric && mirrorCol(col) !== col ? `${col + 1} / ${mirrorCol(col) + 1}` : `${col + 1}`,
    )
    .join(', ');
}

/**
 * The roots of the open work: the positions where something is missing for
 * its own reason. Either for the whole repertoire, or only below the position
 * on the board.
 */
export function OpenList({ ctx, onPick }: { ctx: Ctx; onPick: (moves: number[]) => void }) {
  const [shown, setShown] = useState(PAGE);
  const [here, setHere] = useState(false);
  const { rep, analysis, pos } = ctx;
  const canScope = ctx.inRepertoire && pos.ply > 0;
  const scoped = here && canScope;

  const view = useMemo(
    () => (scoped ? analyse(rep, pos) : analysis),
    [scoped, rep, analysis, pos.key],
  );
  const roots = useMemo(() => openRoots(rep, view), [rep, view]);
  const replies = roots.reduce((n, r) => n + r.missing.length, 0);

  return (
    <div class="screen">
      <div class="scope" role="group" aria-label="Which part to show">
        <button class={scoped ? '' : 'on'} aria-pressed={!scoped} onClick={() => setHere(false)}>
          Whole repertoire
        </button>
        <button
          class={scoped ? 'on' : ''}
          aria-pressed={scoped}
          disabled={!canScope}
          onClick={() => {
            setHere(true);
            setShown(PAGE);
          }}
        >
          Below the board position
        </button>
      </div>
      {scoped && <p class="hint">Below: {lineText(pos.moves)}</p>}
      {!canScope && (
        <p class="hint">
          To see one branch only, go to a position of the repertoire on the Board tab first.
        </p>
      )}
      {roots.length === 0 ? (
        <p class="empty-state">
          {scoped
            ? 'Nothing open below this position. Every line ends in a win or a refutation.'
            : 'Nothing open. Every line ends in a win or a refutation.'}
        </p>
      ) : (
        <>
          <p class="summary">
            {roots.length} {roots.length === 1 ? 'position' : 'positions'} to solve
            {replies > 0 && ` (${replies} unanswered ${replies === 1 ? 'reply' : 'replies'})`} ·{' '}
            {view.done} of {view.total} done
          </p>
          <div class="open-grid">
            {roots.slice(0, shown).map((r) => (
              <button key={r.key} class="open-card" onClick={() => onPick(r.path)}>
                <MiniBoard pos={Position.fromMoves(r.path)} />
                <span class="line">{lineText(r.path)}</span>
                {r.kind === 'replies' && (
                  <span class="chip open">
                    {r.missing.length === 1 ? 'Reply' : 'Replies'} {repliesText(r)}
                  </span>
                )}
                {r.kind === 'move' && <span class="chip open">My move</span>}
                {r.kind === 'lost' && <span class="chip warn">Lost here</span>}
                {r.kind === 'draw' && <span class="chip warn">Draw</span>}
              </button>
            ))}
          </div>
          {roots.length > shown && (
            <button class="wide" onClick={() => setShown(shown + PAGE)}>
              Show more ({roots.length - shown} left)
            </button>
          )}
        </>
      )}
    </div>
  );
}
