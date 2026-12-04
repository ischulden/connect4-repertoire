import { useEffect, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { Position, mirrorCol, movesToText } from '../game';
import { chosenMove, isMine } from '../model';
import { replies } from '../progress';
import type { Ctx } from './context';
import { lineText } from './OpenList';

// The tree is an outline of rows "reply → my answer". Each row stands for one
// of my positions; its children are the opponent's replies to my answer.
// A position already shown higher up (reached by another move order) appears
// as a link to that first row instead of repeating its subtree.

interface TreeProps {
  ctx: Ctx;
  onPick: (moves: number[]) => void;
}

interface Shared extends TreeProps {
  /** Rows the user opened or closed by hand, by path text. */
  toggled: Map<string, boolean>;
  toggle: (id: string, open: boolean) => void;
  jumpTo: (key: string) => void;
  highlight: string | null;
}

const rowId = (moves: readonly number[]) => `row-${movesToText(moves)}`;
const samePath = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

export function TreeView({ ctx, onPick }: TreeProps) {
  const [toggled, setToggled] = useState(() => new Map<string, boolean>());
  const [highlight, setHighlight] = useState<string | null>(null);

  const toggle = (id: string, open: boolean) => setToggled(new Map(toggled).set(id, open));

  const jumpTo = (key: string) => {
    const target = ctx.analysis.info.get(key);
    if (!target) return;
    // The row of an opponent position is the row of the move leading to it.
    const path = target.mine ? target.path : target.path.slice(0, -1);
    const next = new Map(toggled);
    for (let i = 0; i <= path.length; i++) next.set(rowId(path.slice(0, i)), true);
    setToggled(next);
    setHighlight(rowId(path));
  };

  useEffect(() => {
    if (!highlight) return;
    document.getElementById(highlight)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const timer = setTimeout(() => setHighlight(null), 1600);
    return () => clearTimeout(timer);
  }, [highlight]);

  const shared: Shared = { ctx, onPick, toggled, toggle, jumpTo, highlight };
  const root = Position.empty();
  const { done, total } = ctx.analysis;
  return (
    <div class="screen">
      <p class="summary">
        {done} of {total} positions done
      </p>
      <div class="tree">
        {isMine(ctx.rep, root) ? (
          <MyRow s={shared} pos={root} label="Start" />
        ) : (
          <ReplyRows s={shared} pos={root} />
        )}
      </div>
    </div>
  );
}

function Mark({ done }: { done: boolean }) {
  return <span class={`mark ${done ? 'done' : 'open'}`}>{done ? '✓' : '○'}</span>;
}

function LinkRow(props: { s: Shared; label: string; targetKey: string; children?: ComponentChildren }) {
  const first = props.s.ctx.analysis.info.get(props.targetKey);
  return (
    <div class="row link">
      <span class="twisty" />
      <Mark done={first?.done ?? false} />
      <button class="row-main" onClick={() => props.s.jumpTo(props.targetKey)}>
        <span class="label">{props.label}</span>
        <span class="snippet">↪ same position as {first ? lineText(first.path) : '…'}</span>
      </button>
    </div>
  );
}

/** One of my positions: "reply → my move", then the replies to my move. */
function MyRow(props: { s: Shared; pos: Position; label: string; replyNote?: string }) {
  const { s, pos, label } = props;
  const { rep, analysis } = s.ctx;
  const info = analysis.info.get(pos.key);
  if (!info) return null;
  if (!samePath(info.path, pos.moves)) {
    return <LinkRow s={s} label={`${label} →`} targetKey={pos.key} />;
  }

  const node = rep.nodes.get(pos.key);
  const move = info.state === 'chosen' ? chosenMove(rep, pos) : null;
  // "winning" with a move: play it, then it is an easy win.
  const winningMove = info.state === 'winning' ? chosenMove(rep, pos) : null;
  const answer =
    info.state === 'winning'
      ? winningMove !== null
        ? `${winningMove + 1}, easy win`
        : 'winning'
      : info.state === 'closed'
        ? 'solved by another move order'
        : info.state === 'lost'
        ? 'lost'
        : info.state === 'draw'
          ? 'draw'
          : move !== null
            ? String(move + 1)
            : '?';
  const id = rowId(pos.moves);
  const snippet = [props.replyNote, node?.note].filter(Boolean).join(' · ');
  const child = move !== null ? pos.play(move) : null;
  const expandable = child !== null && !child.isOver;
  const open = expandable && (s.toggled.get(id) ?? !info.done);

  return (
    <div class="node">
      <div id={id} class={`row${s.highlight === id ? ' flash' : ''}`}>
        <button
          class="twisty"
          disabled={!expandable}
          aria-label={open ? 'Collapse' : 'Expand'}
          onClick={() => s.toggle(id, !open)}
        >
          {expandable ? (open ? '▾' : '▸') : ''}
        </button>
        <Mark done={info.done} />
        <button class="row-main" onClick={() => (expandable ? s.toggle(id, !open) : s.onPick([...pos.moves]))}>
          <span class="label">
            {label} → <b class={`answer ${info.state}`}>{answer}</b>
            {child?.winner ? ' wins' : ''}
          </span>
          {snippet && <span class="snippet">{snippet}</span>}
        </button>
        <button class="go" aria-label="Show on the board" onClick={() => s.onPick([...pos.moves])}>
          ›
        </button>
      </div>
      {open && child && (
        <div class="children">
          <ReplyRows s={s} pos={child} />
        </div>
      )}
    </div>
  );
}

/** The replies on an opponent position. */
function ReplyRows({ s, pos }: { s: Shared; pos: Position }) {
  const { rep, analysis } = s.ctx;
  const info = analysis.info.get(pos.key);
  if (!info) return null;
  if (!samePath(info.path, pos.moves)) {
    return <LinkRow s={s} label="Replies" targetKey={pos.key} />;
  }
  if (info.state === 'closed') {
    return (
      <div class="row refuted">
        <span class="twisty" />
        <Mark done={true} />
        <button class="row-main" onClick={() => s.onPick([...pos.moves])}>
          <span class="label">Solved by another move order</span>
          <span class="snippet">{lineText(analysis.closed.get(pos.key) ?? [])}</span>
        </button>
      </div>
    );
  }
  const note = rep.nodes.get(pos.key)?.note;
  const symmetric = pos.orientation === 'symmetric';
  const label = (col: number) =>
    symmetric && mirrorCol(col) !== col ? `${col + 1}/${mirrorCol(col) + 1}` : `${col + 1}`;

  return (
    <>
      {note && <div class="opp-note">{note}</div>}
      {replies(rep, pos).map((r) =>
        r.state === 'refuted' ? (
          <div key={r.col} class="row refuted">
            <span class="twisty" />
            <Mark done={true} />
            <button class="row-main" onClick={() => s.onPick([...pos.moves])}>
              <span class="label">{label(r.col)} ✗</span>
              <span class="snippet">{r.note || 'refuted'}</span>
            </button>
          </div>
        ) : (
          <MyRow key={r.col} s={s} pos={r.child} label={label(r.col)} replyNote={r.note} />
        ),
      )}
    </>
  );
}
