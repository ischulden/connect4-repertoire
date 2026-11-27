// Exact Connect 4 solver for the 7x6 board, compiled to WebAssembly.
//
// Written for this project from the algorithm Pascal Pons describes in
// "Solving Connect 4: how to build a perfect AI" (http://blog.gamesolver.org):
// bitboards, negamax with alpha-beta, a transposition table of bounds, move
// ordering by number of threats, and a null-window search over the score.
// No code is copied from his solver. It can read his opening-book file format.
//
// Score convention (the one of connect4.gamesolver.org): positive = the player
// to move wins, negative = loses, 0 = draw. A win with the player's 22nd disc
// scores 1, with the 21st 2, and so on; so a larger number is an earlier win.
//
// Board bits: 7 bits per column (6 cells and one always-empty guard bit on
// top), column 0 in the lowest bits, bottom cell first.
//   mask:    every cell holding a disc
//   current: the discs of the player to move

const WIDTH: i32 = 7;
const HEIGHT: i32 = 6;
const H1: i32 = HEIGHT + 1;
const CELLS: i32 = WIDTH * HEIGHT;
const MIN_SCORE: i32 = -(CELLS / 2) + 3; // -18
const MAX_SCORE: i32 = (CELLS + 1) / 2 - 3; // 18

const BOTTOM: u64 = 0x0000_0408_1020_4081; // bottom cell of every column
const BOARD: u64 = BOTTOM * 0x3f; // every cell of the board

// ---- Transposition table: 32-bit partial key + 8-bit value per slot. ----
// The slot count is prime and 2^32 * TT_SIZE > 2^49, so slot + partial key
// identify the 49-bit position key exactly: a hit is never a false match.
const TT_SIZE: u32 = 4194319; // smallest prime above 2^22 (21 MB; a larger table was not faster)
let ttKeys: usize = 0;
let ttValues: usize = 0;

// ---- Opening book (optional), in Pascal Pons's file layout. ----
let bookKeys: usize = 0;
let bookValues: usize = 0;
let bookSize: u64 = 0;
let bookKeyBytes: i32 = 0;
let bookDepth: i32 = -1;

// ---- Work in slices: a search stops when its node budget is used up. ----
let nodes: u64 = 0;
let nodeLimit: u64 = 0;
let aborted: bool = false;

// The solve in progress.
let sCurrent: u64 = 0;
let sMask: u64 = 0;
let sMoves: i32 = 0;
let sMin: i32 = 0;
let sMax: i32 = 0;
let sDone: bool = true;
let sScore: i32 = 0;

// Move order scratch: one row of 7 moves and 7 scores per search depth.
let orderMoves: usize = 0;
let orderScores: usize = 0;

export function init(): void {
  if (ttKeys != 0) return;
  ttKeys = heap.alloc(<usize>TT_SIZE * 4);
  ttValues = heap.alloc(<usize>TT_SIZE);
  memory.fill(ttKeys, 0, <usize>TT_SIZE * 4);
  memory.fill(ttValues, 0, <usize>TT_SIZE);
  orderMoves = heap.alloc(<usize>(CELLS + 1) * WIDTH * 8);
  orderScores = heap.alloc(<usize>(CELLS + 1) * WIDTH * 4);
}

/** Reserves memory for a book file; the caller copies the whole file there. */
export function bookAlloc(bytes: i32): usize {
  return heap.alloc(<usize>bytes);
}

/**
 * Declares the book copied to `ptr` (the whole file, header included).
 * Returns the book's depth, or -1 if the file is not a 7x6 book.
 */
