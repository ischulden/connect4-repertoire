// Runs cloud sync for the app: loads Firebase when a project is configured,
// follows sign-in, decides when to sync, and keeps one status for the screen.

import { firebaseConfig, useEmulator } from '../firebase-config';
import { hasContent, stampAfter, type NodeRecord, type Repertoire } from '../model';
import type { Storage } from '../storage';
import { SyncEngine, type LinkResult } from './engine';
import type { Cloud, SignedInUser } from './firebase';
import { IndexedDbSyncState, MemorySyncState } from './state';
import { OfflineError, type Conflict, type SyncState } from './types';

export type SyncStatus =
  /** No Firebase project in src/firebase-config.ts. */
  | { kind: 'off' }
  /** Finding out whether someone is signed in. */
  | { kind: 'starting' }
  | { kind: 'signed-out' }
  | { kind: 'syncing'; email: string | null }
  | { kind: 'synced'; email: string | null; at: Date }
  /** Could not reach the cloud; `pending` changes wait on this device. */
  | { kind: 'offline'; email: string | null; pending: number }
  | { kind: 'error'; email: string | null; message: string };

/** Shown in the top bar. Empty when there is nothing to say. */
export function statusLabel(status: SyncStatus): string {
  switch (status.kind) {
    case 'off':
      return '';
    case 'starting':
      return '';
    case 'signed-out':
      return 'Not signed in';
    case 'syncing':
      return 'Syncing…';
    case 'synced':
      return 'Synced';
    case 'offline':
      return status.pending > 0 ? `Offline · ${status.pending} waiting` : 'Offline';
    case 'error':
      return 'Sync error';
  }
}

export interface ControllerHooks {
  /** The repertoire the app is showing right now. */
  getRep(): Repertoire | null;
  /** Status, notice, conflicts or the repertoire changed: redraw. */
  onChange(): void;
  onRekey(oldId: string, newId: string): void;
  /** Ask: merge this device's repertoire, synced with another account, into this account? */
  confirmOtherAccount(): boolean;
}

const AFTER_EDIT_MS = 3_000;
const WHILE_OPEN_MS = 60_000;

export class SyncController {
  status: SyncStatus = firebaseConfig ? { kind: 'starting' } : { kind: 'off' };
  /** One line about what the last sign-in or merge did, until dismissed. */
  notice: string | null = null;
  conflicts: Conflict[] = [];

  private cloud: Cloud | null = null;
  private user: SignedInUser | null = null;
  private engine: SyncEngine | null = null;
  private state: SyncState = new MemorySyncState();
  private linkedRep: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private again = false;
  private busy = false;

  constructor(
    private storage: Storage,
    private hooks: ControllerHooks,
  ) {}

