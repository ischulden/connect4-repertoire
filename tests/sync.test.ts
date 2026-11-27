import { beforeEach, describe, expect, it } from 'vitest';
import { exportFile, importFile } from '../src/exchange';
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
import { analyse } from '../src/progress';
import { MemoryStorage } from '../src/storage';
import { SyncEngine } from '../src/sync/engine';
import { decide, losesWork, sameContent } from '../src/sync/merge';
import { replaceContents } from '../src/sync/replace';
import { MemorySyncState } from '../src/sync/state';
import { OfflineError } from '../src/sync/types';
import { FakeCloud } from './fake-remote';

const at = (line: string) => Position.fromMoves(textToMoves(line));

const node = (line: string, updatedAt: string, extra: Partial<NodeRecord> = {}): NodeRecord => ({
  key: at(line).key,
  line,
  note: '',
  updatedAt,
  ...extra,
});
const T1 = '2026-11-27T10:00:00.000Z';
const T2 = '2026-11-27T11:00:00.000Z';
const T3 = '2026-11-27T12:00:00.000Z';

describe('merge rule', () => {
  it('the later version of a position wins, whole', () => {
    const older = node('4', T1, { note: 'old', replies: { '1': { note: 'x', refuted: true } } });
    const newer = node('4', T2, { note: 'new' });
    expect(decide(older, newer)).toBe('take-remote');
    expect(decide(newer, older)).toBe('keep-local');
    expect(decide(undefined, older)).toBe('take-remote');
    expect(decide(older, { ...older })).toBe('same');
  });

  it('a cleared node is a change like any other, so a deletion wins when it is later', () => {
    const written = node('', T1, { move: 4, note: 'Centre.' });
    const cleared = node('', T2);
    expect(decide(written, cleared)).toBe('take-remote');
    expect(decide(cleared, written)).toBe('keep-local');
  });

  it('two different versions with the same time resolve the same way on both devices', () => {
    const a = node('4', T1, { note: 'a' });
    const b = node('4', T1, { note: 'b' });
    const onA = decide(a, b);
    const onB = decide(b, a);
    expect([onA, onB].sort()).toEqual(['keep-local', 'take-remote']);
  });

  it('compares content, not times', () => {
    expect(sameContent(node('4', T1, { note: 'x' }), node('4', T2, { note: 'x' }))).toBe(true);
    expect(sameContent(node('4', T1, { note: 'x' }), node('4', T1, { note: 'y' }))).toBe(false);
    expect(
      sameContent(
        node('4', T1, { replies: { '1': { note: 'a' }, '2': { note: 'b', refuted: true } } }),
        node('4', T1, { replies: { '2': { note: 'b', refuted: true }, '1': { note: 'a' } } }),
      ),
    ).toBe(true);
  });

  it('knows when dropping the losing version loses work', () => {
    const mine = node('4', T2, { note: 'mine' });
    const theirs = node('4', T3, { note: 'theirs' });
    // I changed it (my version is not the one last seen in both places) and theirs is newer.
    expect(losesWork(theirs, mine, T1)).toBe(true);
    // Theirs was made from the version I have: an ordinary update.
    expect(losesWork(theirs, mine, T2)).toBe(false);
    // The loser is empty, or says the same thing.
    expect(losesWork(theirs, node('4', T2), T1)).toBe(false);
    expect(losesWork(theirs, { ...theirs, updatedAt: T2 }, T1)).toBe(false);
    // Never synced before: any two different versions are a conflict.
    expect(losesWork(theirs, mine, null)).toBe(true);
  });

  it('stamps an edit later than the version it changes, even with a slow clock', () => {
    expect(stampAfter(undefined, new Date(T2))).toBe(T2);
    expect(stampAfter(T1, new Date(T2))).toBe(T2);
    expect(stampAfter(T3, new Date(T2))).toBe('2026-11-27T12:00:00.001Z');
    expect(stampAfter(T2, new Date(T2))).toBe('2026-11-27T11:00:00.001Z');
    const rep = newRepertoire('X', 'first');
    rep.nodes.set(at('').key, node('', '2999-01-01T00:00:00.000Z', { note: 'from the future' }));
    setNote(rep, at(''), 'edited');
    expect(rep.nodes.get(at('').key)!.updatedAt).toBe('2999-01-01T00:00:00.001Z');
  });
});

