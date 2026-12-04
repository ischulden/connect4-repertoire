import { Position, mirrorCol } from '../game';
import {
  chosenMove,
  hasContent,
  isChosenMove,
  isFlipped,
  isMine,
  replyRecord,
  setMove,
  setNote,
  setReply,
  setWinning,
} from '../model';
import { replies } from '../progress';
import { MAX_NOTE, MAX_REPLY_NOTE } from '../model';
import { lineText } from './OpenList';
import type { Ctx } from './context';

// Below the board there are up to two panels:
// 1. the move just played, with its note: my move (and "easy win from here"),
//    or the opponent's reply (and "refuted");
// 2. what comes next in this position: my move to play, or the opponent's replies.

interface NoteBoxProps {
  value: string;
  placeholder: string;
  onChange: (v: string) => void;
  /** The note was written while looking at the mirror image of this board. */
  mirrored: boolean;
}

function NoteBox(props: NoteBoxProps) {
  const lines = props.value.split('\n').length;
  return (
    <>
      {props.mirrored && props.value.trim() !== '' && (
        <p class="hint mirror-hint">
          This note was written on the mirror image of this board: column 1 there is 7 here.
        </p>
      )}
      <textarea
        class="note"
        rows={Math.max(2, lines + 1)}
        placeholder={props.placeholder}
        value={props.value}
        maxLength={MAX_NOTE}
        onInput={(e) => props.onChange((e.target as HTMLTextAreaElement).value)}
      />
    </>
  );
}

function StatusChip({ done }: { done: boolean }) {
  return <span class={`chip ${done ? 'done' : 'open'}`}>{done ? 'Done' : 'Open'}</span>;
}

/** What the last move on the board is, seen from the repertoire. */
export type LastMove =
  | { kind: 'mine'; parent: Position; col: number; closed: boolean }
  | { kind: 'reply'; parent: Position; col: number; closed: boolean }
  | null;

/**
 * The last move, when it is part of the repertoire: my chosen move, or any
 * reply to a position of the repertoire. `closed` means the line ends with it
 * (easy win after my move, or a refuted reply).
 */
export function lastMove(ctx: Pick<Ctx, 'rep' | 'analysis' | 'pos'>): LastMove {
  const { rep, analysis, pos } = ctx;
  if (pos.ply === 0) return null;
  const col = pos.moves[pos.ply - 1];
  const parent = Position.fromMoves(pos.moves.slice(0, -1));
  if (!analysis.info.has(parent.key)) return null;
  if (isMine(rep, parent)) {
    if (!isChosenMove(rep, parent, col)) return null;
    return { kind: 'mine', parent, col, closed: rep.nodes.get(parent.key)?.winning === true };
  }
  return { kind: 'reply', parent, col, closed: replyRecord(rep, parent, col).refuted === true };
}

export function NodePanel({ ctx, last }: { ctx: Ctx; last: LastMove }) {
  const { rep, pos, analysis } = ctx;
  const node = rep.nodes.get(pos.key);
  const info = analysis.info.get(pos.key);

  // Solved through another move order: an easy win or a refutation leads to this board.
  const closedBy = analysis.closed.get(pos.key);

  let next = null;
  if (ctx.inRepertoire && !closedBy) {
    if (pos.isOver) {
      const text =
        info?.state === 'won'
          ? 'Four in a row: this line is won.'
          : info?.state === 'lost'
            ? 'The opponent has four in a row. An earlier move in this line needs changing.'
            : 'The board is full: a draw. An earlier move in this line needs changing.';
      next = (
        <section class={`panel ${info?.done ? 'done' : 'warn'}`}>
          <p>{text}</p>
        </section>
      );
    } else {
      next = isMine(rep, pos) ? <MyTurn ctx={ctx} /> : <OpponentTurn ctx={ctx} />;
    }
  } else if (last?.closed) {
    next = (
      <section class="panel done">
        <p>
          {last.kind === 'mine'
            ? 'Easy win from here: the line ends, the replies need no covering.'
            : 'This reply is refuted: the line ends here.'}
        </p>
      </section>
    );
  } else if (closedBy) {
    next = (
      <section class="panel done">
        <h2>Already solved</h2>
        <p>
          You closed this same board through another move order: <b>{lineText(closedBy)}</b>.
          Nothing more is needed here.
        </p>
        <button class="wide" onClick={() => ctx.goTo(closedBy)}>
          Show that move order
        </button>
      </section>
    );
  } else if (hasContent(node)) {
    next = (
      <section class="panel muted">
        <h2>Saved earlier for this position</h2>
        {node!.note && <p class="pre">{node!.note}</p>}
        {node!.winning && <p>Marked as winning.</p>}
        <p class="hint">It is not part of the tree now, so it cannot be changed here.</p>
      </section>
    );
  }

  return (
    <>
      {last?.kind === 'mine' && <MyMovePlayed ctx={ctx} last={last} />}
      {last?.kind === 'reply' && <ReplyPlayed ctx={ctx} last={last} />}
      {next}
    </>
  );
}