  /** Call once. Does nothing when no project is configured. */
  start(): void {
    if (!firebaseConfig) return;
    const config = firebaseConfig;
    try {
      this.state = new IndexedDbSyncState();
    } catch {
      // Without it every visit compares everything again; nothing is lost.
    }
    // The SDK is a separate chunk, fetched only here.
    import('./firebase').then(
      ({ connect }) => {
        this.cloud = connect(config, useEmulator);
        this.cloud.onUser((user) => this.userChanged(user));
      },
      () => this.set({ kind: 'error', email: null, message: 'Cloud sync could not be loaded.' }),
    );
    window.addEventListener('online', () => this.syncSoon(0));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.syncSoon(0);
    });
    setInterval(() => {
      if (document.visibilityState === 'visible') this.syncSoon(0);
    }, WHILE_OPEN_MS);
  }

  private set(status: SyncStatus): void {
    this.status = status;
    this.hooks.onChange();
  }

  private userChanged(user: SignedInUser | null): void {
    this.user = user;
    this.engine = null;
    this.linkedRep = null;
    if (!user || !this.cloud) {
      this.set({ kind: 'signed-out' });
      return;
    }
    this.engine = new SyncEngine(this.cloud.remoteFor(user.uid), this.state, this.storage, {
      onChange: () => this.hooks.onChange(),
      onRekey: (oldId, newId) => this.hooks.onRekey(oldId, newId),
    });
    this.syncSoon(0);
  }

  /** Straight from a tap on "Sign in". */
  async signIn(): Promise<void> {
    if (!this.cloud) return;
    try {
      await this.cloud.signIn();
    } catch (error) {
      const code = (error as { code?: string }).code ?? '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return;
      const message =
        code === 'auth/popup-blocked'
          ? 'The sign-in window was blocked. Allow pop-ups for this site and try again.'
          : code === 'auth/unauthorized-domain'
            ? 'This site is not in the list of authorised domains of the Firebase project.'
            : `Sign-in failed: ${(error as Error).message}`;
      this.set({ kind: 'error', email: null, message });
    }
  }

  async signOut(): Promise<void> {
    await this.cloud?.signOut();
  }

  /** An edit was saved on the device: upload it shortly. */
  edited(): void {
    if (this.engine) this.syncSoon(AFTER_EDIT_MS);
  }

  syncNow(): void {
    this.syncSoon(0);
  }

  private syncSoon(delay: number): void {
    if (!this.engine) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, delay);
  }

  private async run(): Promise<void> {
    const engine = this.engine;
    const user = this.user;
    const rep = this.hooks.getRep();
    if (!engine || !user || !rep) return;
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    const email = user.email;
    if (this.status.kind !== 'synced') this.set({ kind: 'syncing', email });
    try {
      let linked: LinkResult | null = null;
      if (this.linkedRep !== rep.meta.id) {
        const local = [...rep.nodes.values()].filter(hasContent).length;
        // This device's repertoire was synced with another account: merging it
        // into this one mixes the two, so that is the user's decision.
        const before = await this.state.getLink();
        if (before && before.uid !== user.uid && local > 0 && !this.hooks.confirmOtherAccount()) {
          await this.cloud?.signOut();
          return;
        }
        linked = await engine.link(rep, user.uid);
        this.linkedRep = rep.meta.id;
        if (linked.how !== 'already') this.set({ kind: 'syncing', email });
        if (linked.how === 'merged') {
          this.notice = `This device had ${local} positions of its own. They are being merged with the repertoire in your account.`;
        }
      }
      const report = await engine.sync(rep);
      if (linked && linked.how !== 'already') this.notice = describe(linked, report);
      await this.loadConflicts();
      const pending = (await engine.pending(rep)).length;
      if (this.engine !== engine) return; // signed out meanwhile
      if (pending > 0) {
        // Something was edited while the sync ran: go round again.
        this.again = true;
        this.set({ kind: 'syncing', email });
      } else {
        this.set({ kind: 'synced', email, at: new Date() });
      }
    } catch (error) {
      if (this.engine !== engine) return;
      const pending = await engine.pending(rep).then(
        (p) => p.length,
        () => 0,
      );
      if (error instanceof OfflineError) this.set({ kind: 'offline', email, pending });
      else this.set({ kind: 'error', email, message: (error as Error).message });
    } finally {
      this.busy = false;
      if (this.again) {
        this.again = false;
        this.syncSoon(AFTER_EDIT_MS);
      }
    }
  }

  private async loadConflicts(): Promise<void> {
    const rep = this.hooks.getRep();
    this.conflicts = rep ? await this.state.listConflicts(rep.meta.id) : [];
  }

  dismissNotice(): void {
    this.notice = null;
    this.hooks.onChange();
  }

  async dismissConflicts(ids: string[]): Promise<void> {
    await this.state.removeConflicts(ids);
    await this.loadConflicts();
    this.hooks.onChange();
  }

  /**
   * Puts a set-aside version back as the current one: a new edit, made now.
   * The version it replaces is set aside in its place, so this can be undone.
   */
  async restore(conflict: Conflict): Promise<void> {
    const rep = this.hooks.getRep();
    if (!rep || rep.meta.id !== conflict.repId) return;
    const current = rep.nodes.get(conflict.lost.key);
    if (current && hasContent(current)) {
      await this.state.addConflicts([
        {
          id: `${rep.meta.id}|${current.key}|${current.updatedAt}`,
          repId: rep.meta.id,
          lost: { ...current },
          from: 'device',
          at: new Date().toISOString(),
        },
      ]);
    }
    const node: NodeRecord = { ...conflict.lost, updatedAt: stampAfter(current?.updatedAt) };
    await this.storage.saveNode(rep.meta, node);
    rep.nodes.set(node.key, node);
    await this.dismissConflicts([conflict.id]);
    this.edited();
  }
}

function describe(linked: LinkResult, report: { pulled: number; pushed: number; conflicts: number }): string {
  const n = (count: number) => `${count} ${count === 1 ? 'position' : 'positions'}`;
  switch (linked.how) {
    case 'uploaded':
      return `Your repertoire is now in your account (${n(report.pushed)} uploaded).`;
    case 'downloaded':
      return `The repertoire from your account is now on this device (${n(report.pulled)}).`;
    case 'merged': {
      const both =
        report.conflicts > 0
          ? ` ${n(report.conflicts)} had been changed on both sides: the newer version was kept and the older one is listed below, so nothing is lost.`
          : '';
      return `This device's repertoire was merged with the one in your account: ${n(report.pulled)} came from the cloud and ${n(report.pushed)} went up.${both}`;
    }
    case 'already':
      return '';
  }
}