/** One device: its own storage, sync memory and connection to the shared cloud. */
class Device {
  storage = new MemoryStorage();
  state = new MemorySyncState();
  rep: Repertoire;
  engine: SyncEngine;
  changes = 0;
  activeId: string;

  constructor(
    cloud: FakeCloud,
    public uid = 'user-1',
  ) {
    this.rep = newRepertoire('First player', 'first');
    this.activeId = this.rep.meta.id;
    this.engine = new SyncEngine(cloud.connect(), this.state, this.storage, {
      onChange: () => this.changes++,
      onRekey: (_old, id) => (this.activeId = id),
    });
  }

  /** An edit, saved on the device as the app does. */
  async edit(change: (rep: Repertoire) => NodeRecord): Promise<void> {
    await this.storage.saveNode(this.rep.meta, change(this.rep));
  }

  async signIn() {
    await this.storage.saveRepertoire(this.rep);
    return this.engine.link(this.rep, this.uid);
  }

  sync() {
    return this.engine.sync(this.rep);
  }

  /** What a reload of the app would show. */
  async reloaded(): Promise<Repertoire> {
    return (await this.storage.loadRepertoire(this.activeId))!;
  }

  node(line: string) {
    return this.rep.nodes.get(at(line).key);
  }
}

const content = (rep: Repertoire) =>
  [...rep.nodes.values()]
    .map(({ key, updatedAt: _t, ...rest }) => [key, rest] as const)
    .sort(([a], [b]) => a.localeCompare(b));

