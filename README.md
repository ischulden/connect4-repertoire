# Connect 4 repertoire

A personal notebook for a Connect 4 opening repertoire. See [SPEC.md](SPEC.md) for what it is
meant to do. Built so far: the tree, notes, computed progress, open-work list, tree view,
export/import, the solver's scores under the columns, and optional cloud sync.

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

- The repertoire is saved inside the browser, separately for each address. Without cloud sync
  the phone and the PC do not share data, and if the PC's address changes (the router gives it a new one) the phone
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

## Cloud sync

Optional. Sign in with Google on the Backup screen and the repertoire is backed up in Firebase
(free "Spark" plan) and kept the same on every device you sign in on. The merge rule is in
[SPEC.md](SPEC.md), "Merge rule". Until a Firebase project is configured the app works on the
device only and shows sync as "not set up".

### Setting up the Firebase project (once)

The project `connect4-repertoire` exists and its config is in `src/firebase-config.ts`. Steps 1
to 4, 6 and 7 are done; **step 5, publishing the rules, must be done before signing in**, and
again whenever `firestore.rules` changes. The full list, for the record:

In the [Firebase console](https://console.firebase.google.com):

1. **Add project.** Any name. Google Analytics is not needed. Stay on the free Spark plan.
2. **Build > Authentication > Get started > Sign-in method > Google > Enable.** Pick a support
   email and save.
3. **Authentication > Settings > Authorised domains > Add domain:** `ischulden.github.io`
   (`localhost` is already there, for development).
4. **Build > Firestore Database > Create database.** Standard edition, any nearby region,
   "production mode" (locked).
5. **Firestore Database > Rules:** replace the text with the contents of
   [`firestore.rules`](firestore.rules) from this repo and press **Publish**.
6. **Project settings (gear) > General > Your apps > Web (`</>`) > Register app.** Any nickname,
   no Firebase Hosting. Copy the `firebaseConfig` values it shows.
7. Put those values in [`src/firebase-config.ts`](src/firebase-config.ts) in place of `null`:

   ```ts
   const config: FirebaseWebConfig | null = {
     apiKey: '…',
     authDomain: '….firebaseapp.com',
     projectId: '…',
     appId: '…',
   };
   ```

   Commit and push; the site redeploys. These values are public identifiers, not secrets: the
   data is protected by the rules of step 5 and the domain list of step 3.

Optional but sensible: in Google Cloud console > APIs & Services > Credentials, restrict the
browser API key to the HTTP referrers `https://ischulden.github.io/*` and `http://localhost:*`.

### How sign-in works, and its limits

- Sign-in opens Google's page in a pop-up window (on a phone: a new tab that closes itself). The
  redirect method, which Firebase prefers on phones, does not work on a site that is not served
  by Firebase Hosting, because browsers block the cross-site storage it relies on, and a GitHub
  Pages site cannot serve the helper pages that would fix it. If the browser blocks the pop-up,
  allow pop-ups for the site and tap "Sign in" again.
- Not tried yet: sign-in from an app installed to the home screen. If the pop-up cannot open
  there, sign in once in the normal browser.
- You stay signed in on that browser until you sign out. Signing out leaves the repertoire on
  the device.

### How it is stored

```
users/{uid}/repertoires/{repertoireId}               name, side, times
users/{uid}/repertoires/{repertoireId}/nodes/{key}   one document per position
```

One document per position keeps every change small and far below Firestore's 1 MB document
limit. A sync reads only the positions changed since the last one. `src/sync/` holds the code:
`merge.ts` (the rule), `engine.ts` (pull, merge, push), `firebase.ts` (the only file that uses
the Firebase SDK, loaded only when a project is configured), `state.ts` (what the device
remembers between syncs), `controller.ts` (when to sync, and the status shown).

### Testing sync without a real project

Needs Java, for the Firebase emulators (downloaded on first use).

```
npm run test:rules
```

runs `firestore.rules` and a two-device sync through the real Firestore code against the local
emulators. To try it by hand: `npm run emulators` in one terminal and `npm run dev:emulator` in
another, then open `http://localhost:5173/?user=me` and `http://127.0.0.1:5173/?user=me` as two
"devices" (two addresses, so two separate device storages). "Sign in" then signs in a made-up
account named by `?user=`; no real project is contacted.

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
