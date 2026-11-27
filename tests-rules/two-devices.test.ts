// End to end against the Firebase emulators: the real Firestore code
// (src/sync/firebase.ts), the real security rules, the real sync engine, and
// two "devices" signed in to the same account, plus a second account.
// Run with `npm run test:rules`.

import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app';
import { GoogleAuthProvider, connectAuthEmulator, getAuth, signInWithCredential } from 'firebase/auth';
import { connectFirestoreEmulator, getFirestore } from 'firebase/firestore/lite';
import { afterAll, describe, expect, it } from 'vitest';
import { Position, textToMoves } from '../src/game';
import {
  chosenMove,
  newRepertoire,
  replyRecord,
  setMove,
  setNote,
  setReply,
  setWinning,
  stampAfter,
  type NodeRecord,
  type Repertoire,
} from '../src/model';
import { MemoryStorage } from '../src/storage';
import { SyncEngine } from '../src/sync/engine';
import { FirestoreRemote } from '../src/sync/firebase';
import { MemorySyncState } from '../src/sync/state';

const at = (line: string) => Position.fromMoves(textToMoves(line));
const apps: FirebaseApp[] = [];
const run = Date.now().toString(36);

/** A device: its own Firebase app instance, storage and sync memory. */
async function device(account: string) {
  const app = initializeApp({ apiKey: 'demo', projectId: 'demo-c4r' }, `device-${apps.length}`);
  apps.push(app);
  const auth = getAuth(app);
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  const db = getFirestore(app);
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  const token = JSON.stringify({ sub: `${account}-${run}`, email: `${account}@example.com`, email_verified: true });
  const { user } = await signInWithCredential(auth, GoogleAuthProvider.credential(token));

  const storage = new MemoryStorage();
  const state = new MemorySyncState();
  const rep: Repertoire = newRepertoire('First player', 'first');
  const remote = new FirestoreRemote(db, user.uid);
  const engine = new SyncEngine(remote, state, storage, { onChange() {} });
  return {
    uid: user.uid,
    db,
    rep,
    state,
    remote,
    edit: async (change: (r: Repertoire) => NodeRecord) => storage.saveNode(rep.meta, change(rep)),
    signIn: async () => {
      await storage.saveRepertoire(rep);
      return engine.link(rep, user.uid);
    },
    sync: () => engine.sync(rep),
    node: (line: string) => rep.nodes.get(at(line).key),
  };
}

const content = (rep: Repertoire) =>
  [...rep.nodes.values()]
    .map(({ key, updatedAt: _t, ...rest }) => [key, rest] as const)
    .sort(([a], [b]) => a.localeCompare(b));

afterAll(() => Promise.all(apps.map((a) => deleteApp(a))));