describe('sync between two devices', () => {
  let cloud: FakeCloud;
  let pc: Device;
  let phone: Device;

  beforeEach(() => {
    cloud = new FakeCloud();
    pc = new Device(cloud);
    phone = new Device(cloud);
  });

  it('first device: uploads its repertoire', async () => {
    await pc.edit((r) => setMove(r, at(''), 3));
    await pc.edit((r) => setNote(r, at(''), 'Centre.'));
    expect(await pc.signIn()).toEqual({ how: 'uploaded' });
    expect(await pc.sync()).toEqual({ pulled: 0, pushed: 1, conflicts: 0 });
    expect(cloud.metas.has(pc.rep.meta.id)).toBe(true);
    expect(await pc.engine.pending(pc.rep)).toEqual([]);
    // Nothing to do the second time.
    expect(await pc.sync()).toEqual({ pulled: 0, pushed: 0, conflicts: 0 });
  });

  it('second device with nothing of its own: takes the cloud repertoire, and its identity', async () => {
    await pc.edit((r) => setMove(r, at(''), 3));
    await pc.signIn();
    await pc.sync();

    const ownId = phone.rep.meta.id;
    expect(await phone.signIn()).toEqual({ how: 'downloaded' });
    expect(phone.rep.meta.id).toBe(pc.rep.meta.id);
    expect(phone.activeId).toBe(pc.rep.meta.id);
    expect(await phone.sync()).toEqual({ pulled: 1, pushed: 0, conflicts: 0 });
    expect(chosenMove(phone.rep, at(''))).toBe(3);
    // The device copy is what a reload shows, and the old empty repertoire is gone.
    expect(content(await phone.reloaded())).toEqual(content(pc.rep));
    expect(await phone.storage.loadRepertoire(ownId)).toBeNull();
    expect(cloud.metas.size).toBe(1);
  });

  it('first sign-in with data on both sides: merged position by position, nothing dropped silently', async () => {
    // PC: the centre opening with a note, reply 1 refuted.
    await pc.edit((r) => setMove(r, at(''), 3));
    await pc.edit((r) => setNote(r, at(''), 'PC: centre.'));
    await pc.edit((r) => setReply(r, at('4'), 0, { note: 'Edge.', refuted: true }));
    await pc.signIn();
    await pc.sync();

    // Phone, never synced: the same first move with another note, and other positions.
    await phone.edit((r) => setMove(r, at(''), 3));
    await phone.edit((r) => setNote(r, at(''), 'Phone: centre!'));
    await phone.edit((r) => setWinning(r, at('44'), true));
    // The phone's note was written after the PC's.
    phone.node('')!.updatedAt = stampAfter(pc.node('')!.updatedAt, new Date(0));
    const phoneStart = { ...phone.node('')! };

    expect(await phone.signIn()).toEqual({ how: 'merged' });
    const report = await phone.sync();
    // The phone edited the start position last, so its version is kept; the PC's is set aside.
    expect(report).toEqual({ pulled: 1, pushed: 2, conflicts: 1 });
    expect(phone.node('')).toEqual(phoneStart);
    expect(replyRecord(phone.rep, at('4'), 0)).toEqual({ note: 'Edge.', refuted: true });
    expect(phone.node('44')!.winning).toBe(true);
    const conflicts = await phone.state.listConflicts(phone.rep.meta.id);
    expect(conflicts.map((c) => [c.from, c.lost.note])).toEqual([['cloud', 'PC: centre.']]);

    // The PC then gets the merged result: both devices are the same.
    expect(await pc.sync()).toEqual({ pulled: 2, pushed: 0, conflicts: 0 });
    expect(content(pc.rep)).toEqual(content(phone.rep));
    expect(content(await pc.reloaded())).toEqual(content(await phone.reloaded()));
    expect(analyse(pc.rep)).toEqual(analyse(phone.rep));
  });

  it('first sign-in where the cloud version is newer: the device version is set aside, not lost', async () => {
    await phone.edit((r) => setNote(r, at(''), 'Phone, written first.'));
    await pc.edit((r) => setNote(r, at(''), 'PC, written later.'));
    phone.node('')!.updatedAt = T1;
    pc.node('')!.updatedAt = T2;
    await pc.signIn();
    await pc.sync();
    await phone.signIn();
    expect(await phone.sync()).toEqual({ pulled: 1, pushed: 0, conflicts: 1 });
    expect(phone.node('')!.note).toBe('PC, written later.');
    const [lost] = await phone.state.listConflicts(phone.rep.meta.id);
    expect([lost.from, lost.lost.note]).toEqual(['device', 'Phone, written first.']);
  });

  async function bothSignedIn() {
    await pc.edit((r) => setMove(r, at(''), 3));
    await pc.signIn();
    await pc.sync();
    await phone.signIn();
    await phone.sync();
  }

  it('edits on different positions travel both ways', async () => {
    await bothSignedIn();
    await pc.edit((r) => setReply(r, at('4'), 0, { note: 'Edge.', refuted: true }));
    await phone.edit((r) => setMove(r, at('43'), 3));
    await pc.sync();
    expect(await phone.sync()).toEqual({ pulled: 1, pushed: 1, conflicts: 0 });
    expect(await pc.sync()).toEqual({ pulled: 1, pushed: 0, conflicts: 0 });
    expect(content(pc.rep)).toEqual(content(phone.rep));
    expect((await pc.state.listConflicts(pc.rep.meta.id)).length).toBe(0);
  });

  it('an ordinary edit of a synced position is not a conflict', async () => {
    await bothSignedIn();
    await pc.edit((r) => setNote(r, at(''), 'v2'));
    await pc.sync();
    expect(await phone.sync()).toEqual({ pulled: 1, pushed: 0, conflicts: 0 });
    await phone.edit((r) => setNote(r, at(''), 'v3'));
    expect(await phone.sync()).toEqual({ pulled: 0, pushed: 1, conflicts: 0 });
    // Several edits before a sync, and a sync that re-reads what it just wrote.
    await phone.edit((r) => setNote(r, at(''), 'v4'));
    await phone.edit((r) => setNote(r, at(''), 'v5'));
    expect(await phone.sync()).toEqual({ pulled: 0, pushed: 1, conflicts: 0 });
    expect(await pc.sync()).toEqual({ pulled: 1, pushed: 0, conflicts: 0 });
    expect(pc.node('')!.note).toBe('v5');
    expect(await pc.state.listConflicts(pc.rep.meta.id)).toEqual([]);
    expect(await phone.state.listConflicts(phone.rep.meta.id)).toEqual([]);
  });

  it('the same position edited on both while apart: the later edit wins, the other is set aside', async () => {
    await bothSignedIn();
    cloud.online = false;
    await phone.edit((r) => setNote(r, at(''), 'Phone on the train.'));
    await expect(phone.sync()).rejects.toBeInstanceOf(OfflineError);
    expect((await phone.engine.pending(phone.rep)).length).toBe(1);
    cloud.online = true;

    await pc.edit((r) => setNote(r, at(''), 'PC, later.'));
    pc.node('')!.updatedAt = stampAfter(phone.node('')!.updatedAt, new Date(0));
    await pc.sync();

    // The phone comes back: its edit is older than the PC's.
    expect(await phone.sync()).toEqual({ pulled: 1, pushed: 0, conflicts: 1 });
    expect(phone.node('')!.note).toBe('PC, later.');
    const [lost] = await phone.state.listConflicts(phone.rep.meta.id);
    expect([lost.from, lost.lost.note]).toEqual(['device', 'Phone on the train.']);
    expect(await phone.engine.pending(phone.rep)).toEqual([]);
    // A repeat does not record it twice.
    await phone.sync();
    expect((await phone.state.listConflicts(phone.rep.meta.id)).length).toBe(1);
  });

  it('the offline edit is the later one: it wins everywhere, and the other is set aside there', async () => {
    await bothSignedIn();
    await pc.edit((r) => setNote(r, at(''), 'PC, earlier.'));
    await pc.sync();
    await phone.edit((r) => setNote(r, at(''), 'Phone, later.'));
    phone.node('')!.updatedAt = stampAfter(pc.node('')!.updatedAt, new Date(0));
    expect(await phone.sync()).toEqual({ pulled: 0, pushed: 1, conflicts: 1 });
    expect(phone.node('')!.note).toBe('Phone, later.');
    const [lost] = await phone.state.listConflicts(phone.rep.meta.id);
    expect([lost.from, lost.lost.note]).toEqual(['cloud', 'PC, earlier.']);
    expect(await pc.sync()).toEqual({ pulled: 1, pushed: 0, conflicts: 0 });
    expect(pc.node('')!.note).toBe('Phone, later.');
  });

  it('the cloud refuses an older version even when a device did not look first', async () => {
    await bothSignedIn();
    await pc.edit((r) => setNote(r, at(''), 'PC.'));
    await pc.sync();
    const held = pc.node('')!.updatedAt;
    const remote = cloud.connect();
    const stale = { ...phone.node('')!, note: 'stale', updatedAt: T1 };
    // Not knowing what the cloud holds: left alone, to be fetched and merged.
    expect(await remote.pushNodes(phone.rep.meta.id, [{ node: stale, base: null }])).toEqual({
      changed: [stale.key],
      refused: [],
    });
    // Claiming to know it, with an older version: the rules refuse.
    expect(await remote.pushNodes(phone.rep.meta.id, [{ node: stale, base: held }])).toEqual({
      changed: [],
      refused: [stale.key],
    });
    expect(cloud.nodes.get(pc.rep.meta.id)!.get(stale.key)!.node.note).toBe('PC.');
  });

  it('an upload never overwrites a change made elsewhere since the last look', async () => {
    await bothSignedIn();
    // The phone looks at the cloud; then, before it uploads, the PC uploads a change.
    await phone.edit((r) => setNote(r, at(''), 'Phone.'));
    phone.node('')!.updatedAt = new Date(Date.now() + 60_000).toISOString(); // a minute later
    cloud.duringPush = async () => {
      await pc.edit((r) => setNote(r, at(''), 'PC, slipped in between.'));
      cloud.duringPush = null;
      await pc.sync();
    };
    const report = await phone.sync();
    // The phone's version is the later one and wins, but the PC's is set aside, not lost.
    expect(report).toMatchObject({ pushed: 1, conflicts: 1 });
    expect(phone.node('')!.note).toBe('Phone.');
    const lost = await phone.state.listConflicts(phone.rep.meta.id);
    expect(lost.map((c) => [c.from, c.lost.note])).toEqual([['cloud', 'PC, slipped in between.']]);
    await pc.sync();
    expect(pc.node('')!.note).toBe('Phone.');
  });

  it('clearing a position travels like any other edit', async () => {
    await bothSignedIn();
    await pc.edit((r) => setReply(r, at('4'), 0, { note: 'Edge.', refuted: true }));
    await pc.sync();
    await phone.sync();
    expect(replyRecord(phone.rep, at('4'), 0).refuted).toBe(true);
    await phone.edit((r) => setReply(r, at('4'), 0, { note: '', refuted: false }));
    await phone.edit((r) => setMove(r, at(''), null));
    await phone.sync();
    await pc.sync();
    expect(pc.node('4')!.replies).toBeUndefined();
    expect(chosenMove(pc.rep, at(''))).toBeNull();
    expect(content(pc.rep)).toEqual(content(phone.rep));
  });

  it('an edit made while a sync is running is kept and goes out with the next one', async () => {
    await bothSignedIn();
    await phone.edit((r) => setNote(r, at(''), 'first'));
    cloud.duringPush = () => phone.edit((r) => setNote(r, at(''), 'second, typed during the sync'));
    expect((await phone.sync()).pushed).toBe(1);
    expect(cloud.nodes.get(phone.rep.meta.id)!.get(at('').key)!.node.note).toBe('first');
    expect(phone.node('')!.note).toBe('second, typed during the sync');
    expect((await phone.engine.pending(phone.rep)).length).toBe(1);
    await phone.sync();
    await pc.sync();
    expect(pc.node('')!.note).toBe('second, typed during the sync');
  });

  it('survives losing the sync memory: compares everything again, loses nothing', async () => {
    await bothSignedIn();
    await pc.edit((r) => setNote(r, at(''), 'PC.'));
    await pc.sync();
    await phone.edit((r) => setWinning(r, at('44'), true));
    // The phone's sync memory is wiped (site data partly cleared).
    phone.state = new MemorySyncState();
    phone.engine = new SyncEngine(cloud.connect(), phone.state, phone.storage, { onChange() {} });
    expect(await phone.engine.link(phone.rep, phone.uid)).toEqual({ how: 'merged' });
    const report = await phone.sync();
    // Without its memory the phone cannot tell an ordinary update from a
    // conflict, so it errs on the side of keeping: the replaced version is set aside.
    expect(report.conflicts).toBe(1);
    expect(phone.node('')!.note).toBe('PC.');
    await pc.sync();
    expect(pc.node('44')!.winning).toBe(true);
    expect(content(pc.rep)).toEqual(content(phone.rep));
  });

  it('a different account on the same device starts a fresh pairing and uploads everything', async () => {
    await pc.edit((r) => setMove(r, at(''), 3));
    await pc.signIn();
    await pc.sync();
    const other = new FakeCloud();
    pc.engine = new SyncEngine(other.connect(), pc.state, pc.storage, { onChange() {} });
    expect(await pc.engine.link(pc.rep, 'user-2')).toEqual({ how: 'uploaded' });
    expect(await pc.sync()).toEqual({ pulled: 0, pushed: 1, conflicts: 0 });
    expect(other.nodes.get(pc.rep.meta.id)!.size).toBe(1);
  });

  it('if the cloud copy is gone, the device uploads everything again', async () => {
    await bothSignedIn();
    await pc.edit((r) => setNote(r, at('43'), 'still here'));
    await pc.sync();
    expect(await pc.engine.link(pc.rep, pc.uid)).toEqual({ how: 'already' });
    // The data in the cloud is deleted behind the app's back.
    cloud.metas.clear();
    cloud.nodes.clear();
    expect(await pc.engine.link(pc.rep, pc.uid)).toEqual({ how: 'uploaded' });
    expect((await pc.sync()).pushed).toBe(pc.rep.nodes.size);
    expect(cloud.nodes.get(pc.rep.meta.id)!.size).toBe(pc.rep.nodes.size);
    expect(pc.node('43')!.note).toBe('still here');
  });

  it('a steady-state sync reads only what changed', async () => {
    await bothSignedIn();
    for (const line of ['4', '43', '44', '45', '434', '444']) {
      await pc.edit((r) => setNote(r, at(line), `note ${line}`));
    }
    await pc.sync();
    await phone.sync();
    await pc.sync(); // a device reads back its own upload once
    cloud.reads = 0;
    cloud.writes = 0;
    await pc.edit((r) => setNote(r, at('43'), 'changed'));
    await pc.sync();
    await phone.sync();
    expect(cloud.writes).toBe(1);
    // Each sync re-reads a short overlap, never the whole repertoire (7 positions, twice).
    expect(cloud.reads).toBeLessThan(7);
  });

  it('importing a file replaces the contents everywhere, including what the file lacks', async () => {
    await bothSignedIn();
    await pc.edit((r) => setNote(r, at('43'), 'Will be gone after the import.'));
    await pc.sync();
    await phone.sync();
    expect(phone.node('43')!.note).toBe('Will be gone after the import.');

    // The phone imports a backup that knows only the start position.
    const backup = newRepertoire('Backup', 'first');
    setMove(backup, at(''), 2);
    setNote(backup, at(''), 'From the backup.');
    const [file] = importFile(JSON.stringify(exportFile([backup])));
    for (const changed of replaceContents(phone.rep, file)) {
      await phone.storage.saveNode(phone.rep.meta, changed);
    }
    expect(phone.rep.meta.id).toBe(pc.rep.meta.id);
    await phone.sync();
    await pc.sync();
    expect(pc.node('')!.note).toBe('From the backup.');
    expect(chosenMove(pc.rep, at(''))).toBe(2);
    expect(pc.node('43')!.note).toBe('');
    expect(content(pc.rep)).toEqual(content(phone.rep));
    expect(content(await pc.reloaded())).toEqual(content(pc.rep));
  });
});

