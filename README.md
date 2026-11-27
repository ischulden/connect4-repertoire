# Connect 4 repertoire

A personal notebook for a Connect 4 opening repertoire. See [SPEC.md](SPEC.md) for what it is
meant to do. Built so far: the tree, notes, computed progress, open-work list, tree view,
export/import, and the solver's scores under the columns. No cloud sync yet.

On the board, tapping a column plays the move. On your own turn inside the repertoire the tapped
column becomes your move; turn on "Explore" to try moves without saving them.

## Run it

Needs Node.js 20 or newer.

```
npm install
npm run dev
```

Open the "Local" address it prints (normally http://localhost:5173).

## Open it from a phone on the same Wi-Fi

1. Run `npm run dev` on the PC. It also prints a "Network" address such as
   `http://192.168.1.23:5173`.
2. The first time, Windows asks whether Node.js may accept connections: allow it for private
   networks.
3. Open the Network address in the phone's browser. The PC must stay on with the command running.

Things to know:

- The repertoire is saved inside the browser, separately for each address. The phone and the PC
  do not share data, and if the PC's address changes (the router gives it a new one) the phone
  starts empty. The data under the old address is not lost, but the simple fix is: **export a
  backup after each session** (Backup tab) and import it where needed.
- Installing to the home screen and offline use need a real `https` address. They come with
  hosting, not with this Wi-Fi setup.

## Solver

Under each column: the exact score of playing there, for the side to move, in the format of
connect4.gamesolver.org. Positive wins, negative loses, 0 draws; a bigger number is an earlier
win (22 minus the number of discs the winner will have played). "Hide scores" turns it off.

- `assembly/solver.ts` is the solver, written in AssemblyScript and compiled to WebAssembly by
  `npm run wasm` (run automatically before `dev`, `build` and `test`). It is this project's own
  code, following the algorithm of Pascal Pons's tutorial at http://blog.gamesolver.org.
- `public/book/7x6_small.book` (6.3 MB) is Pascal Pons's opening book, an unmodified copy from
  https://github.com/PascalPons/connect4/releases/tag/book. His project is under the AGPL v3; see
  `public/book/README.txt`. It is downloaded the first time scores are shown and then kept by the
  browser (on `https` and `localhost`; over plain `http` on the Wi-Fi it is fetched again per
  visit).
- `src/solver/` holds the worker that runs the solver off the screen's thread, and the client that
  remembers answers and drops work for positions already left.
- `tests/solver-positions.txt` are positions with known scores sampled from the test sets
  published with the tutorial.

## Test and build

```
npm test
npm run build
```

`npm run build` writes a static site to `dist/`, ready for any static host.

## How it is built

Vite + TypeScript + Preact, no server.

| File | What it holds |
| --- | --- |
| `src/game.ts` | Rules, and the position key shared by transpositions and mirror images |
| `src/model.ts` | The saved data: repertoires and nodes |
| `src/progress.ts` | Done/open rules, the open-work list |
| `src/exchange.ts` | The export file format (described at the top of the file) and import checks |
| `src/storage.ts` | The storage interface, with the on-device (IndexedDB) version |
| `assembly/`, `src/solver/` | The solver and its worker (see above) |
| `src/ui/` | The screens |

## Export file

One JSON file. Each node is identified by `line`, a move order from the empty board with columns
1-7; `move` and the keys of `replies` are columns on that same board. `winning` ends the line:
with a `move` it means "play this, then it is an easy win", without one the position itself is
winning.

```json
{
  "format": "connect4-repertoire",
  "version": 2,
  "repertoires": [{
    "name": "First player",
    "side": "first",
    "nodes": [
      { "line": "", "move": 4, "note": "Centre." },
      { "line": "4", "note": "Only 4 needs work.", "replies": {
          "1": { "note": "Loses the centre.", "refuted": true },
          "3": { "note": "The main line." } } },
      { "line": "43", "move": 4, "winning": true, "note": "Easy win after this." },
      { "line": "44", "winning": true, "note": "Winning whatever I play." }
    ]
  }]
}
```

Version 1 files (which had `"refuted": { "1": "reason" }` instead of `replies`) are still read.

## Licence and credits

This project is free software under the GNU Affero General Public License, version 3; see
[LICENSE](LICENSE).

The solver follows the algorithm published by Pascal Pons in his tutorial
(http://blog.gamesolver.org), and the app uses his opening book, unmodified, from his Connect 4
Game Solver (https://github.com/PascalPons/connect4, AGPL v3, Copyright (C) 2017-2019 Pascal Pons).
