// The pieces the sync engine is built from. Each has a real implementation
// (Firestore, IndexedDB) and a simple in-memory one for tests.

import type { NodeRecord, RepertoireMeta } from '../model';

/** The cloud, as the engine sees it: the signed-in user's own data only. */
export interface Remote {
  /** The user's repertoires in the cloud. */
  listRepertoires(): Promise<RepertoireMeta[]>;
  createRepertoire(meta: RepertoireMeta): Promise<void>;
  /**
   * Nodes changed in the cloud since `cursor` (all of them when null), and the
   * cursor to pass next time. May return nodes already seen; never skips one.
   */
  pullNodes(repId: string, cursor: string | null): Promise<{ nodes: NodeRecord[]; cursor: string | null }>;
  /**
   * Writes nodes. Each comes with `base`: the `updatedAt` of the cloud's
   * version the sender last dealt with (null: none). A node is written only
   * if the cloud still holds exactly that version (or none at all), so a
   * change made elsewhere in the meantime is never overwritten unseen.
   * - `changed`: keys where the cloud holds another version; fetch and merge.
   * - `refused`: keys the cloud's rules would not take (not newer than what
   *   it holds, a time far in the future, too large).
   */
  pushNodes(repId: string, items: PushItem[]): Promise<{ changed: string[]; refused: string[] }>;
  getNode(repId: string, key: string): Promise<NodeRecord | null>;
}

export interface PushItem {
  node: NodeRecord;
  base: string | null;
}

/** Thrown by a Remote when the cloud cannot be reached. Not an error to show: try later. */
export class OfflineError extends Error {
  constructor(message = 'The cloud cannot be reached') {
    super(message);
  }
}

/** A version of a position that lost to a newer one from the other side. */
export interface Conflict {
  /** repertoire id + position key + the lost version's time: the same loss is recorded once. */
  id: string;
  repId: string;
  /** The version that was dropped. */
  lost: NodeRecord;
  /** Where the dropped version came from. */
  from: 'device' | 'cloud';
  at: string;
}

/** What this device remembers about syncing, between visits. Never synced itself. */
export interface SyncState {
  /**
   * Per position key: the `updatedAt` of the version known to be the same on
   * this device and in the cloud. A node whose `updatedAt` differs from it is
   * waiting to be uploaded.
   */
  loadSeen(repId: string): Promise<Map<string, string>>;
  setSeen(repId: string, entries: [key: string, updatedAt: string][]): Promise<void>;
  /** Forgets it all: the repertoire is being tied to an account afresh. */
  clearSeen(repId: string): Promise<void>;
  getCursor(repId: string): Promise<string | null>;
  setCursor(repId: string, cursor: string | null): Promise<void>;
  /** The account and repertoire this device's repertoire is tied to. */
  getLink(): Promise<Link | null>;
  setLink(link: Link | null): Promise<void>;
  addConflicts(conflicts: Conflict[]): Promise<void>;
  listConflicts(repId: string): Promise<Conflict[]>;
  removeConflicts(ids: string[]): Promise<void>;
}

export interface Link {
  uid: string;
  repId: string;
}
