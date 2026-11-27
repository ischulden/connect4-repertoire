// The sync engine: keeps one repertoire on this device and its copy in the
// cloud the same, node by node, with the rule of merge.ts.
//
// The device copy is the working copy. The engine never blocks an edit; it
// uploads what changed here and brings in what changed elsewhere whenever it
// is asked to (`sync`), and it can be asked again at any time: every step is
// safe to repeat, and the page may close between any two steps.
//
// Two orders are kept everywhere, because the page can close at any moment:
// - a version that is about to be replaced and holds unmerged work is written
//   to the conflict list BEFORE it is replaced;
// - what the device remembers about the cloud (`seen`, the cursor, the link)
//   is only ever behind the truth, never ahead: being behind costs a repeated
//   comparison, being ahead could skip one.

import { hasContent, stampAfter, type NodeRecord, type Repertoire, type RepertoireMeta } from '../model';
import type { Storage } from '../storage';
import { decide, losesWork } from './merge';
import type { Conflict, Remote, SyncState } from './types';

/** What one sync did. */
export interface SyncReport {
  /** Positions brought in from the cloud. */
  pulled: number;
  /** Positions uploaded. */
  pushed: number;
  /** Positions changed on both sides, where the older version was set aside. */
  conflicts: number;
}

/** How this device's repertoire became tied to the account. */
export type LinkResult =
  | { how: 'already' }
  /** The cloud had no repertoire for this side: this device's one was uploaded. */
  | { how: 'uploaded' }
  /** The cloud had one and this device had nothing of its own. */
  | { how: 'downloaded' }
  /** Both had content: merged position by position. */
  | { how: 'merged' };

export interface EngineHooks {
  /** The repertoire in memory changed (nodes brought in, or its id changed): redraw. */
  onChange(): void;
  /** The repertoire took over the id of the one in the cloud. */
  onRekey?(oldId: string, newId: string): void;
}

/** A position the cloud will not take, for a reason a retry cannot fix. */
export class RefusedError extends Error {}

const PUSH_ROUNDS = 4;
const HOUR = 3_600_000;

export class SyncEngine {
  /**
   * Per position: the `updatedAt` of the cloud's version that this device has
   * dealt with (taken, found equal, uploaded, or set aside as a conflict).
   */
  private seen = new Map<string, string>();
  private seenFor: string | null = null;
  private running: Promise<SyncReport> | null = null;

  constructor(
    private remote: Remote,
    private state: SyncState,
    /** The on-device storage. Nodes brought in from the cloud are saved here. */
    private storage: Storage,
    private hooks: EngineHooks,
  ) {}

  private async loadSeen(repId: string): Promise<void> {
    if (this.seenFor === repId) return;
    this.seen = await this.state.loadSeen(repId);
    this.seenFor = repId;
  }

  private async markSeen(repId: string, nodes: NodeRecord[]): Promise<void> {
    if (nodes.length === 0) return;
    await this.state.setSeen(
      repId,
      nodes.map((n) => [n.key, n.updatedAt]),
    );
    if (this.seenFor === repId) for (const n of nodes) this.seen.set(n.key, n.updatedAt);
  }

  /** The nodes of `rep` that the cloud does not have yet (as far as this device knows). */
  async pending(rep: Repertoire): Promise<NodeRecord[]> {
    await this.loadSeen(rep.meta.id);
    const out: NodeRecord[] = [];
    for (const node of rep.nodes.values()) {
      if (this.seen.get(node.key) !== node.updatedAt) out.push(node);
    }
    return out;
  }

