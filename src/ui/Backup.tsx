import { useRef, useState } from 'preact/hooks';
import { ImportError, exportFile, importFile } from '../exchange';
import { hasContent, type Repertoire } from '../model';
import type { SyncController } from '../sync/controller';
import type { Ctx } from './context';
import { SyncPanel } from './SyncPanel';

const countSaved = (rep: Repertoire) => [...rep.nodes.values()].filter(hasContent).length;

export function Backup({ ctx, sync }: { ctx: Ctx; sync: SyncController | null }) {
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const saved = countSaved(ctx.rep);
  const kind = sync?.status.kind ?? 'off';
  const signedIn = kind !== 'off' && kind !== 'starting' && kind !== 'signed-out';

  const doExport = () => {
    const json = JSON.stringify(exportFile([ctx.rep]), null, 2);
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `connect4-repertoire-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    setMessage({ ok: true, text: `Exported ${saved} positions.` });
  };

  const doImport = async (file: File) => {
    try {
      const reps = importFile(await file.text());
      // One repertoire is shown: take the file's one for this side, else its first.
      const chosen = reps.find((r) => r.meta.side === ctx.rep.meta.side) ?? reps[0];
      const incoming = countSaved(chosen);
      if (
        saved > 0 &&
        !confirm(
          `Replace the current repertoire (${saved} positions with content) ` +
            `with the file (${incoming} positions)? This cannot be undone` +
            (signedIn ? ', and with cloud sync on it replaces it on your other devices too.' : '.'),
        )
      ) {
        return;
      }
      await ctx.replaceAll(chosen);
      setMessage({ ok: true, text: `Imported ${incoming} positions from ${file.name}.` });
    } catch (e) {
      const text = e instanceof ImportError ? e.message : `Import failed: ${(e as Error).message}`;
      setMessage({ ok: false, text });
    }
  };

  return (
    <div class="screen">
      {sync && <SyncPanel sync={sync} />}
      <section class="panel">
        <h2>Export</h2>
        <p>
          Saves the whole repertoire ({saved} positions with content) as one file. Keep a copy
          somewhere safe: it is your own backup, whether or not cloud sync is on.
        </p>
        <button class="wide primary" onClick={doExport}>
          Export to a file
        </button>
      </section>
      <section class="panel">
        <h2>Import</h2>
        <p>Loads a repertoire file and replaces what is here{signedIn ? ' and in your account' : ''}.</p>
        <input
          ref={fileInput}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={(e) => {
            const input = e.target as HTMLInputElement;
            const file = input.files?.[0];
            input.value = '';
            if (file) void doImport(file);
          }}
        />
        <button class="wide" onClick={() => fileInput.current?.click()}>
          Import from a file
        </button>
      </section>
      {message && (
        <p class={`message ${message.ok ? 'ok' : 'error'}`} role="status">
          {message.text}
        </p>
      )}
      <section class="panel muted">
        <h2>About</h2>
        <p>
          The solver follows the algorithm published by Pascal Pons and uses his opening book,
          unmodified, from his{' '}
          <a href="https://github.com/PascalPons/connect4" target="_blank" rel="noreferrer">
            Connect 4 Game Solver
          </a>
          .
        </p>
        <p>
          Free software under the GNU AGPL v3.{' '}
          <a
            href="https://github.com/ischulden/connect4-repertoire"
            target="_blank"
            rel="noreferrer"
          >
            Source code
          </a>
          .
        </p>
      </section>
    </div>
  );
}
