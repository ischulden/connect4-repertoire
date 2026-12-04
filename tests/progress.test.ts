import { describe, expect, it } from 'vitest';
import { Position, textToMoves } from '../src/game';
import {
  chosenMove,
  isChosenMove,
  newRepertoire,
  replyRecord,
  setMove,
  setNote,
  setReply,
  setWinning,
  type Repertoire,
} from '../src/model';
import { analyse, openRoots, replies } from '../src/progress';

const at = (line: string) => Position.fromMoves(textToMoves(line));
const col = (n: number) => n - 1;

const refute = (rep: Repertoire, pos: Position, c: number, why: string) =>
  setReply(rep, pos, c, { note: why, refuted: true });
const refutation = (rep: Repertoire, pos: Position, c: number) => {
  const r = replyRecord(rep, pos, c);
  return r.refuted ? r.note : null;
};

/** First-player repertoire: 4 chosen at the start. */
function centreRepertoire(): Repertoire {
  const rep = newRepertoire('Test', 'first');
  setMove(rep, at(''), col(4));
  return rep;
}

describe('progress rules', () => {
  it('an empty repertoire is one open position', () => {
    const a = analyse(newRepertoire('Test', 'first'));
    expect(a.total).toBe(1);
    expect(a.done).toBe(0);
    expect(a.open.map((n) => n.path)).toEqual([[]]);
  });

  it('my position marked winning is done and ends the line', () => {
    const rep = newRepertoire('Test', 'first');
    setWinning(rep, at(''), true);
    const a = analyse(rep);
    expect(a.total).toBe(1);
    expect(a.done).toBe(1);
    expect(a.open).toEqual([]);
  });

  it('winning ends the line even when a move is also stored', () => {
    const rep = centreRepertoire();
    setWinning(rep, at(''), true);
    expect(analyse(rep).total).toBe(1);
    setWinning(rep, at(''), false);
    expect(analyse(rep).total).toBeGreaterThan(1);
  });

  it('a chosen move opens every distinct reply', () => {
    const a = analyse(centreRepertoire());
    // Start, the opponent position after 4, and its four distinct replies
    // (1=7, 2=6, 3=5 and 4): the board after 4 is symmetric.
    expect(a.total).toBe(6);
    expect(a.done).toBe(0);
    expect(a.open.length).toBe(4);
    expect(a.open.every((n) => n.mine && n.state === 'unchosen')).toBe(true);
  });

  it('an opponent position is done only when every reply is refuted or done', () => {
    const rep = centreRepertoire();
    const after4 = at('4');
    refute(rep, after4, col(1), 'Too far from the centre.');
    refute(rep, after4, col(2), '');
    refute(rep, after4, col(3), 'Loses to 4.');
    let a = analyse(rep);
    expect(a.info.get(after4.key)!.done).toBe(false);
    expect(a.open.map((n) => n.path)).toEqual([[3, 3]]);
    expect(a.total).toBe(3);

    setWinning(rep, at('44'), true);
    a = analyse(rep);
    expect(a.info.get(after4.key)!.done).toBe(true);
    expect(a.info.get(at('').key)!.done).toBe(true);
    expect(a.open).toEqual([]);
    expect(a.done).toBe(a.total);
  });

  it('my position is done only when the chosen move leads to a done position', () => {
    const rep = centreRepertoire();
    const after4 = at('4');
    for (const c of [1, 2, 3]) refute(rep, after4, col(c), 'x');
    setMove(rep, at('44'), col(4));
    let a = analyse(rep);
    expect(a.info.get(at('44').key)!.state).toBe('chosen');
    expect(a.info.get(at('44').key)!.done).toBe(false);
    expect(a.info.get(at('').key)!.done).toBe(false);

    // Close every reply to 444.
    const after444 = at('444');
    for (const r of replies(rep, after444)) refute(rep, after444, r.col, 'x');
    a = analyse(rep);
    expect(a.info.get(at('44').key)!.done).toBe(true);
    expect(a.info.get(at('').key)!.done).toBe(true);
  });

  it('removing a refutation reopens the branch', () => {
    const rep = centreRepertoire();
    const after4 = at('4');
    for (const c of [1, 2, 3, 4]) refute(rep, after4, col(c), 'x');
    expect(analyse(rep).open).toEqual([]);
    setReply(rep, after4, col(2), { refuted: false });
    const a = analyse(rep);
    expect(a.open.length).toBe(1);
    expect(a.info.get(at('').key)!.done).toBe(false);
  });

  it('a refutation on a symmetric board covers the mirror reply too', () => {
    const rep = centreRepertoire();
    const after4 = at('4');
    refute(rep, after4, col(7), 'Edge.');
    expect(refutation(rep, after4, col(1))).toBe('Edge.');
    expect(refutation(rep, after4, col(7))).toBe('Edge.');
    expect(refutation(rep, after4, col(2))).toBeNull();
  });

  it('counts a position reached by two move orders once', () => {
    const rep = centreRepertoire();
    // After 4 3 2: reply 5 and reply 6 are both answered by 1. Then the
    // opponent's 6 (after 43251) and 5 (after 43261) reach the same position.
    setMove(rep, at('43'), col(2));
    setMove(rep, at('4325'), col(1));
    setMove(rep, at('4326'), col(1));
    expect(at('432516').key).toBe(at('432615').key);
    const a = analyse(rep);
    const shared = a.info.get(at('432516').key)!;
    expect(shared).toBeDefined();
    const keys = [...a.info.keys()];
    expect(new Set(keys).size).toBe(keys.length);
    expect(a.open.filter((n) => n.key === shared.key).length).toBe(1);

    // Resolving it once resolves it for both paths.
    setWinning(rep, at('432615'), true);
    expect(analyse(rep).info.get(at('432516').key)!.done).toBe(true);
  });

  it('notes and choices follow the position into its mirror image', () => {
    const rep = centreRepertoire();
    setNote(rep, at('43'), 'Take the centre again.');
    setMove(rep, at('43'), col(4));
    expect(rep.nodes.get(at('45').key)!.note).toBe('Take the centre again.');
    expect(chosenMove(rep, at('45'))).toBe(col(4));

    // A non-central choice is mirrored with the board.
    setMove(rep, at('43'), col(2));
    expect(chosenMove(rep, at('43'))).toBe(col(2));
    expect(chosenMove(rep, at('45'))).toBe(col(6));
    expect(isChosenMove(rep, at('45'), col(6))).toBe(true);
    expect(isChosenMove(rep, at('45'), col(2))).toBe(false);
  });

  it('a game won by my move is done; a game won by the opponent stays open', () => {
    const rep = newRepertoire('Test', 'first');
    // 4, 5, 4, 5, 4, 5 and then 4 wins.
    setMove(rep, at(''), col(4));
    setMove(rep, at('45'), col(4));
    setMove(rep, at('4545'), col(4));
    setMove(rep, at('454545'), col(4));
    let a = analyse(rep);
    expect(a.info.get(at('4545454').key)!.state).toBe('won');
    expect(a.info.get(at('454545').key)!.done).toBe(true);

    // 4, 5, 3?, 5, 3?, 5 and now a move that does not stop 5: the opponent wins.
    setMove(rep, at('45'), col(3));
    setMove(rep, at('4535'), col(3));
    setMove(rep, at('453535'), col(1));
    a = analyse(rep);
    const lost = a.info.get(at('45353515').key)!;
    expect(lost.state).toBe('lost');
    expect(lost.done).toBe(false);
    expect(a.open.some((n) => n.key === lost.key)).toBe(true);
    expect(a.info.get(at('').key)!.done).toBe(false);
  });

  it('works for a second-player repertoire', () => {
    const rep = newRepertoire('Second', 'second');
    let a = analyse(rep);
    // The start is an opponent position with four distinct first moves.
    expect(a.info.get(at('').key)!.mine).toBe(false);
    expect(a.total).toBe(5);
    expect(a.open.length).toBe(4);
    expect(() => setMove(rep, at(''), col(4))).toThrow();
    for (const c of [1, 2, 3]) refute(rep, at(''), col(c), 'x');
    setWinning(rep, at('4'), true);
    a = analyse(rep);
    expect(a.done).toBe(a.total);
  });

  it('a chosen move marked as an easy win is done and its replies need no covering', () => {
    const rep = centreRepertoire();
    const after4 = at('4');
    for (const c of [1, 2, 3]) refute(rep, after4, col(c), 'x');
    setMove(rep, at('44'), col(4));
    let a = analyse(rep);
    expect(a.info.get(at('44').key)!.done).toBe(false);
    expect(a.info.has(at('444').key)).toBe(true);
    const before = a.total;

    setWinning(rep, at('44'), true);
    a = analyse(rep);
    const node = a.info.get(at('44').key)!;
    expect(node.state).toBe('winning');
    expect(node.done).toBe(true);
    // The position after my move, and the replies to it, are not part of the tree.
    expect(a.info.has(at('444').key)).toBe(false);
    expect(a.total).toBeLessThan(before);
    expect(a.open).toEqual([]);
    expect(a.done).toBe(a.total);
    // The move is still there, next to the mark.
    expect(chosenMove(rep, at('44'))).toBe(col(4));

    // Taking the mark away opens the replies again; the move stays.
    setWinning(rep, at('44'), false);
    a = analyse(rep);
    expect(a.info.get(at('44').key)!.state).toBe('chosen');
    expect(a.info.get(at('44').key)!.done).toBe(false);
    expect(a.total).toBe(before);
  });

  it('the easy-win mark belongs to its move', () => {
    const rep = centreRepertoire();
    setMove(rep, at('44'), col(4));
    setWinning(rep, at('44'), true);
    // Choosing the same move again (also by its mirror, were the board symmetric) keeps it.
    setMove(rep, at('44'), col(4));
    expect(rep.nodes.get(at('44').key)).toMatchObject({ move: 4, winning: true });
    // Another move was never claimed to win.
    setMove(rep, at('44'), col(3));
    expect(rep.nodes.get(at('44').key)!.winning).toBeUndefined();
    expect(analyse(rep).info.get(at('44').key)!.state).toBe('chosen');
    // Clearing the move does not turn it into "the position is winning".
    setWinning(rep, at('44'), true);
    setMove(rep, at('44'), null);
    expect(rep.nodes.get(at('44').key)).not.toHaveProperty('winning');
    expect(rep.nodes.get(at('44').key)).not.toHaveProperty('move');
    // A position marked winning with no move keeps the mark when a move is added.
    setWinning(rep, at('44'), true);
    setMove(rep, at('44'), col(4));
    expect(rep.nodes.get(at('44').key)).toMatchObject({ move: 4, winning: true });
  });

  it('changing one thing about a reply keeps the other', () => {
    const rep = centreRepertoire();
    const after4 = at('4');
    refute(rep, after4, col(1), 'Edge.');
    setReply(rep, after4, col(1), { note: 'Still the edge.', refuted: undefined });
    expect(replyRecord(rep, after4, col(1))).toEqual({ note: 'Still the edge.', refuted: true });
    setReply(rep, after4, col(1), { note: undefined, refuted: false });
    expect(replyRecord(rep, after4, col(1))).toEqual({ note: 'Still the edge.' });
    // What replyRecord returns is a copy.
    replyRecord(rep, after4, col(1)).note = 'changed';
    expect(replyRecord(rep, after4, col(1)).note).toBe('Still the edge.');
  });

  it('a note on a reply does not change its state or the progress', () => {
    const rep = centreRepertoire();
    const after4 = at('4');
    const before = analyse(rep);
    setReply(rep, after4, col(3), { note: 'The main line.' });
    expect(replyRecord(rep, after4, col(3))).toEqual({ note: 'The main line.' });
    // Seen from the mirror reply too: the board is symmetric.
    expect(replyRecord(rep, after4, col(5)).note).toBe('The main line.');
    expect(replies(rep, after4).find((r) => r.col === col(3))).toMatchObject({
      state: 'new',
      note: 'The main line.',
    });
    const after = analyse(rep);
    expect(after.total).toBe(before.total);
    expect(after.done).toBe(before.done);

    // Refuting keeps the note; un-refuting keeps it too.
    setReply(rep, after4, col(3), { refuted: true });
    expect(replyRecord(rep, after4, col(3))).toEqual({ note: 'The main line.', refuted: true });
    expect(analyse(rep).total).toBe(before.total - 1);
    setReply(rep, after4, col(3), { refuted: false });
    expect(replyRecord(rep, after4, col(3))).toEqual({ note: 'The main line.' });

    // A continued reply can carry a note as well.
    setMove(rep, at('43'), col(4));
    expect(replies(rep, after4).find((r) => r.col === col(3))).toMatchObject({
      state: 'continued',
      note: 'The main line.',
    });

    // Clearing the note of a plain reply leaves nothing stored.
    setReply(rep, after4, col(3), { note: '' });
    expect(rep.nodes.get(after4.key)!.replies).toBeUndefined();
  });

  it('a reply note follows the position into its mirror image', () => {
    const rep = centreRepertoire();
    setMove(rep, at('43'), col(2));
    setReply(rep, at('432'), col(1), { note: 'Under my disc.' });
    expect(replyRecord(rep, at('456'), col(7)).note).toBe('Under my disc.');
    expect(replyRecord(rep, at('456'), col(1)).note).toBe('');
  });

  it('reports reply states', () => {
    const rep = centreRepertoire();
    const after4 = at('4');
    refute(rep, after4, col(1), 'Edge.');
    setNote(rep, at('43'), 'Thinking about it.');
    const states = Object.fromEntries(replies(rep, after4).map((r) => [r.col + 1, r.state]));
    expect(states).toEqual({ 1: 'refuted', 2: 'new', 3: 'continued', 4: 'new' });
  });

  it('refuses choices on the wrong kind of position', () => {
    const rep = centreRepertoire();
    expect(() => setMove(rep, at('4'), col(4))).toThrow();
    expect(() => setWinning(rep, at('4'), true)).toThrow();
    expect(() => refute(rep, at(''), col(4), 'x')).toThrow();
    expect(() => setWinning(rep, at('4545454'), true)).toThrow();
    expect(() => setMove(rep, at('444444'), col(4))).toThrow();
  });
});

