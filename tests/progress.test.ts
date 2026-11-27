import { describe, expect, it } from 'vitest';
import { Position, textToMoves } from '../src/game';
import {
  chosenMove,
  isChosenMove,
  newRepertoire,
  refutation,
  setMove,
  setNote,
  setRefuted,
  setWinning,
  type Repertoire,
} from '../src/model';
import { analyse, replies } from '../src/progress';

const at = (line: string) => Position.fromMoves(textToMoves(line));
const col = (n: number) => n - 1;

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
    setRefuted(rep, after4, col(1), 'Too far from the centre.');
    setRefuted(rep, after4, col(2), '');
    setRefuted(rep, after4, col(3), 'Loses to 4.');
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
    for (const c of [1, 2, 3]) setRefuted(rep, after4, col(c), 'x');
    setMove(rep, at('44'), col(4));
    let a = analyse(rep);
    expect(a.info.get(at('44').key)!.state).toBe('chosen');
    expect(a.info.get(at('44').key)!.done).toBe(false);
    expect(a.info.get(at('').key)!.done).toBe(false);

    // Close every reply to 444.
    const after444 = at('444');
    for (const r of replies(rep, after444)) setRefuted(rep, after444, r.col, 'x');
    a = analyse(rep);
    expect(a.info.get(at('44').key)!.done).toBe(true);
    expect(a.info.get(at('').key)!.done).toBe(true);
  });

  it('removing a refutation reopens the branch', () => {
    const rep = centreRepertoire();
    const after4 = at('4');
    for (const c of [1, 2, 3, 4]) setRefuted(rep, after4, col(c), 'x');
    expect(analyse(rep).open).toEqual([]);
    setRefuted(rep, after4, col(2), null);
    const a = analyse(rep);
    expect(a.open.length).toBe(1);
    expect(a.info.get(at('').key)!.done).toBe(false);
  });

  it('a refutation on a symmetric board covers the mirror reply too', () => {
    const rep = centreRepertoire();
    const after4 = at('4');
    setRefuted(rep, after4, col(7), 'Edge.');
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
    for (const c of [1, 2, 3]) setRefuted(rep, at(''), col(c), 'x');
    setWinning(rep, at('4'), true);
    a = analyse(rep);
    expect(a.done).toBe(a.total);
  });

  it('reports reply states', () => {
    const rep = centreRepertoire();
    const after4 = at('4');
    setRefuted(rep, after4, col(1), 'Edge.');
    setNote(rep, at('43'), 'Thinking about it.');
    const states = Object.fromEntries(replies(rep, after4).map((r) => [r.col + 1, r.state]));
    expect(states).toEqual({ 1: 'refuted', 2: 'new', 3: 'continued', 4: 'new' });
  });

  it('refuses choices on the wrong kind of position', () => {
    const rep = centreRepertoire();
    expect(() => setMove(rep, at('4'), col(4))).toThrow();
    expect(() => setWinning(rep, at('4'), true)).toThrow();
    expect(() => setRefuted(rep, at(''), col(4), 'x')).toThrow();
    expect(() => setMove(rep, at('444444'), col(4))).toThrow();
  });
});
