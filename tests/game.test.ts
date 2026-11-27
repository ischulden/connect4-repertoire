import { describe, expect, it } from 'vitest';
import { Position, movesToText, textToMoves } from '../src/game';

const at = (line: string) => Position.fromMoves(textToMoves(line));

describe('rules', () => {
  it('starts empty with the first player to move', () => {
    const p = Position.empty();
    expect(p.ply).toBe(0);
    expect(p.toMove).toBe(1);
    expect(p.legalMoves()).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(p.isOver).toBe(false);
  });

  it('stacks discs and alternates players', () => {
    const p = at('443');
    expect(p.cell(3, 0)).toBe(1);
    expect(p.cell(3, 1)).toBe(2);
    expect(p.cell(2, 0)).toBe(1);
    expect(p.cell(2, 1)).toBe(0);
    expect(p.toMove).toBe(2);
  });

  it('does not change the position it was played from', () => {
    const p = at('4');
    p.play(3);
    expect(p.ply).toBe(1);
    expect(p.cell(3, 1)).toBe(0);
  });

  it('refuses a full column and columns off the board', () => {
    const p = at('444444');
    expect(p.canPlay(3)).toBe(false);
    expect(p.legalMoves()).toEqual([0, 1, 2, 4, 5, 6]);
    expect(() => p.play(3)).toThrow();
    expect(() => p.play(7)).toThrow();
    expect(() => p.play(-1)).toThrow();
  });

  it('detects a vertical win', () => {
    const p = at('4545454');
    expect(p.winner).toBe(1);
    expect(p.isOver).toBe(true);
    expect(p.legalMoves()).toEqual([]);
    expect(() => p.play(0)).toThrow();
    expect(p.winningCells()).toEqual(new Set(['3,0', '3,1', '3,2', '3,3']));
  });

  it('detects a horizontal win for the second player', () => {
    expect(at('7172736').winner).toBe(0);
    expect(at('71727364').winner).toBe(2);
  });

  it('detects a win completed in the middle of the four', () => {
    // First player holds columns 1, 2 and 4 on the bottom row, then fills 3.
    expect(at('112244').winner).toBe(0);
    expect(at('1122443').winner).toBe(1);
  });

  it('detects both diagonals', () => {
    // First player on (1,1) (2,2) (3,3) (4,4), rising to the right.
    expect(at('1223343446').winner).toBe(0);
    expect(at('12233434464').winner).toBe(1);
    // The mirror image falls to the right.
    expect(at('76655454424').winner).toBe(1);
  });

  it('has no winner after three in a row', () => {
    expect(at('454545').winner).toBe(0);
  });

  it('ends in a draw when the board fills without a four', () => {
    const full = at(FULL_DRAW);
    expect(full.ply).toBe(42);
    expect(full.isFull).toBe(true);
    expect(full.winner).toBe(0);
    expect(full.isOver).toBe(true);
    expect(full.legalMoves()).toEqual([]);
  });

  it('round-trips move text', () => {
    expect(movesToText(textToMoves('4435671'))).toBe('4435671');
    expect(() => textToMoves('48')).toThrow();
    expect(() => textToMoves('4 4')).toThrow();
  });
});

// Columns 1, 2, 5, 6 alternate starting with the first player, columns 3, 4, 7
// starting with the second: no four in any direction.
const FULL_DRAW = '111111' + '222222' + '555555' + '66666' + '333333' + '444444' + '777777' + '6';

describe('position key', () => {
  it('is the same for two move orders reaching the same board', () => {
    expect(at('4435').key).toBe(at('3544').key);
    expect(at('123456').key).toBe(at('325416').key);
  });

  it('differs when the same squares hold different colours', () => {
    expect(at('43').key).not.toBe(at('34').key);
    expect(at('4455').key).not.toBe(at('4545').key);
  });

  it('is the same for a board and its mirror image', () => {
    expect(at('1').key).toBe(at('7').key);
    expect(at('4435').key).toBe(at('4453').key);
    expect(at('12').key).toBe(at('76').key);
    expect(at('12').key).not.toBe(at('72').key);
  });

  it('combines transposition and mirror', () => {
    expect(at('4435').key).toBe(at('5344').key);
  });

  it('differs for different boards', () => {
    expect(at('4').key).not.toBe(at('3').key);
    expect(at('44').key).not.toBe(at('4').key);
    expect(at('43').key).not.toBe(at('45' + '4').key);
  });

  it('tells the orientation', () => {
    expect(Position.empty().orientation).toBe('symmetric');
    expect(at('4').orientation).toBe('symmetric');
    expect(at('3355').orientation).toBe('symmetric');
    const left = at('1').orientation;
    const right = at('7').orientation;
    expect([left, right].sort()).toEqual(['mirrored', 'same']);
  });

  it('lists a column and its mirror as one move on a symmetric board', () => {
    expect(at('4').distinctMoves()).toEqual([0, 1, 2, 3]);
    expect(at('1').distinctMoves()).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('uses only characters that are safe in a cloud database id', () => {
    expect(Position.empty().key).toBe('------');
    expect(at('4435').key).toMatch(/^[12-]+$/);
  });
});
