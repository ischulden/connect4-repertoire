// The security rules, tested against the Firestore emulator.
// Run with `npm run test:rules` (needs Java; downloads the emulator the first time).

import { readFileSync } from 'node:fs';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, collection, serverTimestamp, setDoc, deleteDoc } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

let env: RulesTestEnvironment;

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-c4r',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  });
});
afterAll(() => env.cleanup());
beforeEach(() => env.clearFirestore());

const T1 = '2026-11-27T10:00:00.000Z';
const T2 = '2026-11-27T11:00:00.000Z';
const header = (extra: object = {}) => ({
  name: 'First player',
  side: 'first',
  createdAt: T1,
  updatedAt: T1,
  st: serverTimestamp(),
  ...extra,
});
const node = (updatedAt = T1, extra: object = {}) => ({
  line: '4',
  note: 'a note',
  updatedAt,
  u: Date.parse(updatedAt),
  st: serverTimestamp(),
  ...extra,
});
const KEY = '---1---';

const as = (uid: string) => env.authenticatedContext(uid).firestore();
const headerOf = (uid: string, db = as(uid)) => doc(db, 'users', uid, 'repertoires', 'rep1');
const nodeOf = (uid: string, db = as(uid), key = KEY) =>
  doc(db, 'users', uid, 'repertoires', 'rep1', 'nodes', key);

describe('who may read and write', () => {
  it('a user reads and writes their own repertoire', async () => {
    await assertSucceeds(setDoc(headerOf('alice'), header()));
    await assertSucceeds(setDoc(nodeOf('alice'), node()));
    await assertSucceeds(getDoc(headerOf('alice')));
    await assertSucceeds(getDoc(nodeOf('alice')));
    await assertSucceeds(getDocs(collection(as('alice'), 'users', 'alice', 'repertoires')));
    await assertSucceeds(getDocs(collection(as('alice'), 'users', 'alice', 'repertoires', 'rep1', 'nodes')));
  });

  it('another user can neither read nor write it', async () => {
    await setDoc(headerOf('alice'), header());
    await setDoc(nodeOf('alice'), node());
    const bob = as('bob');
    await assertFails(getDoc(headerOf('alice', bob)));
    await assertFails(getDoc(nodeOf('alice', bob)));
    await assertFails(getDocs(collection(bob, 'users', 'alice', 'repertoires')));
    await assertFails(getDocs(collection(bob, 'users', 'alice', 'repertoires', 'rep1', 'nodes')));
    await assertFails(setDoc(headerOf('alice', bob), header()));
    await assertFails(setDoc(nodeOf('alice', bob), node(T2)));
  });

  it('nobody signed in can read or write anything', async () => {
    await setDoc(nodeOf('alice'), node());
    const anon = env.unauthenticatedContext().firestore();
    await assertFails(getDoc(nodeOf('alice', anon)));
    await assertFails(setDoc(nodeOf('alice', anon), node(T2)));
    await assertFails(setDoc(headerOf('alice', anon), header()));
  });

  it('nothing outside users/{uid}/repertoires can be touched', async () => {
    const alice = as('alice');
    await assertFails(setDoc(doc(alice, 'users', 'alice'), { x: 1 }));
    await assertFails(setDoc(doc(alice, 'other', 'thing'), { x: 1 }));
    await assertFails(getDoc(doc(alice, 'users', 'alice')));
    await assertFails(setDoc(doc(alice, 'users', 'alice', 'private', 'x'), { x: 1 }));
  });
});

describe('the merge rule, enforced by the cloud', () => {
  it('a position is replaced only by a strictly newer version', async () => {
    await assertSucceeds(setDoc(nodeOf('alice'), node(T2)));
    await assertFails(setDoc(nodeOf('alice'), node(T1, { note: 'older' })));
    await assertFails(setDoc(nodeOf('alice'), node(T2, { note: 'same time' })));
    await assertSucceeds(
      setDoc(nodeOf('alice'), node('2026-11-27T11:00:00.001Z', { note: 'newer' })),
    );
    expect((await getDoc(nodeOf('alice'))).data()!.note).toBe('newer');
  });

  it('nothing can be deleted', async () => {
    await setDoc(headerOf('alice'), header());
    await setDoc(nodeOf('alice'), node());
    await assertFails(deleteDoc(nodeOf('alice')));
    await assertFails(deleteDoc(headerOf('alice')));
  });

  it('a version from a clock far in the future is refused', async () => {
    const future = new Date(Date.now() + 3 * 86_400_000).toISOString();
    await assertFails(setDoc(nodeOf('alice'), node(future)));
    const soon = new Date(Date.now() + 3_600_000).toISOString();
    await assertSucceeds(setDoc(nodeOf('alice'), node(soon)));
  });
});

describe('what a document may hold', () => {
  it('accepts every shape the app writes', async () => {
    const alice = as('alice');
    await assertSucceeds(setDoc(nodeOf('alice', alice, '------'), node(T1, { line: '', move: 4 })));
    await assertSucceeds(
      setDoc(nodeOf('alice', alice, '---12---'), node(T1, { line: '44', move: 4, winning: true, note: '' })),
    );
    await assertSucceeds(
      setDoc(
        nodeOf('alice'),
        node(T1, { replies: { '1': { note: 'Edge.', refuted: true }, '3': { note: 'Main.' } } }),
      ),
    );
  });

  it('refuses unknown fields, wrong types, a client-made server time and odd keys', async () => {
    const alice = as('alice');
    await assertFails(setDoc(nodeOf('alice'), node(T1, { extra: 1 })));
    await assertFails(setDoc(nodeOf('alice'), node(T1, { move: 8 })));
    await assertFails(setDoc(nodeOf('alice'), node(T1, { winning: 'yes' })));
    await assertFails(setDoc(nodeOf('alice'), node(T1, { note: 5 })));
    await assertFails(setDoc(nodeOf('alice'), node(T1, { line: '48' })));
    await assertFails(setDoc(nodeOf('alice'), node(T1, { updatedAt: 'yesterday' })));
    await assertFails(setDoc(nodeOf('alice'), node(T1, { u: 'now' })));
    await assertFails(setDoc(nodeOf('alice'), node(T1, { st: new Date(0) })));
    await assertFails(setDoc(nodeOf('alice'), { line: '4', note: '' }));
    await assertFails(setDoc(nodeOf('alice', alice, 'not-a-key'), node()));
    await assertFails(setDoc(nodeOf('alice'), node(T1, { note: 'x'.repeat(20_001) })));
  });

  it('checks the repertoire header and keeps its side', async () => {
    await assertFails(setDoc(headerOf('alice'), header({ side: 'both' })));
    await assertFails(setDoc(headerOf('alice'), header({ owner: 'bob' })));
    await assertFails(setDoc(headerOf('alice'), { name: 'x', side: 'first' }));
    await assertSucceeds(setDoc(headerOf('alice'), header()));
    await assertSucceeds(setDoc(headerOf('alice'), header({ name: 'Renamed', updatedAt: T2 })));
    await assertFails(setDoc(headerOf('alice'), header({ side: 'second' })));
  });
});
