import { existsSync, readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { Position, mirrorCol, textToMoves } from '../src/game';
import { oriented } from '../src/solver/client';
import { Engine, analysePosition, plan } from '../src/solver/engine';

// The solver is built by `npm run wasm` (run automatically before the tests).
const WASM = 'src/solver/solver.wasm';
const BOOK = 'public/book/7x6_small.book';
const hasBook = existsSync(BOOK);

const at = (line: string) => Position.fromMoves(textToMoves(line));
const mirrorLine = (line: string) =>
  [...line].map((ch) => String(mirrorCol(Number(ch) - 1) + 1)).join('');

/** The published positions, by test set. */
function knownPositions(): Map<string, [string, number][]> {
  const sets = new Map<string, [string, number][]>();
  let current: [string, number][] = [];
  for (const raw of readFileSync('tests/solver-positions.txt', 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const header = /^\[(.+)\]$/.exec(line);
    if (header) {
      current = [];
      sets.set(header[1], current);
    } else {
      const [moves, score] = line.split(' ');
      current.push([moves, Number(score)]);
    }
  }
  return sets;
}

const known = knownPositions();
const noPause = async () => true;
const analyse = (engine: Engine, line: string) =>
  analysePosition(engine, at(line), () => undefined, noPause);

describe('solver without the opening book', () => {
  let engine: Engine;
  beforeAll(async () => {
    engine = await Engine.create(readFileSync(WASM));
  });

  it.each(['Test_L3_R1', 'Test_L2_R1', 'Test_L2_R2'])('scores the positions of %s', (set) => {
    const positions = known.get(set)!;
    expect(positions.length).toBe(60);
    for (const [moves, score] of positions) {
      expect([moves, engine.solve(textToMoves(moves))]).toEqual([moves, score]);
    }
  });

  it('gives the same score to a position and its mirror image', () => {
    for (const [moves, score] of known.get('Test_L2_R2')!.slice(0, 30)) {
      expect(engine.solve(textToMoves(mirrorLine(moves)))).toBe(score);
    }
  });

  it('scores a win on the spot, and the last move of a drawn game', () => {
    // First player has three in column 4 and plays the 7th disc of the game: wins with
    // their 4th disc, 18 discs before running out.
    expect(engine.solve(textToMoves('454545'))).toBe(18);
    const full = '111111' + '222222' + '555555' + '66666' + '333333' + '444444' + '777777';
    expect(engine.solve(textToMoves(full))).toBe(0);
    expect(engine.solve(textToMoves(full + '6'))).toBe(0);
  });

  it('refuses a game that is already won or not legal', () => {
    expect(() => engine.solve(textToMoves('4545454' + '1'))).toThrow();
    expect(() => engine.solve(textToMoves('4444444'))).toThrow();
  });

  it('gives the same answer when the work is cut into small slices', async () => {
    const fresh = await Engine.create(readFileSync(WASM));
    for (const [moves, score] of known.get('Test_L2_R2')!.slice(0, 20)) {
      let slices = 0;
      if (!fresh.begin(textToMoves(moves))) {
        while (!fresh.step(500)) slices++;
      }
      expect([moves, fresh.score()]).toEqual([moves, score]);
      expect(slices).toBeLessThan(1_000_000);
    }
  });

  it('plans each column: full, winning at once, last disc, or to be solved', () => {
    expect(plan(at('444444'))).toEqual(['solve', 'solve', 'solve', null, 'solve', 'solve', 'solve']);
    // After 4 5 4 5 4 5 the first player wins in column 4 with the 7th disc: score 18.
    expect(plan(at('454545'))[3]).toBe(18);
    // After 4 5 4 5 4 5 1 the second player wins in column 5, also with their 4th disc: 18.
    expect(plan(at('4545451'))[4]).toBe(18);
    // One move later a win costs a 5th disc: 17.
    expect(plan(at('45454517'))[0]).toBe('solve');
    expect(plan(at('454545172'))[4]).toBe(17);
    const full = '111111' + '222222' + '555555' + '66666' + '333333' + '444444' + '777777';
    expect(plan(at(full))).toEqual([null, null, null, null, null, 0, null]);
  });

  it('scores every column, consistently with the score of the position', async () => {
    for (const [moves, score] of known.get('Test_L2_R1')!.slice(0, 25)) {
      const scores = (await analyse(engine, moves))!;
      const pos = at(moves);
      scores.forEach((s, col) => expect(s === null).toBe(!pos.canPlay(col)));
      // The best move's score is the position's score.
      expect(Math.max(...scores.filter((s): s is number => s !== null))).toBe(score);
    }
  });

  it('shows the scores for the board as displayed: a mirrored board gets mirrored scores', async () => {
    for (const [moves] of known.get('Test_L2_R1')!.slice(0, 25)) {
      const scores = (await analyse(engine, moves))!;
      const mirrored = (await analyse(engine, mirrorLine(moves)))!;
      expect(mirrored).toEqual([...scores].reverse());
      // What is remembered per canonical position is the same from both sides.
      expect(oriented(scores, at(moves))).toEqual(oriented(mirrored, at(mirrorLine(moves))));
      expect(oriented(oriented(scores, at(moves)), at(moves))).toEqual(scores);
    }
  });

  it('stops when told to, and reports each score once', async () => {
    const hard = known.get('Test_L2_R2')![0][0];
    const fresh = await Engine.create(readFileSync(WASM));
    let pauses = 0;
    const stopped = await analysePosition(fresh, at(hard), () => undefined, async () => ++pauses < 3, 50);
    expect(stopped).toBeNull();
    expect(pauses).toBe(3);

    const seen: number[] = [];
    const scores = (await analysePosition(fresh, at(hard), (col) => seen.push(col), noPause))!;
    expect([...seen].sort()).toEqual(scores.flatMap((s, col) => (s === null ? [] : [col])));
  });
});

describe.skipIf(!hasBook)('solver with the opening book', () => {
  let engine: Engine;
  let bare: Engine;
  beforeAll(async () => {
    engine = await Engine.create(readFileSync(WASM));
    engine.loadBook(new Uint8Array(readFileSync(BOOK)));
    bare = await Engine.create(readFileSync(WASM));
  });

  it('reads the book', () => {
    expect(engine.bookDepth).toBe(16);
    expect(() => bare.loadBook(new Uint8Array([7, 6, 16, 2, 1, 21, 0, 0, 0]))).toThrow();
    expect(() => bare.loadBook(new Uint8Array(readFileSync(BOOK).subarray(0, 1000)))).toThrow();
    expect(bare.bookDepth).toBe(-1);
  });

  it.each(['Test_L1_R1', 'Test_L1_R2', 'Test_L1_R3'])('scores the positions of %s', (set) => {
    for (const [moves, score] of known.get(set)!) {
      expect([moves, engine.solve(textToMoves(moves))]).toEqual([moves, score]);
    }
  });

  it('still scores later positions the same with and without the book', () => {
    for (const [moves, score] of [...known.get('Test_L2_R1')!, ...known.get('Test_L2_R2')!]) {
      expect([moves, engine.solve(textToMoves(moves))]).toEqual([moves, score]);
    }
  });

  it('knows the opening: the first player wins only in the centre', async () => {
    // The well-known result: 4 wins, 3 and 5 draw, the rest lose.
    expect(await analyse(engine, '')).toEqual([-2, -1, 0, 1, 0, -1, -2]);
    expect(engine.solve([])).toBe(1);
  });

  it('agrees with a book-free search where that is affordable', () => {
    // Positions of 12 discs and more: inside the book's range, yet solvable without it.
    let compared = 0;
    for (const [moves, score] of known.get('Test_L1_R1')!) {
      if (moves.length < 12) continue;
      expect([moves, bare.solve(textToMoves(moves))]).toEqual([moves, score]);
      compared++;
    }
    expect(compared).toBeGreaterThan(5);
  });

  it('gives mirrored scores for a mirrored early position', async () => {
    for (const line of ['43', '4455', '12', '4435', '112', '44447']) {
      const scores = (await analyse(engine, line))!;
      expect((await analyse(engine, mirrorLine(line)))!).toEqual([...scores].reverse());
    }
    // A symmetric board has symmetric scores.
    const centre = (await analyse(engine, '4'))!;
    expect(centre).toEqual([...centre].reverse());
  });
});
