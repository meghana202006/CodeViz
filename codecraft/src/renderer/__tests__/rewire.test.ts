import { describe, expect, it } from 'vitest';
import type { FrameNode, TraceFrame } from '@/lib/trace';
import { nodeName, rewires } from '@/src/renderer/rewire';

const listNode = (id: string, data: string, next: string): FrameNode => ({
  id, type: 'struct Node', region: 'heap', freed: false,
  fields: [
    { name: 'data', value: data, pointer: false, address: id },
    { name: 'next', value: next, pointer: true, address: `${id}+8` },
  ],
});
/** Edges for live targets only, like the tracer (a NULL pointer may have no edge at all). */
const frameOf = (nodes: FrameNode[], nullEdges = false): TraceFrame => ({
  step: 0, line_number: 1, event: 'assign', call_stack: ['main'], stack_vars: [], nodes, cursors: [], stdout_delta: '',
  edges: nodes.flatMap((n) => n.fields.filter((f) => f.pointer && f.value !== '?' && (nullEdges || f.value !== 'NULL'))
    .map((f) => ({ from: n.id, field: f.name, to: f.value === 'NULL' ? null : f.value }))),
});

describe('rewires', () => {
  const a = listNode('0x10', '20', '0x20');
  const b = listNode('0x20', '30', 'NULL');
  const c = listNode('0x30', '40', 'NULL');

  it('reports a retarget with a caption naming both targets by key', () => {
    const before = frameOf([a, b, c]);
    const after = frameOf([{ ...a, fields: [a.fields[0], { ...a.fields[1], value: c.id }] }, b, c]);
    expect(rewires(before, after)).toEqual([{ key: '0x10|next', from: a.id, field: 'next', was: b.id, now: c.id, caption: 'next: 30 → 40' }]);
  });

  it('reports linking from NULL and cutting to NULL, with or without NULL edges in the trace', () => {
    for (const nullEdges of [false, true]) {
      const before = frameOf([a, b], nullEdges);
      const linked = frameOf([a, { ...b, fields: [b.fields[0], { ...b.fields[1], value: a.id }] }], nullEdges);
      expect(rewires(before, linked).map((r) => r.caption)).toEqual(['next: NULL → 20']);
      const cut = frameOf([{ ...a, fields: [a.fields[0], { ...a.fields[1], value: 'NULL' }] }, b], nullEdges);
      expect(rewires(before, cut)).toEqual([expect.objectContaining({ was: b.id, now: null, caption: 'next: 30 → NULL' })]);
    }
  });

  it('ignores first writes (garbage before), unchanged pointers, new blocks and freed blocks', () => {
    const fresh = listNode('0x40', '50', '?');
    const before = frameOf([a, b, fresh]);
    const after = frameOf([a, { ...b, freed: true }, { ...fresh, fields: [fresh.fields[0], { ...fresh.fields[1], value: a.id }] }, c]);
    expect(rewires(before, after)).toEqual([]);
    expect(rewires(undefined, after)).toEqual([]);
    // Even when a producer reports the garbage field as a NULL edge, the first write is no rewire.
    const loud = { ...before, edges: [...before.edges, { from: fresh.id, field: 'next', to: null }] };
    expect(rewires(loud, after)).toEqual([]);
  });

  it('names a node by its key, or a short address when it has none', () => {
    const frame = frameOf([a, { ...listNode('0x7ffd0040', '?', 'NULL') }]);
    expect(nodeName(frame, a.id)).toBe('20');
    expect(nodeName(frame, '0x7ffd0040')).toBe('0x…0040');
    expect(nodeName(frame, null)).toBe('NULL');
  });
});