  /**
   * Ties the repertoire on this device to the account. Nothing is uploaded or
   * merged here beyond choosing which cloud repertoire this one is; `sync`
   * does the rest.
   *
   * One repertoire per side per account: the earliest one in the cloud. If
   * this device's repertoire is another one, it becomes that one (it takes
   * its id) and the two are merged position by position by `sync`.
   */
  async link(rep: Repertoire, uid: string): Promise<LinkResult> {
    const link = await this.state.getLink();
    const cloud = (await this.remote.listRepertoires())
      .filter((m) => m.side === rep.meta.side)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const target: RepertoireMeta | undefined = cloud[0];
    // Tied before, and the cloud still has it as the one to use: nothing to do.
    // If the cloud has lost it (its data was deleted), fall through and upload again.
    if (link && link.uid === uid && link.repId === rep.meta.id && target?.id === rep.meta.id) {
      return { how: 'already' };
    }

    // From here until the end the device is "not tied": if the page closes
    // half-way, the next start does all of this again from scratch.
    await this.state.setLink(null);
    const hadContent = [...rep.nodes.values()].some(hasContent);
    const finalId = target?.id ?? rep.meta.id;
    // Everything here counts as not yet uploaded, and everything in the cloud is read once.
    await this.state.clearSeen(finalId);
    await this.state.setCursor(finalId, null);
    this.seen = new Map();
    this.seenFor = null;

    let result: LinkResult;
    if (!target) {
      await this.remote.createRepertoire(rep.meta);
      result = { how: 'uploaded' };
    } else {
      if (target.id !== rep.meta.id) await this.rekey(rep, target);
      result = { how: hadContent ? 'merged' : 'downloaded' };
    }
    await this.state.setLink({ uid, repId: rep.meta.id });
    return result;
  }

  /** Gives the repertoire on this device the identity of the one in the cloud. */
  private async rekey(rep: Repertoire, target: RepertoireMeta): Promise<void> {
    const oldId = rep.meta.id;
    // Order matters if a step fails or the page closes: first a complete copy
    // under the new id, while the app still works under the old one; then the
    // switch; and only then the old copy goes.
    await this.storage.saveRepertoire({ meta: { ...target }, nodes: rep.nodes });
    rep.meta = { ...target };
    // An edit saved under the old id while that copy was being written is in
    // `rep.nodes` but may have missed the copy: write the copy once more.
    await this.storage.saveRepertoire(rep);
    this.hooks.onRekey?.(oldId, target.id);
    await this.storage.deleteRepertoire(oldId);
    this.hooks.onChange();
  }