export function bookSet(ptr: usize, bytes: i32): i32 {
  bookDepth = -1;
  if (bytes < 6) return -1;
  const width = <i32>load<u8>(ptr);
  const height = <i32>load<u8>(ptr + 1);
  const depth = <i32>load<u8>(ptr + 2);
  const keyBytes = <i32>load<u8>(ptr + 3);
  const valueBytes = <i32>load<u8>(ptr + 4);
  const logSize = <i32>load<u8>(ptr + 5);
  if (width != WIDTH || height != HEIGHT || depth > CELLS) return -1;
  if (valueBytes != 1 || (keyBytes != 1 && keyBytes != 2 && keyBytes != 4)) return -1;
  if (logSize < 10 || logSize > 30) return -1;
  const size = <u64>(bytes - 6) / <u64>(keyBytes + 1);
  // The slot count is the smallest prime above 2^logSize; the file length gives it.
  if (size * <u64>(keyBytes + 1) != <u64>(bytes - 6)) return -1;
  if (size <= (<u64>1 << logSize) || size > (<u64>1 << logSize) + 1000) return -1;
  // Slot + partial key must identify a key exactly: keys of positions up to
  // `depth` discs are below 3^(depth + WIDTH - 1).
  const limit = size << (<u64>keyBytes * 8);
  let range: u64 = 1;
  for (let i = 0; i < depth + WIDTH - 1; i++) {
    range *= 3;
    if (range > limit) return -1;
  }
  if ((size & 1) == 0) return -1;
  bookKeys = ptr + 6;
  bookValues = bookKeys + <usize>size * <usize>keyBytes;
  bookSize = size;
  bookKeyBytes = keyBytes;
  bookDepth = depth;
  return depth;
}

// ---- Bitboard helpers ----

// @ts-ignore: decorator
@inline
function possibleMoves(mask: u64): u64 {
  return (mask + BOTTOM) & BOARD;
}

/** Empty cells where `position` would complete four in a row. */
function winningCells(position: u64, mask: u64): u64 {
  // vertical
  let r = (position << 1) & (position << 2) & (position << 3);
  // horizontal
  let p = (position << H1) & (position << (2 * H1));
  r |= p & (position << (3 * H1));
  r |= p & (position >> H1);
  p = (position >> H1) & (position >> (2 * H1));
  r |= p & (position << H1);
  r |= p & (position >> (3 * H1));
  // diagonal, falling to the right
  p = (position << HEIGHT) & (position << (2 * HEIGHT));
  r |= p & (position << (3 * HEIGHT));
  r |= p & (position >> HEIGHT);
  p = (position >> HEIGHT) & (position >> (2 * HEIGHT));
  r |= p & (position << HEIGHT);
  r |= p & (position >> (3 * HEIGHT));
  // diagonal, rising to the right
  p = (position << (HEIGHT + 2)) & (position << (2 * (HEIGHT + 2)));
  r |= p & (position << (3 * (HEIGHT + 2)));
  r |= p & (position >> (HEIGHT + 2));
  p = (position >> (HEIGHT + 2)) & (position >> (2 * (HEIGHT + 2)));
  r |= p & (position << (HEIGHT + 2));
  r |= p & (position >> (3 * (HEIGHT + 2)));
  return r & (BOARD ^ mask);
}

// @ts-ignore: decorator
@inline
function canWinNow(current: u64, mask: u64): bool {
  return (winningCells(current, mask) & possibleMoves(mask)) != 0;
}

/** The moves that do not let the opponent win at once; 0 if there is none. */
function nonLosingMoves(current: u64, mask: u64): u64 {
  let possible = possibleMoves(mask);
  const opponentWins = winningCells(current ^ mask, mask);
  const forced = possible & opponentWins;
  if (forced != 0) {
    if ((forced & (forced - 1)) != 0) return 0; // two threats: cannot stop both
    possible = forced;
  }
  return possible & ~(opponentWins >> 1); // never play right below an opponent's winning cell
}

/** The book key: base 3, each column bottom-up then a 0; smaller of the two mirror images. */
function bookKey(current: u64, mask: u64): u64 {
  let forward: u64 = 0;
  for (let col = 0; col < WIDTH; col++) {
    for (let bit: u64 = (<u64>1) << (col * H1); (bit & mask) != 0; bit <<= 1) {
      forward = forward * 3 + ((bit & current) != 0 ? 1 : 2);
    }
    forward *= 3;
  }
  let reverse: u64 = 0;
  for (let col = WIDTH - 1; col >= 0; col--) {
    for (let bit: u64 = (<u64>1) << (col * H1); (bit & mask) != 0; bit <<= 1) {
      reverse = reverse * 3 + ((bit & current) != 0 ? 1 : 2);
    }
    reverse *= 3;
  }
  return (forward < reverse ? forward : reverse) / 3;
}