describe('roots of the open work', () => {
  it('an empty repertoire has one root: my first move', () => {
    const rep = newRepertoire('Test', 'first');
    expect(openRoots(rep, analyse(rep))).toEqual([
      { key: at('').key, path: [], kind: 'move', missing: [] },
    ]);
  });

  it('unanswered replies to one opponent position are one root', () => {
    const rep = centreRepertoire();
    const roots = openRoots(rep, analyse(rep));
    expect(roots.length).toBe(1);
    expect(roots[0].kind).toBe('replies');
    expect(roots[0].path).toEqual([3]);
    // 1=7, 2=6, 3=5 and 4 on the symmetric board after 4.
    expect(roots[0].missing).toEqual([0, 1, 2, 3]);
  });

  it('a refuted or finished reply is not missing, and positions above are not roots', () => {
    const rep = centreRepertoire();
    refute(rep, at('4'), col(1), 'x');
    setMove(rep, at('44'), col(4));
    setWinning(rep, at('44'), true);
    const roots = openRoots(rep, analyse(rep));
    // Only the opponent position after 4 is a root; the start, although not
    // done either, is open only because of what is below it.
    expect(roots.map((r) => r.path)).toEqual([[3]]);
    expect(roots[0].missing).toEqual([1, 2]);
  });

  it('a position of mine with a note but no move is its own root', () => {
    const rep = centreRepertoire();
    setNote(rep, at('43'), 'Not sure yet.');
    const roots = openRoots(rep, analyse(rep));
    const mine = roots.find((r) => r.kind === 'move')!;
    expect(mine.path).toEqual([3, 2]);
    expect(roots.find((r) => r.kind === 'replies')!.missing).toEqual([0, 1, 3]);
  });

  it('can be limited to the part below one position', () => {
    const rep = centreRepertoire();
    setMove(rep, at('44'), col(4));
    setMove(rep, at('43'), col(4));
    setWinning(rep, at('43'), true);
    // Whole repertoire: after 4 (replies 1 and 2 unanswered) and after 444.
    expect(openRoots(rep, analyse(rep)).map((r) => r.path)).toEqual([[3], [3, 3, 3]]);
    // Below 44 only: the position after 444.
    const below = analyse(rep, at('44'));
    expect(openRoots(rep, below).map((r) => r.path)).toEqual([[3, 3, 3]]);
    expect(below.info.has(at('4').key)).toBe(false);
    // Below a finished line: nothing.
    expect(openRoots(rep, analyse(rep, at('43')))).toEqual([]);
    // Below an untouched position of mine: that position itself.
    expect(openRoots(rep, analyse(rep, at('42'))).map((r) => r.kind)).toEqual(['move']);
  });
});

