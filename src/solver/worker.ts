/// <reference lib="webworker" />
// The solver's Web Worker: loads the WebAssembly solver and the opening book,
// then scores positions on request, in short slices so that a request for a
// newer position stops the work on the old one.

import { Position } from '../game';
import { Engine, analysePosition } from './engine';
import type { FromWorker, ToWorker } from './messages';
import wasmUrl from './solver.wasm?url';

const post = (message: FromWorker) => postMessage(message);

/**
 * Without the book, positions to solve with fewer discs than this are not
 * attempted. Measured on a PC: random positions of 12 discs take up to half a
 * second for all seven columns, of 8 discs up to 9 seconds, and hard ones far more.
 */
const MIN_DISCS_WITHOUT_BOOK = 12;
/** Give up on a position after this long; no legal position should come close with the book. */
const TIME_LIMIT_MS = 120_000;
const BOOK_CACHE = 'c4r-opening-book-1';

let engine: Promise<Engine> | null = null;
let book: Promise<boolean> | null = null;
/** The newest request; older ones stop when they notice. */
let wanted = 0;

// The Cache API keeps the book across visits (and offline). It only exists on https and localhost.
const openCache = async () =>
  typeof caches !== 'undefined' ? await caches.open(BOOK_CACHE).catch(() => null) : null;

async function fetchBook(url: string): Promise<{ bytes: Uint8Array; cached: boolean }> {
  const kept = await (await openCache())?.match(url);
  if (kept) return { bytes: new Uint8Array(await kept.arrayBuffer()), cached: true };

  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`download failed (${response.status})`);
  const total = Number(response.headers.get('content-length')) || 0;
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    post({ type: 'book', state: 'loading', loaded, total });
  }
  const bytes = new Uint8Array(loaded);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return { bytes, cached: false };
}

function start(bookUrl: string): void {
  engine = fetch(wasmUrl)
    .then((r) => r.arrayBuffer())
    .then((bytes) => Engine.create(bytes));
  book = engine.then(async (e) => {
    try {
      post({ type: 'book', state: 'loading', loaded: 0, total: 0 });
      const { bytes, cached } = await fetchBook(bookUrl);
      const cache = await openCache();
      try {
        e.loadBook(bytes);
      } catch (error) {
        // Never keep a file the solver refused (a cut-off download, an error page).
        if (cached) await cache?.delete(bookUrl).catch(() => undefined);
        throw error;
      }
      if (!cached) {
        await cache?.put(bookUrl, new Response(bytes.slice().buffer)).catch(() => undefined);
      }
      post({ type: 'book', state: 'ready', depth: e.bookDepth });
      return true;
    } catch (error) {
      post({ type: 'book', state: 'failed', message: (error as Error).message });
      return false;
    }
  });
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function analyse(id: number, moves: number[]): Promise<void> {
  try {
    if (!engine || !book) throw new Error('the solver was not started');
    const e = await engine;
    const hasBook = await book;
    if (id !== wanted) return;
    const pos = Position.fromMoves(moves);
    if (!hasBook && pos.ply + 1 < MIN_DISCS_WITHOUT_BOOK && !pos.isOver) {
      post({
        type: 'unavailable',
        id,
        reason: 'The opening book could not be loaded, and this position is too early to solve without it.',
      });
      return;
    }
    const started = performance.now();
    let timedOut = false;
    const scores = await analysePosition(
      e,
      pos,
      (col, score) => post({ type: 'score', id, col, score }),
      async () => {
        await tick(); // lets a newer request or a cancel arrive
        if (performance.now() - started > TIME_LIMIT_MS) timedOut = true;
        return id === wanted && !timedOut;
      },
    );
    if (scores) post({ type: 'done', id, scores });
    else if (timedOut) {
      post({ type: 'unavailable', id, reason: 'This position takes too long to solve on this device.' });
    }
  } catch (error) {
    post({ type: 'unavailable', id, reason: `The solver failed: ${(error as Error).message}` });
  }
}

onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  if (message.type === 'start') start(message.bookUrl);
  else if (message.type === 'cancel') wanted = 0;
  else {
    wanted = message.id;
    void analyse(message.id, message.moves);
  }
};