/** The move just played is my chosen move: its note, and "easy win from here". */
function MyMovePlayed({ ctx, last }: { ctx: Ctx; last: NonNullable<LastMove> }) {
  const { rep, analysis, apply } = ctx;
  const { parent, col } = last;
  const node = rep.nodes.get(parent.key);
  const done = analysis.info.get(parent.key)?.done ?? false;
  return (
    <section class="panel played">
      <h2>
        <span class={`disc ${parent.toMove === 1 ? 'p1' : 'p2'}`} />
        My move: column {col + 1} <StatusChip done={done} />
      </h2>
      <NoteBox
        value={node?.note ?? ''}
        placeholder={last.closed ? 'Why it wins' : 'Why this move'}
        mirrored={node !== undefined && isFlipped(node, parent)}
        onChange={(v) => apply(() => setNote(rep, parent, v))}
      />
      <label class="check">
        <input
          type="checkbox"
          checked={last.closed}
          onChange={(e) =>
            apply(() => setWinning(rep, parent, (e.target as HTMLInputElement).checked))
          }
        />
        <span>
          <b>Easy win from here.</b> The line ends; the replies need no covering.
        </span>
      </label>
    </section>
  );
}

/** The move just played is an opponent reply: its note, and "refuted". */
function ReplyPlayed({ ctx, last }: { ctx: Ctx; last: NonNullable<LastMove> }) {
  const { rep, analysis, apply } = ctx;
  const { parent, col } = last;
  const node = rep.nodes.get(parent.key);
  const record = replyRecord(rep, parent, col);
  // Resolved either by hand ("refuted") or by the line under it being done.
  const lineDone = analysis.info.get(parent.play(col).key)?.done ?? false;
  return (
    <section class="panel played">
      <h2>
        <span class={`disc ${parent.toMove === 1 ? 'p1' : 'p2'}`} />
        Opponent played column {col + 1}{' '}
        {record.refuted ? (
          <span class="chip done">Refuted</span>
        ) : (
          <StatusChip done={lineDone} />
        )}
      </h2>
      <NoteBox
        value={record.note}
        placeholder={record.refuted ? 'Why it loses easily' : 'Note on this reply'}
        mirrored={node !== undefined && isFlipped(node, parent)}
        onChange={(v) => apply(() => setReply(rep, parent, col, { note: v }))}
      />
      <label class="check">
        <input
          type="checkbox"
          checked={record.refuted === true}
          onChange={(e) =>
            apply(() =>
              setReply(rep, parent, col, { refuted: (e.target as HTMLInputElement).checked }),
            )
          }
        />
        <span>
          <b>Refuted.</b> It loses easily; no need to go on.
        </span>
      </label>
    </section>
  );
}

