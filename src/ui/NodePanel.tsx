import { useState } from 'preact/hooks';
import { COLS, mirrorCol } from '../game';
import {
  hasContent,
  isChosenMove,
  isFlipped,
  isMine,
  setMove,
  setNote,
  setRefuted,
  setWinning,
} from '../model';
import { replies, type Reply } from '../progress';
import type { Ctx } from './context';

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
      <NoteArea {...props} rows={Math.max(3, lines + 1)} />
    </>
  );
}

function NoteArea(props: NoteBoxProps & { rows: number }) {
  return (
    <textarea
      class="note"
      rows={props.rows}
      placeholder={props.placeholder}
      value={props.value}
      onInput={(e) => props.onChange((e.target as HTMLTextAreaElement).value)}
    />
  );
}

/** Everything below the board that belongs to the current position. */
export function NodePanel({ ctx }: { ctx: Ctx }) {
  const { rep, pos, analysis } = ctx;
  const node = rep.nodes.get(pos.key);
  const info = analysis.info.get(pos.key);

  if (!ctx.inRepertoire) {
    return hasContent(node) ? (
      <section class="panel muted">
        <h2>Saved earlier for this position</h2>
        {node!.note && <p class="pre">{node!.note}</p>}
        {node!.winning && <p>Marked as winning.</p>}
        <p class="hint">It is not part of the tree now, so it cannot be changed here.</p>
      </section>
    ) : null;
  }

  if (pos.isOver) {
    const text =
      info?.state === 'won'
        ? 'Four in a row: this line is won.'
        : info?.state === 'lost'
          ? 'The opponent has four in a row. An earlier move in this line needs changing.'
          : 'The board is full: a draw. An earlier move in this line needs changing.';
    return (
      <section class={`panel ${info?.done ? 'done' : 'warn'}`}>
        <p>{text}</p>
      </section>
    );
  }

  return isMine(rep, pos) ? <MyPanel ctx={ctx} /> : <OpponentPanel key={pos.key} ctx={ctx} />;
}

function StatusChip({ done }: { done: boolean }) {
  return <span class={`chip ${done ? 'done' : 'open'}`}>{done ? 'Done' : 'Open'}</span>;
}

function MyPanel({ ctx }: { ctx: Ctx }) {
  const { rep, pos, analysis, apply } = ctx;
  const node = rep.nodes.get(pos.key);
  const done = analysis.info.get(pos.key)?.done ?? false;
  const winning = node?.winning === true;

  return (
    <section class="panel">
      <h2>
        My position <StatusChip done={done} />
      </h2>

      {winning ? (
        <div class="winning-box">
          <span>Marked as winning. The line ends here.</span>
          <button onClick={() => apply(() => setWinning(rep, pos, false))}>Undo</button>
        </div>
      ) : (
        <>
          <div class="field-label">My move</div>
          <div class="move-picker">
            {Array.from({ length: COLS }, (_, c) => {
              const on = isChosenMove(rep, pos, c);
              return (
                <button
                  key={c}
                  class={on ? 'on' : ''}
                  disabled={!pos.canPlay(c)}
                  aria-pressed={on}
                  onClick={() => apply(() => setMove(rep, pos, on ? null : c))}
                >
                  {c + 1}
                </button>
              );
            })}
          </div>
        </>
      )}

      <NoteBox
        value={node?.note ?? ''}
        placeholder={winning ? 'Why this is winning (optional)' : 'Why this move'}
        onChange={(v) => apply(() => setNote(rep, pos, v))}
        mirrored={node !== undefined && isFlipped(node, pos)}
      />

      {!winning && (
        <button class="wide" onClick={() => apply(() => setWinning(rep, pos, true))}>
          Mark as winning
        </button>
      )}
    </section>
  );
}

function OpponentPanel({ ctx }: { ctx: Ctx }) {
  const { rep, pos, analysis, apply } = ctx;
  const node = rep.nodes.get(pos.key);
  const done = analysis.info.get(pos.key)?.done ?? false;
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState('');
  const symmetric = pos.orientation === 'symmetric';

  const label = (col: number) =>
    symmetric && mirrorCol(col) !== col ? `${col + 1} / ${mirrorCol(col) + 1}` : `${col + 1}`;

  const startEdit = (r: Reply) => {
    setEditing(r.col);
    setDraft(r.text ?? '');
  };
  const save = (col: number) => {
    apply(() => setRefuted(rep, pos, col, draft.trim()));
    setEditing(null);
  };

  return (
    <section class="panel">
      <h2>
        Opponent to move <StatusChip done={done} />
      </h2>
      <NoteBox
        value={node?.note ?? ''}
        placeholder="Note about the replies"
        onChange={(v) => apply(() => setNote(rep, pos, v))}
        mirrored={node !== undefined && isFlipped(node, pos)}
      />
      <div class="field-label">Replies</div>
      <ul class="replies">
        {replies(rep, pos).map((r) => {
          const childDone = analysis.info.get(r.child.key)?.done ?? false;
          if (editing === r.col) {
            return (
              <li key={r.col} class="reply editing">
                <span class="col-badge">{label(r.col)}</span>
                <input
                  type="text"
                  value={draft}
                  placeholder="Why it loses easily"
                  // eslint-disable-next-line jsx-a11y/no-autofocus
                  autoFocus
                  onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
                  onKeyDown={(e) => e.key === 'Enter' && save(r.col)}
                />
                <button class="primary" onClick={() => save(r.col)}>
                  Save
                </button>
                <button onClick={() => setEditing(null)}>Cancel</button>
              </li>
            );
          }
          return (
            <li key={r.col} class={`reply ${r.state}`}>
              <span class="col-badge">{label(r.col)}</span>
              {r.state === 'refuted' ? (
                <>
                  <span class="reply-text">
                    <b>Refuted</b>
                    {r.text ? `: ${r.text}` : ''}
                  </span>
                  <button onClick={() => startEdit(r)}>Edit</button>
                  <button onClick={() => apply(() => setRefuted(rep, pos, r.col, null))}>
                    Undo
                  </button>
                </>
              ) : (
                <>
                  <span class="reply-text">
                    {r.state === 'new' ? (
                      'Not looked at yet'
                    ) : (
                      <>
                        Continued <StatusChip done={childDone} />
                      </>
                    )}
                  </span>
                  <button onClick={() => startEdit(r)}>Refute</button>
                  <button class="primary" onClick={() => ctx.play(r.col)}>
                    Open ›
                  </button>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
