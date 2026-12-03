import { describe, expect, it } from 'vitest';
import type { TraceFrame } from '@/lib/trace';
import { buildCallTree, callCaption, callLabel, callStatusAt, openCallsAt } from '@/src/renderer/callTree';
import { buildScenes } from '@/src/renderer/scene';

/** A frame with the given call stack; `args[d]` are the parameters of the call at depth d. */
function frame(step: number, stack: string[], args: Record<number, [string, string][]> = {}, event = 'assign', ret?: string): TraceFrame {
  const stackVars = Object.entries(args).flatMap(([depth, vars]) => vars.map(([name, value]) => ({
    frame: stack[Number(depth)], frame_depth: Number(depth), name, type: 'int', address: `0x7ffd${depth}${name}`, value,
  })));
  return {
    step, line_number: 1, event, call_stack: stack, stack_vars: stackVars, nodes: [], edges: [], cursors: [], stdout_delta: '',
    ...(ret !== undefined ? { return_value: ret } : {}),
  };
}

/** fact(2): main -> fact(2) -> fact(1), returning 1 then 2. */
const fact: TraceFrame[] = [
  frame(0, ['main']),
  frame(1, ['main', 'fact'], { 1: [['n', '2']] }, 'call'),
  frame(2, ['main', 'fact', 'fact'], { 1: [['n', '2']], 2: [['n', '1']] }, 'call'),
  frame(3, ['main', 'fact', 'fact'], { 1: [['n', '2']], 2: [['n', '1']] }, 'return', '1'),
  frame(4, ['main', 'fact'], { 1: [['n', '2']] }, 'return', '2'),
  frame(5, ['main'], {}, 'assign'),
  frame(6, ['main'], {}, 'return', '0'),
];

describe('call tree', () => {
  it('builds one node per call with arguments, order and return values', () => {
    const tree = buildCallTree(fact);
    expect(tree.nodes.map(callLabel)).toEqual(['main()', 'fact(2)', 'fact(1)']);
    expect(tree.nodes.map((node) => node.ret)).toEqual(['0', '2', '1']);
    expect(tree.nodes.map((node) => [node.start, node.end])).toEqual([[0, 6], [1, 4], [2, 3]]);
    expect(tree.nodes[2].parent).toBe(1);
    expect(tree.recursive).toBe(true);
    expect(tree.recursiveFns).toEqual(['fact']);
  });

  it('gives each step a status: the deepest open call runs, its callers wait', () => {
    const tree = buildCallTree(fact);
    expect(callStatusAt(tree, 0)).toEqual(['active', 'hidden', 'hidden']);
    expect(callStatusAt(tree, 2)).toEqual(['waiting', 'waiting', 'active']);
    expect(callStatusAt(tree, 3)).toEqual(['waiting', 'waiting', 'returning']);
    expect(callStatusAt(tree, 5)).toEqual(['active', 'done', 'done']);
    expect(openCallsAt(tree, 2).map((node) => node.depth)).toEqual([0, 1, 2]);
  });

  it('captions calls and returns', () => {
    const tree = buildCallTree(fact);
    expect(callCaption(tree, 2, fact)).toBe('fact(2) calls fact(1)');
    expect(callCaption(tree, 3, fact)).toBe('fact(1) returns 1 to fact(2)');
  });

  it('separates sibling calls of the same function (fib-style branching)', () => {
    const frames: TraceFrame[] = [
      frame(0, ['main']),
      frame(1, ['main', 'fib'], { 1: [['n', '2']] }, 'call'),
      frame(2, ['main', 'fib', 'fib'], { 2: [['n', '1']] }, 'call'),
      frame(3, ['main', 'fib', 'fib'], { 2: [['n', '1']] }, 'return', '1'),
      frame(4, ['main', 'fib', 'fib'], { 2: [['n', '0']] }, 'call'),
      frame(5, ['main', 'fib', 'fib'], { 2: [['n', '0']] }, 'return', '0'),
      frame(6, ['main', 'fib'], { 1: [['n', '2']] }, 'return', '1'),
    ];
    const tree = buildCallTree(frames);
    expect(tree.nodes.map(callLabel)).toEqual(['main()', 'fib(2)', 'fib(1)', 'fib(0)']);
    const [, parent, left, right] = tree.nodes;
    expect(parent.children).toEqual([2, 3]);
    // Siblings sit side by side under their parent, which is centred over them.
    expect(left.y).toBe(right.y);
    expect(left.x + left.w / 2).toBeLessThan(right.x - right.w / 2);
    expect(parent.x).toBeCloseTo((left.x + right.x) / 2);
  });

  it('is not recursive for plain helper calls', () => {
    const tree = buildCallTree([
      frame(0, ['main']),
      frame(1, ['main', 'push'], { 1: [['x', '10']] }, 'call'),
      frame(2, ['main', 'push'], { 1: [['x', '10']] }, 'return'),
      frame(3, ['main', 'push'], { 1: [['x', '20']] }, 'call'),
    ]);
    expect(tree.recursive).toBe(false);
    expect(tree.nodes.map(callLabel)).toEqual(['main()', 'push(10)', 'push(20)']);
  });
});

describe('struct-owned queue buffer', () => {
  it('draws q->arr as a queue beside its struct, not a graph', () => {
    const queue = { id: '0x8000', type: 'Queue', region: 'heap' as const, freed: false, fields: [
      { name: 'front', value: '0', pointer: false, address: '0x8000' },
      { name: 'rear', value: '1', pointer: false, address: '0x8004' },
      { name: 'arr', value: '0x8030', pointer: true, address: '0x8010' },
    ] };
    const arr = { id: '0x8030', type: 'int', region: 'heap' as const, freed: false, fields: ['5', '6', '?', '?'].map((value, i) => (
      { name: `[${i}]`, value, pointer: false, address: `0x${(0x8030 + i * 4).toString(16)}` }
    )) };
    const scene = buildScenes([{
      ...frame(0, ['main']),
      nodes: [queue, arr],
      edges: [{ from: '0x8000', field: 'arr', to: '0x8030' }],
      cursors: [{ name: 'front', array: '0x8030', index: 0 }, { name: 'rear', array: '0x8030', index: 1 }],
    }], 'auto')[0];
    expect(scene.structures.map((item) => item.kind).sort()).toEqual(['queue', 'struct']);
  });
});
