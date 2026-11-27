// Everything that touches the Firebase SDK. This module is loaded on demand
// (a separate chunk), only when a Firebase project is configured.
//
// Firestore layout, all under the signed-in user:
//   users/{uid}/repertoires/{repertoireId}              the header (name, side, times)
//   users/{uid}/repertoires/{repertoireId}/nodes/{key}  one document per position
// A node document holds the node's fields, `u` (its `updatedAt` as a number,
// for the security rules) and `st` (the server's time of the write, which is
// what "changed since" queries use).
//
// The "lite" Firestore SDK is used on purpose: plain requests, no local cache
// or write queue of its own. The device copy and what is waiting to be
// uploaded are this app's business (storage.ts and sync/engine.ts).

import { initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  connectAuthEmulator,
  getAuth,
  onAuthStateChanged,
  signInWithCredential,
  signInWithPopup,
  signOut,
  type Auth,
} from 'firebase/auth';
import {
  Timestamp,
  collection,
  connectFirestoreEmulator,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  startAfter,
  where,
  type DocumentData,
  type Firestore,
  type QueryConstraint,
  type QueryDocumentSnapshot,
} from 'firebase/firestore/lite';
import type { FirebaseWebConfig } from '../firebase-config';
import type { NodeRecord, RepertoireMeta } from '../model';
import { OfflineError, type PushItem, type Remote } from './types';

/**
 * "Changed since" queries look this far back before the last time seen: a
 * write can become visible slightly after a later one. Re-reading a few
 * documents is harmless; missing one would not be.
 */
const OVERLAP_MS = 5 * 60 * 1000;
const PAGE = 1000;
const BATCH = 100;

export interface SignedInUser {
  uid: string;
  email: string | null;
}

export interface Cloud {
  onUser(callback: (user: SignedInUser | null) => void): void;
  /** Must be called straight from a tap, or the browser may block the window. */
  signIn(): Promise<void>;
  signOut(): Promise<void>;
  remoteFor(uid: string): Remote;
  /** The SDK handles, for tests against the emulators. */
  db: Firestore;
  auth: Auth;
}

export function connect(config: FirebaseWebConfig, emulator: boolean): Cloud {
  const app = initializeApp(config);
  const auth: Auth = getAuth(app);
  const db = getFirestore(app);
  if (emulator) {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectFirestoreEmulator(db, '127.0.0.1', 8080);
  }
  return {
    onUser(callback) {
      onAuthStateChanged(auth, (user) => callback(user ? { uid: user.uid, email: user.email } : null));
    },
    async signIn() {
      if (emulator) {
        // The emulator accepts a made-up Google account; `?user=name` picks which.
        const name = new URLSearchParams(location.search).get('user') ?? 'tester';
        const token = JSON.stringify({ sub: name, email: `${name}@example.com`, email_verified: true });
        await signInWithCredential(auth, GoogleAuthProvider.credential(token));
        return;
      }
      // A pop-up, not a redirect: redirect sign-in needs the site to be served
      // by Firebase Hosting (or to proxy its helper pages), which a GitHub
      // Pages site cannot do. See README, "Cloud sync".
      await signInWithPopup(auth, new GoogleAuthProvider());
    },
    signOut: () => signOut(auth),
    remoteFor: (uid) => new FirestoreRemote(db, uid),
    db,
    auth,
  };
}

/** Turns a failed request into "offline" when that is what it was. */
async function request<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const code = (error as { code?: string }).code ?? '';
    if (
      (typeof navigator !== 'undefined' && navigator.onLine === false) ||
      code === 'unavailable' ||
      code === 'deadline-exceeded' ||
      code === 'auth/network-request-failed' ||
      error instanceof TypeError ||
      // The lite SDK wraps a failed request in an error without a network code;
      // the wording is the browser's ("Failed to fetch", "Load failed", "NetworkError…").
      /failed to fetch|load failed|networkerror|network request failed/i.test(
        String((error as Error).message),
      )
    ) {
      throw new OfflineError();
    }
    throw error;
  }
}

/** Errors that mean "the cloud will not take this document", whatever is sent again. */
const isRefusal = (error: unknown) =>
  ['permission-denied', 'invalid-argument', 'out-of-range', 'failed-precondition'].includes(
    (error as { code?: string }).code ?? '',
  );