  /** Runs a sync; if one is already running, waits for that one instead. */
  sync(rep: Repertoire): Promise<SyncReport> {
    this.running ??= this.syncOnce(rep).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async syncOnce(rep: Repertoire): Promise<SyncReport> {
    const repId = rep.meta.id;
    const report: SyncReport = { pulled: 0, pushed: 0, conflicts: 0 };
    await this.loadSeen(repId);

    // 1. Bring in what changed in the cloud. The cursor moves only after all
    //    of it has been dealt with.
    const pulled = await this.remote.pullNodes(repId, await this.state.getCursor(repId));
    await this.reconcile(rep, pulled.nodes, report);
    await this.state.setCursor(repId, pulled.cursor);

    // 2. Upload what changed here. Each node goes with the cloud version this
    //    device last dealt with; the cloud takes it only if that is still the
    //    version it holds, so a change made elsewhere in the meantime is never
    //    overwritten unseen. A node edited again while this runs keeps its
    //    newer time and simply stays pending.
    let refused: NodeRecord[] = [];
    for (let round = 0; round < PUSH_ROUNDS; round++) {
      const outgoing = (await this.pending(rep)).map((n) => ({ ...n }));
      if (outgoing.length === 0) break;
      const result = await this.remote.pushNodes(
        repId,
        outgoing.map((node) => ({ node, base: this.seen.get(node.key) ?? null })),
      );
      const notTaken = new Set([...result.changed, ...result.refused]);
      const accepted = outgoing.filter((n) => !notTaken.has(n.key));
      await this.markSeen(repId, accepted);
      report.pushed += accepted.length;

      // 3. For the ones not taken, look at what the cloud holds and merge.
      //    Those that survive the merge go again in the next round.
      const theirs: NodeRecord[] = [];
      for (const key of notTaken) {
        const node = await this.remote.getNode(repId, key);
        if (node) theirs.push(node);
      }
      await this.reconcile(rep, theirs, report);
      refused = await this.settleRefused(rep, outgoing, result.refused);
      if (notTaken.size === 0) break;
    }
    if (refused.length > 0) {
      const lines = refused
        .map((n) => `"${n.line || 'start'}"`)
        .slice(0, 3)
        .join(', ');
      throw new RefusedError(
        `The cloud will not take ${refused.length === 1 ? 'the position' : 'positions'} ${lines}` +
          `${refused.length > 3 ? ' and others' : ''}. A note may be too long. Everything is still on this device.`,
      );
    }
    return report;
  }

  /**
   * Nodes the cloud's rules refused although nothing newer is there. One
   * cause can be cured: a time far in the future (the device's clock was
   * wrong when the edit was made), which is brought back to now. Returns the
   * ones still refused.
   */
  private async settleRefused(rep: Repertoire, sent: NodeRecord[], keys: string[]): Promise<NodeRecord[]> {
    const still: NodeRecord[] = [];
    const now = Date.now();
    for (const key of keys) {
      const local = rep.nodes.get(key);
      const was = sent.find((n) => n.key === key);
      if (!local || !was || local.updatedAt !== was.updatedAt) continue; // merged or edited since
      if (Date.parse(local.updatedAt) > now + HOUR) {
        const base = this.seen.get(key);
        const fixed: NodeRecord = {
          ...local,
          updatedAt: stampAfter(base && Date.parse(base) <= now + HOUR ? base : undefined, new Date(now)),
        };
        await this.storage.saveNode(rep.meta, fixed);
        if (rep.nodes.get(key) === local) rep.nodes.set(key, fixed);
      } else {
        still.push(local);
      }
    }
    return still;
  }

  /** Applies the merge rule to versions that came from the cloud. */
  private async reconcile(rep: Repertoire, incoming: NodeRecord[], report: SyncReport): Promise<void> {
    const repId = rep.meta.id;
    let changed = false;

    const setAside = async (lost: NodeRecord, from: Conflict['from']) => {
      // Before anything is replaced: if the page closes now, the record exists.
      await this.state.addConflicts([
        {
          id: `${repId}|${lost.key}|${lost.updatedAt}`,
          repId,
          lost: { ...lost },
          from,
          at: new Date().toISOString(),
        },
      ]);
      report.conflicts++;
    };

    for (const remote of incoming) {
      const local = rep.nodes.get(remote.key);
      const seen = this.seen.get(remote.key) ?? null;
      const verdict = decide(local, remote);

      if (verdict === 'take-remote') {
        if (local && losesWork(remote, local, seen)) await setAside(local, 'device');
        // Save first, then show: what is on screen is always on the device.
        await this.storage.saveNode(rep.meta, remote);
        const current = rep.nodes.get(remote.key);
        if (current === local) {
          rep.nodes.set(remote.key, remote);
          await this.markSeen(repId, [remote]);
          changed = true;
          report.pulled++;
          continue;
        }
        // The position was edited here while that was being saved. The edit
        // stays (it is the newest), goes back on the device, and the cloud's
        // version, which it never saw, is set aside.
        await this.storage.saveNode(rep.meta, current!);
        if (losesWork(current!, remote, seen)) await setAside(remote, 'cloud');
        await this.markSeen(repId, [remote]);
      } else if (verdict === 'keep-local') {
        if (local && losesWork(local, remote, seen)) await setAside(remote, 'cloud');
        if (local && local.updatedAt === remote.updatedAt && rep.nodes.get(remote.key) === local) {
          // Same instant, and this device's version was picked: the cloud only
          // accepts a strictly newer one, so move it one millisecond on.
          const bumped = { ...local, updatedAt: stampAfter(local.updatedAt, new Date(0)) };
          await this.storage.saveNode(rep.meta, bumped);
          if (rep.nodes.get(remote.key) === local) rep.nodes.set(remote.key, bumped);
        }
        // The cloud's version is dealt with; the local one stays pending and
        // is uploaded over exactly that version.
        await this.markSeen(repId, [remote]);
      } else {
        await this.markSeen(repId, [remote]);
      }
    }
    if (changed) this.hooks.onChange();
  }
}
