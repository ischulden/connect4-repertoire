import { movesToText, textToMoves } from '../game';
import type { SyncController } from '../sync/controller';
import type { Conflict } from '../sync/types';

const spaced = (line: string) => (line === '' ? 'Start' : movesToText(textToMoves(line)).split('').join(' '));

/** What a set-aside version said, in a line or two. */
function summary(conflict: Conflict): string {
  const { lost } = conflict;
  const parts: string[] = [];
  if (lost.move !== undefined) parts.push(`move ${lost.move}${lost.winning ? ', easy win' : ''}`);
  else if (lost.winning) parts.push('marked winning');
  if (lost.note.trim()) parts.push(`note: ${lost.note.trim()}`);
  for (const [col, reply] of Object.entries(lost.replies ?? {})) {
    parts.push(`reply ${col}${reply.refuted ? ' refuted' : ''}${reply.note ? `: ${reply.note}` : ''}`);
  }
  return parts.join(' · ');
}

/** Cloud sync on the Backup screen: state, sign in and out, and what a merge set aside. */
export function SyncPanel({ sync }: { sync: SyncController }) {
  const status = sync.status;

  let body;
  switch (status.kind) {
    case 'off':
      body = (
        <p>
          Not set up. The repertoire is saved on this device only. (No Firebase project is
          configured in this build.)
        </p>
      );
      break;
    case 'starting':
      body = <p>Checking…</p>;
      break;
    case 'signed-out':
      body = (
        <>
          <p>
            Not signed in. The repertoire is saved on this device only. Sign in to back it up and
            to have the same repertoire on your phone and PC.
          </p>
          <button class="wide primary" onClick={() => void sync.signIn()}>
            Sign in with Google
          </button>
        </>
      );
      break;
    default: {
      const line =
        status.kind === 'syncing'
          ? 'Syncing…'
          : status.kind === 'synced'
            ? `Synced at ${status.at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`
            : status.kind === 'offline'
              ? status.pending > 0
                ? `Offline. ${status.pending} ${status.pending === 1 ? 'change waits' : 'changes wait'} on this device and will be sent when the connection is back.`
                : 'Offline. Nothing is waiting to be sent.'
              : `Sync error: ${status.message}`;
      body = (
        <>
          <p class={status.kind === 'error' ? 'sync-error' : ''}>{line}</p>
          <p class="hint">Signed in as {status.email ?? 'your Google account'}.</p>
          <div class="banner-actions">
            <button onClick={() => sync.syncNow()} disabled={status.kind === 'syncing'}>
              Sync now
            </button>
            <button onClick={() => void sync.signOut()}>Sign out</button>
          </div>
        </>
      );
    }
  }

  return (
    <section class="panel">
      <h2>Cloud sync</h2>
      {status.kind === 'error' && status.email === null && <p class="sync-error">{status.message}</p>}
      {status.kind === 'error' && status.email === null ? (
        <button class="wide primary" onClick={() => void sync.signIn()}>
          Sign in with Google
        </button>
      ) : (
        body
      )}
      {sync.notice && (
        <p class="message ok" role="status">
          {sync.notice}{' '}
          <button class="link" onClick={() => sync.dismissNotice()}>
            OK
          </button>
        </p>
      )}
      {sync.conflicts.length > 0 && (
        <div class="conflicts">
          <div class="field-label">Changed on both sides</div>
          <p class="hint">
            For these positions the newer version was kept. This is the older one that was
            replaced. Restore it if it is the one you want; otherwise dismiss it.
          </p>
          <ul>
            {sync.conflicts.map((c) => (
              <li key={c.id}>
                <div>
                  <b>{spaced(c.lost.line)}</b>{' '}
                  <span class="hint">
                    (from {c.from === 'device' ? 'this device' : 'the cloud'},{' '}
                    {new Date(c.lost.updatedAt).toLocaleString()})
                  </span>
                </div>
                <div class="pre">{summary(c) || 'empty'}</div>
                <div class="banner-actions">
                  <button onClick={() => void sync.restore(c)}>Restore this version</button>
                  <button onClick={() => void sync.dismissConflicts([c.id])}>Dismiss</button>
                </div>
              </li>
            ))}
          </ul>
          <button
            class="link"
            onClick={() => {
              if (confirm(`Dismiss all ${sync.conflicts.length} replaced versions? They cannot be brought back.`)) {
                void sync.dismissConflicts(sync.conflicts.map((c) => c.id));
              }
            }}
          >
            Dismiss all
          </button>
        </div>
      )}
    </section>
  );
}
