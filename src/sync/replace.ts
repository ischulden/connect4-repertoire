// Importing a file into the current repertoire, in a way that sync can carry
// to the other devices: the repertoire keeps its identity, every position of
// the file is written as a change made now, and every position the file does
// not have is cleared (also a change made now).

import { hasContent, stampAfter, type NodeRecord, type Repertoire } from '../model';

/**
 * Makes `rep` say exactly what `file` says. Changes `rep.nodes` in place and
 * returns the nodes that changed, for the caller to save.
 */
export function replaceContents(rep: Repertoire, file: Repertoire, now: Date = new Date()): NodeRecord[] {
  const changed: NodeRecord[] = [];
  for (const incoming of file.nodes.values()) {
    const existing = rep.nodes.get(incoming.key);
    const node: NodeRecord = { ...incoming, updatedAt: stampAfter(existing?.updatedAt, now) };
    rep.nodes.set(node.key, node);
    changed.push(node);
  }
  for (const existing of [...rep.nodes.values()]) {
    if (file.nodes.has(existing.key) || !hasContent(existing)) continue;
    const cleared: NodeRecord = {
      key: existing.key,
      line: existing.line,
      note: '',
      updatedAt: stampAfter(existing.updatedAt, now),
    };
    rep.nodes.set(cleared.key, cleared);
    changed.push(cleared);
  }
  return changed;
}
