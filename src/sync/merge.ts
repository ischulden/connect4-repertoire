// The merge rule of cloud sync. Pure functions, no network and no storage.
//
// The unit of sync is one node (one position). Each node carries `updatedAt`,
// the time of its last change on the device that made it.
//
//   Rule: for one position, the version with the later `updatedAt` wins, whole.
//
// Clearing something is a change like any other: the node stays, with empty
// fields and a new time, so a deletion travels and wins the same way. Nodes
// are never removed.
//
// A win is a "conflict" when the losing version held something the user had
// not seen merged: the loser is then kept aside and shown, never just dropped.

import { hasContent, stampAfter, type NodeRecord } from '../model';

/** What a node says, apart from when it was said. */
function content(node: NodeRecord): string {
  const replies = Object.entries(node.replies ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([col, r]) => [col, r.note, r.refuted === true]);
  return JSON.stringify([node.line, node.note, node.move ?? null, node.winning === true, replies]);
}

export function sameContent(a: NodeRecord, b: NodeRecord): boolean {
  return content(a) === content(b);
}

export type Verdict = 'take-remote' | 'keep-local' | 'same';

/** Which version of one position survives. The same answer on every device. */
export function decide(local: NodeRecord | undefined, remote: NodeRecord): Verdict {
  if (!local) return 'take-remote';
  if (remote.updatedAt > local.updatedAt) return 'take-remote';
  if (remote.updatedAt < local.updatedAt) return 'keep-local';
  if (sameContent(local, remote)) return 'same';
  // Same instant, different content (two devices, same millisecond): pick by
  // content so that both devices pick the same one.
  return content(remote) > content(local) ? 'take-remote' : 'keep-local';
}

/**
 * Does dropping `loser` in favour of `winner` lose something?
 * `seen` is the `updatedAt` of the version of this position that this device
 * last knew to be the same here and in the cloud (null if never).
 *
 * - The loser is empty, or says the same as the winner: nothing is lost.
 * - The loser is the very version the winner was made from (`loser.updatedAt
 *   === seen`): an ordinary edit, nothing is lost.
 * - Otherwise two devices changed the position independently.
 */
export function losesWork(winner: NodeRecord, loser: NodeRecord, seen: string | null): boolean {
  if (!hasContent(loser)) return false;
  if (sameContent(winner, loser)) return false;
  return loser.updatedAt !== seen;
}

export { stampAfter };
