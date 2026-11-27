// Where repertoires are kept. The app talks only to the Storage interface, so
// a cloud-synced implementation can replace or wrap the on-device one later.

import { upgradeNode, type NodeRecord, type Repertoire, type RepertoireMeta } from './model';

export interface Storage {
  listRepertoires(): Promise<RepertoireMeta[]>;
  loadRepertoire(id: string): Promise<Repertoire | null>;
  /** Saves one changed node together with the repertoire's header. */
  saveNode(meta: RepertoireMeta, node: NodeRecord): Promise<void>;
  /** Writes a whole repertoire, replacing any stored one with the same id. */
  saveRepertoire(rep: Repertoire): Promise<void>;
  deleteRepertoire(id: string): Promise<void>;
}

/** Kept in memory only: for tests, and as a fallback when the browser has no IndexedDB. */
export class MemoryStorage implements Storage {
  private reps = new Map<string, Repertoire>();

  async listRepertoires(): Promise<RepertoireMeta[]> {
    return [...this.reps.values()].map((r) => ({ ...r.meta }));
  }

  async loadRepertoire(id: string): Promise<Repertoire | null> {
    const rep = this.reps.get(id);
    if (!rep) return null;
    return {
      meta: { ...rep.meta },
      nodes: new Map([...rep.nodes].map(([k, n]) => [k, structuredClone(n)])),
    };
  }

  async saveNode(meta: RepertoireMeta, node: NodeRecord): Promise<void> {
    const rep = this.reps.get(meta.id) ?? { meta, nodes: new Map<string, NodeRecord>() };
    rep.meta = { ...meta };
    rep.nodes.set(node.key, structuredClone(node));
    this.reps.set(meta.id, rep);
  }

  async saveRepertoire(rep: Repertoire): Promise<void> {
    this.reps.set(rep.meta.id, {
      meta: { ...rep.meta },
      nodes: new Map([...rep.nodes].map(([k, n]) => [k, structuredClone(n)])),
    });
  }

  async deleteRepertoire(id: string): Promise<void> {
    this.reps.delete(id);
  }
}

const DB_NAME = 'connect4-repertoire';
const DB_VERSION = 1;
const META = 'repertoires'; // key: id
const NODES = 'nodes'; // key: [repertoireId, key]; value: NodeRecord plus repertoireId

type StoredNode = NodeRecord & { repertoireId: string };

/** On-device storage in IndexedDB. */
export class IndexedDbStorage implements Storage {
  private db: Promise<IDBDatabase>;

  constructor(name: string = DB_NAME) {
    this.db = new Promise((resolve, reject) => {
      const req = indexedDB.open(name, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore(META, { keyPath: 'id' });
        db.createObjectStore(NODES, { keyPath: ['repertoireId', 'key'] });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  private async tx<T>(
    mode: IDBTransactionMode,
    work: (meta: IDBObjectStore, nodes: IDBObjectStore) => IDBRequest<T> | void,
  ): Promise<T | undefined> {
    const db = await this.db;
    return new Promise((resolve, reject) => {
      const t = db.transaction([META, NODES], mode);
      const req = work(t.objectStore(META), t.objectStore(NODES));
      t.oncomplete = () => resolve(req ? req.result : undefined);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error ?? new Error('Saving was aborted'));
    });
  }

  private static nodeRange(id: string): IDBKeyRange {
    return IDBKeyRange.bound([id, ''], [id, '￿']);
  }

  async listRepertoires(): Promise<RepertoireMeta[]> {
    return (await this.tx<RepertoireMeta[]>('readonly', (meta) => meta.getAll())) ?? [];
  }

  async loadRepertoire(id: string): Promise<Repertoire | null> {
    const db = await this.db;
    return new Promise((resolve, reject) => {
      const t = db.transaction([META, NODES], 'readonly');
      const metaReq = t.objectStore(META).get(id);
      const nodesReq = t.objectStore(NODES).getAll(IndexedDbStorage.nodeRange(id));
      t.oncomplete = () => {
        const meta = metaReq.result as RepertoireMeta | undefined;
        if (!meta) return resolve(null);
        const nodes = new Map<string, NodeRecord>();
        for (const stored of nodesReq.result as StoredNode[]) {
          const { repertoireId: _id, ...node } = stored;
          // Data saved by an earlier version of the app keeps loading.
          nodes.set(node.key, upgradeNode(node));
        }
        resolve({ meta, nodes });
      };
      t.onerror = () => reject(t.error);
    });
  }

  async saveNode(meta: RepertoireMeta, node: NodeRecord): Promise<void> {
    await this.tx('readwrite', (metaStore, nodes) => {
      metaStore.put(meta);
      nodes.put({ ...node, repertoireId: meta.id } satisfies StoredNode);
    });
  }

  async saveRepertoire(rep: Repertoire): Promise<void> {
    await this.tx('readwrite', (metaStore, nodes) => {
      metaStore.put(rep.meta);
      nodes.delete(IndexedDbStorage.nodeRange(rep.meta.id));
      for (const node of rep.nodes.values()) {
        nodes.put({ ...node, repertoireId: rep.meta.id } satisfies StoredNode);
      }
    });
  }

  async deleteRepertoire(id: string): Promise<void> {
    await this.tx('readwrite', (metaStore, nodes) => {
      metaStore.delete(id);
      nodes.delete(IndexedDbStorage.nodeRange(id));
    });
  }
}
