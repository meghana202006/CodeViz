/**
 * Slot order for a row of linked nodes, folded step by step over a trace (shared by the
 * list stage and the universal renderer, so both reorder a row by the same rule).
 *
 * - A node keeps its slot from the step before, so rewiring pointers never moves boxes by itself.
 * - Nodes that are gone drop out; new nodes join at the end, in the order given.
 * - When one chain reaches every node (`chain` covers `live`), the row snaps to chain order:
 *   the single "settle" move at the end of an insertion or a reversal.
 */
export function persistOrder(previous: readonly string[], live: readonly string[], chain: readonly string[]): string[] {
  const alive = new Set(live);
  const order = previous.filter((id) => alive.has(id));
  const placed = new Set(order);
  live.forEach((id) => { if (!placed.has(id)) { order.push(id); placed.add(id); } });
  if (chain.length && chain.length === alive.size && chain.every((id) => alive.has(id)) && chain.join() !== order.join()) {
    return [...chain];
  }
  return order;
}