/** The book's score for a position, or 99 if the book does not hold it. */
function bookScore(current: u64, mask: u64, moves: i32): i32 {
  if (moves > bookDepth) return 99;
  const key = bookKey(current, mask);
  const slot = <usize>(key % bookSize);
  let stored: u32;
  let partial: u32;
  if (bookKeyBytes == 1) {
    stored = load<u8>(bookKeys + slot);
    partial = <u32>(key & 0xff);
  } else if (bookKeyBytes == 2) {
    stored = load<u16>(bookKeys + slot * 2);
    partial = <u32>(key & 0xffff);
  } else {
    stored = load<u32>(bookKeys + slot * 4);
    partial = <u32>key;
  }
  if (stored != partial) return 99;
  const value = <i32>load<u8>(bookValues + slot);
  // 0 is an empty slot; anything above 37 is not a score, so the file is damaged.
  if (value == 0 || value > MAX_SCORE - MIN_SCORE + 1) return 99;
  return value + MIN_SCORE - 1;
}

/**
 * Negamax with alpha-beta. The player to move must not have an immediate win.
 * Returns the exact score if it lies inside (alpha, beta), otherwise a bound
 * on the side it falls. When `aborted` is set the result is meaningless.
 */
function negamax(current: u64, mask: u64, moves: i32, alpha: i32, beta: i32): i32 {
  if (++nodes > nodeLimit) {
    aborted = true;
    return 0;
  }

  const possible = nonLosingMoves(current, mask);
  if (possible == 0) return -(CELLS - moves) / 2; // the opponent wins next move
  if (moves >= CELLS - 2) return 0; // draw

  // The opponent cannot win next move, and we cannot win at once.
  let min = -(CELLS - 2 - moves) / 2;
  if (alpha < min) {
    alpha = min;
    if (alpha >= beta) return alpha;
  }
  let max = (CELLS - 1 - moves) / 2;
  if (beta > max) {
    beta = max;
    if (alpha >= beta) return beta;
  }

  const key = current + mask;
  const slot = <usize>(key % TT_SIZE);
  if (load<u32>(ttKeys + slot * 4) == <u32>key) {
    const value = <i32>load<u8>(ttValues + slot);
    if (value > MAX_SCORE - MIN_SCORE + 1) {
      // a lower bound
      min = value + 2 * MIN_SCORE - MAX_SCORE - 2;
      if (alpha < min) {
        alpha = min;
        if (alpha >= beta) return alpha;
      }
    } else if (value != 0) {
      // an upper bound
      max = value + MIN_SCORE - 1;
      if (beta > max) {
        beta = max;
        if (alpha >= beta) return beta;
      }
    }
  }

  const fromBook = bookScore(current, mask, moves);
  if (fromBook != 99) return fromBook;

  // Order the moves: most new threats first, centre columns first on ties.
  const rowMoves = orderMoves + <usize>moves * WIDTH * 8;
  const rowScores = orderScores + <usize>moves * WIDTH * 4;
  let count = 0;
  for (let i = 0; i < WIDTH; i++) {
    // columns 3, 2, 4, 1, 5, 0, 6
    const col = WIDTH / 2 + (1 - 2 * (i % 2)) * ((i + 1) / 2);
    const move = possible & ((<u64>0x3f) << (col * H1));
    if (move == 0) continue;
    const score = <i32>popcnt<u64>(winningCells(current | move, mask));
    let at = count++;
    while (at > 0 && load<i32>(rowScores + <usize>(at - 1) * 4) < score) {
      store<u64>(rowMoves + <usize>at * 8, load<u64>(rowMoves + <usize>(at - 1) * 8));
      store<i32>(rowScores + <usize>at * 4, load<i32>(rowScores + <usize>(at - 1) * 4));
      at--;
    }
    store<u64>(rowMoves + <usize>at * 8, move);
    store<i32>(rowScores + <usize>at * 4, score);
  }

  for (let i = 0; i < count; i++) {
    const move = load<u64>(rowMoves + <usize>i * 8);
    // After the move the opponent is the player to move.
    const score = -negamax(current ^ mask, mask | move, moves + 1, -beta, -alpha);
    if (aborted) return 0;
    if (score >= beta) {
      store<u32>(ttKeys + slot * 4, <u32>key);
      store<u8>(ttValues + slot, <u8>(score + MAX_SCORE - 2 * MIN_SCORE + 2)); // lower bound
      return score;
    }
    if (score > alpha) alpha = score;
  }

  store<u32>(ttKeys + slot * 4, <u32>key);
  store<u8>(ttValues + slot, <u8>(alpha - MIN_SCORE + 1)); // upper bound
  return alpha;
}

