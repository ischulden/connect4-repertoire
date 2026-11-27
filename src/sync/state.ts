// What this device remembers about syncing. Kept in its own IndexedDB
// database, apart from the repertoire itself. Losing it does not touch the
// repertoire: the next sync compares everything again. It does lose the list
// of versions set aside as conflicts that were not yet restored or dismissed.

import type { Conflict, Link, SyncState } from './types';

export class MemorySyncState implements SyncState {
  private seen = new Map<string, Map<string, string>>();
  private cursors = new Map<string, string | null>();
  private link: Link | null = null;
  private conflicts = new Map<string, Conflict>();

  async loadSeen(repId: string): Promise<Map<string, string>> {
    return new Map(this.seen.get(repId) ?? []);
  }

  async setSeen(repId: string, entries: [string, string][]): Promise<void> {
    const map = this.seen.get(repId) ?? new Map<string, string>();
    for (const [key, updatedAt] of entries) map.set(key, updatedAt);
    this.seen.set(repId, map);
  }

  async clearSeen(repId: string): Promise<void> {
    this.seen.delete(repId);
  }

  async getCursor(repId: string): Promise<string | null> {
    return this.cursors.get(repId) ?? null;
  }

  async setCursor(repId: string, cursor: string | null): Promise<void> {
    this.cursors.set(repId, cursor);
  }

  async getLink(): Promise<Link | null> {
    return this.link;
  }

  async setLink(link: Link | null): Promise<void> {
    this.link = link;
  }

  async addConflicts(conflicts: Conflict[]): Promise<void> {
    for (const c of conflicts) if (!this.conflicts.has(c.id)) this.conflicts.set(c.id, c);
  }

  async listConflicts(repId: string): Promise<Conflict[]> {
    return [...this.conflicts.values()].filter((c) => c.repId === repId);
  }

  async removeConflicts(ids: string[]): Promise<void> {
    for (const id of ids) this.conflicts.delete(id);
  }
}

const DB_NAME = 'connect4-repertoire-sync';
const SEEN = 'seen'; // key: [repId, key]; value: { repId, key, updatedAt }
const KV = 'kv'; // key: name; value: { name, value }
const CONFLICTS = 'conflicts'; // key: id

export class IndexedDbSyncState implements SyncState {
  private db: Promise<IDBDatabase>;

  constructor(name: string = DB_NAME) {
    this.db = new Promise((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore(SEEN, { keyPath: ['repId', 'key'] });
        db.createObjectStore(KV, { keyPath: 'name' });
        db.createObjectStore(CONFLICTS, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  private async run<T>(
    store: string,
    mode: IDBTransactionMode,
    work: (s: IDBObjectStore) => IDBRequest<T> | void,
  ): Promise<T | undefined> {
    const db = await this.db;
    return new Promise((resolve, reject) => {
      const t = db.transaction(store, mode);
      const req = work(t.objectStore(store));
      t.oncomplete = () => resolve(req ? req.result : undefined);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error ?? new Error('Saving the sync state was aborted'));
    });
  }

  private static range(repId: string): IDBKeyRange {
    return IDBKeyRange.bound([repId, ''], [repId, '￿']);
  }

  async loadSeen(repId: string): Promise<Map<string, string>> {
    const rows =
      (await this.run<{ key: string; updatedAt: string }[]>(SEEN, 'readonly', (s) =>
        s.getAll(IndexedDbSyncState.range(repId)),
      )) ?? [];
    return new Map(rows.map((r) => [r.key, r.updatedAt]));
  }

  async setSeen(repId: string, entries: [string, string][]): Promise<void> {
    await this.run(SEEN, 'readwrite', (s) => {
      for (const [key, updatedAt] of entries) s.put({ repId, key, updatedAt });
    });
  }

  async clearSeen(repId: string): Promise<void> {
    await this.run(SEEN, 'readwrite', (s) => {
      s.delete(IndexedDbSyncState.range(repId));
    });
  }

  private async get<T>(name: string): Promise<T | null> {
    const row = await this.run<{ value: T } | undefined>(KV, 'readonly', (s) => s.get(name));
    return row ? row.value : null;
  }

  private async set(name: string, value: unknown): Promise<void> {
    await this.run(KV, 'readwrite', (s) => {
      s.put({ name, value });
    });
  }

  getCursor(repId: string): Promise<string | null> {
    return this.get<string>(`cursor:${repId}`);
  }

  setCursor(repId: string, cursor: string | null): Promise<void> {
    return this.set(`cursor:${repId}`, cursor);
  }

  getLink(): Promise<Link | null> {
    return this.get<Link>('link');
  }

  setLink(link: Link | null): Promise<void> {
    return this.set('link', link);
  }

  async addConflicts(conflicts: Conflict[]): Promise<void> {
    await this.run(CONFLICTS, 'readwrite', (s) => {
      // `add` keeps the first record of a loss; a repeat is ignored.
      for (const c of conflicts) s.add(c).onerror = (e) => e.preventDefault();
    });
  }

  async listConflicts(repId: string): Promise<Conflict[]> {
    const all = (await this.run<Conflict[]>(CONFLICTS, 'readonly', (s) => s.getAll())) ?? [];
    return all.filter((c) => c.repId === repId);
  }

  async removeConflicts(ids: string[]): Promise<void> {
    await this.run(CONFLICTS, 'readwrite', (s) => {
      for (const id of ids) s.delete(id);
    });
  }
}
