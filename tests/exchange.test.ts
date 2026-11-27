import { describe, expect, it } from 'vitest';
import { Position, textToMoves } from '../src/game';
import { ImportError, exportFile, importFile } from '../src/exchange';
import { chosenMove, newRepertoire, refutation, setMove, setNote, setRefuted, setWinning } from '../src/model';
import { analyse } from '../src/progress';
import { MemoryStorage } from '../src/storage';

const at = (line: string) => Position.fromMoves(textToMoves(line));

function sample() {
  const rep = newRepertoire('First player', 'first');
  setMove(rep, at(''), 3);
  setNote(rep, at(''), 'Centre.');
  setRefuted(rep, at('4'), 0, 'Edge.');
  setNote(rep, at('4'), 'Only 4 holds.');
  setMove(rep, at('47'), 5);
  setWinning(rep, at('44'), true);
  return rep;
}

const file = (nodes: unknown[], extra: object = {}) =>
  JSON.stringify({
    format: 'connect4-repertoire',
    version: 1,
    repertoires: [{ name: 'X', side: 'first', nodes, ...extra }],
  });

describe('export and import', () => {
  it('round-trips a repertoire', () => {
    const rep = sample();
    const [back] = importFile(JSON.stringify(exportFile([rep])));
    expect(back.meta).toEqual(rep.meta);
    expect([...back.nodes.entries()].sort()).toEqual([...rep.nodes.entries()].sort());
    expect(analyse(back)).toEqual(analyse(rep));
  });

  it('does not write the internal key to the file', () => {
    const out = exportFile([sample()]);
    expect(out.format).toBe('connect4-repertoire');
    expect(out.version).toBe(1);
    for (const node of out.repertoires[0].nodes) expect(node).not.toHaveProperty('key');
  });

  it('accepts a hand-written file in any move order or mirror image', () => {
    const [rep] = importFile(
      file([
        { line: '', move: 4 },
        // Written from the right-hand side: 4, 5 answered by 6.
        { line: '45', move: 6, note: 'Mirror.' },
        { line: '4', refuted: { '7': 'Edge.' } },
      ]),
    );
    expect(chosenMove(rep, at(''))).toBe(3);
    expect(chosenMove(rep, at('45'))).toBe(5);
    expect(chosenMove(rep, at('43'))).toBe(1);
    expect(rep.nodes.get(at('43').key)!.note).toBe('Mirror.');
    expect(refutation(rep, at('4'), 0)).toBe('Edge.');
  });

  it('keeps lines and columns in the orientation they were written in', () => {
    const nodes = [
      { line: '43', move: 2, note: 'Play 2, threat on 1.' },
      { line: '4', refuted: { '7': 'Edge.' } },
    ];
    const [rep] = importFile(file(nodes));
    const out = exportFile([rep]).repertoires[0].nodes;
    expect(out.find((n) => n.line === '43')).toMatchObject(nodes[0]);
    expect(out.find((n) => n.line === '4')).toMatchObject(nodes[1]);

    // The same holds for what is entered on the board.
    const mine = newRepertoire('X', 'first');
    setMove(mine, at(''), 3);
    setMove(mine, at('43'), 1);
    setRefuted(mine, at('4'), 6, 'Edge.');
    const saved = exportFile([mine]).repertoires[0].nodes;
    expect(saved.find((n) => n.line === '43')!.move).toBe(2);
    expect(saved.find((n) => n.line === '4')!.refuted).toEqual({ '7': 'Edge.' });
    // Refuting the mirror reply afterwards replaces the entry, not doubles it.
    setRefuted(mine, at('4'), 0, 'Still the edge.');
    expect(mine.nodes.get(at('4').key)!.refuted).toEqual({ '1': 'Still the edge.' });
  });

  it('merges mirrored entries for one position onto the first one', () => {
    const [rep] = importFile(
      file([
        { line: '43', move: 2 },
        { line: '45', move: 6, note: 'Same move, seen from the other side.' },
        { line: '432', refuted: { '1': 'a' } },
        { line: '456', refuted: { '7': 'b', '1': 'c' } },
      ]),
    );
    expect(rep.nodes.get(at('43').key)).toMatchObject({ line: '43', move: 2 });
    expect(rep.nodes.get(at('432').key)!.refuted).toEqual({ '1': 'a\nb', '7': 'c' });
    expect(() =>
      importFile(
        file([
          { line: '43', move: 2 },
          { line: '45', move: 2 },
        ]),
      ),
    ).toThrow(ImportError);
  });

  it('rejects unknown fields and bad dates instead of dropping them', () => {
    expect(() => importFile(file([{ line: '', wining: true }]))).toThrow(/unknown field "wining"/);
    expect(() => importFile(file([], { colour: 'red' }))).toThrow(/unknown field "colour"/);
    expect(() => importFile(file([{ line: '', updatedAt: 'yesterday' }]))).toThrow(/not a date/);
    const [rep] = importFile(file([{ line: '', updatedAt: '2026-11-27T12:00:00+02:00' }]));
    expect(rep.nodes.get(at('').key)!.updatedAt).toBe('2026-11-27T10:00:00.000Z');
  });

  it('merges two entries for one position when they agree', () => {
    const [rep] = importFile(
      file([
        { line: '432516', note: 'First order.', winning: true },
        { line: '432615', note: 'Second order.' },
      ]),
    );
    expect(rep.nodes.size).toBe(1);
    const node = rep.nodes.get(at('432516').key)!;
    expect(node.winning).toBe(true);
    expect(node.note).toBe('First order.\nSecond order.');
  });

  it('rejects two entries for one position that choose different moves', () => {
    expect(() =>
      importFile(
        file([
          { line: '432516', move: 4 },
          { line: '432615', move: 3 },
        ]),
      ),
    ).toThrow(ImportError);
  });

  it('rejects bad files with a clear message', () => {
    expect(() => importFile('not json')).toThrow(/not a JSON file/);
    expect(() => importFile('{"format":"other"}')).toThrow(/not a Connect 4 repertoire file/);
    expect(() =>
      importFile(JSON.stringify({ format: 'connect4-repertoire', version: 2, repertoires: [] })),
    ).toThrow(/version 2/);
    expect(() => importFile(file([{ line: '48' }]))).toThrow(/digits 1-7/);
    expect(() => importFile(file([{ line: '4444444' }]))).toThrow(/Illegal move/);
    expect(() => importFile(file([{ line: '4', move: 4 }]))).toThrow(/own turn/);
    expect(() => importFile(file([{ line: '', move: 8 }]))).toThrow(/column 1-7/);
    expect(() => importFile(file([{ line: '444444', move: 4 }]))).toThrow(/cannot be played/);
    expect(() => importFile(file([{ line: '', refuted: { '4': 'x' } }]))).toThrow(/opponent/);
    expect(() => importFile(file([{ line: '4', winning: true }]))).toThrow(/own turn/);
    expect(() => importFile(file([], { side: 'both' }))).toThrow(/side/);
  });
});

describe('memory storage', () => {
  it('saves nodes one by one and loads them back', async () => {
    const store = new MemoryStorage();
    const rep = sample();
    for (const node of rep.nodes.values()) await store.saveNode(rep.meta, node);
    expect((await store.listRepertoires()).map((m) => m.id)).toEqual([rep.meta.id]);
    const back = (await store.loadRepertoire(rep.meta.id))!;
    expect(back.nodes).toEqual(rep.nodes);
  });

  it('replaces a whole repertoire and deletes it', async () => {
    const store = new MemoryStorage();
    const rep = sample();
    await store.saveRepertoire(rep);
    const smaller = { meta: rep.meta, nodes: new Map([...rep.nodes].slice(0, 1)) };
    await store.saveRepertoire(smaller);
    expect((await store.loadRepertoire(rep.meta.id))!.nodes.size).toBe(1);
    await store.deleteRepertoire(rep.meta.id);
    expect(await store.loadRepertoire(rep.meta.id)).toBeNull();
  });
});