/** My turn: play my move on the board, or mark the position as winning. */
function MyTurn({ ctx }: { ctx: Ctx }) {
  const { rep, pos, analysis, apply } = ctx;
  const node = rep.nodes.get(pos.key);
  const done = analysis.info.get(pos.key)?.done ?? false;
  const move = chosenMove(rep, pos);
  const winning = node?.winning === true;
  const noteBox = (placeholder: string) => (
    <NoteBox
      value={node?.note ?? ''}
      placeholder={placeholder}
      mirrored={node !== undefined && isFlipped(node, pos)}
      onChange={(v) => apply(() => setNote(rep, pos, v))}
    />
  );

  if (move !== null) {
    return (
      <section class="panel">
        <h2>
          My turn <StatusChip done={done} />
        </h2>
        <div class="my-move">
          <span>
            My move is <b>column {move + 1}</b>
            {winning ? ', an easy win.' : '.'}
          </span>
          <button class="primary" onClick={() => ctx.play(move)}>
            Play it ▶
          </button>
        </div>
        {node?.note && <p class="pre quoted">{node.note}</p>}
        <p class="hint">Tap another column to change it or to try something else.</p>
        <button class="link" onClick={() => apply(() => setMove(rep, pos, null))}>
          Remove my move
        </button>
      </section>
    );
  }

  if (winning) {
    return (
      <section class="panel">
        <h2>
          My turn <StatusChip done={done} />
        </h2>
        <div class="winning-box">
          <span>Marked as winning: no move needed. The line ends here.</span>
          <button onClick={() => apply(() => setWinning(rep, pos, false))}>Undo</button>
        </div>
        {noteBox('Why this is winning (optional)')}
      </section>
    );
  }

  return (
    <section class="panel">
      <h2>
        My turn <StatusChip done={done} />
      </h2>
      <p>
        {ctx.explore
          ? 'Exploring: tap a column to try a move. Nothing is saved.'
          : 'Tap a column on the board to play my move.'}
      </p>
      {node?.note && noteBox('Note')}
      <button class="wide" onClick={() => apply(() => setWinning(rep, pos, true))}>
        Winning already, no move needed
      </button>
    </section>
  );
}

/** The opponent's turn: a general note, and every reply with its state and note. */
function OpponentTurn({ ctx }: { ctx: Ctx }) {
  const { rep, pos, analysis, apply } = ctx;
  const node = rep.nodes.get(pos.key);
  const done = analysis.info.get(pos.key)?.done ?? false;
  const symmetric = pos.orientation === 'symmetric';
  const label = (col: number) =>
    symmetric && mirrorCol(col) !== col ? `${col + 1} / ${mirrorCol(col) + 1}` : `${col + 1}`;

  return (
    <section class="panel">
      <h2>
        Opponent to move <StatusChip done={done} />
      </h2>
      <NoteBox
        value={node?.note ?? ''}
        placeholder="Note about the replies in general"
        mirrored={node !== undefined && isFlipped(node, pos)}
        onChange={(v) => apply(() => setNote(rep, pos, v))}
      />
      <div class="field-label">Replies</div>
      <ul class="replies">
        {replies(rep, pos).map((r) => {
          const refuted = r.state === 'refuted';
          const childDone = analysis.info.get(r.child.key)?.done ?? false;
          return (
            <li key={r.col} class={`reply ${r.state}`}>
              <div class="reply-head">
                <span class="col-badge">{label(r.col)}</span>
                <span class="reply-state">
                  {refuted ? (
                    <span class="chip done">Refuted</span>
                  ) : r.state === 'new' ? (
                    'Not looked at yet'
                  ) : childDone ? (
                    <StatusChip done />
                  ) : (
                    <>
                      Continued <StatusChip done={false} />
                    </>
                  )}
                </span>
                <button
                  aria-pressed={refuted}
                  onClick={() => apply(() => setReply(rep, pos, r.col, { refuted: !refuted }))}
                >
                  {refuted ? 'Un-refute' : 'Refute'}
                </button>
                <button class="primary" onClick={() => ctx.play(r.col)}>
                  Open ›
                </button>
              </div>
              <input
                type="text"
                maxLength={MAX_REPLY_NOTE}
                value={r.note}
                aria-label={`Note on reply ${label(r.col)}`}
                placeholder={refuted ? 'Why it loses easily' : 'Note on this reply'}
                onInput={(e) =>
                  apply(() =>
                    setReply(rep, pos, r.col, { note: (e.target as HTMLInputElement).value }),
                  )
                }
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
