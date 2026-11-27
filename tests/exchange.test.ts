import { describe, expect, it } from 'vitest';
import { Position, textToMoves } from '../src/game';
import { ImportError, exportFile, importFile } from '../src/exchange';
import {
  chosenMove,
  newRepertoire,
  replyRecord,
  setMove,
  setNote,
  setReply,
  setWinning,
  upgradeNode,
  type NodeRecord,
  type Repertoire,
} from '../src/model';
import { analyse } from '../src/progress';
import { MemoryStorage } from '../src/storage';

const at = (line: string) => Position.fromMoves(textToMoves(line));

const refute = (rep: Repertoire, pos: Position, c: number, why: string) =>
  setReply(rep, pos, c, { note: why, refuted: true });
const refutation = (rep: Repertoire, pos: Position, c: number) => {
  const r = replyRecord(rep, pos, c);
  return r.refuted ? r.note : null;
};

function sample() {
  const rep = newRepertoire('First player', 'first');
  setMove(rep, at(''), 3);
  setNote(rep, at(''), 'Centre.');
  refute(rep, at('4'), 0, 'Edge.');
  setNote(rep, at('4'), 'Only 4 holds.');
  setMove(rep, at('47'), 5);
  setWinning(rep, at('44'), true);
  return rep;
}

const fileOf = (version: number) => (nodes: unknown[], extra: object = {}) =>
  JSON.stringify({
    format: 'connect4-repertoire',
    version,
    repertoires: [{ name: 'X', side: 'first', nodes, ...extra }],
  });
const file = fileOf(2);
const fileV1 = fileOf(1);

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
    expect(out.version).toBe(2);
    for (const node of out.repertoires[0].nodes) expect(node).not.toHaveProperty('key');
  });

  it('accepts a hand-written file in any move order or mirror image', () => {
    const [rep] = importFile(
      file([
        { line: '', move: 4 },
        // Written from the right-hand side: 4, 5 answered by 6.
        { line: '45', move: 6, note: 'Mirror.' },
        { line: '4', replies: { '7': { note: 'Edge.', refuted: true } } },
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
      { line: '4', replies: { '7': { note: 'Edge.', refuted: true }, '3': { note: 'Main.' } } },
    ];
    const [rep] = importFile(file(nodes));
    const out = exportFile([rep]).repertoires[0].nodes;
    expect(out.find((n) => n.line === '43')).toMatchObject(nodes[0]);
    expect(out.find((n) => n.line === '4')).toMatchObject(nodes[1]);

    // The same holds for what is entered on the board.
    const mine = newRepertoire('X', 'first');
    setMove(mine, at(''), 3);
    setMove(mine, at('43'), 1);
    refute(mine, at('4'), 6, 'Edge.');
    const saved = exportFile([mine]).repertoires[0].nodes;
    expect(saved.find((n) => n.line === '43')!.move).toBe(2);
    expect(saved.find((n) => n.line === '4')!.replies).toEqual({
      '7': { note: 'Edge.', refuted: true },
    });
    // Refuting the mirror reply afterwards changes that entry, not adds a second.
    refute(mine, at('4'), 0, 'Still the edge.');
    expect(mine.nodes.get(at('4').key)!.replies).toEqual({
      '7': { note: 'Still the edge.', refuted: true },
    });
  });

  it('merges mirrored entries for one position onto the first one', () => {
    const [rep] = importFile(
      file([
        { line: '43', move: 2 },
        { line: '45', move: 6, note: 'Same move, seen from the other side.' },
        { line: '432', replies: { '1': { note: 'a' } } },
        { line: '456', replies: { '7': { note: 'b', refuted: true }, '1': { note: 'c' } } },
      ]),
    );
    expect(rep.nodes.get(at('43').key)).toMatchObject({ line: '43', move: 2 });
    expect(rep.nodes.get(at('432').key)!.replies).toEqual({
      '1': { note: 'a\nb', refuted: true },
      '7': { note: 'c' },
    });
    expect(() =>
      importFile(
        file([
          { line: '43', move: 2 },
          { line: '45', move: 2 },
        ]),
      ),
    ).toThrow(ImportError);
  });

  it('does not invent an easy win when merging entries', () => {
    const merged = (a: object, b: object) =>
      importFile(file([{ line: '432516', ...a }, { line: '432615', ...b }]));
    expect(() => merged({ winning: true }, { move: 4 })).toThrow(/disagree/);
    expect(() => merged({ move: 4, winning: true }, { move: 4 })).toThrow(/disagree/);
    // Agreeing entries, and an entry with only a note, merge.
    const [same] = merged({ move: 4, winning: true }, { move: 4, winning: true, note: 'n' });
    expect(same.nodes.get(at('432516').key)).toMatchObject({ move: 4, winning: true, note: 'n' });
    const [noted] = merged({ note: 'n' }, { move: 4, winning: true });
    expect(noted.nodes.get(at('432516').key)).toMatchObject({ move: 4, winning: true, note: 'n' });
  });

  it('round-trips every kind of reply', () => {
    const nodes = [
      {
        line: '432',
        replies: { '1': { note: '', refuted: true }, '2': { note: 'Only a note.' } },
      },
    ];
    const [rep] = importFile(file([{ line: '', move: 4 }, ...nodes]));
    expect(exportFile([rep]).repertoires[0].nodes.find((n) => n.line === '432')).toMatchObject(
      nodes[0],
    );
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
      importFile(JSON.stringify({ format: 'connect4-repertoire', version: 3, repertoires: [] })),
    ).toThrow(/version 3/);
    expect(() => importFile(file([{ line: '48' }]))).toThrow(/digits 1-7/);
    expect(() => importFile(file([{ line: '4444444' }]))).toThrow(/Illegal move/);
    expect(() => importFile(file([{ line: '4', move: 4 }]))).toThrow(/own turn/);
    expect(() => importFile(file([{ line: '', move: 8 }]))).toThrow(/column 1-7/);
    expect(() => importFile(file([{ line: '444444', move: 4 }]))).toThrow(/cannot be played/);
    expect(() => importFile(file([{ line: '', replies: { '4': { note: 'x' } } }]))).toThrow(
      /opponent/,
    );
    expect(() => importFile(file([{ line: '4', replies: { '4': 'x' } }]))).toThrow(/object/);
    expect(() => importFile(file([{ line: '4', replies: { '4': { text: 'x' } } }]))).toThrow(
      /unknown field "text"/,
    );
    expect(() => importFile(file([{ line: '4', replies: { '8': { note: 'x' } } }]))).toThrow(
      /column 1-7/,
    );
    // The old field name is not accepted in a new file, and the other way round.
    expect(() => importFile(file([{ line: '4', refuted: { '4': 'x' } }]))).toThrow(/unknown field/);
    expect(() => importFile(fileV1([{ line: '4', replies: {} }]))).toThrow(/unknown field/);
    expect(() => importFile(file([{ line: '4', winning: true }]))).toThrow(/own turn/);
    expect(() => importFile(file([], { side: 'both' }))).toThrow(/side/);
  });
});