describe('interruptions and bad luck', () => {
  let cloud: FakeCloud;
  let pc: Device;
  let phone: Device;

  beforeEach(async () => {
    cloud = new FakeCloud();
    pc = new Device(cloud);
    phone = new Device(cloud);
    // The PC has A and B in the cloud; the phone has its own, older A and B, never synced.
    await phone.edit((r) => setNote(r, at('4'), 'phone A'));
    await phone.edit((r) => setNote(r, at('43'), 'phone B'));
    await pc.edit((r) => setNote(r, at('4'), 'pc A'));
    await pc.edit((r) => setNote(r, at('43'), 'pc B'));
    for (const line of ['4', '43']) {
      phone.node(line)!.updatedAt = T1;
      pc.node(line)!.updatedAt = T2;
    }
    await pc.signIn();
    await pc.sync();
  });

  it('a first merge cut off half-way has already recorded what it replaced', async () => {
    await phone.signIn();
    // The device storage fails on the second position brought in.
    const save = phone.storage.saveNode.bind(phone.storage);
    let calls = 0;
    phone.storage.saveNode = async (meta, node) => {
      if (++calls === 2) throw new Error('the page closed');
      return save(meta, node);
    };
    await expect(phone.sync()).rejects.toThrow('the page closed');
    phone.storage.saveNode = save;

    // The app starts again from what is on the device.
    const restarted = new Device(cloud);
    restarted.storage = phone.storage;
    restarted.state = phone.state;
    restarted.rep = (await phone.reloaded())!;
    restarted.activeId = phone.activeId;
    restarted.engine = new SyncEngine(cloud.connect(), restarted.state, restarted.storage, { onChange() {} });
    await restarted.engine.link(restarted.rep, restarted.uid);
    await restarted.sync();
    const lost = (await restarted.state.listConflicts(restarted.rep.meta.id)).map((c) => c.lost.note);
    expect(lost.sort()).toEqual(['phone A', 'phone B']);
    expect(restarted.node('4')!.note).toBe('pc A');
    expect(restarted.node('43')!.note).toBe('pc B');
  });

  it('if the copy under the new identity cannot be saved, the repertoire stays as it was', async () => {
    const before = phone.rep.meta.id;
    const saveRepertoire = phone.storage.saveRepertoire.bind(phone.storage);
    await phone.storage.saveRepertoire(phone.rep);
    phone.storage.saveRepertoire = async () => {
      throw new Error('no space left');
    };
    await expect(phone.engine.link(phone.rep, phone.uid)).rejects.toThrow('no space left');
    expect(phone.rep.meta.id).toBe(before);
    expect(phone.activeId).toBe(before);
    // Edits go on being saved where the app will look for them.
    await phone.edit((r) => setNote(r, at('44'), 'typed after the failure'));
    expect((await phone.reloaded()).nodes.get(at('44').key)!.note).toBe('typed after the failure');
    // And the next try completes the job with nothing lost.
    phone.storage.saveRepertoire = saveRepertoire;
    expect(await phone.engine.link(phone.rep, phone.uid)).toEqual({ how: 'merged' });
    await phone.sync();
    expect(phone.node('44')!.note).toBe('typed after the failure');
    expect((await phone.reloaded()).nodes.get(at('44').key)!.note).toBe('typed after the failure');
  });

  it('tying to the account is redone from scratch if it was cut off', async () => {
    // An earlier pairing left sync memory that says "all uploaded".
    await phone.state.setLink({ uid: phone.uid, repId: pc.rep.meta.id });
    await phone.state.setSeen(pc.rep.meta.id, [[at('4').key, phone.node('4')!.updatedAt]]);
    await phone.state.setCursor(pc.rep.meta.id, '999999');
    // The link is cut off right after the repertoire took the cloud's identity.
    const setLink = phone.state.setLink.bind(phone.state);
    let cut = true;
    phone.state.setLink = async (link) => {
      if (link && cut) throw new Error('the page closed');
      return setLink(link);
    };
    await phone.storage.saveRepertoire(phone.rep);
    await expect(phone.engine.link(phone.rep, phone.uid)).rejects.toThrow('the page closed');
    expect(await phone.state.getLink()).toBeNull();
    cut = false;
    // Next start: not "already tied"; everything is compared again.
    expect(await phone.engine.link(phone.rep, phone.uid)).not.toEqual({ how: 'already' });
    const report = await phone.sync();
    expect(report.pulled).toBe(2);
    expect(report.conflicts).toBe(2);
    expect(phone.node('4')!.note).toBe('pc A');
  });

  it('a time far in the future is brought back, so the position is not stuck', async () => {
    await phone.signIn();
    await phone.sync();
    await phone.edit((r) => setNote(r, at('44'), 'clock was wrong'));
    phone.node('44')!.updatedAt = '2999-01-01T00:00:00.000Z';
    expect((await phone.sync()).pushed).toBe(1);
    expect(Date.parse(phone.node('44')!.updatedAt)).toBeLessThan(Date.now() + 60_000);
    expect(cloud.nodes.get(phone.rep.meta.id)!.get(at('44').key)!.node.note).toBe('clock was wrong');
    expect((await phone.reloaded()).nodes.get(at('44').key)!.updatedAt).toBe(phone.node('44')!.updatedAt);
  });

  it('a position the cloud will not take does not hold back the others, and says so', async () => {
    await phone.signIn();
    await phone.sync();
    await phone.edit((r) => setNote(r, at('44'), 'x'.repeat(20_001)));
    await phone.edit((r) => setNote(r, at('45'), 'fine'));
    await expect(phone.sync()).rejects.toThrow(/will not take the position "44"/);
    expect(cloud.nodes.get(phone.rep.meta.id)!.get(at('45').key)!.node.note).toBe('fine');
    expect((await phone.engine.pending(phone.rep)).map((n) => n.line)).toEqual(['44']);
    expect(phone.node('44')!.note.length).toBe(20_001);
  });

  it('two devices signing in for the first time at once end up on one repertoire', async () => {
    const other = new FakeCloud();
    const a = new Device(other);
    const b = new Device(other);
    await a.edit((r) => setNote(r, at('4'), 'from a'));
    await b.edit((r) => setNote(r, at('43'), 'from b'));
    // Both see an empty account and each creates its own repertoire.
    a.rep.meta.createdAt = '2026-01-01T00:00:00.000Z';
    b.rep.meta.createdAt = '2026-02-01T00:00:00.000Z';
    await other.connect().createRepertoire(a.rep.meta);
    await other.connect().createRepertoire(b.rep.meta);
    await a.signIn();
    await b.signIn();
    expect(b.rep.meta.id).toBe(a.rep.meta.id);
    await a.sync();
    await b.sync();
    await a.sync();
    expect(a.node('43')!.note).toBe('from b');
    expect(b.node('4')!.note).toBe('from a');
  });
});

