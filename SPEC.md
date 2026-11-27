# Connect 4 repertoire — spec

Status: draft, open questions answered 2026-11-27; waiting for the user's approval to build.

## Purpose

A personal notebook for building and remembering a Connect 4 opening repertoire, the way chess
players keep opening files. It replaces a Word document of board snapshots with hand-numbered IDs.

The user builds a tree from the empty board. On their own turn they keep one move. On the
opponent's turn they cover every reply. A line ends when it reaches a position they know how to
win. The app keeps the tree, the notes, and an exact picture of what is still open.

## Terms

- **Repertoire**: one tree, for one side. The first one is for the first player. A second-player
  repertoire comes later; the data must allow several repertoires.
- **Node**: one board position inside a repertoire. Two move orders that reach the same position
  share one node. A position and its left-right mirror are the same node.
- **My position**: a node where the repertoire's side is to move.
- **Opponent position**: a node where the other side is to move.

## What each node holds

**My position**
- The one chosen move (none yet, if not analysed).
- A note explaining the move.
- Optionally, with the move: **easy win from here**. The line ends after the move; the opponent's
  replies to it do not have to be covered.
- Or, with no move at all: marked **winning**, with an optional note on why. This also ends the
  line.

**Opponent position**
- A note about the replies in general (for example, why the reply must be A or B).
- For each legal reply:
  - a note, whatever its state;
  - one of three states:
    - **not looked at yet**;
    - **refuted**: it loses easily, and the note says why. No further tree;
    - **continued**: the reply leads to a child node (a "my position") that is analysed further.

There are no alternative moves, no pattern tags, and no manual status field.

Whatever lies beyond a line's end (after an easy-win move, a winning position or a refuted reply)
is not part of the tree: it is not counted or listed, though anything saved there is kept. The
"easy win" mark belongs to its move: replacing or removing the move removes the mark.

## Progress is computed

- A "my position" is done when it is marked winning, when its chosen move is marked as an easy
  win, or when its chosen move leads to a done opponent position.
- An opponent position is done when every legal reply is refuted or leads to a done node.
- Anything else is open.

The app shows the open positions, so the user always knows what is left to analyse, and a simple
count (done / total) for the whole repertoire.

## Screens (phone first)

1. **Board screen** — the main one.
   - The board. Back, forward, and "to start".
   - Tapping a column plays the move at once. On my position inside the repertoire the tapped
     column becomes my move. If the position already has a move, the app asks first: replace it,
     just try the other move without saving, or cancel.
   - An "Explore" switch: while it is on, tapped moves are tried out and never saved.
   - Under each column, the solver's score in the format of Pascal Pons's site: positive means
     the player to move wins, and the number says how early. Can be hidden.
   - Below the board, first the move just played: after my move, its note and the "easy win from
     here" mark; after an opponent reply, that reply's note and the "refuted" mark.
   - Then what comes next: on my position, a prompt to play my move (or "winning already, no move
     needed"); on an opponent position, the general note and the list of replies, each with its
     state and note.
   - A clear marker for moves that leave the repertoire (exploring without saving).
2. **Open work** — the list of open positions, each shown as a small board, tap to go there.
3. **Tree** — the repertoire as a collapsible outline of moves, with done and open marked.
4. **Backup** — export the repertoire to a file, import it back.

## Solver

- Exact result and score for every legal move in the current position.
- Runs on the phone, inside the browser, without blocking the screen.
- Based on Pascal Pons's solver. Early positions use a precomputed opening book, because solving
  them live is too slow on a phone.
- Shows "computing" while it works, and says so plainly when it cannot give an answer.
- Open question: how far the available book covers, how large the download is, and its licence.
  To be checked before the solver slice starts.

## Storage

- Slice 1 and 2: saved on the device, works offline.
- Slice 3: synced to a free cloud database with Google sign-in, so the phone and PC show the same
  data and it is backed up.
- Export and import as one JSON file at all times. The same format is used later to load the
  analysis converted from the Word document.

## Hosting and accounts

- A static web app, hosted for free, installable to the phone's home screen.
- The code lives in the user's personal GitHub account, never the work one. Commits use the
  personal identity. Nothing is pushed until that account is set up on this PC.

## Language

English only for now, in the interface and in notes.

## Delivery slices

Each slice is tried on the phone before the next one starts.

1. **Tree and notes**: board, nodes, replies, notes, computed progress, open-work list, tree view,
   export and import. Saved on the device. Reachable from the phone.
2. **Solver**: scores under the columns, with the opening book.
3. **Cloud sync**: Google sign-in and sync.
4. **Quiz mode**: the app plays the opponent's replies and the user has to recall their move.
5. **Word import**: read the existing Hebrew Word document, convert it to the app's format in
   English, and report mistakes (a chosen move that does not win, replies never covered, text that
   does not match the board).
6. **Second-player repertoire**: a tree built around opponent mistakes.

## Checks

- Tests for the game rules, the position key (transpositions and mirrors), and the progress rules.
- The solver is tested against positions with known results, and reviewed independently, because
  a wrong score would quietly mislead the analysis.
- The data format is reviewed before the first real notes are saved, because it is costly to
  change afterwards.

## Decisions on earlier open questions

1. Exploring a move outside the repertoire shows a banner "outside the repertoire" with a
   "back to the tree" button. Nothing is saved while exploring.
2. When a position is reached by two different paths, the tree view shows the subtree once; the
   second occurrence is a link to the first.
3. The first move is not fixed by the app. It is chosen like any other move (the user's
   repertoire opens in the centre column).