describe('solved once, solved by every move order', () => {
  // The user's own case: the same board after ...6 5 2 1 and after ...2 1 6 5.
  const base = '4444445623333';
  const first = base + '652'; // my turn; I play 1 and call it an easy win
  const second = base + '216'; // my turn; I play 5, reaching the same board

  function twoOrders(): Repertoire {
    const rep = newRepertoire('Test', 'first');
    const moves = textToMoves(first + '1');
    // Walk the first order down, choosing my moves along it.
    for (let i = 0; i < moves.length; i += 2) {
      setMove(rep, Position.fromMoves(moves.slice(0, i)), moves[i]);
    }
    setWinning(rep, at(first), true);
    return rep;
  }

  it('the board after an easy-win move is done when another order reaches it', () => {
    const rep = twoOrders();
    const board = at(first + '1');
    expect(at(second + '5').key).toBe(board.key);

    // Before the second order chooses its move, the board is not in the tree.
    let a = analyse(rep);
    expect(a.closed.get(board.key)).toEqual(textToMoves(first + '1'));
    expect(a.info.has(board.key)).toBe(false);

    // The second order: opponent 2, me 1, opponent 6, me 5.
    setMove(rep, at(base + '2'), col(1));
    setMove(rep, at(second), col(5));
    a = analyse(rep);
    const info = a.info.get(board.key)!;
    expect(info.state).toBe('closed');
    expect(info.done).toBe(true);
    // So the position before it, in the second order, is done too.
    expect(a.info.get(at(second).key)!.done).toBe(true);
    // And none of the board's replies is listed as open work.
    expect(a.open.some((n) => n.path.length > second.length + 1 && n.path.join('').startsWith(textToMoves(second + '5').join('')))).toBe(false);

    // Taking the easy-win mark away opens it again.
    setWinning(rep, at(first), false);
    a = analyse(rep);
    expect(a.closed.has(board.key)).toBe(false);
    expect(a.info.get(board.key)!.state).toBe('replies');
    expect(a.info.get(board.key)!.done).toBe(false);
  });

  it('works for the mirror image too', () => {
    const rep = twoOrders();
    const mirror = (line: string) => [...line].map((ch) => String(8 - Number(ch))).join('');
    expect(analyse(rep).closed.has(at(mirror(second + '5')).key)).toBe(true);
  });

  it('the board after a refuted reply is done when another order reaches it', () => {
    // 4 4 5 3 and 4 3 5 4 are the same board, with me to move.
    const rep = centreRepertoire();
    setMove(rep, at('44'), col(5));
    refute(rep, at('445'), col(3), 'Easy.');
    setMove(rep, at('43'), col(5));
    const board = at('4354');
    expect(board.key).toBe(at('4453').key);
    const a = analyse(rep);
    expect(a.closed.get(board.key)).toEqual(textToMoves('4453'));
    expect(a.info.get(board.key)!.state).toBe('closed');
    expect(a.info.get(board.key)!.done).toBe(true);
    // It is not listed as open work in the other order.
    expect(a.open.some((n) => n.key === board.key)).toBe(false);
  });
});