describe('storage with sync on and off', () => {
  it('without sync nothing but the device storage is touched', async () => {
    const storage = new MemoryStorage();
    const rep = newRepertoire('First player', 'first');
    await storage.saveRepertoire(rep);
    await storage.saveNode(rep.meta, setMove(rep, at(''), 3));
    const back = (await storage.loadRepertoire(rep.meta.id))!;
    expect(chosenMove(back, at(''))).toBe(3);
  });

  it('with sync, what comes from the cloud is saved on the device before it is shown', async () => {
    const cloud = new FakeCloud();
    const pc = new Device(cloud);
    const phone = new Device(cloud);
    await pc.edit((r) => setMove(r, at(''), 3));
    await pc.signIn();
    await pc.sync();
    await phone.signIn();
    let savedWhenShown: boolean | null = null;
    phone.engine = new SyncEngine(cloud.connect(), phone.state, phone.storage, {
      onChange: () => {
        void phone.storage.loadRepertoire(phone.activeId).then((r) => {
          savedWhenShown = r!.nodes.has(at('').key);
        });
      },
    });
    await phone.sync();
    await Promise.resolve();
    expect(savedWhenShown).toBe(true);
  });

  it('a failed sync leaves the device copy and the pending list intact', async () => {
    const cloud = new FakeCloud();
    const pc = new Device(cloud);
    await pc.signIn();
    await pc.sync();
    await pc.edit((r) => setNote(r, at(''), 'offline work'));
    cloud.online = false;
    await expect(pc.sync()).rejects.toBeInstanceOf(OfflineError);
    await expect(pc.sync()).rejects.toBeInstanceOf(OfflineError);
    expect((await pc.reloaded()).nodes.get(at('').key)!.note).toBe('offline work');
    expect((await pc.engine.pending(pc.rep)).map((n) => n.note)).toEqual(['offline work']);
    cloud.online = true;
    expect(await pc.sync()).toEqual({ pulled: 0, pushed: 1, conflicts: 0 });
  });
});
