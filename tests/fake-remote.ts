// A stand-in for the cloud, for tests: one account's data in memory, obeying
// the same rules as firestore.rules (a node is only replaced by a strictly
// newer one; nothing is ever deleted) and the same "changed since" cursor.

import type { NodeRecord, RepertoireMeta } from '../src/model';
import { OfflineError, type Remote } from '../src/sync/types';

interface Stored {
  node: NodeRecord;
  /** Server time of the write. */
  st: number;
}

export class FakeCloud {
  metas = new Map<string, RepertoireMeta>();
  nodes = new Map<string, Map<string, Stored>>();
  clock = 1000;
  online = true;
  /** Counts of what was asked, to check that a sync does no needless work. */
  reads = 0;
  writes = 0;
  /** Runs in the middle of an upload, before the cloud takes it: to test edits made meanwhile. */
  duringPush: (() => Promise<void>) | null = null;

  /** A connection to this cloud, as one device has it. */
  connect(): Remote {
    const cloud = this;
    const check = () => {
      if (!cloud.online) throw new OfflineError();
    };
    return {
      async listRepertoires() {
        check();
        return [...cloud.metas.values()].map((m) => ({ ...m }));
      },
      async createRepertoire(meta) {
        check();
        if (!cloud.metas.has(meta.id)) cloud.metas.set(meta.id, { ...meta });
      },
      async pullNodes(repId, cursor) {
        check();
        const since = cursor === null ? -Infinity : Number(cursor) - 2; // a short overlap, as the real one has
        const found = [...(cloud.nodes.get(repId)?.values() ?? [])].filter((s) => s.st > since);
        cloud.reads += Math.max(found.length, 1);
        const latest = found.reduce((max, s) => Math.max(max, s.st), cursor === null ? 0 : Number(cursor));
        return {
          nodes: found.map((s) => structuredClone(s.node)),
          cursor: found.length === 0 && cursor === null ? null : String(latest),
        };
      },
      async pushNodes(repId, items) {
        check();
        if (cloud.duringPush) {
          const hook = cloud.duringPush;
          cloud.duringPush = null;
          await hook();
        }
        const store = cloud.nodes.get(repId) ?? new Map<string, Stored>();
        cloud.nodes.set(repId, store);
        const changed: string[] = [];
        const refused: string[] = [];
        for (const { node, base } of items) {
          const held = store.get(node.key);
          cloud.reads++;
          if (held && held.node.updatedAt !== base) {
            changed.push(node.key);
            continue;
          }
          // The rules: strictly newer, not from a far future, not too large.
          if (
            (held && !(node.updatedAt > held.node.updatedAt)) ||
            Date.parse(node.updatedAt) > Date.now() + 86_400_000 ||
            node.note.length > 20_000
          ) {
            refused.push(node.key);
            continue;
          }
          store.set(node.key, { node: structuredClone(node), st: ++cloud.clock });
          cloud.writes++;
        }
        return { changed, refused };
      },
      async getNode(repId, key) {
        check();
        cloud.reads++;
        const held = cloud.nodes.get(repId)?.get(key);
        return held ? structuredClone(held.node) : null;
      },
    };
  }
}