describe('data from version 1', () => {
  it('imports a version 1 file', () => {
    const [rep] = importFile(
      fileV1([
        { line: '', move: 4, note: 'Centre.' },
        { line: '4', note: 'Only 4 holds.', refuted: { '1': 'Edge.', '2': '' } },
        // Version 1 could store a move under a winning mark; it was not shown.
        { line: '44', move: 4, winning: true, note: 'Wins.' },
      ]),
    );
    expect(chosenMove(rep, at(''))).toBe(3);
    expect(rep.nodes.get(at('4').key)!.replies).toEqual({
      '1': { note: 'Edge.', refuted: true },
      '2': { note: '', refuted: true },
    });
    expect(rep.nodes.get(at('4').key)).not.toHaveProperty('refuted');
    expect(refutation(rep, at('4'), 6)).toBe('Edge.');
    const a = analyse(rep);
    expect(a.info.get(at('44').key)).toMatchObject({ state: 'winning', done: true });
    // 4 3 and 4 4 are the replies left; 4 4 is won.
    expect(a.open.map((n) => n.path)).toEqual([[3, 2]]);

    // Exported again, it is a version 2 file with the same content.
    const out = exportFile([rep]);
    expect(out.version).toBe(2);
    const [again] = importFile(JSON.stringify(out));
    expect(again.nodes).toEqual(rep.nodes);
  });

  it('upgrades nodes saved on the device by version 1', () => {
    const old = {
      key: at('4').key,
      line: '4',
      note: 'Only 4 holds.',
      refuted: { '1': 'Edge.', '2': '' },
      updatedAt: '2026-11-27T10:00:00.000Z',
    };
    const node = upgradeNode(old);
    expect(node).toEqual({
      key: old.key,
      line: '4',
      note: 'Only 4 holds.',
      replies: { '1': { note: 'Edge.', refuted: true }, '2': { note: '', refuted: true } },
      updatedAt: old.updatedAt,
    });
    // Editing it afterwards works on the new shape only.
    const rep: Repertoire = { ...newRepertoire('X', 'first'), nodes: new Map([[node.key, node]]) };
    setReply(rep, at('4'), 0, { refuted: false });
    const edited = rep.nodes.get(node.key)!;
    expect(edited).not.toHaveProperty('refuted');
    expect(edited.replies).toEqual({
      '1': { note: 'Edge.' },
      '2': { note: '', refuted: true },
    });
    // A node already in the new shape is left alone.
    expect(upgradeNode(node)).toBe(node);
    const plain: NodeRecord = { key: 'x', line: '', note: '', move: 4, updatedAt: '' };
    expect(upgradeNode(plain)).toBe(plain);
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