function toDocument(node: NodeRecord): DocumentData {
  const { key: _key, ...fields } = node;
  return { ...fields, u: Date.parse(node.updatedAt), st: serverTimestamp() };
}

function toNode(snapshot: { id: string; data(): DocumentData }): NodeRecord {
  const { u: _u, st: _st, ...fields } = snapshot.data();
  return { ...(fields as Omit<NodeRecord, 'key'>), key: snapshot.id };
}

export class FirestoreRemote implements Remote {
  constructor(
    private db: Firestore,
    private uid: string,
  ) {}

  private repertoires() {
    return collection(this.db, 'users', this.uid, 'repertoires');
  }

  private nodes(repId: string) {
    return collection(this.db, 'users', this.uid, 'repertoires', repId, 'nodes');
  }

  listRepertoires(): Promise<RepertoireMeta[]> {
    return request(async () => {
      const found = await getDocs(this.repertoires());
      return found.docs
        .filter((d) => !d.data().deletedAt)
        .map((d) => {
          const { name, side, createdAt, updatedAt } = d.data();
          return { id: d.id, name, side, createdAt, updatedAt } as RepertoireMeta;
        });
    });
  }

  createRepertoire(meta: RepertoireMeta): Promise<void> {
    const { id, ...fields } = meta;
    return request(() => setDoc(doc(this.repertoires(), id), { ...fields, st: serverTimestamp() }));
  }

  pullNodes(repId: string, cursor: string | null): Promise<{ nodes: NodeRecord[]; cursor: string | null }> {
    return request(async () => {
      const since: QueryConstraint[] =
        cursor === null ? [] : [where('st', '>', Timestamp.fromMillis(Number(cursor) - OVERLAP_MS))];
      const nodes: NodeRecord[] = [];
      let latest = cursor === null ? 0 : Number(cursor);
      let last: QueryDocumentSnapshot | null = null;
      for (;;) {
        const page: QueryConstraint[] = [...since, orderBy('st'), limit(PAGE)];
        if (last) page.push(startAfter(last));
        const found = await getDocs(query(this.nodes(repId), ...page));
        for (const d of found.docs) {
          nodes.push(toNode(d));
          const st = d.data().st as Timestamp | undefined;
          if (st) latest = Math.max(latest, st.toMillis());
        }
        if (found.docs.length < PAGE) break;
        last = found.docs[found.docs.length - 1];
      }
      return { nodes, cursor: latest === 0 ? null : String(latest) };
    });
  }

  /**
   * One transaction: read what the cloud holds for each node, and write those
   * whose cloud version is still the one the sender dealt with. Returns the
   * keys left alone because the cloud holds another version.
   */
  private write(repId: string, items: PushItem[]): Promise<string[]> {
    return request(() =>
      runTransaction(this.db, async (tx) => {
        const refs = items.map(({ node }) => doc(this.nodes(repId), node.key));
        const held = await Promise.all(refs.map((ref) => tx.get(ref)));
        const changed: string[] = [];
        items.forEach(({ node, base }, i) => {
          if (held[i].exists() && held[i].data().updatedAt !== base) changed.push(node.key);
          else tx.set(refs[i], toDocument(node));
        });
        return changed;
      }),
    );
  }

  async pushNodes(repId: string, items: PushItem[]): Promise<{ changed: string[]; refused: string[] }> {
    const changed: string[] = [];
    const refused: string[] = [];
    for (let i = 0; i < items.length; i += BATCH) {
      const chunk = items.slice(i, i + BATCH);
      try {
        changed.push(...(await this.write(repId, chunk)));
      } catch (error) {
        if (!isRefusal(error)) throw error;
        // The cloud refused at least one node of the batch, and with it the
        // whole batch. Send them one by one, so that one bad node cannot hold
        // back the others.
        for (const item of chunk) {
          try {
            changed.push(...(await this.write(repId, [item])));
          } catch (single) {
            if (!isRefusal(single)) throw single;
            refused.push(item.node.key);
          }
        }
      }
    }
    return { changed, refused };
  }

  getNode(repId: string, key: string): Promise<NodeRecord | null> {
    return request(async () => {
      const found = await getDoc(doc(this.nodes(repId), key));
      return found.exists() ? toNode(found) : null;
    });
  }
}
