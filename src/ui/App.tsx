import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Position, movesToText, textToMoves } from '../game';
import {
  chosenMove,
  isChosenMove,
  isMine,
  newRepertoire,
  setMove,
  type NodeRecord,
  type Repertoire,
} from '../model';
import { analyse, openRoots } from '../progress';
import { SolverClient, type Evaluation } from '../solver/client';
import { SyncController, statusLabel } from '../sync/controller';
import { replaceContents } from '../sync/replace';
import { IndexedDbStorage, MemoryStorage, type Storage } from '../storage';
import { Backup } from './Backup';
import { Board } from './Board';
import type { Ctx, Tab } from './context';
import { NodePanel, lastMove } from './NodePanel';
import { OpenList, lineText } from './OpenList';
import { TreeView } from './TreeView';

const ACTIVE_KEY = 'c4r.activeRepertoire';
const LINE_KEY = 'c4r.line';
const SCORES_KEY = 'c4r.scores';
/** The opening book, next to index.html. Downloaded on first use, not with the app. */
const BOOK_PATH = 'book/7x6_small.book';

function savedLine(): number[] {
  try {
    const moves = textToMoves(localStorage.getItem(LINE_KEY) ?? '');
    Position.fromMoves(moves);
    return moves;
  } catch {
    return [];
  }
}

async function openStorage(): Promise<{ storage: Storage; rep: Repertoire; onDevice: boolean }> {
  let storage: Storage;
  let onDevice = true;
  try {
    storage = new IndexedDbStorage();
    await storage.listRepertoires();
  } catch {
    storage = new MemoryStorage();
    onDevice = false;
  }
  const metas = await storage.listRepertoires();
  const wanted = localStorage.getItem(ACTIVE_KEY);
  const meta = metas.find((m) => m.id === wanted) ?? metas[0];
  let rep = meta ? await storage.loadRepertoire(meta.id) : null;
  if (!rep) {
    rep = newRepertoire('First player', 'first');
    await storage.saveRepertoire(rep);
  }
  localStorage.setItem(ACTIVE_KEY, rep.meta.id);
  return { storage, rep, onDevice };
}

/** One line under the board saying what the solver is doing. */
function solverStatus(solver: SolverClient, evaluation: Evaluation | null): string {
  if (evaluation?.state === 'unavailable') return `No scores: ${evaluation.reason}`;
  if (evaluation?.state === 'ready') return 'Side to move: + wins, − loses';
  const book = solver.book;
  if (book.state === 'idle' || book.state === 'loading') {
    const mb = (n: number) => (n / 1_000_000).toFixed(1);
    const loaded = book.state === 'loading' ? book.loaded : 0;
    const total = book.state === 'loading' ? book.total : 0;
    return total > 0
      ? `Getting the opening book: ${mb(loaded)} of ${mb(total)} MB…`
      : 'Getting the opening book…';
  }
  return 'Computing…';
}

