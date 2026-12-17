import { describe, expect, it } from 'vitest';
import { persistOrder } from '@/src/utils/slotOrder';

describe('persistOrder', () => {
  it('keeps every node in its slot while the row is split', () => {
    // 10 -> 20 -> 30 mid-reversal: no chain reaches every node.
    expect(persistOrder(['a', 'b', 'c'], ['a', 'b', 'c'], [])).toEqual(['a', 'b', 'c']);
    expect(persistOrder(['a', 'b', 'c'], ['c', 'b', 'a'], ['b', 'c'])).toEqual(['a', 'b', 'c']);
  });

  it('snaps to chain order once one chain reaches every node', () => {
    expect(persistOrder(['a', 'b', 'c'], ['a', 'b', 'c'], ['c', 'b', 'a'])).toEqual(['c', 'b', 'a']);
  });

  it('drops nodes that are gone and appends new ones in the order given', () => {
    expect(persistOrder(['a', 'b', 'c'], ['a', 'c', 'd', 'e'], [])).toEqual(['a', 'c', 'd', 'e']);
  });

  it('ignores a chain that misses a node or reaches one that is not live', () => {
    expect(persistOrder(['a', 'b'], ['a', 'b', 'c'], ['c', 'b'])).toEqual(['a', 'b', 'c']);
    expect(persistOrder(['a', 'b'], ['a', 'b'], ['b', 'x'])).toEqual(['a', 'b']);
  });

  it('does not alias its inputs', () => {
    const chain = ['b', 'a'];
    const order = persistOrder(['a', 'b'], ['a', 'b'], chain);
    expect(order).toEqual(chain);
    expect(order).not.toBe(chain);
  });
});