/** The position to work on: `count` moves, column indexes 0..6, at `movesPtr`. Returns false if illegal. */
function setPosition(movesPtr: usize, count: i32): bool {
  let current: u64 = 0;
  let mask: u64 = 0;
  for (let i = 0; i < count; i++) {
    const col = <i32>load<u8>(movesPtr + <usize>i);
    if (col < 0 || col >= WIDTH) return false;
    const move = possibleMoves(mask) & ((<u64>0x3f) << (col * H1));
    if (move == 0) return false; // full column
    if ((winningCells(current, mask) & move) != 0) return false; // the game was already won
    current ^= mask;
    mask |= move;
  }
  sCurrent = current;
  sMask = mask;
  sMoves = count;
  return true;
}

/** Room for the move list passed to `begin`. */
const movesBuffer: usize = memory.data(64);

export function movesPtr(): usize {
  return movesBuffer;
}

/**
 * Starts solving the position after the `count` moves written at movesPtr().
 * Returns 1 if the score is known at once (read it with `score`), 0 if
 * `step` must be called, -1 if the moves are not a legal unfinished game.
 */
export function begin(count: i32): i32 {
  sDone = true;
  if (count < 0 || count > CELLS || !setPosition(movesBuffer, count)) return -1;
  if (sMoves == CELLS) {
    sScore = 0;
    return 1;
  }
  if (canWinNow(sCurrent, sMask)) {
    sScore = (CELLS + 1 - sMoves) / 2;
    return 1;
  }
  const fromBook = bookScore(sCurrent, sMask, sMoves);
  if (fromBook != 99) {
    sScore = fromBook;
    return 1;
  }
  sMin = -(CELLS - sMoves) / 2;
  sMax = (CELLS + 1 - sMoves) / 2;
  sDone = false;
  return 0;
}

/**
 * Works on the position given to `begin` for at most `budget` search nodes.
 * Returns 1 when the score is known, 0 when more steps are needed.
 * What was learnt stays in the transposition table, so the next step goes on
 * from there.
 */
export function step(budget: i32): i32 {
  if (sDone) return 1;
  nodes = 0;
  nodeLimit = <u64>budget;
  aborted = false;
  // Narrow [min, max] with null-window searches, trying the values near 0 first.
  while (sMin < sMax) {
    let med = sMin + (sMax - sMin) / 2;
    if (med <= 0 && sMin / 2 < med) med = sMin / 2;
    else if (med >= 0 && sMax / 2 > med) med = sMax / 2;
    const r = negamax(sCurrent, sMask, sMoves, med, med + 1);
    if (aborted) return 0;
    if (r <= med) sMax = r;
    else sMin = r;
  }
  sScore = sMin;
  sDone = true;
  return 1;
}

export function score(): i32 {
  return sScore;
}

/** Search nodes used by the last `step`. */
export function lastNodes(): f64 {
  return <f64>nodes;
}

/** 1 if the position given to `begin` is held by the book (for tests and statistics). */
export function inBook(): i32 {
  return bookScore(sCurrent, sMask, sMoves) != 99 ? 1 : 0;
}