export function App() {
  const storage = useRef<Storage | null>(null);
  const [rep, setRep] = useState<Repertoire | null>(null);
  const [onDevice, setOnDevice] = useState(true);
  // The repertoire is changed in place; this counter tells the screen to redraw.
  const [version, setVersion] = useState(0);
  const [moves, setMoves] = useState<number[]>(savedLine);
  const [future, setFuture] = useState<number[]>([]);
  const [tab, setTab] = useState<Tab>('board');
  const [error, setError] = useState<string | null>(null);
  // Exploring: moves tapped on my turn are tried out, not saved as my move.
  const [explore, setExplore] = useState(false);
  // A tapped column that would replace the chosen move, waiting for an answer.
  const [replacing, setReplacing] = useState<number | null>(null);
  const askedToPersist = useRef(false);
  // Cloud sync. Idle unless a Firebase project is configured and someone signs in.
  const repRef = useRef<Repertoire | null>(null);
  repRef.current = rep;
  const sync = useRef<SyncController | null>(null);

  useEffect(() => {
    openStorage().then(
      (opened) => {
        storage.current = opened.storage;
        setOnDevice(opened.onDevice);
        setRep(opened.rep);
        repRef.current = opened.rep;
        sync.current = new SyncController(opened.storage, {
          getRep: () => repRef.current,
          onChange: () => setVersion((v) => v + 1),
          onRekey: (_oldId, newId) => localStorage.setItem(ACTIVE_KEY, newId),
          confirmOtherAccount: () =>
            confirm(
              "This device's repertoire was synced with another Google account. " +
                'Merge it into the account you just signed in with? Cancel signs you out again.',
            ),
        });
        if (opened.onDevice) sync.current.start();
      },
      (e: Error) => setError(`Could not open the saved repertoire: ${e.message}`),
    );
  }, []);

  useEffect(() => {
    localStorage.setItem(LINE_KEY, movesToText(moves));
  }, [moves]);

  const analysis = useMemo(() => (rep ? analyse(rep) : null), [rep, version]);
  const openCount = useMemo(
    () => (rep && analysis ? openRoots(rep, analysis).length : 0),
    [rep, analysis],
  );
  const pos = useMemo(() => Position.fromMoves(moves), [moves]);

  // The solver: scores under the columns, unless the user hid them.
  const [showScores, setShowScores] = useState(() => localStorage.getItem(SCORES_KEY) !== 'off');
  const [, redraw] = useState(0);
  const solver = useRef<SolverClient | null>(null);
  solver.current ??= new SolverClient(new URL(BOOK_PATH, document.baseURI).href, () =>
    redraw((n) => n + 1),
  );
  useEffect(() => {
    localStorage.setItem(SCORES_KEY, showScores ? 'on' : 'off');
    // Leaving a position (or the board) stops the work on it.
    if (showScores && tab === 'board' && rep) solver.current!.analyse(pos);
    else solver.current!.stop();
  }, [pos, showScores, tab, rep !== null]);

  if (!rep || !analysis) {
    return <div class="loading">{error ?? 'Loading…'}</div>;
  }

  const inRepertoire = analysis.info.has(pos.key);
  // Only the scores computed for the board on screen; never those of the previous one.
  const evaluation = solver.current.evaluationOf(pos);
  // Under the columns: nothing for a finished game or when there is no answer,
  // dots while the answer is on its way.
  const shownScores =
    pos.isOver || evaluation?.state === 'unavailable'
      ? new Array<null>(7).fill(null)
      : (evaluation?.scores ?? []);

  const goTo = (line: readonly number[]) => {
    setMoves([...line]);
    setFuture([]);
  };
  const play = (col: number) => {
    if (!pos.canPlay(col)) return;
    setMoves([...moves, col]);
    setFuture(future[0] === col ? future.slice(1) : []);
  };
  const back = () => {
    if (moves.length === 0) return;
    setFuture([moves[moves.length - 1], ...future]);
    setMoves(moves.slice(0, -1));
  };
  // Forward replays an undone move, or else follows the repertoire's chosen move.
  const repertoireMove = inRepertoire && isMine(rep, pos) ? chosenMove(rep, pos) : null;
  const next = future.length > 0 ? future[0] : repertoireMove;
  const forward = () => {
    if (next !== null) play(next);
  };

  const apply = (change: () => NodeRecord) => {
    try {
      const node = change();
      setVersion((v) => v + 1);
      storage.current!.saveNode(rep.meta, node).then(
        () => sync.current?.edited(),
        (e: Error) => setError(`Saving failed: ${e.message}`),
      );
      if (!askedToPersist.current) {
        askedToPersist.current = true;
        // Ask the browser not to clear this site's data when space runs low.
        void navigator.storage?.persist?.().catch(() => false);
      }
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // Import. A file for the same side replaces the contents of the current
  // repertoire, which keeps its identity: with cloud sync on, the import then
  // travels to the other devices like any other change.
  const replaceAll = async (file: Repertoire) => {
    const store = storage.current!;
    if (file.meta.side === rep.meta.side) {
      replaceContents(rep, file);
      await store.saveRepertoire(rep);
    } else {
      const kind = sync.current?.status.kind ?? 'off';
      if (kind !== 'off' && kind !== 'signed-out') {
        throw new Error(
          'This file is a repertoire for the other side. Sign out of cloud sync before importing it.',
        );
      }
      await store.deleteRepertoire(rep.meta.id);
      await store.saveRepertoire(file);
      localStorage.setItem(ACTIVE_KEY, file.meta.id);
      setRep(file);
      repRef.current = file;
    }
    setVersion((v) => v + 1);
    goTo([]);
    sync.current?.edited();
  };

  // A tap on the board. On my turn inside the repertoire it is my move: it is
  // saved and played at once. Replacing an earlier choice asks first.
  const tap = (col: number) => {
    if (!pos.canPlay(col)) return;
    const node = rep.nodes.get(pos.key);
    const decided = node?.winning === true && node.move === undefined;
    if (inRepertoire && isMine(rep, pos) && !explore && !decided && !isChosenMove(rep, pos, col)) {
      if (chosenMove(rep, pos) !== null) {
        setReplacing(col);
        return;
      }
      apply(() => setMove(rep, pos, col));
    }
    play(col);
  };
  const answerReplace = (answer: 'replace' | 'try' | 'cancel') => {
    const col = replacing;
    setReplacing(null);
    if (col === null || answer === 'cancel') return;
    if (answer === 'replace') apply(() => setMove(rep, pos, col));
    play(col);
  };

  const ctx: Ctx = { rep, analysis, pos, inRepertoire, explore, goTo, play, apply, replaceAll };
  const syncLabel = sync.current ? statusLabel(sync.current.status) : '';
  const last = lastMove(ctx);

  const pick = (line: number[]) => {
    goTo(line);
    setTab('board');
  };

  // While exploring: how far back the tree is, and whether this move can be kept.
  let backToTree: number[] | null = null;
  let keepMove: (() => void) | null = null;
  if (!inRepertoire && !last?.closed) {
    let p = moves.slice(0, -1);
    while (!analysis.info.has(Position.fromMoves(p).key)) p = p.slice(0, -1);
    backToTree = p;
    const parent = Position.fromMoves(moves.slice(0, -1));
    const parentInfo = analysis.info.get(parent.key);
    if (parentInfo?.state === 'unchosen') {
      const col = moves[moves.length - 1];
      keepMove = () => apply(() => setMove(rep, parent, col));
    }
  }

  const chosenCols =
    inRepertoire && isMine(rep, pos)
      ? pos.legalMoves().filter((c) => isChosenMove(rep, pos, c))
      : [];
  const mine = isMine(rep, pos);
  // On my turn: the moves that reach a board I have already solved (a transposition).
  const solvedCols =
    mine && !pos.isOver
      ? pos.legalMoves().filter((c) => {
          const after = pos.play(c);
          if (after.isOver) return false;
          return analysis.closed.has(after.key) || analyse(rep, after).info.get(after.key)!.done;
        })
      : [];
  const turn = pos.winner
    ? pos.winner === (rep.meta.side === 'first' ? 1 : 2)
      ? 'I won'
      : 'Opponent won'
    : pos.isFull
      ? 'Draw'
      : mine
        ? 'My turn'
        : "Opponent's turn";

  return (
    <div class="app">
      <header class="top">
        <h1>{rep.meta.name}</h1>
        {syncLabel && (
          <button
            class={`sync-chip ${sync.current!.status.kind}`}
            title="Cloud sync"
            onClick={() => setTab('backup')}
          >
            {syncLabel}
          </button>
        )}
        <div class="progress" title="Positions done / all positions in the repertoire">
          <span>
            {analysis.done} / {analysis.total} done
          </span>
          <progress value={analysis.done} max={analysis.total} />
        </div>
      </header>

      {!onDevice && (
        <div class="banner warn">
          This browser does not allow saving. Changes are lost when the page closes.
        </div>
      )}
      {error && (
        <div class="banner warn" role="alert">
          {error} <button onClick={() => setError(null)}>OK</button>
        </div>
      )}

      <main>
        {tab === 'board' && (
          <div class="screen board-screen">
            <div class="turn">
              <span class={`disc ${pos.toMove === 1 ? 'p1' : 'p2'}`} />
              <span>{turn}</span>
              <span class="line">{lineText(moves)}</span>
            </div>
            <Board
              pos={pos}
              onPlay={tap}
              chosen={chosenCols}
              scores={showScores ? shownScores : undefined}
              solved={solvedCols}
            />
            {solvedCols.length > 0 && (
              <p class="solved-hint">
                ✓ under a column: that move reaches a board you have already solved.
              </p>
            )}
            <div class="solver-bar">
              <span class="solver-status" role="status">
                {showScores && !pos.isOver ? solverStatus(solver.current, evaluation) : ''}
              </span>
              <button class="link" onClick={() => setShowScores(!showScores)}>
                {showScores ? 'Hide scores' : 'Show scores'}
              </button>
            </div>
            <div class="nav">
              <button onClick={() => goTo([])} disabled={moves.length === 0}>
                ⏮ Start
              </button>
              <button onClick={back} disabled={moves.length === 0}>
                ◀ Back
              </button>
              <button onClick={forward} disabled={next === null}>
                Forward ▶
              </button>
              <button
                class={explore ? 'on' : ''}
                aria-pressed={explore}
                title="Try moves without saving them"
                onClick={() => setExplore(!explore)}
              >
                Explore
              </button>
            </div>
            {explore && !backToTree && (
              <div class="banner outside" role="status">
                <span>
                  <b>Exploring.</b> Moves you tap are not saved as your moves.
                </span>
                <div class="banner-actions">
                  <button class="primary" onClick={() => setExplore(false)}>
                    Stop exploring
                  </button>
                </div>
              </div>
            )}
            {backToTree && (
              <div class="banner outside" role="status">
                <span>
                  <b>Outside the repertoire.</b> Nothing is saved while exploring.
                </span>
                <div class="banner-actions">
                  {keepMove && (
                    <button onClick={keepMove}>
                      Choose {moves[moves.length - 1] + 1} as my move
                    </button>
                  )}
                  <button
                    class="primary"
                    onClick={() => {
                      setExplore(false);
                      goTo(backToTree!);
                    }}
                  >
                    Back to the tree
                  </button>
                </div>
              </div>
            )}
            <NodePanel ctx={ctx} last={last} />
          </div>
        )}
        {tab === 'open' && <OpenList ctx={ctx} onPick={pick} />}
        {tab === 'tree' && <TreeView ctx={ctx} onPick={pick} />}
        {tab === 'backup' && <Backup ctx={ctx} sync={sync.current} />}
      </main>

      {replacing !== null && (
        <div class="dialog-back" onClick={() => answerReplace('cancel')}>
          <div
            class="dialog"
            role="alertdialog"
            aria-labelledby="replace-title"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="replace-title">Replace my move?</h2>
            <p>
              My move here is column {(chosenMove(rep, pos) ?? 0) + 1}. Making column{' '}
              {replacing + 1} my move takes everything analysed after column{' '}
              {(chosenMove(rep, pos) ?? 0) + 1} out of the tree. It stays saved and comes back if
              you choose that move again.
            </p>
            <button class="primary" onClick={() => answerReplace('replace')}>
              Replace with column {replacing + 1}
            </button>
            <button onClick={() => answerReplace('try')}>
              Just try column {replacing + 1}, do not save
            </button>
            <button onClick={() => answerReplace('cancel')}>Cancel</button>
          </div>
        </div>
      )}

      <nav class="tabs">
        {(
          [
            ['board', 'Board'],
            ['open', `Open (${openCount})`],
            ['tree', 'Tree'],
            ['backup', 'Backup'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            class={tab === id ? 'on' : ''}
            aria-current={tab === id ? 'page' : undefined}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </nav>
    </div>
  );
}