describe('two devices and the real cloud code', () => {
  it('first device uploads, second downloads, edits travel, conflicts are set aside', async () => {
    const pc = await device('alice');
    const phone = await device('alice');
    expect(phone.uid).toBe(pc.uid);

    await pc.edit((r) => setMove(r, at(''), 3));
    await pc.edit((r) => setNote(r, at(''), 'Centre.'));
    await pc.edit((r) => setReply(r, at('4'), 0, { note: 'Edge.', refuted: true }));
    await pc.edit((r) => setMove(r, at('44'), 3));
    await pc.edit((r) => setWinning(r, at('44'), true));
    expect(await pc.signIn()).toEqual({ how: 'uploaded' });
    expect(await pc.sync()).toEqual({ pulled: 0, pushed: 3, conflicts: 0 });

    // The phone has its own note on the start position, written later.
    await phone.edit((r) => setNote(r, at(''), 'Phone note.'));
    phone.node('')!.updatedAt = stampAfter(pc.node('')!.updatedAt);
    expect(await phone.signIn()).toEqual({ how: 'merged' });
    expect(phone.rep.meta.id).toBe(pc.rep.meta.id);
    expect(await phone.sync()).toEqual({ pulled: 2, pushed: 1, conflicts: 1 });
    expect(replyRecord(phone.rep, at('4'), 0)).toEqual({ note: 'Edge.', refuted: true });
    expect(phone.node('44')).toMatchObject({ move: 4, winning: true });
    const [lost] = await phone.state.listConflicts(phone.rep.meta.id);
    expect([lost.from, lost.lost.note, lost.lost.move]).toEqual(['cloud', 'Centre.', 4]);

    expect(await pc.sync()).toMatchObject({ pulled: 1, pushed: 0 });
    expect(content(pc.rep)).toEqual(content(phone.rep));

    // Steady state, both ways, with a cleared field.
    await pc.edit((r) => setReply(r, at('4'), 0, { note: '', refuted: false }));
    await phone.edit((r) => setMove(r, at('43'), 3));
    await pc.sync();
    await phone.sync();
    await pc.sync();
    expect(pc.node('4')!.replies).toBeUndefined();
    expect(phone.node('4')!.replies).toBeUndefined();
    expect(chosenMove(pc.rep, at('43'))).toBe(3);
    expect(content(pc.rep)).toEqual(content(phone.rep));

    // Same position edited on both: the later one wins on both devices.
    await pc.edit((r) => setNote(r, at('43'), 'PC, earlier.'));
    await phone.edit((r) => setNote(r, at('43'), 'Phone, later.'));
    phone.node('43')!.updatedAt = stampAfter(pc.node('43')!.updatedAt);
    await phone.sync();
    const report = await pc.sync();
    expect(report).toMatchObject({ pushed: 0, conflicts: 1 });
    expect(pc.node('43')!.note).toBe('Phone, later.');
    const mine = await pc.state.listConflicts(pc.rep.meta.id);
    expect(mine.map((c) => [c.from, c.lost.note])).toEqual([['device', 'PC, earlier.']]);
    expect(content(pc.rep)).toEqual(content(phone.rep));
  });

  it('the cloud itself refuses an older version (the rules, not only the app)', async () => {
    const pc = await device('carol');
    await pc.edit((r) => setNote(r, at(''), 'new'));
    await pc.signIn();
    await pc.sync();
    const held = pc.node('')!.updatedAt;
    const stale = { ...pc.node('')!, note: 'stale', updatedAt: '2020-01-01T00:00:00.000Z' };
    // Without knowing what the cloud holds: left alone.
    expect(await pc.remote.pushNodes(pc.rep.meta.id, [{ node: stale, base: null }])).toEqual({
      changed: [stale.key],
      refused: [],
    });
    // Claiming to know it, with an older version: the rules refuse. In a batch
    // with a good one, the good one still goes through.
    const good = { ...setNote(pc.rep, at('4'), 'fine') };
    expect(
      await pc.remote.pushNodes(pc.rep.meta.id, [
        { node: stale, base: held },
        { node: good, base: null },
      ]),
    ).toEqual({ changed: [], refused: [stale.key] });
    expect((await pc.remote.getNode(pc.rep.meta.id, stale.key))!.note).toBe('new');
    expect((await pc.remote.getNode(pc.rep.meta.id, good.key))!.note).toBe('fine');
    // A note longer than the rules allow is refused, alone.
    const long = { ...setNote(pc.rep, at('44'), 'x'.repeat(20_001)) };
    expect(await pc.remote.pushNodes(pc.rep.meta.id, [{ node: long, base: null }])).toEqual({
      changed: [],
      refused: [long.key],
    });
  });

  it('another account sees none of it and cannot write into it', async () => {
    const alice = await device('dave');
    await alice.edit((r) => setNote(r, at(''), 'private'));
    await alice.signIn();
    await alice.sync();

    const mallory = await device('mallory');
    expect(await mallory.remote.listRepertoires()).toEqual([]);
    // Mallory's connection, pointed at Alice's data.
    const intruder = new FirestoreRemote(mallory.db, alice.uid);
    await expect(intruder.listRepertoires()).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(intruder.pullNodes(alice.rep.meta.id, null)).rejects.toMatchObject({
      code: 'permission-denied',
    });
    const forged = { ...alice.node('')!, note: 'forged', updatedAt: stampAfter(alice.node('')!.updatedAt) };
    // The write is refused (the read inside it is already denied).
    expect(
      await intruder.pushNodes(alice.rep.meta.id, [{ node: forged, base: alice.node('')!.updatedAt }]),
    ).toEqual({ changed: [], refused: [forged.key] });
    expect((await alice.remote.getNode(alice.rep.meta.id, forged.key))!.note).toBe('private');
  });

  it('reads only what changed after the first sync, and pages through a large repertoire', async () => {
    const pc = await device('erin');
    // 600 positions: more than two upload batches.
    let count = 0;
    const walk = (line: string, depth: number) => {
      if (depth === 0 || count >= 600) return;
      for (const c of '1234567') {
        if (count >= 600) return;
        const pos = at(line + c);
        if (pos.isOver) continue;
        if (!pc.rep.nodes.has(pos.key)) {
          setNote(pc.rep, pos, `note ${line + c}`);
          count++;
        }
        walk(line + c, depth - 1);
      }
    };
    walk('', 4);
    expect(pc.rep.nodes.size).toBe(600);
    await pc.signIn();
    expect(await pc.sync()).toEqual({ pulled: 0, pushed: 600, conflicts: 0 });

    const phone = await device('erin');
    await phone.signIn();
    expect(await phone.sync()).toEqual({ pulled: 600, pushed: 0, conflicts: 0 });
    expect(content(phone.rep)).toEqual(content(pc.rep));

    await pc.edit((r) => setNote(r, at('4'), 'changed'));
    await pc.sync();
    const next = await phone.sync();
    // Brought in again within the overlap window, but only one differs.
    expect(next.pushed).toBe(0);
    expect(phone.node('4')!.note).toBe('changed');
  });
});
